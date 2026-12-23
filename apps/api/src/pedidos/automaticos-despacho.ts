import type { Q } from '../comun/db.service';
import type { Borrador, Contexto } from '../contabilidad/automaticos';
import { Partida, prorratear } from '../contabilidad/motor';

/**
 * Costo de cada guía según el kardex, con la misma agrupación y redondeo que el costo de una venta (`agregarCosto`): por
 * categoría del producto vendido (costo de ventas) y del que movió el stock (inventario).
 */
async function costoDeGuias(q: Q, despachoIds: string[]): Promise<{ despachoId: string; categoriaCosto: string | null; categoriaInventario: string | null; costo: number }[]> {
  const filas = await q<{ despacho_id: string; categoria_costo: string | null; categoria_inventario: string | null; costo: string }>(
    `SELECT m.origen_id AS despacho_id, CASE WHEN m.producto_venta_id IS NULL THEN pr.categoria_id ELSE pv.categoria_id END AS categoria_costo,
            pr.categoria_id AS categoria_inventario, sum(-m.cantidad * m.costo_unitario) AS costo
       FROM movimientos_stock m JOIN productos pr ON pr.id = m.producto_id LEFT JOIN productos pv ON pv.id = m.producto_venta_id
      WHERE m.origen_tipo = 'despacho' AND m.origen_id = ANY($1::uuid[]) AND m.tipo = 'venta'
      GROUP BY 1, 2, 3 ORDER BY 1, 2 NULLS FIRST, 3 NULLS FIRST`,
    [despachoIds],
  );
  return filas
    .map((f) => ({ despachoId: f.despacho_id, categoriaCosto: f.categoria_costo, categoriaInventario: f.categoria_inventario, costo: Math.round(Number(f.costo)) }))
    .filter((f) => f.costo > 0);
}

/** Guía de despacho de venta (hito M3): la mercadería sale del inventario y queda por facturar, al costo del kardex. */
export async function deDespacho(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [d] = await ctx.q<{ numero: string; tipo: string; estado: string; sucursal_id: string; fecha: string; razon_social: string | null }>(
    `SELECT d.numero, d.tipo, d.estado, d.sucursal_id, d.fecha::text AS fecha, c.razon_social
       FROM despachos d LEFT JOIN clientes c ON c.id = d.cliente_id WHERE d.id = $1`,
    [id],
  );
  if (d?.tipo !== 'venta' || d.estado === 'anulado') return null;
  const centroCostoId = await ctx.centroDeSucursal(d.sucursal_id);
  const p = ctx.partida();
  for (const c of await costoDeGuias(ctx.q, [id])) {
    await p.debe('despachos_por_facturar', c.costo, { centroCostoId });
    await p.haber('inventario', c.costo, { referenciaId: c.categoriaInventario, centroCostoId });
  }
  return { fecha: d.fecha, glosa: `Guía de despacho N° ${d.numero} a ${d.razon_social}`, partida: p };
}

/**
 * Costo de las guías que cobra una factura: Debe costo de ventas / Haber despachos por facturar. Se abona lo mismo que
 * cargó el asiento de cada guía (cuenta, centro y monto), así la cuenta queda en cero aunque entretanto hayan cambiado
 * las categorías de los productos o la determinación de cuentas.
 */
export async function agregarCostoGuias(ctx: Contexto, p: Partida, ventaId: string, centroCostoId: string | null): Promise<void> {
  const ids = (await ctx.q<{ id: string }>(`SELECT id FROM despachos WHERE venta_id = $1 ORDER BY numero`, [ventaId])).map((d) => d.id);
  if (!ids.length) return;
  const costos = await costoDeGuias(ctx.q, ids);
  const cargados = await ctx.q<{ despacho_id: string; cuenta_id: string; centro_costo_id: string | null; monto: string }>(
    `SELECT a.origen_id AS despacho_id, l.cuenta_id, l.centro_costo_id, l.debe AS monto FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id
      WHERE a.origen = 'despacho' AND a.origen_id = ANY($1::text[]) AND a.vigente AND a.tipo <> 'reversa' AND l.debe > 0 ORDER BY a.numero, l.linea`,
    [ids],
  );
  for (const id of ids) {
    const grupos = costos.filter((c) => c.despachoId === id);
    if (!grupos.length) continue;
    const cargos = cargados.filter((c) => c.despacho_id === id);
    const total = (cargos.length ? cargos.map((c) => Number(c.monto)) : grupos.map((g) => g.costo)).reduce((t, m) => t + m, 0);
    const montos = prorratear(total, grupos.map((g) => g.costo));
    for (const [i, g] of grupos.entries()) await p.debe('costo_ventas', montos[i], { referenciaId: g.categoriaCosto, centroCostoId });
    for (const c of cargos) await p.haber({ cuentaId: c.cuenta_id }, Number(c.monto), { centroCostoId: c.centro_costo_id });
    // La guía aún no se contabiliza (recontabilización de un rango): cargará esto mismo.
    if (!cargos.length) await p.haber('despachos_por_facturar', total, { centroCostoId });
  }
}
