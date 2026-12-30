import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Códigos de 6 dígitos de una app (TOTP, RFC 6238): SHA-1, 30 segundos y una ventana de un intervalo a cada lado. */
export const INTERVALO_S = 30;
const DIGITOS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(datos: Buffer): string {
  let bits = 0;
  let valor = 0;
  let salida = '';
  for (const byte of datos) {
    valor = ((valor << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      salida += BASE32[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) salida += BASE32[(valor << (5 - bits)) & 31];
  return salida;
}

export function desdeBase32(texto: string): Buffer {
  let bits = 0;
  let valor = 0;
  const salida: number[] = [];
  for (const c of texto.toUpperCase().replace(/[=\s]/g, '')) {
    const i = BASE32.indexOf(c);
    if (i < 0) throw new Error('Secreto con un formato desconocido');
    valor = ((valor << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      salida.push((valor >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(salida);
}

export const secretoNuevo = () => base32(randomBytes(20));

export const intervaloDe = (ms: number = Date.now()) => Math.floor(ms / 1000 / INTERVALO_S);

export function codigoDe(secreto: string, intervalo: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(intervalo));
  const h = createHmac('sha1', desdeBase32(secreto)).update(contador).digest();
  const n = h.readUInt32BE(h[h.length - 1] & 0x0f) & 0x7fffffff;
  return String(n % 10 ** DIGITOS).padStart(DIGITOS, '0');
}

/** El intervalo del código, si es válido y posterior al último usado; si no, null. Recorre los tres y compara en tiempo constante. */
export function intervaloDelCodigo(secreto: string, codigo: string, ultimoUsado: number, ms: number = Date.now()): number | null {
  const dado = Buffer.from(codigo);
  const ahora = intervaloDe(ms);
  let encontrado: number | null = null;
  for (const i of [ahora - 1, ahora, ahora + 1]) {
    const esperado = Buffer.from(codigoDe(secreto, i));
    if (dado.length === esperado.length && timingSafeEqual(dado, esperado) && i > ultimoUsado) encontrado = i;
  }
  return encontrado;
}
