import { describe, expect, it } from 'vitest';
import { calcularDv, esRutValido, formatearRut, formatearRutParcial, normalizarRut, parsearRut } from '../src';

describe('calcularDv', () => {
  it('calcula dígitos verificadores numéricos, 0 y K', () => {
    expect(calcularDv(76086428)).toBe('5');
    expect(calcularDv(12345678)).toBe('5');
    expect(calcularDv(66666666)).toBe('6');
    expect(calcularDv(14)).toBe('0');
    expect(calcularDv(10000013)).toBe('K');
  });

  it('rechaza cuerpos que no son enteros positivos', () => {
    expect(() => calcularDv(0)).toThrow(RangeError);
    expect(() => calcularDv(12.5)).toThrow(RangeError);
  });
});

describe('parsearRut', () => {
  it('acepta el RUT con o sin puntos y guion, y la k en minúscula', () => {
    expect(parsearRut('76.086.428-5')).toEqual({ cuerpo: 76086428, dv: '5' });
    expect(parsearRut('76086428-5')).toEqual({ cuerpo: 76086428, dv: '5' });
    expect(parsearRut('760864285')).toEqual({ cuerpo: 76086428, dv: '5' });
    expect(parsearRut(' 10.000.013-k ')).toEqual({ cuerpo: 10000013, dv: 'K' });
  });

  it('rechaza un dígito verificador incorrecto o un formato inválido', () => {
    expect(parsearRut('76.086.428-4')).toBeNull();
    expect(parsearRut('')).toBeNull();
    expect(parsearRut('abc')).toBeNull();
    expect(parsearRut('0-0')).toBeNull();
    expect(parsearRut('1234567890-1')).toBeNull();
    expect(esRutValido('12.345.678-5')).toBe(true);
    expect(esRutValido('12.345.678-K')).toBe(false);
  });
});

describe('formatos', () => {
  it('formatea para mostrar y para API_SII', () => {
    const rut = { cuerpo: 76086428, dv: '5' };
    expect(formatearRut(rut)).toBe('76.086.428-5');
    expect(normalizarRut(rut)).toBe('76086428-5');
    expect(formatearRut({ cuerpo: 14, dv: '0' })).toBe('14-0');
  });

  it('formatea mientras se escribe', () => {
    expect(formatearRutParcial('')).toBe('');
    expect(formatearRutParcial('7')).toBe('7');
    expect(formatearRutParcial('76')).toBe('7-6');
    expect(formatearRutParcial('760864285')).toBe('76.086.428-5');
    expect(formatearRutParcial('76.086.428-5')).toBe('76.086.428-5');
    expect(formatearRutParcial('10000013k')).toBe('10.000.013-K');
    expect(formatearRutParcial('1k0')).toBe('1-0');
    expect(formatearRutParcial('k')).toBe('');
  });
});
