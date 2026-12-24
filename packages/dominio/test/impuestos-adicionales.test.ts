import { describe, expect, it } from 'vitest';
import { esImpuestoBebidas, impuestoBebidas, tasaImpuestoAdicional } from '../src/catalogo';

describe('impuesto adicional a las bebidas', () => {
  it('da la tasa de cada código y 0 para los que no son de bebidas', () => {
    expect([24, 25, 26, 27, 271].map(tasaImpuestoAdicional)).toEqual([31.5, 20.5, 20.5, 10, 18]);
    expect([19, null, undefined].map(tasaImpuestoAdicional)).toEqual([0, 0, 0]);
    expect(esImpuestoBebidas(18)).toBe(false);
  });

  it('se calcula sobre la suma de cada impuesto, no línea por línea', () => {
    // 3 líneas de $5 al 10 % son $1,5 → $2; redondeando cada una serían $3.
    expect(impuestoBebidas([5, 5, 5].map((neto) => ({ neto, codigo: 27 })))).toBe(2);
    expect(impuestoBebidas([{ neto: 36000, codigo: 24 }, { neto: 6000, codigo: 271 }, { neto: 5000, codigo: null }])).toBe(12420);
  });
});
