import { agruparMiles } from './formato';

/**
 * Redondeo de los pagos en efectivo (Ley 20.956): al múltiplo de $10. Si el monto termina en 1 a 5 se baja; si termina
 * en 6 a 9 se sube. Solo aplica al efectivo: el total de la boleta no cambia y la diferencia se registra en la caja.
 */
export function redondearEfectivo(monto: number): number {
  if (!Number.isSafeInteger(monto) || monto < 0) {
    throw new RangeError('El monto debe ser un entero de pesos, cero o positivo');
  }
  const resto = monto % 10;
  return resto <= 5 ? monto - resto : monto + 10 - resto;
}

/** 1234567 -> "$1.234.567"; -1500 -> "-$1.500". Los pesos no tienen decimales: se redondea al entero. */
export function formatearPesos(monto: number): string {
  if (!Number.isFinite(monto)) throw new RangeError('Monto inválido');
  const entero = Math.round(Math.abs(monto));
  const signo = monto < 0 && entero > 0 ? '-' : '';
  return `${signo}$${agruparMiles(String(entero))}`;
}
