import type { LineaContrato } from '@erpia/dominio';
import type { Q } from '../comun/db.service';

export interface ContratoVigente extends LineaContrato {
  productoId: string;
}

/** Las líneas de contrato que rigen para un cliente o un proveedor en una fecha y una sucursal. */
export async function lineasVigentes(
  q: Q, a: { tipo: 'venta' | 'compra'; parteId: string; sucursalId: string; fecha: string; productoIds?: string[] },
): Promise<Record<string, LineaContrato>> {
  const filas = await q<Record<string, any>>(
    `SELECT l.id, l.producto_id, c.id AS contrato_id, c.numero, l.precio, c.al_agotar,
            CASE WHEN l.cantidad IS NULL THEN NULL ELSE GREATEST(l.cantidad - l.reservado - l.consumido, 0) END AS disponible
       FROM contrato_lineas l JOIN contratos c ON c.id = l.contrato_id
      WHERE c.estado = 'vigente' AND c.tipo = $1 AND COALESCE(c.cliente_id, c.proveedor_id) = $2 AND $3::date BETWEEN c.desde AND c.hasta
        AND (cardinality(c.sucursal_ids) = 0 OR $4::uuid = ANY(c.sucursal_ids)) AND ($5::uuid[] IS NULL OR l.producto_id = ANY($5::uuid[]))`,
    [a.tipo, a.parteId, a.fecha, a.sucursalId, a.productoIds ?? null],
  );
  return Object.fromEntries(filas.map((f) => [f.producto_id as string, {
    lineaId: f.id as string, contratoId: f.contrato_id as string, numero: Number(f.numero), precio: Number(f.precio),
    disponible: f.disponible === null ? null : Number(f.disponible), alAgotar: f.al_agotar as 'precio_normal' | 'bloquear',
  }]));
}

/** Para mostrar «Contrato N° X» en las líneas de un documento: por id de línea de contrato. */
export async function contratosDeLineas(q: Q, ids: (string | null | undefined)[]): Promise<Map<string, { id: string; numero: number; precio: number }>> {
  const unicos = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!unicos.length) return new Map();
  const filas = await q<{ linea: string; id: string; numero: string; precio: string }>(
    `SELECT l.id AS linea, c.id, c.numero, l.precio FROM contrato_lineas l JOIN contratos c ON c.id = l.contrato_id WHERE l.id = ANY($1::uuid[])`,
    [unicos],
  );
  return new Map(filas.map((f) => [f.linea, { id: f.id, numero: Number(f.numero), precio: Number(f.precio) }]));
}
