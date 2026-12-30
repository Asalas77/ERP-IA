import { type Frecuencia, fechaRecurrente } from '@erpia/dominio';
import type { Q } from '../comun/db.service';
import { fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { tasaIva } from '../impuestos/parametros';
import { costosDeCompra } from './costos';

/** Las fechas de una recurrencia desde su próxima hasta `fin`, respetando su término. */
export function fechasPendientes(r: Record<string, any>, fin: string, maximo = 400): { fecha: string; indice: number }[] {
  const salida: { fecha: string; indice: number }[] = [];
  const regla = { frecuencia: r.frecuencia as Frecuencia, cada: Number(r.cada), dia: Number(r.dia), desde: fechaIso(r.desde)! };
  const hasta = fechaIso(r.hasta);
  let quedan = r.veces === null ? maximo : Math.min(maximo, Number(r.veces) - Number(r.generadas));
  for (let indice = Number(r.indice); quedan > 0; indice++, quedan--) {
    const fecha = fechaRecurrente(regla, indice);
    if (fecha > fin || (hasta && fecha > hasta)) break;
    salida.push({ fecha, indice });
  }
  return salida;
}

/** Lo que dejarán las recurrencias automáticas de los próximos días, para el flujo de caja: cobros y pagos estimados. */
export async function estimadasDeRecurrentes(q: Q, fin: string): Promise<{ fecha: string; cobro: number; pago: number }[]> {
  const hoy = hoyEnChile();
  const filas = await q<Record<string, any>>(
    `SELECT r.*, COALESCE(c.dias_credito, 0) AS dias_credito FROM recurrentes r LEFT JOIN clientes c ON c.id = r.cliente_id
      WHERE r.estado = 'activa' AND r.modo = 'automatico' AND r.genera IN ('pedido', 'factura', 'orden_compra') AND r.proxima <= $1`,
    [fin],
  );
  if (!filas.length) return [];
  const iva = await tasaIva(q);
  const salida: { fecha: string; cobro: number; pago: number }[] = [];
  for (const r of filas) {
    const lineas = await q<Record<string, any>>(
      `SELECT l.producto_id, l.cantidad, l.precio, p.precio AS lista, p.exento FROM recurrente_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.recurrente_id = $1`,
      [r.id],
    );
    const compra = r.genera === 'orden_compra';
    const costos = compra ? await costosDeCompra(q, r.proveedor_id, lineas.map((l) => l.producto_id), r.sucursal_id) : null;
    // Venta: el precio ya lleva IVA. Compra: el costo es neto y se paga con IVA.
    const monto = Math.round(
      lineas.reduce((t, l) => t + Number(l.cantidad) * Number(l.precio ?? (costos ? costos.get(l.producto_id) : l.lista)) * (compra && !l.exento ? 1 + iva / 100 : 1), 0),
    );
    for (const { fecha } of fechasPendientes(r, fin)) {
      // Lo atrasado se genera ahora. A crédito se cobra al vencer; una compra, al recibir (sin plazo pactado, 30 días).
      const emision = fecha < hoy ? hoy : fecha;
      const vence = sumarDias(emision, compra ? 30 : r.condicion === 'credito' ? Number(r.dias_credito) : 0);
      if (vence <= fin) salida.push({ fecha: vence, cobro: compra ? 0 : monto, pago: compra ? monto : 0 });
    }
  }
  return salida;
}
