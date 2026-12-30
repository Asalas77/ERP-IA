/**
 * Fechas de una recurrencia (AAAA-MM-DD, sin zona horaria). Cada fecha se calcula desde el inicio y el día elegido, no desde la
 * anterior: así el 31 de enero pasa por el 28 de febrero y vuelve al 31 de marzo.
 */
export const FRECUENCIAS = ['semanal', 'mensual', 'trimestral', 'semestral', 'anual'] as const;
export type Frecuencia = (typeof FRECUENCIAS)[number];

export interface Recurrencia {
  frecuencia: Frecuencia;
  /** Cada cuántas semanas, meses, etc. */
  cada: number;
  /** Semanal: 1 (lunes) a 7 (domingo). Las demás: día del mes, 1 a 31; en meses cortos, el último. */
  dia: number;
  desde: string;
}

const MESES: Record<Exclude<Frecuencia, 'semanal'>, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };
const aTexto = (d: Date) => d.toISOString().slice(0, 10);

/** La fecha número `n` (desde 0). */
export function fechaRecurrente(r: Recurrencia, n: number): string {
  const inicio = new Date(`${r.desde}T00:00:00Z`);
  if (r.frecuencia === 'semanal') {
    const hasta = (r.dia - (inicio.getUTCDay() || 7) + 7) % 7;
    inicio.setUTCDate(inicio.getUTCDate() + hasta + 7 * r.cada * n);
    return aTexto(inicio);
  }
  const paso = MESES[r.frecuencia] * r.cada;
  const enMes = (k: number) => {
    const [a, m] = [inicio.getUTCFullYear(), inicio.getUTCMonth() + k * paso];
    const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
    return aTexto(new Date(Date.UTC(a, m, Math.min(r.dia, ultimo))));
  };
  // Si en el mes del inicio el día ya pasó, la serie parte en el período siguiente.
  return enMes(n + (enMes(0) < r.desde ? 1 : 0));
}

/** El índice de la primera fecha que no es anterior a `desde`. */
export function indiceDesde(r: Recurrencia, desde: string): number {
  let n = 0;
  while (fechaRecurrente(r, n) < desde) n++;
  return n;
}

/** Las próximas `cuantas` fechas desde el índice dado, para la vista previa. */
export function fechasRecurrentes(r: Recurrencia, cuantas: number, desdeIndice = 0): string[] {
  return Array.from({ length: cuantas }, (_, i) => fechaRecurrente(r, desdeIndice + i));
}
