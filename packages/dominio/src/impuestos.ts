/**
 * Parámetros tributarios de una empresa. Ninguna tasa está en el código: vienen de la base (Impuestos › Configuración),
 * cada una con la fecha desde la que rige.
 */

export interface TasaDesde {
  /** AAAA-MM-DD. */
  desde: string;
  /** Porcentaje: 19 es 19 %. */
  tasa: number;
}

export const TRATAMIENTOS_IMPUESTO = [
  { codigo: 'costo', nombre: 'Se suma al costo', descripcion: 'No se recupera: es parte de lo que costó la mercadería' },
  { codigo: 'anticipo', nombre: 'Se descuenta del IVA', descripcion: 'Es un anticipo del IVA que se paga en el F29' },
  { codigo: 'no_suma', nombre: 'Solo se informa', descripcion: 'Viene en el documento, pero no es parte de su total' },
] as const;
export type TratamientoImpuesto = (typeof TRATAMIENTOS_IMPUESTO)[number]['codigo'];

export interface ImpuestoAdicional {
  /** Código del SII. */
  codigo: number;
  nombre: string;
  tratamiento: TratamientoImpuesto;
  activo: boolean;
  /**
   * Códigos del F29 donde se declara al venderlo a otro comerciante: el débito, lo recargado en las facturas de compra y el
   * crédito. Null: no se cobra en las ventas.
   */
  f29: CodigosAdicionalF29 | null;
  tasas: TasaDesde[];
}

export interface CodigosAdicionalF29 {
  debito: number;
  compras: number;
  credito: number;
}

/** Las tasas de cada impuesto van ordenadas de la más antigua a la más nueva, y siempre hay al menos una. */
export interface ParametrosTributarios {
  iva: TasaDesde[];
  retencionHonorarios: TasaDesde[];
  derechosAduana: TasaDesde[];
  /** Impuesto de primera categoría de cada régimen que lo paga; se usa la tasa del año. */
  rentaProPyme: TasaDesde[];
  rentaSemiIntegrado: TasaDesde[];
  /** Parte del crédito por ese impuesto que los socios del semi integrado restituyen. */
  restitucionCredito: TasaDesde[];
  adicionales: ImpuestoAdicional[];
}

/** Tasa vigente a una fecha (AAAA-MM-DD); antes de la primera registrada, la primera. */
export function tasaEn(tasas: TasaDesde[], fecha: string): number {
  if (!tasas.length) throw new Error('El impuesto no tiene ninguna tasa registrada');
  let vigente = tasas[0];
  for (const t of tasas) if (t.desde <= fecha) vigente = t;
  return vigente.tasa;
}

/** Tasa de un impuesto adicional si lleva ese tratamiento; 0 si no lo lleva o el código no existe. */
export function tasaAdicional(p: ParametrosTributarios, codigo: number | null | undefined, tratamiento: TratamientoImpuesto, fecha: string): number {
  const i = p.adicionales.find((x) => x.codigo === codigo);
  return i && i.tratamiento === tratamiento ? tasaEn(i.tasas, fecha) : 0;
}

/** Impuestos adicionales de unas líneas a precio neto: se calculan sobre la suma de cada código, como en la factura. */
export function impuestosAdicionales(
  p: ParametrosTributarios, lineas: { neto: number; codigo: number | null | undefined }[], fecha: string,
): { costo: number; anticipo: number } {
  const bases = new Map<number, number>();
  for (const l of lineas) if (l.codigo) bases.set(l.codigo, (bases.get(l.codigo) ?? 0) + l.neto);
  const total = (tratamiento: TratamientoImpuesto) =>
    [...bases].reduce((suma, [codigo, neto]) => suma + Math.round((neto * tasaAdicional(p, codigo, tratamiento, fecha)) / 100), 0);
  return { costo: total('costo'), anticipo: total('anticipo') };
}
