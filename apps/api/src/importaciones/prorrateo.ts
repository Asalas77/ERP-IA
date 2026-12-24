import { aPesos } from '@erpia/dominio';

/**
 * Prorrateo del costo de una importación (hito C7.2). Es puro: recibe las líneas de producto de las facturas del
 * proveedor extranjero y los costos que se reparten, y devuelve el costo de cada línea.
 *
 * - Cada línea conserva su propio costo FOB: su valor en pesos al tipo de cambio de su factura.
 * - Los demás costos (otros cargos de esas facturas, derechos y otros impuestos de la DIN, gastos de internación) se
 *   reparten según el criterio: por valor en origen, por cantidad o por peso.
 * - Cada componente se redondea al peso y su residuo va a la línea de mayor valor, así cada componente (y el total)
 *   cuadra exacto.
 */

export type CriterioProrrateo = 'valor' | 'cantidad' | 'peso';
export const CRITERIOS: readonly CriterioProrrateo[] = ['valor', 'cantidad', 'peso'];

export interface LineaAProrratear {
  /** Valor de la línea en la moneda de la importación. */
  valorOrigen: number;
  /** Valor en pesos al tipo de cambio de su factura (su costo FOB). */
  valorPesos: number;
  /** Unidades del producto. */
  cantidad: number;
  peso: number | null;
}

export interface CostosAProrratear {
  /** Líneas que no son de producto de las facturas del proveedor (flete y seguro cobrados por él, embalaje...). */
  otrosCargos: number;
  /** Derechos ad valorem más otros impuestos de la DIN. */
  derechos: number;
  /** Netos de los gastos de internación. */
  gastos: number;
}

export interface LineaCosteada {
  costoFob: number;
  fleteSeguro: number;
  derechos: number;
  gastos: number;
  costoTotal: number;
  /** costoTotal / cantidad, con 4 decimales. */
  costoUnitario: number;
}

/** Índice de la línea de mayor valor en pesos (la primera si empatan): recibe los residuos del redondeo. */
export function lineaMayor(lineas: Pick<LineaAProrratear, 'valorPesos'>[]): number {
  let mayor = 0;
  lineas.forEach((l, i) => {
    if (l.valorPesos > lineas[mayor].valorPesos) mayor = i;
  });
  return mayor;
}

/** Reparte un monto entero en proporción a los pesos; el residuo va a la línea `residuo`. Sin pesos, todo a ella. */
export function repartir(monto: number, pesos: number[], residuo: number): number[] {
  if (!pesos.length) return [];
  const total = pesos.reduce((t, p) => t + p, 0);
  const partes = total > 0 ? pesos.map((p) => Math.round((monto * p) / total)) : pesos.map(() => 0);
  partes[residuo] += monto - partes.reduce((t, p) => t + p, 0);
  return partes;
}

/** Peso de cada línea según el criterio. Con el criterio peso, una línea sin peso es un error. */
export function pesosSegun(criterio: CriterioProrrateo, lineas: LineaAProrratear[]): number[] {
  if (criterio === 'cantidad') return lineas.map((l) => l.cantidad);
  if (criterio === 'peso') {
    if (lineas.some((l) => l.peso === null || !(l.peso > 0))) throw new Error('Indica el peso de cada línea de producto para prorratear por peso');
    return lineas.map((l) => l.peso!);
  }
  return lineas.map((l) => l.valorOrigen);
}

export function prorratearImportacion(criterio: CriterioProrrateo, lineas: LineaAProrratear[], costos: CostosAProrratear): LineaCosteada[] {
  if (!lineas.length) return [];
  const pesos = pesosSegun(criterio, lineas);
  const mayor = lineaMayor(lineas);
  const otros = repartir(costos.otrosCargos, pesos, mayor);
  const derechos = repartir(costos.derechos, pesos, mayor);
  const gastos = repartir(costos.gastos, pesos, mayor);
  return lineas.map((l, i) => {
    const costoTotal = l.valorPesos + otros[i] + derechos[i] + gastos[i];
    return {
      costoFob: l.valorPesos,
      fleteSeguro: otros[i],
      derechos: derechos[i],
      gastos: gastos[i],
      costoTotal,
      costoUnitario: l.cantidad > 0 ? Math.round((costoTotal / l.cantidad) * 10_000) / 10_000 : 0,
    };
  });
}

/** CIF, CIF en pesos, derechos e IVA de la DIN calculados (los derechos y el IVA se pueden corregir a mano). */
export function calcularDin(d: { fob: number; flete: number; seguro: number; tipoCambio: number | null; derechosPorcentaje: number; tasaIva: number }) {
  const cif = Math.round((d.fob + d.flete + d.seguro) * 10_000) / 10_000;
  const cifPesos = d.tipoCambio ? aPesos(cif, d.tipoCambio) : 0;
  const derechos = Math.round((cifPesos * d.derechosPorcentaje) / 100);
  const iva = Math.round(((cifPesos + derechos) * d.tasaIva) / 100);
  return { cif, cifPesos, derechos, iva };
}
