import type { ImpuestoLinea } from '@erpia/dominio';
import { Q } from '../comun/db.service';

/**
 * Impuesto adicional (ILA) de cada producto al venderle a un cliente que compra para revender; vacío si no revende. Un pack
 * usa el de su producto base. Se cobra solo si el impuesto tiene sus códigos del F29 en Impuestos › Configuración.
 */
export async function impuestosDeVenta(q: Q, clienteId: string | null | undefined, fecha: string, productoIds?: string[]): Promise<Record<string, ImpuestoLinea>> {
  if (!clienteId) return {};
  const [cliente] = await q<{ revende: boolean }>(`SELECT revende FROM clientes WHERE id = $1`, [clienteId]);
  if (!cliente?.revende) return {};
  const filas = await q<{ id: string; codigo: number; tasa: string }>(
    `SELECT p.id, i.codigo, i.tasa
       FROM productos p LEFT JOIN productos b ON b.id = p.pack_de
       JOIN (SELECT codigo, tasa_impuesto(codigo::text, $1::date) AS tasa FROM impuestos_adicionales WHERE tratamiento = 'costo' AND f29_debito IS NOT NULL) i
         ON i.codigo = COALESCE(p.codigo_impuesto_adicional, b.codigo_impuesto_adicional)
      WHERE NOT p.exento AND ($2::uuid[] IS NULL OR p.id = ANY($2::uuid[]))`,
    [fecha, productoIds ?? null],
  );
  return Object.fromEntries(filas.map((f) => [f.id, { codigo: Number(f.codigo), tasa: Number(f.tasa) }]));
}
