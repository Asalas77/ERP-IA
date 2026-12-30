import { ConflictException } from '@nestjs/common';
import type { Q } from '../comun/db.service';

/**
 * Lo que un despacho, un cierre o una anulación le hacen a la preparación abierta de un pedido. Orden de bloqueo en todos
 * los caminos: el pedido, después su preparación y después los productos.
 */

export async function bloquearPreparacion(q: Q, pedidoId: string): Promise<{ id: string; estado: string } | null> {
  const [p] = await q<{ id: string; estado: string }>(
    `SELECT p.id, p.estado FROM preparaciones p
      WHERE p.id = (SELECT preparacion_id FROM preparacion_pedidos WHERE pedido_id = $1 AND activa) FOR NO KEY UPDATE`,
    [pedidoId],
  );
  return p ?? null;
}

/** La guía que salió de la preparación misma: el pedido queda despachado en ella y libre para otra con lo que falte. */
export async function despachadoDesde(q: Q, preparacionId: string, pedidoId: string, despachoId: string): Promise<void> {
  await q(`UPDATE preparacion_pedidos SET despacho_id = $3, error = NULL, activa = false WHERE preparacion_id = $1 AND pedido_id = $2`, [preparacionId, pedidoId, despachoId]);
  await cerrarSiNoQueda(q, preparacionId);
}

/** El pedido avanzó o se cerró por otro lado: su parte se achica a lo que todavía falta entregar, y se avisa. */
export async function ajustarPreparaciones(q: Q, pedidoId: string): Promise<void> {
  const p = await bloquearPreparacion(q, pedidoId);
  if (!p) return;
  const cambiadas = await q(
    `WITH falta AS (
       SELECT l.linea, CASE WHEN pe.estado = 'confirmado' THEN GREATEST(l.cantidad - l.despachada, 0) ELSE 0 END AS n
         FROM pedido_lineas l JOIN pedidos pe ON pe.id = l.pedido_id WHERE l.pedido_id = $2
     )
     UPDATE preparacion_lineas x SET pedido = LEAST(x.pedido, f.n), preparado = CASE WHEN x.preparado IS NULL THEN NULL ELSE LEAST(x.preparado, f.n) END
       FROM falta f WHERE x.preparacion_id = $1 AND x.pedido_id = $2 AND x.pedido_linea = f.linea AND (x.pedido > f.n OR x.preparado > f.n)
     RETURNING x.linea`,
    [p.id, pedidoId],
  );
  if (!cambiadas.length) return;
  const [{ numero }] = await q<{ numero: string }>(`SELECT numero FROM pedidos WHERE id = $1`, [pedidoId]);
  await q(`UPDATE preparaciones SET aviso = left(concat_ws(' ', aviso, $2::text), 500), version = version + 1 WHERE id = $1`, [
    p.id, `El pedido N° ${numero} se despachó o cerró por otro lado: revisa las cantidades.`,
  ]);
  await q(
    `UPDATE preparacion_pedidos SET activa = false WHERE preparacion_id = $1 AND pedido_id = $2
        AND NOT EXISTS (SELECT 1 FROM preparacion_lineas WHERE preparacion_id = $1 AND pedido_id = $2 AND pedido > 0)`,
    [p.id, pedidoId],
  );
  await cerrarSiNoQueda(q, p.id);
}

/** Sin pedidos activos, la preparación terminó: despachada si salió alguna guía, anulada si no. */
export async function cerrarSiNoQueda(q: Q, preparacionId: string): Promise<void> {
  await q(
    `UPDATE preparaciones SET version = version + 1,
            estado = CASE WHEN EXISTS (SELECT 1 FROM preparacion_pedidos WHERE preparacion_id = $1 AND despacho_id IS NOT NULL) THEN 'despachada' ELSE 'anulada' END
      WHERE id = $1 AND estado NOT IN ('despachada', 'anulada') AND NOT EXISTS (SELECT 1 FROM preparacion_pedidos WHERE preparacion_id = $1 AND activa)`,
    [preparacionId],
  );
}

/** Antes de crear la guía de una preparación, con ella bloqueada: sigue lista y el pedido sigue en ella. */
export function exigirLista(p: { id: string; estado: string } | null, preparacionId: string): void {
  if (p?.id !== preparacionId || p.estado !== 'lista') throw new ConflictException('La preparación cambió: ábrela de nuevo');
}
