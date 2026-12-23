/**
 * Lee números escritos a la chilena o a la inglesa: "$1.990", "1.990", "1990", "2,5", "1.234,5", "1,234.5", "1.5".
 * Un punto seguido de grupos de exactamente tres dígitos se toma como separador de miles ("1.990" es 1990).
 * Devuelve null si el texto no es un número.
 */
export function parsearNumero(valor: unknown): number | null {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor !== 'string') return null;
  let texto = valor.replace(/[$\s]/g, '').replace(/^CLP/i, '');
  if (!texto) return null;
  const negativo = texto.startsWith('-');
  if (negativo) texto = texto.slice(1);
  if (texto.includes(',') && texto.includes('.')) {
    // El separador que aparece al final es el decimal.
    texto = texto.lastIndexOf(',') > texto.lastIndexOf('.') ? texto.replace(/\./g, '').replace(',', '.') : texto.replace(/,/g, '');
  } else if (texto.includes(',')) {
    texto = /^\d{1,3}(,\d{3})+$/.test(texto) && !/^\d{1,3},\d{3}$/.test(texto) ? texto.replace(/,/g, '') : texto.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(texto)) {
    texto = texto.replace(/\./g, '');
  }
  if (!/^\d+(\.\d+)?$/.test(texto)) return null;
  const n = Number(texto);
  return negativo ? -n : n;
}

/** Monto en pesos (entero). "$1.990" -> 1990; "1.990,6" -> 1991. */
export function parsearMonto(valor: unknown): number | null {
  const n = parsearNumero(sinComasDeMiles(valor));
  return n === null ? null : Math.round(n);
}

/** En pesos, «1,990» son mil novecientos noventa: nadie escribe milésimas de peso. */
export const sinComasDeMiles = (valor: unknown) => (typeof valor === 'string' && /^\s*\$?\s*\d{1,3}(,\d{3})+\s*$/.test(valor) ? valor.replace(/,/g, '') : valor);

/** Cantidad con hasta 3 decimales (kilos, metros, litros). "2,5" -> 2.5. */
export function parsearCantidad(valor: unknown): number | null {
  const n = parsearNumero(valor);
  return n === null ? null : Math.round(n * 1000) / 1000;
}
