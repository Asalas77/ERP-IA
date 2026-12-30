import { BadRequestException } from '@nestjs/common';

export const MAXIMO_RANGO = 2000;

/** Los códigos entre dos: cada tramo (separado por guiones) es un número, una letra o un texto fijo. «A-01-1» a «A-10-4». */
export function codigosDeRango(desde: string, hasta: string): string[] {
  const a = desde.split('-');
  const b = hasta.split('-');
  const mal = () => new BadRequestException('El rango no calza: usa la misma forma al principio y al final, como A-01-1 y A-10-4');
  if (a.length !== b.length) throw mal();
  let codigos = [''];
  for (const [i, x] of a.entries()) {
    const y = b[i];
    let valores: string[];
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      const [m, n] = [Number(x), Number(y)];
      if (m > n || n - m >= MAXIMO_RANGO) throw mal();
      valores = Array.from({ length: n - m + 1 }, (_, k) => String(m + k).padStart(x.length, '0'));
    } else if (/^[A-ZÑ]$/.test(x) && /^[A-ZÑ]$/.test(y)) {
      if (x > y) throw mal();
      valores = Array.from({ length: y.charCodeAt(0) - x.charCodeAt(0) + 1 }, (_, k) => String.fromCharCode(x.charCodeAt(0) + k));
    } else if (x === y) valores = [x];
    else throw mal();
    codigos = codigos.flatMap((c) => valores.map((v) => (i ? `${c}-${v}` : v)));
    if (codigos.length > MAXIMO_RANGO) throw new BadRequestException(`Son más de ${MAXIMO_RANGO} ubicaciones: hazlo por partes`);
  }
  if (codigos.some((c) => !c || c.length > 20)) throw new BadRequestException('Cada código tiene de 1 a 20 caracteres');
  return codigos;
}
