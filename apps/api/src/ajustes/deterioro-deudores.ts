/**
 * Deterioro de deudores por pérdida esperada (NIIF para las pymes, sección 11; NIIF 9 en las completas), con una matriz
 * de tasas por tramo de antigüedad. Es puro: recibe los saldos y la historia ya leídos de la base.
 *
 * - Tramos: los de la cobranza más «más de 180 días», que solo se separa para este cálculo.
 * - Tasa histórica de un tramo: lo castigado en los últimos 24 meses sobre el saldo promedio mensual del tramo en el
 *   mismo plazo. Una deuda castigada pasó por todos los tramos anteriores al del castigo, así que su monto cuenta en
 *   cada uno de ellos (tasa de pérdida por tramo). Debe validarla un contador.
 * - Con menos de 6 meses de historia rigen las tasas por defecto, con una advertencia.
 * - Una tasa manual del contador manda sobre la histórica y la por defecto.
 * - Objetivo: la suma de saldo × tasa de cada tramo.
 */

export const TRAMOS_DETERIORO = ['al_dia', '1_30', '31_60', '61_90', 'mas_90', 'mas_180'] as const;
export type TramoDeterioro = (typeof TRAMOS_DETERIORO)[number];

export const NOMBRE_TRAMO: Record<TramoDeterioro, string> = {
  al_dia: 'Al día',
  '1_30': '1 a 30 días',
  '31_60': '31 a 60 días',
  '61_90': '61 a 90 días',
  mas_90: '91 a 180 días',
  mas_180: 'Más de 180 días',
};

/** Tasas por defecto (%), sin historia suficiente. Valores de partida: deben validarse con el contador. */
export const TASAS_POR_DEFECTO: Record<TramoDeterioro, number> = { al_dia: 0.5, '1_30': 2, '31_60': 5, '61_90': 15, mas_90: 40, mas_180: 100 };

export const MESES_HISTORIA_MINIMA = 6;
export const MESES_HISTORIA = 24;
export const AVISO_TASAS_POR_DEFECTO = 'Tasas por defecto: valídalas con tu contador';

/** Tramo de una partida según los días de atraso. */
export function tramoDeterioro(dias: number): TramoDeterioro {
  if (dias <= 0) return 'al_dia';
  if (dias <= 30) return '1_30';
  if (dias <= 60) return '31_60';
  if (dias <= 90) return '61_90';
  if (dias <= 180) return 'mas_90';
  return 'mas_180';
}

export type SaldosPorTramo = Record<TramoDeterioro, number>;
export const tramosEnCero = (): SaldosPorTramo => Object.fromEntries(TRAMOS_DETERIORO.map((t) => [t, 0])) as SaldosPorTramo;

/** Suma los saldos de las partidas en sus tramos (días de atraso de cada una a la fecha). */
export function saldosPorTramo(partidas: { saldo: number; diasAtraso: number }[]): SaldosPorTramo {
  const s = tramosEnCero();
  for (const p of partidas) if (p.saldo > 0) s[tramoDeterioro(p.diasAtraso)] += p.saldo;
  return s;
}

export interface HistoriaDeterioro {
  /** Saldos por tramo a fin de cada mes del plazo (hasta 24 meses). */
  saldosMensuales: SaldosPorTramo[];
  /** Castigos del plazo, con los días de atraso al castigarse. */
  castigos: { monto: number; diasAtraso: number }[];
}

/**
 * Tasa histórica de cada tramo (%), o null si el tramo no tuvo saldo en el plazo. Redondeada a 3 decimales y con tope
 * de 100 %.
 */
export function tasasHistoricas(h: HistoriaDeterioro): Record<TramoDeterioro, number | null> {
  const n = h.saldosMensuales.length;
  const resultado = {} as Record<TramoDeterioro, number | null>;
  TRAMOS_DETERIORO.forEach((tramo, i) => {
    const promedio = n ? h.saldosMensuales.reduce((t, m) => t + m[tramo], 0) / n : 0;
    // Lo castigado desde este tramo o desde uno posterior: la deuda pasó por este tramo antes de castigarse.
    const castigado = h.castigos.filter((c) => TRAMOS_DETERIORO.indexOf(tramoDeterioro(c.diasAtraso)) >= i).reduce((t, c) => t + c.monto, 0);
    resultado[tramo] = promedio > 0 ? Math.min(100, Math.round((castigado / promedio) * 100 * 1000) / 1000) : null;
  });
  return resultado;
}

export type OrigenTasa = 'historica' | 'defecto' | 'manual';

export interface TasaTramo {
  tramo: TramoDeterioro;
  tasaPct: number;
  origen: OrigenTasa;
  tasaHistoricaPct: number | null;
  tasaDefectoPct: number;
}

/**
 * Tasas que se usan: la manual si la hay; si no, la histórica cuando hay al menos 6 meses de historia y el tramo tuvo
 * saldo; si no, la por defecto.
 */
export function tasasAUsar(o: { historiaMeses: number; historicas: Record<TramoDeterioro, number | null>; manuales: Partial<Record<TramoDeterioro, number>> }): {
  tasas: TasaTramo[];
  advertencias: string[];
} {
  const conHistoria = o.historiaMeses >= MESES_HISTORIA_MINIMA;
  const tasas = TRAMOS_DETERIORO.map((tramo): TasaTramo => {
    const historica = conHistoria ? o.historicas[tramo] : null;
    const manual = o.manuales[tramo];
    const base = { tramo, tasaHistoricaPct: historica, tasaDefectoPct: TASAS_POR_DEFECTO[tramo] };
    if (manual !== undefined) return { ...base, tasaPct: manual, origen: 'manual' };
    if (historica !== null) return { ...base, tasaPct: historica, origen: 'historica' };
    return { ...base, tasaPct: TASAS_POR_DEFECTO[tramo], origen: 'defecto' };
  });
  return { tasas, advertencias: tasas.some((t) => t.origen === 'defecto') ? [AVISO_TASAS_POR_DEFECTO] : [] };
}

export interface TramoCalculado extends TasaTramo {
  nombre: string;
  saldo: number;
  estimacion: number;
}

/** Objetivo de la estimación: la suma de saldo × tasa (redondeado a pesos) de cada tramo. */
export function calcularDeterioro(saldos: SaldosPorTramo, tasas: TasaTramo[]): { tramos: TramoCalculado[]; objetivo: number; totalSaldo: number } {
  const tramos = tasas.map((t) => ({ ...t, nombre: NOMBRE_TRAMO[t.tramo], saldo: saldos[t.tramo], estimacion: Math.round((saldos[t.tramo] * t.tasaPct) / 100) }));
  return { tramos, objetivo: tramos.reduce((s, t) => s + t.estimacion, 0), totalSaldo: tramos.reduce((s, t) => s + t.saldo, 0) };
}
