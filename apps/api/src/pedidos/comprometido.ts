import type { Q } from '../comun/db.service';

/**
 * Mercadería comprometida: lo que falta entregar de los pedidos confirmados (hito M3), por producto y sucursal, en la
 * unidad del producto que lleva el stock (un pack compromete su producto base). No bloquea ventas: lo disponible
 * (stock menos comprometido) se muestra para decidir.
 */
export async function comprometidoDe(q: Q, productoIds?: string[]): Promise<{ productoId: string; sucursalId: string; cantidad: number }[]> {
  const filas = await q<{ producto_id: string; sucursal_id: string; cantidad: string }>(
    `SELECT COALESCE(pr.pack_de, pr.id) AS producto_id, p.sucursal_id, sum((l.cantidad - l.despachada) * COALESCE(pr.pack_cantidad, 1)) AS cantidad
       FROM pedido_lineas l JOIN pedidos p ON p.id = l.pedido_id JOIN productos pr ON pr.id = l.producto_id
      WHERE p.estado = 'confirmado' AND l.cantidad > l.despachada AND pr.tipo <> 'servicio'
        AND ($1::uuid[] IS NULL OR COALESCE(pr.pack_de, pr.id) = ANY($1::uuid[]))
      GROUP BY 1, 2`,
    [productoIds ?? null],
  );
  return filas.map((f) => ({ productoId: f.producto_id, sucursalId: f.sucursal_id, cantidad: Number(f.cantidad) }));
}
