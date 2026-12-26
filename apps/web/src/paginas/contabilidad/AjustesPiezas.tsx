import { formatearPesos } from '@erpia/dominio';

/** Monto con signo: los negativos entre paréntesis. */
export const monto = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  return n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n);
};

export const porcentaje = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: 2 })} %`);
export const textoDecimal = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 4, useGrouping: false });
