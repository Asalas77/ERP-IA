/**
 * Arrendamientos con derecho de uso (NIIF 16; NIIF para las pymes sección 20). Es puro: la tabla de amortización del
 * pasivo y lo acumulado de un contrato hasta un mes, que el ajuste mensual compara con lo ya registrado. Por validar
 * con el contador.
 *
 * - Tasa mensual i = (1 + tasa anual)^(1/12) − 1; pasivo inicial = valor presente de las cuotas que quedan desde el mes
 *   de reconocimiento (anualidad anticipada o vencida), en la moneda del contrato.
 * - Por mes: interés = saldo × i (sobre el saldo tras el pago si es anticipado); saldo final = saldo + interés − cuota.
 *   El último mes cierra el saldo en 0 (el redondeo va al interés).
 * - Derecho de uso = pasivo inicial en pesos (valor de la moneda en la fecha de reconocimiento) + costos directos; se
 *   deprecia lineal en los meses que quedan.
 * - En UF o USD el pasivo se convierte cada mes al valor del último día del mes; la diferencia que no explican el
 *   interés ni la cuota es reajuste (UF) o diferencia de cambio (USD).
 */

export type MonedaArriendo = 'CLP' | 'UF' | 'USD';

export interface ContratoArriendo {
  fechaInicio: string;
  plazoMeses: number;
  moneda: MonedaArriendo;
  cuota: number;
  pagoAlInicio: boolean;
  tasaAnual: number;
  costosDirectos: number;
  fechaReconocimiento: string;
  fechaTermino?: string | null;
}

export interface FilaTablaArriendo {
  mes: number;
  periodo: string;
  saldoInicial: number;
  interes: number;
  cuota: number;
  saldoFinal: number;
  valorMoneda: number | null;
  saldoFinalPesos: number | null;
  depreciacion: number;
}

export interface TablaArrendamiento {
  tasaMensual: number;
  pasivoInicial: number;
  pasivoInicialPesos: number | null;
  derechoUsoInicial: number | null;
  mesesReconocidos: number;
  filas: FilaTablaArriendo[];
  totales: { cuotas: number; intereses: number; depreciacion: number };
  advertencias: string[];
}

/** Decimales de cada moneda: UF con 4, USD con 2, pesos enteros. */
export const DECIMALES_ARRIENDO: Record<MonedaArriendo, number> = { CLP: 0, UF: 4, USD: 2 };

export const redondear = (x: number, decimales: number) => {
  const f = 10 ** decimales;
  return Math.round((x + Number.EPSILON * Math.sign(x)) * f) / f;
};

export const periodoDe = (fecha: string) => fecha.slice(0, 7);
export const mesesEntre = (desde: string, hasta: string) =>
  Number(hasta.slice(0, 4)) * 12 + Number(hasta.slice(5, 7)) - (Number(desde.slice(0, 4)) * 12 + Number(desde.slice(5, 7)));
