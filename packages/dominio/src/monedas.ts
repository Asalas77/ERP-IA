import { agruparMiles } from './formato';

/**
 * Monedas que maneja ERP-IA (hito C7.1). Es un catálogo fijo, sin tabla: la base guarda el código en columnas `text`
 * con CHECK en estos mismos valores. La UF usa el código ISO de la unidad de fomento, CLF.
 */
export const MONEDAS = [
  { codigo: 'CLP', nombre: 'Peso chileno', simbolo: '$', decimales: 0 },
  { codigo: 'USD', nombre: 'Dólar estadounidense', simbolo: 'US$', decimales: 2 },
  { codigo: 'EUR', nombre: 'Euro', simbolo: '€', decimales: 2 },
  { codigo: 'CLF', nombre: 'Unidad de fomento', simbolo: 'UF', decimales: 4 },
] as const;

export type Moneda = (typeof MONEDAS)[number]['codigo'];
export interface DatosMoneda {
  codigo: Moneda;
  nombre: string;
  simbolo: string;
  decimales: number;
}

export const CODIGOS_MONEDA = MONEDAS.map((m) => m.codigo) as [Moneda, ...Moneda[]];
/** Las que tienen tipo de cambio (todas menos el peso). */
export const MONEDAS_EXTRANJERAS = CODIGOS_MONEDA.filter((m) => m !== 'CLP') as Exclude<Moneda, 'CLP'>[];

export function esMoneda(codigo: string): codigo is Moneda {
  return (CODIGOS_MONEDA as string[]).includes(codigo);
}

export function datosMoneda(codigo: Moneda): DatosMoneda {
  const m = MONEDAS.find((x) => x.codigo === codigo);
  if (!m) throw new RangeError(`Moneda desconocida: ${codigo}`);
  return m;
}

/** Decimales con que se guarda un monto de origen (numeric(18,4)) y un tipo de cambio (numeric(18,6)). */
const ESCALA_MONTO = 4;
const ESCALA_CAMBIO = 6;

/** Un número decimal como entero escalado (10^escala), redondeando medio hacia arriba lejos del cero. */
function escalar(n: number, escala: number): bigint {
  if (!Number.isFinite(n)) throw new RangeError('Monto inválido');
  // toFixed redondea el binario más cercano; con un decimal más se evita el error de representación (1.005).
  const texto = Math.abs(n).toFixed(escala + 2);
  const [entera, decimal = ''] = texto.split('.');
  const base = BigInt(entera + decimal.slice(0, escala));
  const siguientes = Number(decimal.slice(escala, escala + 2));
  const valor = siguientes >= 50 ? base + 1n : base;
  return n < 0 ? -valor : valor;
}

/** División entera de bigint redondeando medio hacia arriba, lejos del cero. */
function dividirRedondeando(a: bigint, b: bigint): bigint {
  const negativo = a < 0n !== b < 0n;
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  const q = (absA * 2n + absB) / (absB * 2n);
  return negativo ? -q : q;
}

/**
 * Pasa un monto en moneda de origen a pesos: monto × tipo de cambio, redondeado al peso con el medio hacia arriba
 * (lejos del cero en los negativos). Toda conversión de ERP-IA usa esta función. En pesos, el tipo de cambio es 1.
 */
export function aPesos(montoOrigen: number, tipoCambio: number): number {
  if (!(tipoCambio > 0)) throw new RangeError('El tipo de cambio debe ser mayor que 0');
  const producto = escalar(montoOrigen, ESCALA_MONTO) * escalar(tipoCambio, ESCALA_CAMBIO);
  const pesos = dividirRedondeando(producto, 10n ** BigInt(ESCALA_MONTO + ESCALA_CAMBIO));
  return Number(pesos);
}

/** Redondea un monto a los decimales de su moneda (medio hacia arriba, lejos del cero). */
export function redondearMoneda(monto: number, moneda: Moneda): number {
  const decimales = datosMoneda(moneda).decimales;
  const escalado = escalar(monto, decimales);
  return Number(escalado) / 10 ** decimales;
}

/** Tipo de cambio redondeado a 6 decimales, como se guarda. */
export function redondearTipoCambio(valor: number): number {
  return Number(escalar(valor, ESCALA_CAMBIO)) / 10 ** ESCALA_CAMBIO;
}

/**
 * Monto con el formato de su moneda: "$1.234", "US$ 1.234,56", "€ 1.234,56", "UF 1.234,5678". Los negativos llevan el
 * signo al comienzo.
 */
export function formatearMonedaDominio(monto: number, moneda: Moneda): string {
  const m = datosMoneda(moneda);
  const redondeado = redondearMoneda(Math.abs(monto), moneda);
  const [entera, decimal] = redondeado.toFixed(m.decimales).split('.');
  const cuerpo = `${agruparMiles(entera)}${decimal ? `,${decimal}` : ''}`;
  const signo = monto < 0 && redondeado > 0 ? '-' : '';
  return moneda === 'CLP' ? `${signo}$${cuerpo}` : `${signo}${m.simbolo} ${cuerpo}`;
}
