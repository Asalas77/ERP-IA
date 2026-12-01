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
 * Impuestos adicionales a bebidas (ILA), con su código del SII. Las tasas son de referencia: verificarlas con la
 * normativa vigente antes de usarlas para calcular montos.
 */
export const IMPUESTOS_ADICIONALES = [
  { codigo: 24, nombre: 'Licores, pisco y destilados', tasa: 31.5 },
  { codigo: 25, nombre: 'Vinos', tasa: 20.5 },
  { codigo: 26, nombre: 'Cervezas y bebidas alcohólicas', tasa: 20.5 },
  { codigo: 27, nombre: 'Bebidas analcohólicas', tasa: 10 },
  { codigo: 271, nombre: 'Bebidas analcohólicas con alto contenido de azúcar', tasa: 18 },
] as const;

export function unidadAdmiteDecimales(unidad: string): boolean {
  return UNIDADES.find((u) => u.codigo === unidad)?.decimales ?? false;
}
