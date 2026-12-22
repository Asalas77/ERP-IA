import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  crearLookupSeguro,
  describirErrorSaliente,
  DestinoNoPermitido,
  fetchSeguro,
  ipBloqueada,
  revisarUrlSinDns,
  verificarDestino,
} from '../src/integracion/destino-seguro';
import { urlBaseValida } from '../src/integracion/integraciones.service';
import { EntregasService } from '../src/integracion/outbox.service';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

const entornoOriginal = process.env.NODE_ENV;
const enProduccion = () => {
  process.env.NODE_ENV = 'production';
};

afterEach(() => {
  process.env.NODE_ENV = entornoOriginal;
});

describe('IP bloqueadas (SSRF)', () => {
  it('bloquea las IPv4 privadas, locales y reservadas', () => {
    for (const ip of [
      '127.0.0.1', '127.255.255.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.1',
      '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '0.1.2.3', '224.0.0.1', '239.255.255.250',
      '240.0.0.1', '255.255.255.255', '192.0.2.10', '198.18.0.1',
    ]) {
      expect(ipBloqueada(ip), ip).toBe(true);
    }
  });

  it('deja pasar las IPv4 públicas, incluidas las vecinas de los rangos privados', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '11.0.0.1', '223.255.255.255', '200.1.2.3']) {
      expect(ipBloqueada(ip), ip).toBe(false);
    }
  });

  it('bloquea las IPv6 locales y las IPv4 mapeadas a privadas', () => {
    for (const ip of [
      '::1', '::', '[::1]', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'febf::1', 'ff02::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:7f00:1', '::ffff:169.254.169.254', '0:0:0:0:0:ffff:c0a8:101',
      '64:ff9b::10.0.0.1', '::127.0.0.1', '0:0:0:0:0:0:0:1',
    ]) {
      expect(ipBloqueada(ip), ip).toBe(true);
    }
  });

  it('deja pasar las IPv6 públicas y las mapeadas a IPv4 públicas', () => {
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::8.8.8.8']) {
      expect(ipBloqueada(ip), ip).toBe(false);
    }
  });

  it('lo que no es una IP cuenta como bloqueado', () => {
    expect(ipBloqueada('no-es-ip')).toBe(true);
    expect(ipBloqueada('1:2:3')).toBe(true);
  });
});

describe('URL base de una conexión', () => {
  it('rechaza IP literales privadas, también escritas de formas raras', () => {
    enProduccion();
    for (const url of [
      'https://127.0.0.1', 'https://10.0.0.5/api', 'https://[::1]/api', 'https://[::ffff:127.0.0.1]', 'https://[fd00::1]',
      'https://2130706433', 'https://0x7f.1', 'https://169.254.169.254/latest', 'https://0177.0.0.1', 'https://localhost',
      'https://api.localhost',
    ]) {
      expect(urlBaseValida(url), url).toBeNull();
    }
    expect(urlBaseValida('https://8.8.8.8/api')).toBe('https://8.8.8.8/api');
    expect(urlBaseValida('https://crmv.ejemplo.cl/api/')).toBe('https://crmv.ejemplo.cl/api');
  });

  it('en desarrollo permite http://localhost y 127.0.0.1; en producción no', () => {
    expect(urlBaseValida('http://localhost:3100/api')).toBe('http://localhost:3100/api');
    expect(urlBaseValida('http://127.0.0.1:3100')).toBe('http://127.0.0.1:3100');
    expect(urlBaseValida('http://10.0.0.1')).toBeNull();
    expect(urlBaseValida('https://10.0.0.1')).toBeNull();
    expect(urlBaseValida('https://[::1]')).toBeNull();
    enProduccion();
    expect(urlBaseValida('http://localhost:3100/api')).toBeNull();
    expect(urlBaseValida('https://localhost/api')).toBeNull();
    expect(urlBaseValida('https://127.0.0.1/api')).toBeNull();
  });

  it('al guardar resuelve el nombre y rechaza si alguna de sus IP es privada', async () => {
    const resolutor = (ips: string[]) => async () => ips.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    await expect(verificarDestino('https://bueno.ejemplo.cl', resolutor(['200.1.2.3', '2606:4700::1']))).resolves.toBeUndefined();
    await expect(verificarDestino('https://malo.ejemplo.cl', resolutor(['200.1.2.3', '10.0.0.7']))).rejects.toBeInstanceOf(DestinoNoPermitido);
    await expect(verificarDestino('https://malo6.ejemplo.cl', resolutor(['::ffff:192.168.0.1']))).rejects.toBeInstanceOf(DestinoNoPermitido);
    // Un nombre que no resuelve (o un DNS que no contesta) se acepta: cada envío vuelve a revisar al conectar.
    await expect(verificarDestino('https://no-existe.ejemplo.cl', async () => { throw new Error('ENOTFOUND'); })).resolves.toBeUndefined();
    await expect(verificarDestino('https://lento.ejemplo.cl', () => new Promise(() => undefined), 20)).resolves.toBeUndefined();
    await expect(verificarDestino('https://[fe80::1]')).rejects.toBeInstanceOf(DestinoNoPermitido);
    enProduccion();
    await expect(verificarDestino('http://localhost:3000')).rejects.toBeInstanceOf(DestinoNoPermitido);
  });
});

