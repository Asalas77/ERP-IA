import type { Borrador, Contexto } from '../contabilidad/automaticos';

/** Costo de una devolución ya cubierto por notas de crédito aceptadas. */
export const ACREDITADO_SQL = (devolucion: string) => `
  COALESCE((SELECT sum(cr.costo) FROM devolucion_proveedor_creditos cr JOIN compras nc ON nc.id = cr.compra_id
             WHERE cr.devolucion_id = ${devolucion} AND nc.estado = 'aceptada'), 0)`;

/** Mercadería devuelta a un proveedor: Debe mercadería devuelta por acreditar / Haber inventario por categoría, al costo. */
export async function deDevolucionProveedor(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [d] = await ctx.q<{ numero: string; fecha: string; sucursal_id: string; razon_social: string }>(
    `SELECT d.numero, d.fecha::text AS fecha, d.sucursal_id, p.razon_social FROM devoluciones_proveedor d JOIN proveedores p ON p.id = d.proveedor_id
      WHERE d.id = $1 AND d.estado <> 'anulada'`,
    [id],
  );
  if (!d) return null;
  const centroCostoId = await ctx.centroDeSucursal(d.sucursal_id);
  const filas = await ctx.q<{ categoria_id: string | null; costo: string }>(
    `SELECT pr.categoria_id, sum(l.costo) AS costo FROM devolucion_proveedor_lineas l JOIN productos pr ON pr.id = l.producto_id
      WHERE l.devolucion_id = $1 GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [id],
  );
  const p = ctx.partida();
  for (const f of filas) {
    await p.debe('devoluciones_proveedor', Number(f.costo), { centroCostoId });
    await p.haber('inventario', Number(f.costo), { referenciaId: f.categoria_id, centroCostoId });
  }
  return { fecha: d.fecha, glosa: `Devolución N° ${d.numero} a ${d.razon_social}`, partida: p };
}

/** El proveedor no emitirá la nota de crédito: lo que quedó pendiente se pierde. Debe mermas / Haber mercadería devuelta. */
export async function deCierreDevolucionProveedor(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [d] = await ctx.q<{ numero: string; fecha: string; sucursal_id: string; razon_social: string; pendiente: string }>(
    `SELECT d.numero, (d.cerrada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, d.sucursal_id, p.razon_social, d.costo - ${ACREDITADO_SQL('d.id')} AS pendiente
       FROM devoluciones_proveedor d JOIN proveedores p ON p.id = d.proveedor_id WHERE d.id = $1 AND d.estado = 'cerrada'`,
    [id],
  );
  if (!d) return null;
  const centroCostoId = await ctx.centroDeSucursal(d.sucursal_id);
  const p = ctx.partida();
  await p.debe('merma', Number(d.pendiente), { centroCostoId });
  await p.haber('devoluciones_proveedor', Number(d.pendiente), { centroCostoId });
  return { fecha: d.fecha, glosa: `Devolución N° ${d.numero} a ${d.razon_social} cerrada sin nota de crédito`, partida: p };
}
