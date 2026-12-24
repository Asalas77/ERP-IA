import { describe, expect, it } from 'vitest';
import { enlaceWhatsapp } from '../src';

describe('enlaceWhatsapp', () => {
  it('reconoce celulares chilenos, con o sin código, y números de otro país', () => {
    for (const t of ['+56 9 1111 2222', '9 1111 2222', '56911112222', '0056 9 1111-2222']) expect(enlaceWhatsapp(t, 'Hola'), t).toBe('https://wa.me/56911112222?text=Hola');
    expect(enlaceWhatsapp('+54 9 11 1234 5678', 'Hola')).toBe('https://wa.me/5491112345678?text=Hola');
    expect(enlaceWhatsapp('911112222', '¿Está listo? $1.000 & más')).toBe('https://wa.me/56911112222?text=%C2%BFEst%C3%A1%20listo%3F%20%241.000%20%26%20m%C3%A1s');
  });
  it('un teléfono fijo, incompleto o vacío no tiene enlace', () => {
    for (const t of ['2 2345 6789', '+56 2 2345 6789', '1111 2222', '', null, undefined]) expect(enlaceWhatsapp(t, 'Hola'), String(t)).toBeNull();
  });
});
