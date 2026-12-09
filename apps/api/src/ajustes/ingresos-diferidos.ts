/**
 * Ingresos diferidos (anticipos de clientes, tarjetas de regalo): lo cobrado queda como pasivo y se reconoce como
 * ingreso cuando se devenga (NIIF para las pymes, sección 23). Es puro.
 *
 * - Por fecha: todo se reconoce en esa fecha.
 * - Lineal: en partes iguales durante `meses` meses desde el mes `desde` (AAAA-MM), redondeando el acumulado a pesos
 *   para que el último mes complete exactamente el monto.
 */

export type Reconocimiento = { tipo: 'fecha'; fecha: string } | { tipo: 'lineal'; desde: string; meses: number };

const indiceMes = (periodo: string) => Number(periodo.slice(0, 4)) * 12 + Number(periodo.slice(5, 7)) - 1;

/** Lo que corresponde haber reconocido de un ingreso al cierre del período `periodo` (AAAA-MM), acumulado. */
export function reconocidoAl(ingreso: { monto: number; reconocimiento: Reconocimiento }, periodo: string): number {
  const r = ingreso.reconocimiento;
  if (r.tipo === 'fecha') return r.fecha.slice(0, 7) <= periodo ? ingreso.monto : 0;
  const transcurridos = indiceMes(periodo) - indiceMes(r.desde) + 1;
  if (transcurridos <= 0) return 0;
  if (transcurridos >= r.meses) return ingreso.monto;
  return Math.round((ingreso.monto * transcurridos) / r.meses);
}

export interface IngresoParaAjuste {
  id: string;
  monto: number;
  reconocimiento: Reconocimiento;
  /** Lo ya reconocido en asientos vigentes. */
  reconocido: number;
}

/**
 * Reconocimiento del mes: por ingreso, lo que corresponde hasta el período menos lo ya reconocido. El objetivo es lo
 * que queda por reconocer (el saldo del pasivo) al cierre.
 */
export function calcularIngresosDiferidos(ingresos: IngresoParaAjuste[], periodo: string): {
  porIngreso: { id: string; reconocerHasta: number; reconocerEnPeriodo: number }[];
  totalReconocer: number;
  objetivo: number;
} {
  const porIngreso = ingresos.map((i) => {
    const hasta = reconocidoAl(i, periodo);
    return { id: i.id, reconocerHasta: hasta, reconocerEnPeriodo: hasta - i.reconocido };
  });
  return {
    porIngreso,
    totalReconocer: porIngreso.reduce((t, x) => t + x.reconocerEnPeriodo, 0),
    objetivo: ingresos.reduce((t, i, k) => t + i.monto - porIngreso[k].reconocerHasta, 0),
  };
}