/** El período `n` meses después (n puede ser negativo). */
export function periodoMas(periodo: string, n: number): string {
  const total = Number(periodo.slice(0, 4)) * 12 + Number(periodo.slice(5, 7)) - 1 + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export const tasaMensual = (tasaAnual: number) => (1 + tasaAnual / 100) ** (1 / 12) - 1;

/** Meses que quedan desde el mes de reconocimiento hasta el fin del plazo (incluido el mes de reconocimiento). */
export const mesesRestantes = (c: Pick<ContratoArriendo, 'fechaInicio' | 'plazoMeses' | 'fechaReconocimiento'>) =>
  c.plazoMeses - mesesEntre(c.fechaInicio, c.fechaReconocimiento);

/** Valor presente de n cuotas mensuales a la tasa i (anticipadas o vencidas). */
export function valorPresente(cuota: number, i: number, n: number, anticipada: boolean): number {
  if (n <= 0) return 0;
  const vencida = i === 0 ? cuota * n : (cuota * (1 - (1 + i) ** -n)) / i;
  return anticipada ? vencida * (1 + i) : vencida;
}

/**
 * Tabla de amortización desde el mes de reconocimiento. `valorInicial`: valor de la moneda en la fecha de
 * reconocimiento (1 en pesos; null si falta). `valorMes(periodo)`: valor al fin de cada mes, o null.
 */
export function tablaArrendamiento(c: ContratoArriendo, valorInicial: number | null, valorMes: (periodo: string) => number | null): TablaArrendamiento {
  const d = DECIMALES_ARRIENDO[c.moneda];
  const i = tasaMensual(c.tasaAnual);
  const n = mesesRestantes(c);
  const advertencias: string[] = [];
  if (n < 1) {
    return {
      tasaMensual: redondear(i, 8), pasivoInicial: 0, pasivoInicialPesos: null, derechoUsoInicial: null, mesesReconocidos: 0, filas: [],
      totales: { cuotas: 0, intereses: 0, depreciacion: 0 }, advertencias: ['El plazo del contrato termina antes de la fecha de reconocimiento'],
    };
  }
  const cuota = redondear(c.cuota, d);
  const pasivoInicial = redondear(valorPresente(cuota, i, n, c.pagoAlInicio), d);
  const pasivoInicialPesos = valorInicial === null ? null : Math.round(pasivoInicial * valorInicial);
  const derechoUso = pasivoInicialPesos === null ? null : pasivoInicialPesos + Math.round(c.costosDirectos);
  if (valorInicial === null) {
    advertencias.push(`Falta el valor ${c.moneda === 'UF' ? 'de la UF' : 'del USD'} al ${fechaTexto(c.fechaReconocimiento)}: el derecho de uso en pesos se calcula cuando lo ingreses en Monedas`);
  }
  const inicio = periodoDe(c.fechaReconocimiento);
  const filas: FilaTablaArriendo[] = [];
  let saldo = pasivoInicial;
  let intereses = 0;
  for (let m = 1; m <= n; m++) {
    const periodo = periodoMas(inicio, m - 1);
    const saldoInicial = saldo;
    let interes: number;
    let saldoFinal: number;
    if (m === n) {
      // El último mes cierra el saldo: el redondeo acumulado va al interés.
      interes = redondear(cuota - saldoInicial, d);
      saldoFinal = 0;
    } else {
      interes = redondear((c.pagoAlInicio ? saldoInicial - cuota : saldoInicial) * i, d);
      saldoFinal = redondear(saldoInicial + interes - cuota, d);
    }
    const valor = c.moneda === 'CLP' ? 1 : valorMes(periodo);
    const depreciacion = derechoUso === null ? 0 : Math.round((derechoUso * m) / n) - Math.round((derechoUso * (m - 1)) / n);
    filas.push({
      mes: m, periodo, saldoInicial, interes, cuota, saldoFinal, valorMoneda: valor, saldoFinalPesos: valor === null ? null : Math.round(saldoFinal * valor), depreciacion,
    });
    intereses += interes;
    saldo = saldoFinal;
  }
  return {
    tasaMensual: redondear(i, 8), pasivoInicial, pasivoInicialPesos, derechoUsoInicial: derechoUso, mesesReconocidos: n, filas,
    totales: { cuotas: redondear(cuota * n, d), intereses: redondear(intereses, d), depreciacion: derechoUso ?? 0 },
    advertencias,
  };
}

/** Montos de un contrato en pesos: lo acumulado hasta un mes (el objetivo), o lo registrado en los asientos vigentes. */
export interface MontosArriendo {
  /** Derecho de uso reconocido (pasivo inicial en pesos + costos directos). */
  derechoUso: number;
  pasivoInicial: number;
  depreciacion: number;
  interes: number;
  /** + aumenta el pasivo (pérdida), − lo disminuye (ganancia). */
  reajuste: number;
  /** Cuotas en pesos que dejan de ser gasto. */
  cuota: number;
  bajaDerechoUso: number;
  bajaDepreciacion: number;
  bajaPasivo: number;
  /** Resultado del término anticipado: + pérdida, − ganancia. */
  termino: number;
  /** Porción corriente del pasivo (en lo registrado: la suma de las reclasificaciones). */
  corriente: number;
}

export const montosEnCero = (): MontosArriendo => ({
  derechoUso: 0, pasivoInicial: 0, depreciacion: 0, interes: 0, reajuste: 0, cuota: 0, bajaDerechoUso: 0, bajaDepreciacion: 0, bajaPasivo: 0, termino: 0, corriente: 0,
});

/** Pasivo que dejan los montos (pesos, positivo). */
export const pasivoDe = (m: MontosArriendo) => m.pasivoInicial + m.interes + m.reajuste - m.cuota - m.bajaPasivo;
/** Derecho de uso neto que dejan los montos. */
export const derechoUsoNetoDe = (m: MontosArriendo) => m.derechoUso - m.bajaDerechoUso - (m.depreciacion - m.bajaDepreciacion);

export type AcumuladoArriendo = { ok: true; montos: MontosArriendo; pasivoFinal: number; meses: number } | { ok: false; falta: string };

/**
 * Lo acumulado del contrato hasta el fin de `periodo` (pesos), con la tabla ya calculada: el derecho de uso, la
 * depreciación, los intereses y las cuotas de los meses transcurridos, el reajuste que cuadra el pasivo y, si el contrato
 * se terminó en o antes de ese mes, la baja del derecho de uso neto y del pasivo restante. La porción corriente es el
 * capital que vence en los 12 meses siguientes. Si falta el valor de la moneda de algún mes, no se calcula.
 */
export function acumuladoAl(c: ContratoArriendo, tabla: TablaArrendamiento, valorInicial: number | null, periodo: string): AcumuladoArriendo {
  const inicio = periodoDe(c.fechaReconocimiento);
  if (periodo < inicio || !tabla.filas.length) return { ok: true, montos: montosEnCero(), pasivoFinal: 0, meses: 0 };
  if (valorInicial === null || tabla.pasivoInicialPesos === null || tabla.derechoUsoInicial === null) {
    return { ok: false, falta: `falta el valor ${c.moneda === 'UF' ? 'de la UF' : 'del USD'} al ${fechaTexto(c.fechaReconocimiento)}` };
  }
  const termino = c.fechaTermino ? periodoDe(c.fechaTermino) : null;
  const hasta = termino && termino < periodo ? termino : periodo;
  const k = Math.min(mesesEntre(inicio, hasta) + 1, tabla.filas.length);
  const m = montosEnCero();
  m.derechoUso = tabla.derechoUsoInicial;
  m.pasivoInicial = tabla.pasivoInicialPesos;
  for (let x = 0; x < k; x++) {
    const f = tabla.filas[x];
    if (f.valorMoneda === null) return { ok: false, falta: `falta el valor ${c.moneda === 'UF' ? 'de la UF' : 'del USD'} al fin de ${textoPeriodo(f.periodo)}` };
    m.depreciacion += f.depreciacion;
    m.interes += Math.round(f.interes * f.valorMoneda);
    m.cuota += Math.round(f.cuota * f.valorMoneda);
  }
  const ultima = tabla.filas[k - 1];
  const pasivo = Math.round(ultima.saldoFinal * ultima.valorMoneda!);
  m.reajuste = pasivo - m.pasivoInicial - m.interes + m.cuota;
  if (termino && termino <= periodo) {
    m.bajaDerechoUso = m.derechoUso;
    m.bajaDepreciacion = m.depreciacion;
    m.bajaPasivo = pasivo;
    m.termino = m.derechoUso - m.depreciacion - pasivo;
    return { ok: true, montos: m, pasivoFinal: 0, meses: k };
  }
  const en12 = tabla.filas[Math.min(k - 1 + 12, tabla.filas.length - 1)];
  m.corriente = k >= tabla.filas.length ? 0 : Math.round((ultima.saldoFinal - en12.saldoFinal) * ultima.valorMoneda!);
  return { ok: true, montos: m, pasivoFinal: pasivo, meses: k };
}

/** Lo que falta registrar: lo acumulado menos lo registrado (la reclasificación es la diferencia de la porción corriente). */
export function diferenciaMontos(objetivo: MontosArriendo, registrado: MontosArriendo): MontosArriendo {
  const d = montosEnCero();
  for (const k of Object.keys(d) as (keyof MontosArriendo)[]) d[k] = objetivo[k] - registrado[k];
  return d;
}

/** Cuentas de las líneas del ajuste: claves de la determinación o la cuenta de gasto del contrato. */
export type CuentaArriendo =
  | 'activo_derecho_uso' | 'depreciacion_acumulada_derecho_uso' | 'depreciacion_derecho_uso' | 'pasivo_arrendamiento_corriente' | 'pasivo_arrendamiento_no_corriente'
  | 'intereses_pagados' | 'resultado_unidades_reajuste' | 'diferencia_cambio_ganancia' | 'diferencia_cambio_perdida' | 'ganancia_termino_arrendamiento'
  | 'perdida_termino_arrendamiento' | 'gasto_contrato';

/**
 * Líneas (monto positivo al debe) de los movimientos de un contrato en el mes. Los movimientos del pasivo van a la
 * cuenta no corriente y la reclasificación deja en la corriente el capital que vence en 12 meses.
 */
export function lineasArriendo(d: MontosArriendo, moneda: MonedaArriendo): { cuenta: CuentaArriendo; monto: number }[] {
  const costos = d.derechoUso - d.pasivoInicial;
  const lineas: { cuenta: CuentaArriendo; monto: number }[] = [
    { cuenta: 'activo_derecho_uso', monto: d.derechoUso - d.bajaDerechoUso },
    { cuenta: 'gasto_contrato', monto: -costos - d.cuota },
    { cuenta: 'pasivo_arrendamiento_no_corriente', monto: -d.pasivoInicial - d.interes - d.reajuste + d.cuota + d.bajaPasivo + d.corriente },
    { cuenta: 'pasivo_arrendamiento_corriente', monto: -d.corriente },
    { cuenta: 'depreciacion_derecho_uso', monto: d.depreciacion },
    { cuenta: 'depreciacion_acumulada_derecho_uso', monto: -d.depreciacion + d.bajaDepreciacion },
    { cuenta: 'intereses_pagados', monto: d.interes },
  ];
  if (d.reajuste) {
    if (moneda === 'UF') lineas.push({ cuenta: 'resultado_unidades_reajuste', monto: d.reajuste });
    else lineas.push({ cuenta: d.reajuste > 0 ? 'diferencia_cambio_perdida' : 'diferencia_cambio_ganancia', monto: d.reajuste });
  }
  if (d.termino) lineas.push({ cuenta: d.termino > 0 ? 'perdida_termino_arrendamiento' : 'ganancia_termino_arrendamiento', monto: d.termino });
  return lineas.filter((l) => l.monto !== 0);
}

/** Tratamiento por defecto: derecho de uso con NIIF completas; gasto con NIIF para las pymes o un plazo de 12 meses o menos. */
export function tratamientoPorDefecto(norma: 'niif_pymes' | 'niif_completas', plazoMeses: number): 'derecho_uso' | 'gasto' {
  if (plazoMeses <= 12) return 'gasto';
  return norma === 'niif_completas' ? 'derecho_uso' : 'gasto';
}

const fechaTexto = (f: string) => `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}`;
const textoPeriodo = (p: string) => `${p.slice(5, 7)}-${p.slice(0, 4)}`;
