import { describe, expect, it } from 'vitest';
import { calcularCobro, calcularTotales, digitoEan13, leerEtiquetaBalanza, netoDesdeBruto } from '../src';

describe('calcularTotales', () => {
  it('separa neto e IVA desde el total con IVA incluido, como API_SII', () => {
    const t = calcularTotales([
      { cantidad: 2, precioUnitario: 990 },
      { cantidad: 1, precioUnitario: 1690 },
    ], 'boleta', 19);
    expect(t).toMatchObject({ afecto: 3670, exento: 0, total: 3670, neto: 3084, iva: 586, descuento: 0 });
    expect(netoDesdeBruto(119, 19)).toBe(100);
    expect(netoDesdeBruto(1190, 19)).toBe(1000);
  });

  it('redondea líneas por peso y descuentos por porcentaje', () => {
    const t = calcularTotales([
      { cantidad: 0.355, precioUnitario: 11990 },
      { cantidad: 3, precioUnitario: 1000, descuentoPorcentaje: 10 },
      { cantidad: 1, precioUnitario: 500, exento: true },
    ], 'boleta', 19);
    expect(t.lineas).toMatchObject([
      { bruto: 4256, descuento: 0, total: 4256 },
      { bruto: 3000, descuento: 300, total: 2700 },
      { bruto: 500, descuento: 0, total: 500 },
    ]);
    expect(t).toMatchObject({ afecto: 6956, exento: 500, total: 7456, descuento: 300 });
  });

  it('rechaza cantidades y descuentos imposibles', () => {
    expect(() => calcularTotales([{ cantidad: 0, precioUnitario: 1 }], 'boleta', 19)).toThrow(RangeError);
    expect(() => calcularTotales([{ cantidad: 1, precioUnitario: 1, descuentoPorcentaje: 120 }], 'boleta', 19)).toThrow(RangeError);
  });
});

describe('calcularCobro', () => {
  it('redondea solo la parte en efectivo', () => {
    expect(calcularCobro(3673, 0)).toEqual({ efectivoExacto: 3673, efectivoACobrar: 3670, redondeo: -3 });
    expect(calcularCobro(3678, 0)).toEqual({ efectivoExacto: 3678, efectivoACobrar: 3680, redondeo: 2 });
    expect(calcularCobro(3678, 2000)).toEqual({ efectivoExacto: 1678, efectivoACobrar: 1680, redondeo: 2 });
    expect(calcularCobro(3678, 3678)).toEqual({ efectivoExacto: 0, efectivoACobrar: 0, redondeo: 0 });
    expect(() => calcularCobro(1000, 1500)).toThrow(RangeError);
  });
});

describe('leerEtiquetaBalanza', () => {
  const etiqueta = (doce: string) => doce + digitoEan13(doce);

  it('lee el PLU y los gramos o el precio', () => {
    expect(leerEtiquetaBalanza(etiqueta('200012301250'))).toEqual({ codigoProducto: '2000123', valor: 1.25 });
    expect(leerEtiquetaBalanza(etiqueta('200012304990'), 'precio')).toEqual({ codigoProducto: '2000123', valor: 4990 });
  });

  it('rechaza códigos que no son de balanza o con verificador malo', () => {
    expect(leerEtiquetaBalanza('7802100001234')).toBeNull();
    const bueno = etiqueta('200012301250');
    const malo = bueno.slice(0, 12) + ((Number(bueno[12]) + 1) % 10);
    expect(leerEtiquetaBalanza(malo)).toBeNull();
    expect(digitoEan13('400638133393')).toBe(1);
  });
});

describe('calcularTotales en factura', () => {
  it('pasa cada línea a neto y calcula el IVA sobre la suma, como el SII', async () => {
    const { calcularTotales: totales, precioUnitarioNeto, redondear } = await import('../src');
    const lineas = [
      { cantidad: 2, precioUnitario: 990 },
      { cantidad: 1, precioUnitario: 1690 },
      { cantidad: 0.355, precioUnitario: 11990 },
    ];
    const f = totales(lineas, 'factura', 19);
    // Netos de línea: 1980 -> 1664, 1690 -> 1420, 4256 -> 3576.
    expect(f.lineas.map((l) => l.neto)).toEqual([1664, 1420, 3576]);
    expect(f).toMatchObject({ neto: 6660, iva: 1265, exento: 0, total: 7925 });
    expect(totales(lineas, 'boleta', 19).total).toBe(7926);
    // API_SII redondea cantidad x precio unitario: con el precio de 6 decimales vuelve al mismo neto.
    f.lineas.forEach((l, i) => expect(redondear(lineas[i].cantidad * precioUnitarioNeto(l.neto, lineas[i].cantidad))).toBe(l.neto));
  });
});

describe('impuesto adicional de la factura', () => {
  const linea = (precioUnitario: number, impuesto: { codigo: number; tasa: number } | null, exento = false) => ({ cantidad: 2, precioUnitario, impuesto, exento });
  const licor = { codigo: 24, tasa: 31.5 };

  it('se suma al neto y al IVA, sobre la suma de los netos de cada código', () => {
    const t = calcularTotales([linea(1190, licor), linea(595, licor), linea(1190, { codigo: 27, tasa: 10 }), linea(1190, null), linea(500, licor, true)], 'factura', 19);
    expect(t.adicionales).toEqual([{ codigo: 24, tasa: 31.5, base: 3000, monto: 945 }, { codigo: 27, tasa: 10, base: 2000, monto: 200 }]);
    expect(t).toMatchObject({ neto: 7000, exento: 1000, iva: 1330, impuestoAdicional: 1145, total: 10475 });
  });

  it('una boleta no lo cobra aparte', () => {
    expect(calcularTotales([linea(1190, licor)], 'boleta', 19)).toMatchObject({ adicionales: [], impuestoAdicional: 0, total: 2380 });
  });
});
