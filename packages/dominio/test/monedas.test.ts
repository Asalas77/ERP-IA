import { describe, expect, it } from 'vitest';
import { aPesos, datosMoneda, esMoneda, formatearMonedaDominio, MONEDAS_EXTRANJERAS, redondearMoneda, redondearTipoCambio } from '../src';

describe('catálogo de monedas', () => {
  it('trae CLP, USD, EUR y la UF (CLF) con sus decimales', () => {
    expect(datosMoneda('CLP').decimales).toBe(0);
    expect(datosMoneda('USD').decimales).toBe(2);
    expect(datosMoneda('EUR').decimales).toBe(2);
    expect(datosMoneda('CLF')).toMatchObject({ nombre: 'Unidad de fomento', simbolo: 'UF', decimales: 4 });
    expect(MONEDAS_EXTRANJERAS).toEqual(['USD', 'EUR', 'CLF']);
    expect(esMoneda('USD')).toBe(true);
    expect(esMoneda('UF')).toBe(false);
  });
});

describe('aPesos: conversión y redondeo', () => {
  it('multiplica por el tipo de cambio y redondea al peso', () => {
    expect(aPesos(1000, 950)).toBe(950_000);
    expect(aPesos(100, 38_000.1234)).toBe(3_800_012);
    expect(aPesos(1.5, 1)).toBe(2);
    expect(aPesos(0, 950)).toBe(0);
  });

  it('redondea el medio hacia arriba sin errores de coma flotante', () => {
    // 0,5 exacto: sube.
    expect(aPesos(0.05, 10)).toBe(1);
    expect(aPesos(10.25, 950.2)).toBe(9740); // 9739,55
    expect(aPesos(1.005, 1000)).toBe(1005);
    expect(aPesos(2.5, 1)).toBe(3);
    expect(aPesos(0.1 + 0.2, 10)).toBe(3);
  });

  it('en los negativos redondea lejos del cero', () => {
    expect(aPesos(-2.5, 1)).toBe(-3);
    expect(aPesos(-1000, 950)).toBe(-950_000);
  });

  it('exige un tipo de cambio positivo', () => {
    expect(() => aPesos(10, 0)).toThrow(RangeError);
    expect(() => aPesos(10, -1)).toThrow(RangeError);
  });
});

describe('redondeos y formato', () => {
  it('redondea a los decimales de la moneda', () => {
    expect(redondearMoneda(10.005, 'USD')).toBe(10.01);
    expect(redondearMoneda(1.23456, 'CLF')).toBe(1.2346);
    expect(redondearMoneda(1234.5, 'CLP')).toBe(1235);
    expect(redondearTipoCambio(950.1234567)).toBe(950.123457);
  });

  it('formatea con el símbolo y los decimales de cada moneda', () => {
    expect(formatearMonedaDominio(1234.5, 'USD')).toBe('US$ 1.234,50');
    expect(formatearMonedaDominio(1234.56789, 'CLF')).toBe('UF 1.234,5679');
    expect(formatearMonedaDominio(-99.9, 'EUR')).toBe('-€ 99,90');
    expect(formatearMonedaDominio(1234567, 'CLP')).toBe('$1.234.567');
  });
});
