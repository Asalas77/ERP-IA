import { agruparMiles } from './formato';

/** RUT chileno separado en cuerpo numérico y dígito verificador ("0" a "9" o "K"). */
export interface Rut {
  cuerpo: number;
  dv: string;
}

/** Dígito verificador según el algoritmo módulo 11. */
export function calcularDv(cuerpo: number): string {
  if (!Number.isSafeInteger(cuerpo) || cuerpo < 1) throw new RangeError('El cuerpo del RUT debe ser un entero positivo');
  let suma = 0;
  let factor = 2;
  for (let n = cuerpo; n > 0; n = Math.floor(n / 10)) {
    suma += (n % 10) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const resultado = 11 - (suma % 11);
  if (resultado === 11) return '0';
  if (resultado === 10) return 'K';
  return String(resultado);
}

/**
 * Lee un RUT escrito con o sin puntos y guion ("76.086.428-5", "76086428-5", "760864285", "10000013-k").
 * Devuelve null si el formato no es válido o si el dígito verificador no corresponde.
 */
export function parsearRut(texto: string): Rut | null {
  const limpio = texto.replace(/[.\s-]/g, '').toUpperCase();
  const partes = /^(\d{1,9})([0-9K])$/.exec(limpio);
  if (!partes) return null;
  const cuerpo = Number(partes[1]);
  if (cuerpo < 1) return null;
  const dv = partes[2];
  return calcularDv(cuerpo) === dv ? { cuerpo, dv } : null;
}

export function esRutValido(texto: string): boolean {
  return parsearRut(texto) !== null;
}

/** Formato para mostrar: "76.086.428-5". */
export function formatearRut(rut: Rut): string {
  return `${agruparMiles(String(rut.cuerpo))}-${rut.dv}`;
}

/** Formato sin puntos que usan API_SII y el SII: "76086428-5". */
export function normalizarRut(rut: Rut): string {
  return `${rut.cuerpo}-${rut.dv}`;
}

/**
 * Para campos de texto: agrega puntos y guion mientras se escribe ("760864285" -> "76.086.428-5").
 * El último carácter se toma como dígito verificador; una K solo se acepta en esa posición.
 */
export function formatearRutParcial(texto: string): string {
  const limpio = texto.replace(/[^0-9kK]/g, '').toUpperCase().slice(0, 10);
  if (limpio.length <= 1) return limpio.replace(/K/g, '');
  const cuerpo = limpio.slice(0, -1).replace(/K/g, '');
  return `${agruparMiles(cuerpo)}-${limpio.slice(-1)}`;
}
