import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

/**
 * Protección contra SSRF en las llamadas salientes a las conexiones de integración (webhooks, cuadratura).
 *
 * La URL base la escribe cada empresa, así que podría apuntar a la red interna (base de datos, metadatos de la nube,
 * otros servicios). Se rechaza cualquier destino cuya IP sea privada, local o reservada, tanto si viene escrita como
 * literal como si el nombre la resuelve. La revisión se hace en el momento de conectar (opción `lookup` de
 * http.request), con la misma IP con que se abre el socket: así un DNS que cambia de respuesta entre la revisión y la
 * conexión (DNS rebinding) no sirve para saltársela.
 *
 * En desarrollo (NODE_ENV distinto de production) se permiten localhost y 127.0.0.1, que usan los ejemplos y pruebas.
 */

/** El destino resolvió (o es) una IP privada o reservada. */
export class DestinoNoPermitido extends Error {
  override name = 'DestinoNoPermitido';
  constructor(detalle: string) {
    super(`Destino no permitido: ${detalle}`);
  }
}

/** Rangos IPv4 bloqueados: [base, bits]. */
const BLOQUEADOS_V4: [string, number][] = [
  ['0.0.0.0', 8], // "esta red"
  ['10.0.0.0', 8], // privada
  ['100.64.0.0', 10], // NAT de operador
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // enlace local (metadatos de la nube)
  ['172.16.0.0', 12], // privada
  ['192.0.0.0', 24], // asignaciones de protocolo
  ['192.0.2.0', 24], // documentación
  ['192.168.0.0', 16], // privada
  ['198.18.0.0', 15], // pruebas de rendimiento
  ['198.51.100.0', 24], // documentación
  ['203.0.113.0', 24], // documentación
  ['224.0.0.0', 3], // multicast (224/4), reservada (240/4) y difusión
];

const v4ANumero = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);

function v4Bloqueada(ip: string): boolean {
  const n = v4ANumero(ip);
  return BLOQUEADOS_V4.some(([base, bits]) => {
    const tam = 2 ** (32 - bits);
    return Math.floor(n / tam) === Math.floor(v4ANumero(base) / tam);
  });
}

