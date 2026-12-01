/** Dígito verificador EAN-13 de los primeros 12 dígitos. */
export function digitoEan13(doce: string): number {
  const suma = [...doce].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (suma % 10)) % 10;
}

export type FormatoBalanza = 'peso' | 'precio';

export interface EtiquetaBalanza {
  /** Código con que se registra el producto: "2" seguido del PLU de 6 dígitos (7 caracteres). */
  codigoProducto: string;
  /** Kilos (formato peso) o pesos (formato precio). */
  valor: number;
}

/**
 * Lee la etiqueta de una balanza etiquetadora: EAN-13 que empieza con 2, con el formato 2 PPPPPP VVVVV C
 * (PLU de 6 dígitos, valor de 5 y verificador). En formato peso el valor son gramos; en formato precio, pesos.
 * Devuelve null si el código no es una etiqueta de balanza válida.
 */
export function leerEtiquetaBalanza(codigo: string, formato: FormatoBalanza = 'peso'): EtiquetaBalanza | null {
  if (!/^2\d{12}$/.test(codigo)) return null;
  if (digitoEan13(codigo.slice(0, 12)) !== Number(codigo[12])) return null;
  const valor = Number(codigo.slice(7, 12));
  return { codigoProducto: codigo.slice(0, 7), valor: formato === 'peso' ? valor / 1000 : valor };
}
