import { ParametrosTributarios, tasaAdicional } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { fechaIso } from '../comun/fechas';
import { prorratear } from '../contabilidad/motor';
import { parametrosTributarios } from '../impuestos/parametros';

/**
 * Impuestos adicionales de las compras. La empresa decide el tratamiento de cada código en Impuestos › Configuración:
 * - costo: quien vende solo a consumidores finales no recupera el impuesto a las bebidas (ILA), así que es costo de la
 *   mercadería (SII, preguntas frecuentes 001.130.1899). Quien también les vende a otros comerciantes recupera una
 *   parte en el F29, y al presentarlo rebaja el costo de ventas (contabilidad/automaticos-impuestos.ts).
 * - anticipo: el IVA anticipado de harina, carne y faenamiento se descuenta del IVA a pagar en el F29.
 */

export interface LineaConImpuesto {
  total: number;
  exento: boolean;
  esProducto: boolean;
  /** Tasa (%) del impuesto al costo de la línea: del código que informó el proveedor o, si no, del producto. */
  tasa: number;
}

/** Reparte el impuesto al costo del documento entre sus líneas: por la tasa de cada una o, si no se conoce, por su monto. */
export function repartirImpuesto(impuesto: number, lineas: LineaConImpuesto[]): number[] {
  if (!impuesto || !lineas.length) return lineas.map(() => 0);
  const criterios: ((l: LineaConImpuesto) => number)[] = [
    (l) => l.total * l.tasa,
    (l) => (l.esProducto && !l.exento ? l.total : 0),
    (l) => l.total,
  ];
  for (const peso of criterios) {
    const pesos = lineas.map(peso);
    if (pesos.some((p) => p > 0)) return prorratear(impuesto, pesos);
  }
  return prorratear(impuesto, lineas.map(() => 0));
}

/** Guarda en cada línea de un documento la parte que le toca de su impuesto al costo. */
export async function repartirImpuestoDeCompra(q: Q, compraId: string) {
  const [c] = await q<{ impuesto_costo: string; fecha_emision: Date | string }>(`SELECT impuesto_costo, fecha_emision FROM compras WHERE id = $1`, [compraId]);
  const impuesto = Number(c.impuesto_costo);
  if (!impuesto) return;
  const parametros = await parametrosTributarios(q);
  const fecha = fechaIso(c.fecha_emision)!;
  const lineas = await q<{ linea: number; total: string; exento: boolean; producto_id: string | null; codigo: number | null }>(
    `SELECT l.linea, l.total, l.exento, l.producto_id, COALESCE(l.codigo_impuesto, p.codigo_impuesto_adicional, b.codigo_impuesto_adicional) AS codigo
       FROM compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de
      WHERE l.compra_id = $1 ORDER BY l.linea`,
    [compraId],
  );
  const partes = repartirImpuesto(
    impuesto,
    lineas.map((l) => ({ total: Number(l.total), exento: l.exento, esProducto: !!l.producto_id, tasa: tasaAdicional(parametros, l.codigo, 'costo', fecha) })),
  );
  await q(
    `UPDATE compra_lineas l SET impuesto = x.impuesto FROM jsonb_to_recordset($2::jsonb) AS x(linea int, impuesto bigint)
      WHERE l.compra_id = $1 AND l.linea = x.linea`,
    [compraId, JSON.stringify(lineas.map((l, i) => ({ linea: l.linea, impuesto: partes[i] })))],
  );
}

/** Impuestos de un DTE recibido, como los entrega API_SII. */
export type ImpuestosDte = { codigo: number; tasa: number; monto: number }[] | null | undefined;

/**
 * Lo que se suma al total además del IVA, y cuánto de eso va al costo o es anticipo de IVA según la configuración. Un
 * código que la empresa no tiene se suma al total sin tratamiento (el asiento lo carga a la primera línea).
 */
export function otrosImpuestosDe(impuestos: ImpuestosDte, parametros: ParametrosTributarios): { total: number; costo: number; anticipo: number } {
  const tratamiento = (codigo: number) => parametros.adicionales.find((a) => a.codigo === Number(codigo))?.tratamiento;
  const suma = (cuales: (t: string | undefined) => boolean) => (impuestos ?? []).filter((i) => cuales(tratamiento(i.codigo))).reduce((a, i) => a + Math.round(Number(i.monto)), 0);
  return { total: suma((t) => t !== 'no_suma'), costo: suma((t) => t === 'costo'), anticipo: suma((t) => t === 'anticipo') };
}
