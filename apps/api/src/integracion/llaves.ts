import { createHash, randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

const PREFIJO = 'erpia_live_';
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const FORMATO = /^erpia_live_[0-9A-Za-z]{40}$/;

/** Llave nueva: "erpia_live_" + 40 caracteres base62 al azar (sin sesgo: se descartan los bytes >= 248). */
export function generarLlave(): { llave: string; prefijo: string; hash: string } {
  let cuerpo = '';
  while (cuerpo.length < 40) {
    for (const b of randomBytes(64)) {
      if (b < 248 && cuerpo.length < 40) cuerpo += BASE62[b % 62];
    }
  }
  const llave = PREFIJO + cuerpo;
  return { llave, prefijo: cuerpo.slice(0, 8), hash: hashLlave(llave) };
}

export const hashLlave = (llave: string) => createHash('sha256').update(llave, 'utf8').digest('hex');
export const formatoLlaveValido = (llave: string) => FORMATO.test(llave);

/** Secreto de firma de webhooks: 32 bytes al azar en hexadecimal. */
export const generarSecreto = () => `whsec_${randomBytes(32).toString('hex')}`;

/** IP sin el prefijo IPv4-mapeado de IPv6 ("::ffff:10.0.0.1" → "10.0.0.1"). */
export function normalizarIp(ip: string | undefined): string {
  const limpia = (ip ?? '').trim();
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(limpia) ? limpia.slice(7) : limpia;
}

/** Valida una IP sola o un rango CIDR (IPv4 o IPv6). */
export function esIpOCidr(valor: string): boolean {
  const [ip, bits, ...resto] = valor.trim().split('/');
  const tipo = isIP(ip);
  if (!tipo || resto.length) return false;
  if (bits === undefined) return true;
  if (!/^\d{1,3}$/.test(bits)) return false;
  return Number(bits) <= (tipo === 4 ? 32 : 128);
}

/** ¿La IP de origen está en la lista? Lista vacía: se acepta cualquiera. */
export function ipPermitida(ip: string | undefined, lista: readonly string[]): boolean {
  if (!lista.length) return true;
  const origen = normalizarIp(ip);
  const tipoOrigen = isIP(origen);
  if (!tipoOrigen) return false;
  const bloque = new BlockList();
  for (const entrada of lista) {
    if (!esIpOCidr(entrada)) continue;
    const [base, bits] = entrada.trim().split('/');
    const tipo = isIP(base) === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) bloque.addAddress(base, tipo);
    else bloque.addSubnet(base, Number(bits), tipo);
  }
  return bloque.check(origen, tipoOrigen === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Límite de peticiones por llave con una ventana fija de 60 segundos, en memoria. Con varias instancias de la API el
 * límite es por instancia (cada una lleva su propia cuenta), así que el total puede llegar a N veces el límite.
 */
export class LimitadorPorMinuto {
  private readonly ventanas = new Map<string, { inicio: number; usadas: number }>();

  /** Devuelve 0 si la petición pasa, o los segundos que faltan para que se abra la próxima ventana. */
  consumir(llaveId: string, limite: number, ahora = Date.now()): number {
    let v = this.ventanas.get(llaveId);
    if (!v || ahora - v.inicio >= 60_000) {
      v = { inicio: ahora, usadas: 0 };
      this.ventanas.set(llaveId, v);
      if (this.ventanas.size > 10_000) this.limpiar(ahora);
    }
    if (v.usadas >= limite) return Math.max(1, Math.ceil((v.inicio + 60_000 - ahora) / 1000));
    v.usadas++;
    return 0;
  }

  private limpiar(ahora: number) {
    for (const [id, v] of this.ventanas) if (ahora - v.inicio >= 60_000) this.ventanas.delete(id);
  }
}
