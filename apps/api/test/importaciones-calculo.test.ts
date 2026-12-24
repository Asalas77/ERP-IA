import { describe, expect, it } from 'vitest';
import { cuerpoExportacion } from '../src/facturacion/mapeo';
import { calcularDin, LineaAProrratear, prorratearImportacion, repartir } from '../src/importaciones/prorrateo';

const linea = (valorOrigen: number, valorPesos: number, cantidad: number, peso: number | null = null): LineaAProrratear => ({ valorOrigen, valorPesos, cantidad, peso });

describe('prorrateo de importaciones (hito C7.2)', () => {
  const lineas = [linea(1000, 950_000, 10, 50), linea(3000, 2_850_000, 100, 25), linea(1, 951, 3, 25)];
  const costos = { otrosCargos: 100_001, derechos: 228_057, gastos: 333_333 };
  const suma = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

  it('por valor: reparte según el valor de origen y cuadra al peso', () => {
    const r = prorratearImportacion('valor', lineas, costos);
    expect(r.map((l) => l.costoFob)).toEqual([950_000, 2_850_000, 951]);
    expect(suma(r.map((l) => l.fleteSeguro))).toBe(costos.otrosCargos);
    expect(suma(r.map((l) => l.derechos))).toBe(costos.derechos);
    expect(suma(r.map((l) => l.gastos))).toBe(costos.gastos);
    expect(suma(r.map((l) => l.costoTotal))).toBe(950_000 + 2_850_000 + 951 + 100_001 + 228_057 + 333_333);
    // La línea 2 tiene 3/4 del valor: recibe 3/4 de los gastos (más el residuo, por ser la mayor).
    expect(r[1].gastos).toBe(333_333 - r[0].gastos - r[2].gastos);
    expect(r[0].gastos).toBe(Math.round((333_333 * 1000) / 4001));
    expect(r[0].costoUnitario).toBe(Math.round((r[0].costoTotal / 10) * 10_000) / 10_000);
  });

  it('por cantidad y por peso', () => {
    const c = prorratearImportacion('cantidad', lineas, costos);
    expect(c[0].gastos).toBe(Math.round((333_333 * 10) / 113));
    expect(c[2].gastos).toBe(Math.round((333_333 * 3) / 113));
    expect(suma(c.map((l) => l.costoTotal))).toBe(suma(prorratearImportacion('valor', lineas, costos).map((l) => l.costoTotal)));

    const p = prorratearImportacion('peso', lineas, costos);
    expect(p[0].derechos).toBe(Math.round(228_057 / 2));
    expect(p[2].derechos).toBe(Math.round(228_057 / 4));
    expect(suma(p.map((l) => l.derechos))).toBe(228_057);
    expect(() => prorratearImportacion('peso', [linea(1, 1, 1, null), linea(1, 1, 1, 2)], costos)).toThrow(/peso de cada línea/);
  });

  it('el residuo del redondeo va a la línea de mayor valor', () => {
    expect(repartir(10, [1, 1, 1], 1)).toEqual([3, 4, 3]);
    expect(repartir(7, [0, 0], 0)).toEqual([7, 0]);
  });

  it('calcula la DIN: CIF, derechos del 6 % e IVA del 19 %', () => {
    expect(calcularDin({ fob: 10_000, flete: 800, seguro: 200, tipoCambio: 950, derechosPorcentaje: 6, tasaIva: 19 })).toEqual({
      cif: 11_000, cifPesos: 10_450_000, derechos: 627_000, iva: Math.round((10_450_000 + 627_000) * 0.19),
    });
    expect(calcularDin({ fob: 100, flete: 0, seguro: 0, tipoCambio: null, derechosPorcentaje: 0, tasaIva: 19 })).toMatchObject({ cifPesos: 0, derechos: 0, iva: 0 });
  });
});

describe('cuerpo de la factura de exportación (110)', () => {
  it('arma el bloque de exportación con los montos en moneda de origen y sin RUT del receptor', () => {
    const c = cuerpoExportacion({
      id: 'v1', numero: 7, glosaMoneda: 'DOLAR USA', tipoCambio: 950,
      lineas: [{ descripcion: 'Vino tinto', sku: 'VT-1', unidad: 'UN', cantidad: 12, precioUnitarioOrigen: 8.5 }],
      receptor: { razonSocial: 'Wine Imports LLC', direccion: '100 Main St, Miami', ciudad: 'Miami', email: null, pais: 225, identificadorFiscal: '12-3456789' },
      aduana: {
        modalidad: 1, clausula: 5, totalClausula: 102, via: 1, puertoEmbarque: 906, puertoDesembarque: 141, paisDestino: 225, formaPago: 1,
        flete: null, seguro: 10, totalBultos: 2, tipoBulto: null, pesoBruto: 30, pesoNeto: null, unidadPeso: 6, nombreTransporte: null, condicion: 'credito',
      },
    });
    expect(c.idDoc).toEqual({ tipoDte: 110, formaPago: 2 });
    expect(c.receptor).not.toHaveProperty('rut');
    expect(c.detalle).toEqual([{ nombre: 'Vino tinto', codigoItem: 'VT-1', unidad: 'UN', cantidad: 12, precioUnitario: 8.5, exento: true }]);
    expect(c.exportacion).toMatchObject({
      moneda: 'DOLAR USA', tipoCambio: 950, formaPagoExportacion: 1, extranjero: { numId: '12-3456789', nacionalidad: 225 },
      aduana: {
        codigoModalidadVenta: 1, codigoClausulaVenta: 5, totalClausulaVenta: 102, codigoViaTransporte: 1, codigoPuertoEmbarque: 906, codigoPuertoDesembarque: 141,
        pesoBruto: 30, codigoUnidadPesoBruto: 6, totalItems: 1, totalBultos: 2, montoSeguro: 10, codigoPaisReceptor: 225, codigoPaisDestino: 225,
      },
    });
    expect(c.exportacion.aduana).not.toHaveProperty('montoFlete');
    expect(c.exportacion.aduana).not.toHaveProperty('pesoNeto');
  });
});
