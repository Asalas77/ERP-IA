import type { Borrador, Contexto } from '../contabilidad/automaticos';
import { prorratear } from '../contabilidad/motor';
import { fechaIso } from '../comun/fechas';

/**
 * Orden de producción terminada (hito C8.2): Debe inventario (en la categoría del producto terminado) / Haber inventario
 * (en la categoría de cada insumo), por el costo real de la orden. Si las categorías usan la misma cuenta, el asiento
 * igual queda, con las referencias por categoría (como la recepción).
 *
 * Sin variación contable: el terminado entra al inventario a su costo real (NIC 2) y la variación contra el costo
 * estándar es de gestión (se muestra en la orden y en el informe de estándar contra real). Es la decisión para la
 * Pyme: no hay cuentas de variación que cerrar a fin de mes.
 */
export async function deOrdenProduccion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [o] = await ctx.q<{
    numero: string; estado: string; sucursal_id: string; terminada_en: Date | string | null; costo_real: string | null; cantidad_producida: string | null;
    producto: string; unidad: string; categoria_id: string | null;
  }>(
    `SELECT o.numero, o.estado, o.sucursal_id, (o.terminada_en AT TIME ZONE 'America/Santiago')::date::text AS terminada_en, o.costo_real, o.cantidad_producida,
            p.nombre AS producto, p.unidad, p.categoria_id
       FROM ordenes_produccion o JOIN productos p ON p.id = o.producto_id WHERE o.id = $1`,
    [id],
  );
  if (!o || o.estado !== 'terminada' || !Number(o.costo_real)) return null;
  const total = Number(o.costo_real);
  const filas = await ctx.q<{ categoria_id: string | null; costo: string }>(
    `SELECT p.categoria_id, sum(c.cantidad_real * c.costo_unitario) AS costo
       FROM orden_produccion_consumos c JOIN productos p ON p.id = c.producto_id
      WHERE c.orden_id = $1 AND c.cantidad_real > 0
      GROUP BY p.categoria_id ORDER BY p.categoria_id NULLS FIRST`,
    [id],
  );
  const centroCostoId = await ctx.centroDeSucursal(o.sucursal_id);
  const p = ctx.partida();
  await p.debe('inventario', total, { referenciaId: o.categoria_id, centroCostoId });
  // El costo real ya está redondeado al peso: se reparte exacto entre las categorías de los insumos.
  const partes = prorratear(total, filas.map((f) => Number(f.costo)));
  for (const [i, monto] of partes.entries()) await p.haber('inventario', monto, { referenciaId: filas[i].categoria_id, centroCostoId });
  const cantidad = Number(o.cantidad_producida).toLocaleString('es-CL');
  return { fecha: fechaIso(o.terminada_en)!, glosa: `Orden de producción N° ${o.numero}: ${cantidad} ${o.unidad} de ${o.producto}`.slice(0, 300), partida: p };
}
