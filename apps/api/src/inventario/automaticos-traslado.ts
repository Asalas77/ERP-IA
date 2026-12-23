import type { Borrador, Contexto } from '../contabilidad/automaticos';

/**
 * Traslado recibido (hito M2): el inventario pasa del centro de costo de la sucursal de origen al de la de destino, al
 * costo con que salió. Mientras viaja sigue en el centro de origen. Entra todo lo enviado; lo que faltó sale después
 * como una merma del destino, con su propio asiento.
 */
export async function deTraslado(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [t] = await ctx.q<{ numero: string; estado: string; origen_id: string; destino_id: string; origen: string; destino: string; fecha: string }>(
    `SELECT t.numero, t.estado, t.origen_id, t.destino_id, o.nombre AS origen, d.nombre AS destino, (t.recibido_en AT TIME ZONE 'America/Santiago')::date::text AS fecha
       FROM traslados t JOIN sucursales o ON o.id = t.origen_id JOIN sucursales d ON d.id = t.destino_id WHERE t.id = $1`,
    [id],
  );
  if (t?.estado !== 'recibido') return null;
  const de = await ctx.centroDeSucursal(t.origen_id);
  const a = await ctx.centroDeSucursal(t.destino_id);
  if (de === a) return null;
  const filas = await ctx.q<{ categoria_id: string | null; valor: string }>(
    `SELECT pr.categoria_id, round(sum(l.cantidad * l.costo_unitario)) AS valor FROM traslado_lineas l JOIN productos pr ON pr.id = l.producto_id
      WHERE l.traslado_id = $1 GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [id],
  );
  const p = ctx.partida();
  for (const f of filas) {
    await p.debe('inventario', Number(f.valor), { referenciaId: f.categoria_id, centroCostoId: a });
    await p.haber('inventario', Number(f.valor), { referenciaId: f.categoria_id, centroCostoId: de });
  }
  return { fecha: t.fecha, glosa: `Traslado N° ${t.numero} de ${t.origen} a ${t.destino}`.slice(0, 300), partida: p };
}
