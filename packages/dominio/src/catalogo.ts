export const UNIDADES = [
  { codigo: 'UN', nombre: 'Unidad', decimales: false },
  { codigo: 'KG', nombre: 'Kilo', decimales: true },
  { codigo: 'MT', nombre: 'Metro', decimales: true },
  { codigo: 'LT', nombre: 'Litro', decimales: true },
] as const;
export type Unidad = (typeof UNIDADES)[number]['codigo'];

export const TIPOS_PRODUCTO = [
  { codigo: 'simple', nombre: 'Simple', descripcion: 'Se vende por unidad o por cantidad' },
  { codigo: 'pesable', nombre: 'Pesable', descripcion: 'Se vende por kilo, metro o litro' },
  { codigo: 'pack', nombre: 'Pack', descripcion: 'Agrupa varias unidades de otro producto (six-pack, caja)' },
  { codigo: 'servicio', nombre: 'Servicio', descripcion: 'No lleva stock' },
] as const;
export type TipoProducto = (typeof TIPOS_PRODUCTO)[number]['codigo'];

/**
 * Impuestos adicionales a bebidas (ILA), con su código del SII y su tasa vigente desde el 1 de octubre de 2014 (Ley
 * 20.780; SII, preguntas frecuentes 001.130.1250). Si la ley cambia, hay que actualizarlas aquí.
 */
export const IMPUESTOS_ADICIONALES = [
  { codigo: 24, nombre: 'Licores, pisco y destilados', tasa: 31.5 },
  { codigo: 25, nombre: 'Vinos', tasa: 20.5 },
  { codigo: 26, nombre: 'Cervezas y bebidas alcohólicas', tasa: 20.5 },
  { codigo: 27, nombre: 'Bebidas analcohólicas', tasa: 10 },
  { codigo: 271, nombre: 'Bebidas analcohólicas con alto contenido de azúcar', tasa: 18 },
] as const;

/** Tasa (%) del impuesto adicional a las bebidas; 0 si el código no es de una bebida o no tiene. */
export function tasaImpuestoAdicional(codigo: number | null | undefined): number {
  return IMPUESTOS_ADICIONALES.find((i) => i.codigo === codigo)?.tasa ?? 0;
}

export const esImpuestoBebidas = (codigo: number | null | undefined) => tasaImpuestoAdicional(codigo) > 0;

/** Impuesto a las bebidas de unas líneas a precio neto: se calcula sobre la suma de cada impuesto, como en la factura. */
export function impuestoBebidas(lineas: { neto: number; codigo: number | null | undefined }[]): number {
  const bases = new Map<number, number>();
  for (const l of lineas) if (l.codigo) bases.set(l.codigo, (bases.get(l.codigo) ?? 0) + l.neto);
  return [...bases].reduce((total, [codigo, neto]) => total + Math.round((neto * tasaImpuestoAdicional(codigo)) / 100), 0);
}

export function unidadAdmiteDecimales(unidad: string): boolean {
  return UNIDADES.find((u) => u.codigo === unidad)?.decimales ?? false;
}
