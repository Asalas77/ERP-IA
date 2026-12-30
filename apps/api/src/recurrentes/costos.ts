import type { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';
import { lineasVigentes } from '../contratos/vigentes';

/**
 * El costo neto que rige hoy al comprarle a un proveedor: el del contrato de compra vigente para esa sucursal; si no hay,
 * el de la última orden a él y, si tampoco, el costo promedio.
 */
export async function costosDeCompra(q: Q, proveedorId: string | null, productoIds: string[], sucursalId?: string): Promise<Map<string, number>> {
  const filas = await q<{ id: string; costo: string }>(
    `SELECT p.id, COALESCE((SELECT l.costo_unitario FROM orden_compra_lineas l JOIN ordenes_compra o ON o.id = l.orden_compra_id
                             WHERE l.producto_id = p.id AND o.proveedor_id = $1 AND o.estado <> 'anulada' ORDER BY o.creada_en DESC LIMIT 1), p.costo_promedio) AS costo
       FROM productos p WHERE p.id = ANY($2::uuid[])`,
    [proveedorId, productoIds],
  );
  const costos = new Map(filas.map((f) => [f.id, Number(f.costo)]));
  if (proveedorId && sucursalId) {
    const pactados = await lineasVigentes(q, { tipo: 'compra', parteId: proveedorId, sucursalId, fecha: hoyEnChile(), productoIds });
    // Uno agotado ya no rige.
    for (const [productoId, c] of Object.entries(pactados)) if (c.disponible === null || c.disponible > 0) costos.set(productoId, c.precio);
  }
  return costos;
}
