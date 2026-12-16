import type { Borrador, Contexto } from '../contabilidad/automaticos';
import { prorratear } from '../contabilidad/motor';
import { fechaIso } from '../comun/fechas';

/**
 * Pago de la DIN (hito C7.2): Debe mercaderías en tránsito por los derechos y otros impuestos (son costo de la
 * mercadería) e IVA crédito de importación por el IVA de la DIN; Haber la cuenta de tesorería desde donde se pagó.
 */
export async function dePagoDin(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [im] = await ctx.q<{ numero: string; estado: string; pago_fecha: string | null; derechos: string; iva: string; otros_impuestos: string; cuenta_id: string | null; din_numero: string | null; sucursal_id: string }>(
    `SELECT im.numero, im.estado, im.pago_fecha::text AS pago_fecha, im.derechos, im.iva, im.otros_impuestos, ct.cuenta_id, im.din_numero, im.sucursal_id
       FROM importaciones im LEFT JOIN cuentas_tesoreria ct ON ct.id = im.pago_cuenta_tesoreria_id WHERE im.id = $1`,
    [id],
  );
  if (!im || !im.pago_fecha || im.estado === 'anulada') return null;
  const p = ctx.partida();
  const costo = Number(im.derechos) + Number(im.otros_impuestos);
  await p.debe('mercaderias_transito', costo, { centroCostoId: await ctx.centroDeSucursal(im.sucursal_id) });
  await p.debe('iva.credito_importacion', Number(im.iva));
  await p.haber(im.cuenta_id ? { cuentaId: im.cuenta_id } : 'banco', costo + Number(im.iva));
  const din = im.din_numero ? ` (DIN ${im.din_numero})` : '';
  return { fecha: im.pago_fecha, glosa: `Pago de la DIN de la importación N° ${im.numero}${din}`, partida: p };
}

/**
 * Costeo de una importación: Debe inventario (por la categoría de cada producto, en proporción al costo con que entró
 * al kardex) / Haber mercaderías en tránsito, por el costo total exacto de la importación.
 */
export async function deCosteoImportacion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [im] = await ctx.q<{ numero: string; referencia: string; estado: string; costeada_en: Date | string | null; costo_total: string | null; sucursal_id: string }>(
    `SELECT numero, referencia, estado, costeada_en, costo_total, sucursal_id FROM importaciones WHERE id = $1`,
    [id],
  );
  if (!im || im.estado !== 'costeada' || !im.costo_total) return null;
  const total = Number(im.costo_total);
  const filas = await ctx.q<{ categoria_id: string | null; costo: string }>(
    `SELECT pr.categoria_id, sum(m.cantidad * m.costo_unitario) AS costo
       FROM movimientos_stock m JOIN productos pr ON pr.id = m.producto_id
      WHERE m.origen_tipo = 'importacion' AND m.origen_id = $1 AND m.tipo = 'ingreso'
      GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [id],
  );
  const p = ctx.partida();
  const centroCostoId = await ctx.centroDeSucursal(im.sucursal_id);
  const partes = filas.length ? prorratear(total, filas.map((f) => Number(f.costo))) : [total];
  for (const [i, monto] of partes.entries()) await p.debe('inventario', monto, { referenciaId: filas[i]?.categoria_id ?? null, centroCostoId });
  await p.haber('mercaderias_transito', total, { centroCostoId });
  return { fecha: fechaIso(im.costeada_en)!, glosa: `Costeo de la importación N° ${im.numero}: ${im.referencia}`.slice(0, 300), partida: p };
}
