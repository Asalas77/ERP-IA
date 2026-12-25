import { redondearEfectivo } from './dinero';

/**
 * Totales de una venta con precios con IVA incluido (boleta). Las reglas son las mismas de API_SII
 * (dte-core/documento/totales.ts), para que el total del POS y el de la boleta coincidan al peso.
 */

/** Redondeo de montos de API_SII: al entero más cercano, evitando errores de coma flotante. */
export function redondear(valor: number): number {
  return Math.round(Number(valor.toFixed(6)));
}

/** La tasa y el 100 % como enteros, para calcular sin decimales: 19 → [19, 100]; 19,5 → [19500, 100000]. */
const enteros = (tasa: number): [number, number] => (Number.isInteger(tasa) ? [tasa, 100] : [Math.round(tasa * 1000), 100_000]);

/** Neto contenido en un monto con IVA incluido: round(bruto / 1,19) con la tasa de 19 %, con aritmética entera. */
export function netoDesdeBruto(bruto: number, tasaIva: number): number {
  const [tasa, cien] = enteros(tasaIva);
  return Math.floor((bruto * 2 * cien + (cien + tasa)) / (2 * (cien + tasa)));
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
  /** Impuesto adicional que se suma al facturar a quien compra para revender. En una boleta no se cobra aparte. */
  impuesto?: ImpuestoLinea | null;
}

/** Código del SII y tasa (%) del impuesto adicional de una línea. */
export interface ImpuestoLinea {
  codigo: number;
  tasa: number;
}

/** Un impuesto adicional de la factura, sobre la suma de los netos de sus líneas. */
export interface AdicionalVenta extends ImpuestoLinea {
  base: number;
  monto: number;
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
  /** Impuestos adicionales de la factura, uno por código y tasa, y su suma. */
  adicionales: AdicionalVenta[];
  impuestoAdicional: number;
  total: number;
}

/** IVA de un neto: round(neto * tasa), mitades hacia arriba, con aritmética entera (como API_SII). */
export function calcularIva(neto: number, tasaIva: number): number {
  const [tasa, cien] = enteros(tasaIva);
  return Math.floor((neto * tasa + cien / 2) / cien);
}

export type ModoDocumento = 'boleta' | 'factura';

/**
 * Totales de una venta. En boleta, el IVA se separa del total (precios con IVA). En factura, cada línea pasa a neto
 * y el IVA se calcula sobre la suma de los netos, como hace el SII: por eso el total de una factura puede diferir
 * en uno o dos pesos del de una boleta con los mismos productos.
 */
export function calcularTotales(lineas: LineaVenta[], modo: ModoDocumento, tasaIva: number): TotalesVenta {
  if (modo === 'factura') return calcularTotalesFactura(lineas, tasaIva);
  const detalle = montosDeLineas(lineas).map((d, i) => ({ ...d, neto: lineas[i].exento ? d.total : netoDesdeBruto(d.total, tasaIva) }));
  let afecto = 0;
  let exento = 0;
  detalle.forEach((d, i) => {
    if (lineas[i].exento) exento += d.total;
    else afecto += d.total;
  });
  const neto = afecto > 0 ? netoDesdeBruto(afecto, tasaIva) : 0;
  return {
    lineas: detalle,
    descuento: detalle.reduce((s, d) => s + d.descuento, 0),
    afecto,
    exento,
    neto,
    iva: afecto - neto,
    adicionales: [],
    impuestoAdicional: 0,
    total: afecto + exento,
  };
}

/** Lo que se paga por unas líneas con precios con IVA: no depende de la tasa. */
export const totalConIva = (lineas: LineaVenta[]) => montosDeLineas(lineas).reduce((t, l) => t + l.total, 0);

function montosDeLineas(lineas: LineaVenta[]) {
  return lineas.map((l) => {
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
    return { bruto, descuento, total };
  });
}

function calcularTotalesFactura(lineas: LineaVenta[], tasaIva: number): TotalesVenta {
  const boleta = calcularTotales(lineas, 'boleta', tasaIva);
  let neto = 0;
  let exento = 0;
  boleta.lineas.forEach((d, i) => {
    if (lineas[i].exento) exento += d.neto;
    else neto += d.neto;
  });
  const iva = calcularIva(neto, tasaIva);
  const adicionales = adicionalesDeLineas(lineas.map((l, i) => ({ neto: boleta.lineas[i].neto, impuesto: l.exento ? null : l.impuesto })));
  const impuestoAdicional = adicionales.reduce((s, a) => s + a.monto, 0);
  return { ...boleta, afecto: neto + iva, exento, neto, iva, adicionales, impuestoAdicional, total: neto + exento + iva + impuestoAdicional };
}

function adicionalesDeLineas(lineas: { neto: number; impuesto?: ImpuestoLinea | null }[]): AdicionalVenta[] {
  const grupos = new Map<string, AdicionalVenta>();
  for (const { neto, impuesto } of lineas) {
    if (!impuesto) continue;
    const clave = `${impuesto.codigo}:${impuesto.tasa}`;
    const g = grupos.get(clave) ?? { codigo: impuesto.codigo, tasa: impuesto.tasa, base: 0, monto: 0 };
    g.base += neto;
    grupos.set(clave, g);
  }
  return [...grupos.values()].map((g) => ({ ...g, monto: calcularIva(g.base, g.tasa) })).filter((g) => g.monto > 0).sort((a, b) => a.codigo - b.codigo || a.tasa - b.tasa);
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
