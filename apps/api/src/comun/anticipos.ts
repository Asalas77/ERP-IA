import { z } from 'zod';

/** Lo que comparten el saldo a favor de los clientes (cobranza) y el de la empresa con sus proveedores (compras). */

export const FechaSchema = z.string().refine((f) => {
  const d = new Date(`${f}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(f);
}, 'Indica una fecha válida (AAAA-MM-DD)');
export const MontoSchema = z.number().int().positive().max(1e13);

/** Cómo se devuelve el dinero de un anticipo. */
export const DevolucionDinero = {
  fecha: FechaSchema,
  monto: MontoSchema,
  medio: z.enum(['transferencia', 'efectivo']),
  /** Solo por transferencia; sin ella, el banco por defecto. */
  cuentaTesoreriaId: z.string().uuid().optional(),
  nota: z.string().trim().max(300).optional(),
};
export const AnularUsoSchema = z.object({ motivo: z.string().trim().min(3, 'Indica el motivo').max(200) });

export interface ParteAnticipo {
  /** El cobro o el pago de donde sale. */
  de: string;
  /** La venta o la compra a la que va; nulo si se devuelve el dinero. */
  a: string | null;
  monto: number;
}

/**
 * Reparte lo que se pide entre los anticipos, en el orden en que vienen (del más antiguo al más nuevo). Quien llama ya
 * revisó que alcancen.
 */
export function repartirAnticipos(anticipos: { id: string; disponible: number }[], pedidos: { a: string | null; monto: number }[]): ParteAnticipo[] {
  const partes: ParteAnticipo[] = [];
  const quedan = anticipos.map((x) => ({ ...x }));
  let i = 0;
  for (const p of pedidos) {
    let resto = p.monto;
    while (resto > 0) {
      const x = quedan[i];
      if (!x) throw new Error('Los anticipos no alcanzan para lo pedido');
      const monto = Math.min(resto, x.disponible);
      if (monto > 0) partes.push({ de: x.id, a: p.a, monto });
      resto -= monto;
      x.disponible -= monto;
      if (x.disponible <= 0) i++;
    }
  }
  return partes;
}

/** La nota de un uso con el motivo de su anulación, si la hay. */
export const notaDeUso = (u: { nota: string | null; motivo_anulacion: string | null }): string | null =>
  [u.nota, u.motivo_anulacion && `Anulado: ${u.motivo_anulacion}`].filter(Boolean).join(' · ') || null;
