/**
 * Provisión de vacaciones (NIIF para las pymes, sección 28: beneficios a corto plazo por ausencias remuneradas
 * acumulativas). Es puro. Hasta la integración con RRHH (C6) la base se ingresa a mano: por trabajador (días pendientes ×
 * remuneración diaria) o un monto total.
 */

export interface TrabajadorVacaciones {
  nombre: string;
  diasPendientes: number;
  remuneracionDiaria: number;
}

export interface BaseVacaciones {
  periodo: string;
  trabajadores: TrabajadorVacaciones[] | null;
  montoTotal: number | null;
  nota: string | null;
}

export function calcularVacaciones(base: BaseVacaciones | null): { objetivo: number; trabajadores: (TrabajadorVacaciones & { monto: number })[] | null } {
  if (!base) return { objetivo: 0, trabajadores: null };
  if (base.trabajadores) {
    const trabajadores = base.trabajadores.map((t) => ({ ...t, monto: Math.round(t.diasPendientes * t.remuneracionDiaria) }));
    return { objetivo: trabajadores.reduce((s, t) => s + t.monto, 0), trabajadores };
  }
  return { objetivo: Math.round(base.montoTotal ?? 0), trabajadores: null };
}

/** Texto de la advertencia cuando se usa la base de un mes anterior. */
export const avisoBaseAnterior = (periodo: string) => `Base de vacaciones de ${periodo}: actualízala o espera la integración con RRHH (C6)`;

/**
 * Base que usa un período: la suya, o la del último período anterior que tenga una (con advertencia). En la transición
 * (`masCercana`), si no hay una anterior, sirve una posterior de hasta 12 meses, también con advertencia: una base muy
 * posterior no describe la empresa a la fecha de transición.
 */
export function elegirBase(bases: BaseVacaciones[], periodo: string, masCercana = false): { base: BaseVacaciones | null; advertencias: string[] } {
  const propia = bases.find((b) => b.periodo === periodo);
  if (propia) return { base: propia, advertencias: [] };
  const meses = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7));
  const base = bases.filter((b) => b.periodo < periodo).sort((a, b) => b.periodo.localeCompare(a.periodo))[0] ?? null;
  if (!base && masCercana) {
    const posterior = bases.filter((b) => b.periodo > periodo && meses(b.periodo) - meses(periodo) <= 12).sort((a, b) => a.periodo.localeCompare(b.periodo))[0];
    if (posterior) {
      return { base: posterior, advertencias: [`Se usa la base de vacaciones de ${posterior.periodo}, posterior a la transición: revísala con tu contador`] };
    }
  }
  if (base) return { base, advertencias: [avisoBaseAnterior(base.periodo)] };
  return { base: null, advertencias: ['No hay base de vacaciones: cárgala para calcular la provisión, o espera la integración con RRHH (C6)'] };
}
