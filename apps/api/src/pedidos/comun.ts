import { z } from 'zod';
import { SeriesSchema } from '../stock/series';
import type { Q } from '../comun/db.service';
import { anotarEvento } from '../integracion/anotar';
import { redondear3 } from '../stock/movimientos';

/** Piezas que comparten los pedidos, los despachos y su facturación (hito M3). */

export const Fecha = z.string().refine((f) => {
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f;
}, 'Indica una fecha válida (AAAA-MM-DD)');

export const Cantidad = z.number().min(0.001, 'Debe ser mayor que cero').max(1_000_000).transform(redondear3);

export const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

export const Motivo = z.string().trim().min(3, 'Indica el motivo').max(300);

/** Lo que se pide de cada línea de un pedido, al despachar o al facturar. */
export const LineasParciales = z
  .array(z.object({
    linea: z.number().int().positive(),
    cantidad: Cantidad,
    /** Los números de serie que se entregan, si el producto los lleva. */
    series: SeriesSchema.default([]),
  }))
  .min(1, 'Indica al menos un producto')
  .max(300)
  .refine((ls) => new Set(ls.map((l) => l.linea)).size === ls.length, 'Hay una línea repetida');

/** Entrega sin todos los números de serie: se anotan después en la venta, y el documento no los lleva. */
export const SeriesDespues = z.boolean().default(false);

/** El SII admite hasta 60 líneas en una factura o en una guía de despacho. */
export const MAX_LINEAS_DTE = 60;

/** Cierra los pedidos confirmados que ya se entregaron y facturaron completos. */
export async function cerrarCompletos(q: Q, pedidoIds: string[]): Promise<void> {
  const cerrados = await q<{ id: string }>(
    `UPDATE pedidos p SET estado = 'cerrado', cerrado_en = now()
      WHERE p.id = ANY($1::uuid[]) AND p.estado = 'confirmado'
        AND NOT EXISTS (SELECT 1 FROM pedido_lineas l WHERE l.pedido_id = p.id AND (l.despachada < l.cantidad OR l.facturada < l.cantidad))
      RETURNING p.id`,
    [pedidoIds],
  );
  for (const p of cerrados) anotarEvento(q, 'pedido.cerrado', p.id);
}

export const numeroONulo = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Documento tributario de una guía o de una factura, para mostrar su folio y abrir su PDF. */
export const aDocumentoBreve = (d: Record<string, any>) =>
  d.documento_id
    ? {
        id: d.documento_id as string, tipoDte: Number(d.tipo_dte), folio: numeroONulo(d.folio), estado: d.documento_estado as string,
        error: (d.ultimo_error ?? null) as string | null,
      }
    : null;
