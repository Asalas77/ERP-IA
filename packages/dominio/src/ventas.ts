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
  /** Descuento de la línea en pesos (el de una promoción). Se usa este o el porcentaje, nunca los dos (regla de API_SII). */
  descuentoMonto?: number;
  exento?: boolean;
}

export interface TotalesVenta {
  /**
   * bruto y total con IVA incluido. En una factura, `neto` es el monto neto de la línea (lo que va al SII) y `total`
   * sigue siendo el monto con IVA de la góndola, solo como referencia.
   */
  lineas: { bruto: number; descuento: number; total: number; neto: number }[];
  descuento: number;
  /** Suma de las líneas afectas (con IVA incluido). */
  afecto: number;
  exento: number;
  neto: number;
  iva: number;
  total: number;
}

/** IVA de un neto: round(neto * 19 %), mitades hacia arriba, con aritmética entera (como API_SII). */
export function calcularIva(neto: number): number {
  return Math.floor((neto * TASA_IVA + 50) / 100);
}

export type ModoDocumento = 'boleta' | 'factura';

/**
 * Totales de una venta. En boleta, el IVA se separa del total (precios con IVA). En factura, cada línea pasa a neto
 * y el IVA se calcula sobre la suma de los netos, como hace el SII: por eso el total de una factura puede diferir
 * en uno o dos pesos del de una boleta con los mismos productos.
 */
export function calcularTotales(lineas: LineaVenta[], modo: ModoDocumento = 'boleta'): TotalesVenta {
  if (modo === 'factura') return calcularTotalesFactura(lineas);
  const detalle = lineas.map((l) => {
    if (!(l.cantidad > 0)) throw new RangeError('La cantidad debe ser mayor que cero');
    if (!(l.precioUnitario >= 0)) throw new RangeError('El precio no puede ser negativo');
    const pct = l.descuentoPorcentaje ?? 0;
    if (pct < 0 || pct > 100) throw new RangeError('El descuento debe estar entre 0 y 100 %');
    const monto = l.descuentoMonto ?? 0;
    if (!Number.isInteger(monto) || monto < 0) throw new RangeError('El descuento en pesos debe ser un entero positivo');
    if (monto > 0 && pct > 0) throw new RangeError('Una línea lleva descuento en pesos o en porcentaje, no ambos');
    const bruto = redondear(l.cantidad * l.precioUnitario);
    if (monto > bruto) throw new RangeError('El descuento supera el valor de la línea');
    const descuento = pct > 0 ? redondear((bruto * pct) / 100) : monto;
    const total = bruto - descuento;
    return { bruto, descuento, total, neto: l.exento ? total : netoDesdeBruto(total) };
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

function calcularTotalesFactura(lineas: LineaVenta[]): TotalesVenta {
  const boleta = calcularTotales(lineas, 'boleta');
  let neto = 0;
  let exento = 0;
  boleta.lineas.forEach((d, i) => {
    if (lineas[i].exento) exento += d.neto;
    else neto += d.neto;
  });
  const iva = calcularIva(neto);
  return { ...boleta, afecto: neto + iva, exento, neto, iva, total: neto + exento + iva };
}

/**
 * Precio unitario neto de una línea de factura, con 6 decimales, tal que API_SII (que redondea cantidad x precio)
 * reproduzca exactamente el neto de la línea.
 */
export function precioUnitarioNeto(netoLinea: number, cantidad: number): number {
  return Number((netoLinea / cantidad).toFixed(6));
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
