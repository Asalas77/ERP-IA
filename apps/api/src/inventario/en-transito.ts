import type { Q } from '../comun/db.service';

/**
 * Mercadería en tránsito (hito M2): lo enviado y aún no recibido, por producto y sucursal de destino. No está en `stock`,
 * pero es de la empresa: cuenta en el costo promedio, en la valorización del inventario y en lo que falta comprar. Esta es
 * la única definición; son tablas derivadas para usar en un FROM.
 */
const enTransitoCuando = (condicion: string) =>
  `(SELECT tl.producto_id, t.destino_id, sum(tl.cantidad) AS cantidad
      FROM traslados t JOIN traslado_lineas tl ON tl.tenant_id = t.tenant_id AND tl.traslado_id = t.id
     WHERE ${condicion} GROUP BY tl.producto_id, t.destino_id)`;

/** Lo que va en camino en este momento. */
export const EN_TRANSITO = enTransitoCuando(`t.estado = 'en_transito'`);

/** Lo que iba en camino en un instante anterior; `instante` es una expresión SQL timestamptz (un parámetro, no un dato). */
export const enTransitoAl = (instante: string) =>
  enTransitoCuando(`t.enviado_en < ${instante} AND COALESCE(t.recibido_en, t.anulado_en, 'infinity'::timestamptz) >= ${instante}`);

/** Lo que va en camino de un lote: en qué traslado, hacia dónde y cuánto. */
export async function loteEnTransito(q: Q, loteId: string) {
  const filas = await q<{ id: string; numero: string; destino: string; cantidad: string }>(
    `SELECT t.id, t.numero, d.nombre AS destino, -sum(ml.cantidad) AS cantidad
       FROM movimientos_lote ml JOIN movimientos_stock m ON m.tenant_id = ml.tenant_id AND m.id = ml.movimiento_id
            JOIN traslados t ON t.id = m.origen_id JOIN sucursales d ON d.id = t.destino_id
      WHERE ml.lote_id = $1 AND m.origen_tipo = 'traslado' AND t.estado = 'en_transito' GROUP BY t.id, d.nombre ORDER BY t.numero`,
    [loteId],
  );
  return filas.map((f) => ({ trasladoId: f.id, numero: Number(f.numero), destino: f.destino, cantidad: Number(f.cantidad) }));
}
