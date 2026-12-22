/**
 * Cálculos puros de las revisiones de activos fijos (hito C9.3; NIC 16 y 36, secciones 17 y 27 de la NIIF para las
 * pymes). Todas las reglas quedan por validar con el contador.
 */
import { prorratear } from '../contabilidad/motor';

export const TIPOS_REVISION = ['deterioro', 'reversion', 'revaluacion', 'vida_util'] as const;
export type TipoRevision = (typeof TIPOS_REVISION)[number];

/** Indicios de deterioro (NIC 36.12; sección 27.9) para la lista de verificación de la prueba. */
export const INDICIOS_DETERIORO = [
  'El valor de mercado del activo bajó más de lo esperado por el paso del tiempo o su uso normal',
  'Cambios adversos en el entorno tecnológico, de mercado, económico o legal en que opera la empresa',
  'Subieron las tasas de interés de mercado y eso afecta la tasa de descuento del valor en uso',
  'El patrimonio contable de la empresa supera su valor de mercado',
  'Hay evidencia de obsolescencia o daño físico del activo',
  'Hay planes de dejar de usar, reestructurar o vender el activo antes de lo previsto',
  'El rendimiento económico del activo es o será peor que lo esperado',
  'El activo está ocioso o se usa bastante menos que antes',
];

/** Valor en uso: Σ flujo / (1 + tasa)^año (tasa en % anual), redondeado a pesos. */
export function valorEnUso(flujos: { anio: number; monto: number }[], tasaPct: number): number {
  const i = tasaPct / 100;
  return Math.round(flujos.reduce((t, f) => t + f.monto / (1 + i) ** f.anio, 0));
}

/** Estado de un componente a la fecha de la revisión. */
export interface ComponenteEnFecha {
  id: string;
  nombre: string;
  libros: number;
  mesesRestantes: number;
  valorResidual: number;
}

export interface ComponenteRevisado {
  id: string;
  nombre: string;
  librosAntes: number;
  valorNuevo: number;
  mesesRestantes: number;
  valorResidual: number;
}

/**
 * Reparte una diferencia (negativa en un deterioro o una disminución) entre los componentes según su valor libros. Los
 * meses restantes no cambian; el residual nunca supera el valor nuevo.
 */
export function repartir(componentes: ComponenteEnFecha[], diferencia: number): ComponenteRevisado[] {
  const partes = prorratear(diferencia, componentes.map((c) => Math.max(0, c.libros)));
  return componentes.map((c, i) => {
    const valorNuevo = Math.max(0, c.libros + partes[i]);
    return { id: c.id, nombre: c.nombre, librosAntes: c.libros, valorNuevo, mesesRestantes: c.mesesRestantes, valorResidual: Math.min(c.valorResidual, valorNuevo) };
  });
}

/** Saldos del activo por sus revisiones vigentes. */
export interface SaldosRevisiones {
  /** Deterioro acumulado neto de reversiones (positivo). */
  deterioroAcumulado: number;
  /** Superávit de revaluación del activo (positivo). */
  superavit: number;
  /** Pérdidas reconocidas en resultado aún no revertidas (positivo). */
  perdidaEnResultado: number;
}

export function saldosDe(revisiones: { tipo: TipoRevision; diferencia: number; aResultado: number; aSuperavit: number }[]): SaldosRevisiones {
  const deterioro = revisiones.filter((r) => r.tipo === 'deterioro' || r.tipo === 'reversion').reduce((t, r) => t - r.diferencia, 0);
  return {
    deterioroAcumulado: Math.max(0, deterioro),
    superavit: Math.max(0, revisiones.reduce((t, r) => t + r.aSuperavit, 0)),
    perdidaEnResultado: Math.max(0, -revisiones.reduce((t, r) => t + r.aResultado, 0)),
  };
}

/**
 * Reparto de una diferencia entre resultado y superávit (ORI), con signo (+ ganancia o aumento):
 * - disminución (deterioro o revaluación a la baja): primero contra el superávit del activo, el resto a resultado;
 * - aumento (reversión o revaluación al alza): primero revierte las pérdidas reconocidas antes en resultado, el resto
 *   al superávit.
 */
export function repartoResultadoSuperavit(diferencia: number, s: SaldosRevisiones): { aResultado: number; aSuperavit: number } {
  if (diferencia < 0) {
    const contraSuperavit = Math.min(-diferencia, s.superavit);
    return { aResultado: diferencia + contraSuperavit, aSuperavit: -contraSuperavit };
  }
  const aResultado = Math.min(diferencia, s.perdidaEnResultado);
  return { aResultado, aSuperavit: diferencia - aResultado };
}

/**
 * Tope de una reversión: el deterioro acumulado neto de la depreciación que el activo habría tenido sin él. Cada pérdida
 * de un componente se habría depreciado en línea recta en sus meses restantes, así que en el mes `mes` (absoluto) queda
 * pérdida × (1 − meses transcurridos / meses restantes); a eso se restan las reversiones ya hechas.
 */
export function topeReversion(
  deterioros: { mes: number; componentes: { librosAntes: number; valorNuevo: number; mesesRestantes: number }[] }[],
  reversiones: number,
  mes: number,
): number {
  let pendiente = 0;
  for (const d of deterioros) {
    for (const c of d.componentes) {
      const perdida = c.librosAntes - c.valorNuevo;
      if (perdida <= 0) continue;
      const factor = c.mesesRestantes > 0 ? Math.max(0, 1 - (mes - d.mes) / c.mesesRestantes) : 1;
      pendiente += perdida * factor;
    }
  }
  return Math.max(0, Math.round(pendiente) - reversiones);
}