describe('conexión saliente segura', () => {
  let servidor: http.Server;
  let puerto: number;

  beforeAll(async () => {
    servidor = http.createServer((req, res) => {
      if (req.url === '/grande') {
        res.writeHead(200);
        res.end(Buffer.alloc(2 * 1024 * 1024, 97));
        return;
      }
      if (req.url === '/redirige') {
        res.writeHead(302, { location: 'http://169.254.169.254/' });
        res.end();
        return;
      }
      let cuerpo = '';
      req.on('data', (p) => (cuerpo += p));
      req.on('end', () => {
        res.writeHead(201, { 'content-type': 'application/json', 'x-prueba': 'si' });
        res.end(JSON.stringify({ metodo: req.method, cuerpo, firma: req.headers['x-firma'] }));
      });
    });
    await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
    puerto = (servidor.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((ok) => servidor.close(() => ok())));

  it('en desarrollo llega a localhost, con método, cabeceras y cuerpo, y no sigue redirecciones', async () => {
    const res = await fetchSeguro(`http://127.0.0.1:${puerto}/eco`, { method: 'POST', headers: { 'X-Firma': 'v1=abc' }, body: '{"a":1}' });
    expect(res.status).toBe(201);
    expect(res.headers.get('x-prueba')).toBe('si');
    expect(await res.json()).toEqual({ metodo: 'POST', cuerpo: '{"a":1}', firma: 'v1=abc' });
    const r302 = await fetchSeguro(`http://localhost:${puerto}/redirige`);
    expect(r302.status).toBe(302);
  });

  it('corta las respuestas de más de 1 MB', async () => {
    await expect(fetchSeguro(`http://127.0.0.1:${puerto}/grande`)).rejects.toThrow(/demasiado grande/);
  });

  it('en producción no conecta a localhost ni a IP privadas, ni por literal ni por DNS', async () => {
    enProduccion();
    await expect(fetchSeguro(`http://127.0.0.1:${puerto}/eco`)).rejects.toBeInstanceOf(DestinoNoPermitido);
    await expect(fetchSeguro(`http://[::1]:${puerto}/eco`)).rejects.toBeInstanceOf(DestinoNoPermitido);
    // "localhost" no es IP literal: lo frena la revisión al resolver el nombre, justo antes de conectar.
    await expect(fetchSeguro(`http://localhost:${puerto}/eco`)).rejects.toBeInstanceOf(DestinoNoPermitido);
    await expect(fetchSeguro('ftp://ejemplo.cl/')).rejects.toBeInstanceOf(DestinoNoPermitido);
  });

  it('el lookup seguro rechaza si alguna IP resuelta es privada y entrega las demás', async () => {
    const falso = ((_h: string, _o: unknown, cb: (e: null, d: { address: string; family: number }[]) => void) =>
      cb(null, [{ address: '200.1.2.3', family: 4 }, { address: '10.1.1.1', family: 4 }])) as never;
    const lookup = crearLookupSeguro(falso);
    const error = await new Promise((ok) => lookup('x.cl', { all: true }, (e) => ok(e)));
    expect(error).toBeInstanceOf(DestinoNoPermitido);

    const bueno = ((_h: string, _o: unknown, cb: (e: null, d: { address: string; family: number }[]) => void) =>
      cb(null, [{ address: '200.1.2.3', family: 4 }])) as never;
    const una = await new Promise((ok) => crearLookupSeguro(bueno)('x.cl', {}, (e, dir, fam) => ok([e, dir, fam])));
    expect(una).toEqual([null, '200.1.2.3', 4]);
    const todas = await new Promise((ok) => crearLookupSeguro(bueno)('x.cl', { all: true }, (e, dir) => ok([e, dir])));
    expect(todas).toEqual([null, [{ address: '200.1.2.3', family: 4 }]]);
  });

  it('describe los errores sin detalles internos', () => {
    expect(describirErrorSaliente(new DestinoNoPermitido('x'))).toBe('destino no permitido');
    expect(describirErrorSaliente(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe('tiempo agotado');
    expect(describirErrorSaliente(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED' }))).toBe('error de conexión (ECONNREFUSED)');
    expect(describirErrorSaliente(new Error('cualquier cosa con datos'))).toBe('error de conexión');
    expect(revisarUrlSinDns('https://ejemplo.cl').hostname).toBe('ejemplo.cl');
  });
});

describe('integraciones: destino y errores guardados', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  it('no deja guardar una conexión hacia una IP privada', async () => {
    const e = await registrarEmpresa(ctx);
    for (const urlBase of ['https://10.0.0.1/api', 'https://[::ffff:127.0.0.1]/api', 'https://169.254.169.254', 'https://[fd00::1]']) {
      const r = await ctx.http('PUT', '/integraciones/conexiones/inventario', { token: e.tokens.accessToken, cuerpo: { activa: true, urlBase } });
      expect(r.estado, urlBase).toBe(400);
      expect(r.cuerpo.errores.urlBase).toBeDefined();
    }
  });

  it('ultimo_error guarda solo el código o el tipo de error, nunca el cuerpo remoto', async () => {
    const e = await registrarEmpresa(ctx);
    const r = await ctx.http('PUT', '/integraciones/conexiones/inventario', {
      token: e.tokens.accessToken, cuerpo: { activa: true, urlBase: 'https://inventario.prueba.test/api' },
    });
    expect(r.estado).toBe(200);
    const entregas = ctx.app.get(EntregasService);
    const original = entregas.http;
    try {
      entregas.http = async () => new Response('<html>datos internos: clave=123</html>', { status: 500 });
      const ping = await ctx.http('POST', '/integraciones/conexiones/inventario/ping', { token: e.tokens.accessToken });
      await entregas.entregarPendientes(e.tenantId);
      const ev = await ctx.http('GET', '/integraciones/conexiones/inventario/eventos', { token: e.tokens.accessToken });
      const fila = ev.cuerpo.datos.find((x: { id: string }) => x.id === ping.cuerpo.eventoId);
      expect(fila.ultimoError).toBe('HTTP 500');

      entregas.http = async () => {
        throw new DestinoNoPermitido('inventario.prueba.test apunta a 10.0.0.1');
      };
      await ctx.db.tx(e.tenantId, (q) => q(`UPDATE outbox_eventos SET proximo_intento_en = now()`));
      await entregas.entregarPendientes(e.tenantId);
      const ev2 = await ctx.http('GET', '/integraciones/conexiones/inventario/eventos', { token: e.tokens.accessToken });
      expect(ev2.cuerpo.datos.find((x: { id: string }) => x.id === ping.cuerpo.eventoId).ultimoError).toBe('destino no permitido');
    } finally {
      entregas.http = original;
    }
  });
});
