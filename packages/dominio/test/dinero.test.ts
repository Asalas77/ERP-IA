import { describe, expect, it } from 'vitest';
import { formatearPesos, redondearEfectivo } from '../src';

describe('redondearEfectivo (Ley 20.956)', () => {
  it('baja cuando termina en 1 a 5 y sube cuando termina en 6 a 9', () => {
    expect(redondearEfectivo(1230)).toBe(1230);
    expect(redondearEfectivo(1231)).toBe(1230);
    expect(redondearEfectivo(1235)).toBe(1230);
    expect(redondearEfectivo(1236)).toBe(1240);
    expect(redondearEfectivo(1239)).toBe(1240);
    expect(redondearEfectivo(0)).toBe(0);
    expect(redondearEfectivo(5)).toBe(0);
    expect(redondearEfectivo(6)).toBe(10);
  });

  it('rechaza montos negativos o con decimales', () => {
    expect(() => redondearEfectivo(-10)).toThrow(RangeError);
    expect(() => redondearEfectivo(10.5)).toThrow(RangeError);
  });
});

describe('formatearPesos', () => {
  it('agrupa miles con puntos', () => {
    expect(formatearPesos(0)).toBe('$0');
    expect(formatearPesos(990)).toBe('$990');
    expect(formatearPesos(1234567)).toBe('$1.234.567');
    expect(formatearPesos(-1500)).toBe('-$1.500');
    expect(formatearPesos(1499.6)).toBe('$1.500');
  });
});
