/**
 * Valor neto realizable de los inventarios (NIIF para las pymes, sección 13: el menor entre el costo y el precio de
 * venta estimado menos los costos de venta). Es puro.
 *
 * - Por producto con stock mayor que 0 a la fecha (sumando las sucursales), al costo promedio del kardex.
 * - VNR unitario = precio de venta neto de IVA × (1 − gasto de venta %).
 * - Ajuste = max(0, costo − VNR) × stock, redondeado a pesos.
 * - Un producto sin rotación (sin ventas en los últimos N días) no lleva ajuste automático: el contador decide su
 *   ajuste manual, que se suma al objetivo.
 */

export interface ProductoVnr {
  productoId: string;
  sku: string;
  nombre: string;
  stock: number;
  costo: number;
  /** Precio de venta con IVA (el del catálogo). */
  precio: number;
  exento: boolean;
  sinRotacion: boolean;
  manual: { monto: number; motivo: string } | null;
}

export interface ProductoVnrCalculado {
  productoId: string;
  sku: string;
  nombre: string;
  stock: number;
  costo: number;
  precioNeto: number;
  vnr: number;
  ajuste: number;
  sinRotacion: boolean;
  manual: { monto: number; motivo: string } | null;
}

const dec = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

export function vnrUnitario(precio: number, exento: boolean, gastoVentaPct: number, tasaIva: number): { precioNeto: number; vnr: number } {
  const precioNeto = exento ? precio : precio / (1 + tasaIva / 100);
  return { precioNeto: dec(precioNeto), vnr: dec(precioNeto * (1 - gastoVentaPct / 100)) };
}

export function calcularVnr(productos: ProductoVnr[], gastoVentaPct: number, tasaIva: number): {
  productos: ProductoVnrCalculado[];
  totalAutomatico: number;
  totalManual: number;
  objetivo: number;
  revisados: number;
} {
  const conStock = productos.filter((p) => p.stock > 0);
  const calculados = conStock.map((p) => {
    const { precioNeto, vnr } = vnrUnitario(p.precio, p.exento, gastoVentaPct, tasaIva);
    const ajuste = p.sinRotacion ? 0 : Math.round(Math.max(0, p.costo - vnr) * p.stock);
    return { productoId: p.productoId, sku: p.sku, nombre: p.nombre, stock: p.stock, costo: p.costo, precioNeto, vnr, ajuste, sinRotacion: p.sinRotacion, manual: p.manual };
  });
  // Los ajustes manuales cuentan aunque el producto ya no tenga stock: el contador los fijó y los quita con monto 0.
  const totalManual = productos.reduce((t, p) => t + (p.manual?.monto ?? 0), 0);
  const totalAutomatico = calculados.reduce((t, p) => t + p.ajuste, 0);
  const sinStockConManual = productos.filter((p) => p.stock <= 0 && p.manual).map((p) => ({
    productoId: p.productoId, sku: p.sku, nombre: p.nombre, stock: p.stock, costo: p.costo, ...vnrUnitario(p.precio, p.exento, gastoVentaPct, tasaIva), ajuste: 0,
    sinRotacion: p.sinRotacion, manual: p.manual,
  }));
  return {
    // En el detalle: los que llevan ajuste, los sin rotación y los con ajuste manual.
    productos: [...calculados.filter((p) => p.ajuste > 0 || p.sinRotacion || p.manual), ...sinStockConManual],
    totalAutomatico,
    totalManual,
    objetivo: totalAutomatico + totalManual,
    revisados: conStock.length,
  };
}
