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

export function unidadAdmiteDecimales(unidad: string): boolean {
  return UNIDADES.find((u) => u.codigo === unidad)?.decimales ?? false;
}