/** IPv6 como 8 grupos de 16 bits (acepta "::" y una IPv4 al final). null si no es válida. */
function v6AGrupos(ip: string): number[] | null {
  let texto = ip.split('%')[0].toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (v4) {
    if (isIP(v4[1]) !== 4) return null;
    const n = v4ANumero(v4[1]);
    texto = `${texto.slice(0, -v4[1].length)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const partes = texto.split('::');
  if (partes.length > 2) return null;
  const izq = partes[0] ? partes[0].split(':') : [];
  const der = partes.length === 2 && partes[1] ? partes[1].split(':') : [];
  const faltan = 8 - izq.length - der.length;
  if (partes.length === 1 ? faltan !== 0 : faltan < 1) return null;
  const grupos = [...izq, ...Array<string>(partes.length === 2 ? faltan : 0).fill('0'), ...der].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return grupos.some(Number.isNaN) ? null : grupos;
}

function v6Bloqueada(ip: string): boolean {
  const g = v6AGrupos(ip);
  if (!g) return true;
  const v4De = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  // ::/96 (no especificada, loopback ::1 y las antiguas "compatibles con IPv4") y ::ffff:0:0/96 (IPv4 mapeadas: se
  // revisa la IPv4 que llevan).
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) {
    if (g[5] === 0) return true; // ::, ::1 y las "compatibles con IPv4" (obsoletas)
    return v4Bloqueada(v4De(g[6], g[7]));
  }
  // 64:ff9b::/96: NAT64, lleva una IPv4 embebida.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Bloqueada(v4De(g[6], g[7]));
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7, única local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10, enlace local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10, sitio local (obsoleta)
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8, multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32, documentación
  return false;
}

/** ¿La IP (v4 o v6) es privada, local o reservada? Lo que no sea una IP válida cuenta como bloqueado. */
export function ipBloqueada(ip: string): boolean {
  const limpia = ip.trim().replace(/^\[|\]$/g, '');
  const tipo = isIP(limpia.split('%')[0]);
  if (tipo === 4) return v4Bloqueada(limpia);
  if (tipo === 6) return v6Bloqueada(limpia);
  return true;
}

const esProduccion = () => process.env.NODE_ENV === 'production';

/** En desarrollo, http(s)://localhost y 127.0.0.1 se permiten sin más revisión. */
export function esLocalDeDesarrollo(url: URL): boolean {
  return !esProduccion() && ['localhost', '127.0.0.1'].includes(url.hostname);
}

/** Host de la URL sin corchetes (las IPv6 literales vienen como "[::1]"). */
const hostDe = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

/**
 * Revisión rápida, sin DNS: protocolo http(s) y, si el host es una IP literal, que no esté bloqueada. El parser de
 * URL ya normaliza las formas raras de escribir una IPv4 ("2130706433", "0x7f.1" → "127.0.0.1").
 */
export function revisarUrlSinDns(valor: string | URL): URL {
  const url = typeof valor === 'string' ? new URL(valor) : valor;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new DestinoNoPermitido(`protocolo ${url.protocol}`);
  if (esLocalDeDesarrollo(url)) return url;
  const host = hostDe(url);
  if (isIP(host) && ipBloqueada(host)) throw new DestinoNoPermitido(`la dirección ${host} es privada o reservada`);
  if (host === 'localhost' || host.endsWith('.localhost')) throw new DestinoNoPermitido(`${host} es local`);
  return url;
}

export type Resolutor = (host: string) => Promise<{ address: string; family: number }[]>;
const resolutorDns: Resolutor = (host) => dns.promises.lookup(host, { all: true });

/**
 * Revisión al guardar la conexión: resuelve el nombre y rechaza si alguna de sus IP está bloqueada. Si el nombre no
 * resuelve (todavía no existe, o no hay red) se acepta: cada envío vuelve a revisar al conectar.
 */
export async function verificarDestino(valor: string, resolver: Resolutor = resolutorDns, esperaMs = 3000): Promise<void> {
  const url = revisarUrlSinDns(valor);
  const host = hostDe(url);
  if (esLocalDeDesarrollo(url) || isIP(host)) return;
  let direcciones: { address: string }[];
  try {
    let temporizador: NodeJS.Timeout | undefined;
    direcciones = await Promise.race([
      resolver(host),
      new Promise<never>((_, mal) => {
        temporizador = setTimeout(() => mal(new Error('tiempo agotado')), esperaMs);
      }),
    ]).finally(() => clearTimeout(temporizador));
  } catch {
    return;
  }
  const mala = direcciones.find((d) => ipBloqueada(d.address));
  if (mala) throw new DestinoNoPermitido(`${host} apunta a ${mala.address}, que es privada o reservada`);
}

/** `lookup` para http.request: resuelve todas las IP y rechaza la conexión si alguna está bloqueada. */
export function crearLookupSeguro(resolver: typeof dns.lookup = dns.lookup): LookupFunction {
  return (host, opciones, callback) => {
    resolver(host, { ...opciones, all: true }, (err, direcciones) => {
      if (err) return callback(err, '', 0);
      const lista = direcciones as unknown as dns.LookupAddress[];
      const mala = lista.find((d) => ipBloqueada(d.address));
      if (mala) return callback(new DestinoNoPermitido(`${host} apunta a ${mala.address}`) as NodeJS.ErrnoException, '', 0);
      if (!lista.length) return callback(Object.assign(new Error(`${host} no resolvió`), { code: 'ENOTFOUND' }), '', 0);
      if (opciones.all) return (callback as unknown as (e: null, d: dns.LookupAddress[]) => void)(null, lista);
      callback(null, lista[0].address, lista[0].family);
    });
  };
}

/** Tamaño máximo de una respuesta remota que se lee (las respuestas esperadas son JSON pequeños). */
const MAXIMO_RESPUESTA = 1024 * 1024;
/** Estados que no admiten cuerpo en un Response. */
const SIN_CUERPO = new Set([101, 103, 204, 205, 304]);

/**
 * Cliente HTTP de las integraciones, con la misma forma que fetch (lo justo que se usa: método, cabeceras, cuerpo de
 * texto y signal). No sigue redirecciones. Revisa el destino en cada conexión.
 */
export async function fetchSeguro(valor: string, init: RequestInit = {}): Promise<Response> {
  const url = revisarUrlSinDns(valor);
  const local = esLocalDeDesarrollo(url);
  const modulo = url.protocol === 'https:' ? https : http;
  const senal = init.signal ?? undefined;
  return new Promise<Response>((resolver, rechazar) => {
    const fallar = (e: unknown) => rechazar(senal?.aborted ? (senal.reason ?? e) : e);
    const req = modulo.request(
      url,
      {
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string> | undefined,
        signal: senal,
        lookup: local ? undefined : crearLookupSeguro(),
        // Sin agente compartido: una conexión reutilizada del pool se saltaría la revisión del lookup.
        agent: false,
      },
      (res) => {
        const partes: Buffer[] = [];
        let total = 0;
        res.on('data', (parte: Buffer) => {
          total += parte.length;
          if (total > MAXIMO_RESPUESTA) req.destroy(new Error('La respuesta del otro sistema es demasiado grande'));
          else partes.push(parte);
        });
        res.on('error', fallar);
        res.on('end', () => {
          const estado = res.statusCode ?? 500;
          const cabeceras = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) cabeceras.set(k, Array.isArray(v) ? v.join(', ') : v);
          }
          try {
            resolver(new Response(SIN_CUERPO.has(estado) ? null : Buffer.concat(partes), { status: Math.min(Math.max(estado, 200), 599), headers: cabeceras }));
          } catch (e) {
            rechazar(e);
          }
        });
      },
    );
    req.on('error', fallar);
    if (init.body !== undefined && init.body !== null) req.write(init.body as string | Buffer);
    req.end();
  });
}

/**
 * Descripción breve de un error de una llamada saliente, para guardar y mostrar al usuario. Nunca incluye el cuerpo
 * de la respuesta remota ni detalles internos: solo el tipo de error.
 */
export function describirErrorSaliente(err: unknown): string {
  if (err instanceof DestinoNoPermitido) return 'destino no permitido';
  const e = err as { name?: string; code?: string } | undefined;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'tiempo agotado';
  if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') return 'error de conexión (no se encontró el servidor)';
  if (e?.code && /^[A-Z_]+$/.test(e.code)) return `error de conexión (${e.code})`;
  return 'error de conexión';
}
