import { fechasRecurrentes, type Frecuencia, indiceDesde, type Recurrencia } from '@erpia/dominio';

export const TEXTOS_FRECUENCIA: Record<Frecuencia, { texto: string; unidad: string }> = {
  semanal: { texto: 'Semanal', unidad: 'semanas' },
  mensual: { texto: 'Mensual', unidad: 'meses' },
  trimestral: { texto: 'Trimestral', unidad: 'trimestres' },
  semestral: { texto: 'Semestral', unidad: 'semestres' },
  anual: { texto: 'Anual', unidad: 'años' },
};
export const DIAS_SEMANA = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

/** Las próximas 6 fechas desde `aPartirDe`, sin pasarse del final. La regla de las fechas es la del dominio. */
export function proximasFechas(c: Recurrencia & { hasta?: string | null; veces?: number | null }, aPartirDe: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.desde) || !/^\d{4}-\d{2}-\d{2}$/.test(aPartirDe) || !(c.cada >= 1) || !(c.dia >= 1)) return [];
  const primera = indiceDesde(c, aPartirDe);
  return fechasRecurrentes(c, 6, primera).filter((f, i) => (!c.hasta || f <= c.hasta) && (!c.veces || primera + i < c.veces));
}
