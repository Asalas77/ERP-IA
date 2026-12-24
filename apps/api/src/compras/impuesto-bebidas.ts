import { esImpuestoBebidas, tasaImpuestoAdicional } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { prorratear } from '../contabilidad/motor';

/**
 * Impuesto adicional a las bebidas (ILA) de las compras. Quien vende solo a consumidores finales no lo recupera: es
 * costo de la mercadería (SII, preguntas frecuentes 001.130.1899). ERP-IA no calcula el ILA de las ventas a otros
 * comerciantes ni su crédito proporcional: el F29 lo advierte cuando hay facturas de bebidas.
 */

export interface LineaConImpuesto {
  total: number;
  exento: boolean;
  /** Código que el proveedor informó en la línea; si no lo informó, el del producto. */
  codigoLinea: number | null;
  codigoProducto: number | null;
  esProducto: boolean;
}

/** Reparte el impuesto del documento entre sus líneas: por la tasa de cada bebida o, si no se conoce, por su monto. */
export function repartirImpuesto(impuesto: number, lineas: LineaConImpuesto[]): number[] {
  if (!impuesto || !lineas.length) return lineas.map(() => 0);
  const criterios: ((l: LineaConImpuesto) => number)[] = [
    (l) => l.total * tasaImpuestoAdicional(l.codigoLinea ?? l.codigoProducto),
    (l) => (l.esProducto && !l.exento ? l.total : 0),
    (l) => l.total,
  ];
  for (const peso of criterios) {
    const pesos = lineas.map(peso);
    if (pesos.some((p) => p > 0)) return prorratear(impuesto, pesos);
  }
  return prorratear(impuesto, lineas.map(() => 0));
}

/** Guarda en cada línea de un documento la parte que le toca de su impuesto a las bebidas. */
export async function repartirImpuestoDeCompra(q: Q, compraId: string) {
  const [c] = await q<{ impuesto_bebidas: string }>(`SELECT impuesto_bebidas FROM compras WHERE id = $1`, [compraId]);
  const impuesto = Number(c.impuesto_bebidas);
  if (!impuesto) return;
  const lineas = await q<{ linea: number; total: string; exento: boolean; producto_id: string | null; codigo_impuesto: number | null; codigo_producto: number | null }>(
    `SELECT l.linea, l.total, l.exento, l.producto_id, l.codigo_impuesto, COALESCE(p.codigo_impuesto_adicional, b.codigo_impuesto_adicional) AS codigo_producto
       FROM compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de
      WHERE l.compra_id = $1 ORDER BY l.linea`,
    [compraId],
  );
  const partes = repartirImpuesto(
    impuesto,
    lineas.map((l) => ({ total: Number(l.total), exento: l.exento, codigoLinea: l.codigo_impuesto, codigoProducto: l.codigo_producto, esProducto: !!l.producto_id })),
  );
  await q(
    `UPDATE compra_lineas l SET impuesto = x.impuesto FROM jsonb_to_recordset($2::jsonb) AS x(linea int, impuesto bigint)
      WHERE l.compra_id = $1 AND l.linea = x.linea`,
    [compraId, JSON.stringify(lineas.map((l, i) => ({ linea: l.linea, impuesto: partes[i] })))],
  );
}

/** Impuestos de un DTE recibido, como los entrega API_SII. */
export type ImpuestosDte = { codigo: number; tasa: number; monto: number }[] | null | undefined;

/** Lo que se suma al total además del IVA, y cuánto de eso es de bebidas. El 15 es IVA retenido: no se suma. */
export function otrosImpuestosDe(impuestos: ImpuestosDte): { total: number; bebidas: number } {
  const suman = (impuestos ?? []).filter((i) => i.codigo !== 15);
  const suma = (xs: typeof suman) => xs.reduce((a, i) => a + Math.round(Number(i.monto)), 0);
  return { total: suma(suman), bebidas: suma(suman.filter((i) => esImpuestoBebidas(i.codigo))) };
}
