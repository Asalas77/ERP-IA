import { redondearEfectivo } from './dinero';

/**
 * Totales de una venta con precios con IVA incluido (boleta). Las reglas son las mismas de API_SII
 * (dte-core/documento/totales.ts), para que el total del POS y el de la boleta coincidan al peso.
 */

export const TASA_IVA = 19;

/** Redondeo de montos de API_SII: al entero más cercano, evitando errores de coma flotante. */
export function redondear(valor: number): number {
  return Math.round(Number(valor.toFixed(6)));
}

/** Neto contenido en un monto con IVA incluido: round(bruto / 1,19), con aritmética entera. */
export function netoDesdeBruto(bruto: number): number {
  return Math.floor((bruto * 200 + (100 + TASA_IVA)) / (2 * (100 + TASA_IVA)));
}

export interface LineaVenta {
  cantidad: number;
  /** Precio unitario con IVA incluido, en pesos. */
  precioUnitario: number;
  /** Descuento de la línea, de 0 a 100. */
  descuentoPorcentaje?: number;
  exento?: boolean;
}

export interface TotalesVenta {
  lineas: { bruto: number; descuento: number; total: number }[];
  descuento: number;
  /** Suma de las líneas afectas (con IVA incluido). */
  afecto: number;
  exento: number;
  neto: number;
  iva: number;
  total: number;
}

export function calcularTotales(lineas: LineaVenta[]): TotalesVenta {
  const detalle = lineas.map((l) => {
    if (!(l.cantidad > 0)) throw new RangeError('La cantidad debe ser mayor que cero');
    if (!(l.precioUnitario >= 0)) throw new RangeError('El precio no puede ser negativo');
    const pct = l.descuentoPorcentaje ?? 0;
    if (pct < 0 || pct > 100) throw new RangeError('El descuento debe estar entre 0 y 100 %');
    const bruto = redondear(l.cantidad * l.precioUnitario);
    const descuento = pct > 0 ? redondear((bruto * pct) / 100) : 0;
    return { bruto, descuento, total: bruto - descuento };
  });
  let afecto = 0;
  let exento = 0;
  detalle.forEach((d, i) => {
    if (lineas[i].exento) exento += d.total;
    else afecto += d.total;
  });
  const neto = afecto > 0 ? netoDesdeBruto(afecto) : 0;
  return {
    lineas: detalle,
    descuento: detalle.reduce((s, d) => s + d.descuento, 0),
    afecto,
    exento,
    neto,
    iva: afecto - neto,
    total: afecto + exento,
  };
}

export const MEDIOS_PAGO = [
  { codigo: 'efectivo', nombre: 'Efectivo' },
  { codigo: 'debito', nombre: 'Débito' },
  { codigo: 'credito', nombre: 'Crédito' },
  { codigo: 'transferencia', nombre: 'Transferencia' },
] as const;
export type MedioPago = (typeof MEDIOS_PAGO)[number]['codigo'];

export interface Cobro {
  /** Lo que falta pagar después de los medios que no son efectivo. */
  efectivoExacto: number;
  /** Lo que se cobra en efectivo, redondeado a $10 (Ley 20.956). */
  efectivoACobrar: number;
  /** efectivoACobrar - efectivoExacto: entre -5 y +4. Va a la caja, no a la boleta. */
  redondeo: number;
}

/** Cuánto se cobra en efectivo cuando el resto se paga con otros medios. */
export function calcularCobro(total: number, pagadoSinEfectivo: number): Cobro {
  if (pagadoSinEfectivo > total) throw new RangeError('Los pagos con tarjeta o transferencia superan el total');
  const efectivoExacto = total - pagadoSinEfectivo;
  const efectivoACobrar = redondearEfectivo(efectivoExacto);
  return { efectivoExacto, efectivoACobrar, redondeo: efectivoACobrar - efectivoExacto };
}
