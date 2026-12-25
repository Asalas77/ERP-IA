import { describe, expect, it } from 'vitest';
import { calcularIva, impuestosAdicionales, netoDesdeBruto, ParametrosTributarios, tasaAdicional, tasaEn } from '../src';

const HOY = '2026-12-24';
const una = (tasa: number) => [{ desde: '2014-10-01', tasa }];
const PARAMETROS: ParametrosTributarios = {
  iva: [{ desde: '1990-01-01', tasa: 18 }, { desde: '2003-10-01', tasa: 19 }, { desde: '2030-01-01', tasa: 20.5 }],
  retencionHonorarios: una(15.25),
  derechosAduana: una(6),
  adicionales: [
    { codigo: 24, nombre: 'Licores', tratamiento: 'costo', activo: true, f29: null, tasas: una(31.5) },
    { codigo: 27, nombre: 'Bebidas', tratamiento: 'costo', activo: true, f29: null, tasas: una(10) },
    { codigo: 271, nombre: 'Azucaradas', tratamiento: 'costo', activo: true, f29: null, tasas: una(18) },
    { codigo: 19, nombre: 'Harina', tratamiento: 'anticipo', activo: true, f29: null, tasas: una(12) },
  ],
};

describe('parámetros tributarios', () => {
  it('usa la tasa vigente en la fecha y, antes de la primera, la primera', () => {
    expect(['1980-01-01', '2003-09-30', '2003-10-01', HOY, '2030-01-01'].map((f) => tasaEn(PARAMETROS.iva, f))).toEqual([18, 18, 19, 19, 20.5]);
    expect(() => tasaEn([], HOY)).toThrow();
  });

  it('el neto y el IVA siguen la tasa, también con decimales', () => {
    expect([netoDesdeBruto(1190, 19), netoDesdeBruto(1205, 20.5), netoDesdeBruto(1000, 0)]).toEqual([1000, 1000, 1000]);
    expect([calcularIva(1000, 19), calcularIva(1000, 20.5), calcularIva(1000, 0)]).toEqual([190, 205, 0]);
  });

  it('separa lo que es costo de lo que se descuenta del IVA', () => {
    expect(tasaAdicional(PARAMETROS, 19, 'anticipo', HOY)).toBe(12);
    expect(tasaAdicional(PARAMETROS, 19, 'costo', HOY)).toBe(0);
    expect(tasaAdicional(PARAMETROS, 99, 'costo', HOY)).toBe(0);
    expect(impuestosAdicionales(PARAMETROS, [{ neto: 36000, codigo: 24 }, { neto: 6000, codigo: 271 }, { neto: 5000, codigo: null }, { neto: 10000, codigo: 19 }], HOY)).toEqual({ costo: 12420, anticipo: 1200 });
  });

  it('se calcula sobre la suma de cada impuesto, no línea por línea', () => {
    // 3 líneas de $5 al 10 % son $1,5 → $2; redondeando cada una serían $3.
    expect(impuestosAdicionales(PARAMETROS, [5, 5, 5].map((neto) => ({ neto, codigo: 27 })), HOY).costo).toBe(2);
  });
});
