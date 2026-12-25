import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FacturacionService } from '../src/facturacion/facturacion.service';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { CLAVE, Contexto, crearContexto, registrarEmpresa, rutDePrueba } from './harness';

/** Escribir un RUT no prueba que sea de uno: lo prueba el SII al aceptar un documento, o el operador de la instalación. */
describe('verificación del RUT de la empresa', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let correlativo = 0;
  type Empresa = { token: string; tenantId: string; rut: string };

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  const registro = (rut: string, extra: Record<string, unknown> = {}) =>
    ctx.http('POST', '/auth/registro', {
      cuerpo: { empresa: { rut, razonSocial: 'Repetida SpA', rubro: 'ferreteria', ...extra }, usuario: { nombre: 'Otra persona', email: `rut${++correlativo}@prueba.test`, password: CLAVE } },
    });
  const nueva = async (rut = rutDePrueba()): Promise<Empresa> => {
    const d = await registrarEmpresa(ctx, { rut, rubro: 'ferreteria' });
    return { token: d.tokens.accessToken, tenantId: d.tenantId, rut: d.yo.empresa.rut };
  };
  const repetida = async (rut: string): Promise<Empresa> => {
    const r = await registro(rut, { confirmaRutRepetido: true });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    const yo = (await ctx.http('GET', '/auth/yo', { token: r.cuerpo.accessToken })).cuerpo;
    return { token: r.cuerpo.accessToken, tenantId: yo.empresa.id, rut };
  };
  const conectar = async (e: Empresa) => {
    await ctx.http('PATCH', '/empresa', { token: e.token, cuerpo: { giro: 'Ferretería' } });
    await ctx.http('PUT', '/facturacion/datos', { token: e.token, cuerpo: { direccion: 'Calle 1', comuna: 'Santiago', ciudad: 'Santiago', actecos: [475201] } });
    return ctx.http('POST', '/facturacion/conectar', { token: e.token });
  };
  const vender = async (e: Empresa) => {
    const [sucursal] = (await ctx.http('GET', '/sucursales', { token: e.token })).cuerpo;
    const cajaId = sucursal.cajas[0].id;
    const p = await ctx.http('POST', '/productos', { token: e.token, cuerpo: { nombre: 'Martillo', precio: 1000 } });
    await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: e.token, cuerpo: { fondoInicial: 0 } });
    const r = await ctx.http('POST', '/ventas', { token: e.token, cuerpo: { id: randomUUID(), cajaId, lineas: [{ productoId: p.cuerpo.id, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 1000 }] } });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
  };
  const verificado = async (e: Empresa) => (await ctx.http('GET', '/empresa', { token: e.token })).cuerpo.rutVerificado;
  const estado = async (e: Empresa) => (await ctx.http('GET', '/facturacion', { token: e.token })).cuerpo;
  const operador = async (e: Empresa) => (await ctx.db.query<{ r: string }>(`SELECT verificar_rut($1, 'operador') AS r`, [e.tenantId]))[0].r;
  const acciones = async (e: Empresa) =>
    (await ctx.db.tx(e.tenantId, (q) => q<{ accion: string }>(`SELECT accion FROM audit_logs WHERE entidad = 'empresa'`))).map((a) => a.accion);

  it('avisa que el RUT está repetido y deja crear la empresa al confirmarlo', async () => {
    const a = await nueva();
    const aviso = await registro(a.rut);
    expect(aviso.estado).toBe(409);
    expect(aviso.cuerpo.rutRepetido).toBe(true);
    const b = await repetida(a.rut);
    expect(b.tenantId).not.toBe(a.tenantId);
    expect([await verificado(a), await verificado(b)]).toEqual([false, false]);
  });

  it('dos registros simultáneos con el mismo RUT no se saltan el aviso', async () => {
    const rut = rutDePrueba();
    const r = await Promise.all([registro(rut), registro(rut)]);
    expect(r.map((x) => x.estado).sort()).toEqual([201, 409]);
  });

  it('el SII acepta un documento: el RUT queda verificado y nadie más puede registrarlo', async () => {
    const a = await nueva();
    const otra = await repetida(a.rut);
    expect((await conectar(a)).estado).toBe(200);
    await vender(a);
    const facturacion = ctx.app.get(FacturacionService);
    expect(await verificado(a)).toBe(false);
    await facturacion.seguimiento(a.tenantId);
    expect(await verificado(a)).toBe(true);
    expect((await estado(a)).rutVerificacion).toBe('verificado');
    expect(await acciones(a)).toContain('verificar_rut');

    const tarde = await registro(a.rut, { confirmaRutRepetido: true });
    expect(tarde.estado).toBe(409);
    expect(tarde.cuerpo.rutRepetido).toBeUndefined();
    expect((await estado(otra)).rutVerificacion).toBe('de_otra');
    expect((await conectar(otra)).cuerpo.mensaje).toMatch(/verificado para otra cuenta/);
    expect(await operador(otra)).toBe('de_otra');
  });

  it('no entrega la llave de una empresa que ya existía en API_SII hasta verificar el RUT', async () => {
    const a = await nueva();
    falsa.empresas.set(a.rut, { rut: a.rut, razonSocial: 'La verdadera' });
    const llaves = falsa.keys.size;
    const r = await conectar(a);
    expect(r.estado).toBe(409);
    expect(r.cuerpo.mensaje).toMatch(/aún no está verificado/);
    expect(falsa.keys.size).toBe(llaves);
    expect(falsa.empresas.get(a.rut)!.razonSocial).toBe('La verdadera');
    expect((await estado(a)).activa).toBe(false);

    expect(await operador(a)).toBe('verificado');
    expect(await operador(a)).toBe('ya_verificado');
    expect((await conectar(a)).estado).toBe(200);
  });

  it('al verificar una empresa, la otra con el mismo RUT deja de facturar', async () => {
    const intrusa = await nueva();
    expect((await conectar(intrusa)).estado).toBe(200);
    const real = await repetida(intrusa.rut);
    expect((await conectar(real)).estado).toBe(409);
    expect(await operador(real)).toBe('verificado');
    expect(await estado(intrusa)).toMatchObject({ activa: false, rutVerificacion: 'de_otra' });
    expect(await acciones(intrusa)).toContain('desconectar_facturacion');
    expect((await conectar(intrusa)).estado).toBe(409);
    expect((await conectar(real)).estado).toBe(200);

    // Si la verificación fue un error, se deshace y el RUT queda libre para la otra.
    await ctx.db.query(`SELECT quitar_verificacion_rut($1)`, [real.tenantId]);
    expect(await estado(real)).toMatchObject({ activa: false, rutVerificacion: 'pendiente' });
    expect((await conectar(real)).estado).toBe(409);
    expect(await operador(intrusa)).toBe('verificado');
  });

  it('un webhook llega a la empresa que tiene el secreto, aunque otra comparta el RUT', async () => {
    const a = await nueva();
    const b = await repetida(a.rut);
    const secretos: string[] = [];
    for (const e of [a, b]) {
      const r = await ctx.http('PUT', '/integraciones/conexiones/crmv', { token: e.token, cuerpo: { urlBase: 'https://crmv.prueba.test/api', activa: true } });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
      secretos.push(r.cuerpo.secreto);
    }
    const enviar = async (secreto: string) => {
      const crudo = '{}';
      const ts = String(Math.floor(Date.now() / 1000));
      const res = await fetch(`${await ctx.app.getUrl()}/api/integracion/v1/webhooks`, {
        method: 'POST', body: crudo,
        headers: {
          'content-type': 'application/json', 'x-integracion-sistema': 'crmv', 'x-integracion-empresa': a.rut, 'x-integracion-evento': 'ping', 'x-integracion-id': randomUUID(),
          'x-integracion-timestamp': ts, 'x-integracion-firma': `v1=${createHmac('sha256', secreto).update(`${ts}.${crudo}`).digest('hex')}`,
        },
      });
      return res.status;
    };
    const recibidos = async (e: Empresa) => (await ctx.db.tx(e.tenantId, (q) => q(`SELECT 1 FROM webhooks_recibidos`))).length;
    expect(await enviar(secretos[1])).toBe(200);
    expect([await recibidos(a), await recibidos(b)]).toEqual([0, 1]);
    expect(await enviar(secretos[0])).toBe(200);
    expect([await recibidos(a), await recibidos(b)]).toEqual([1, 1]);
    expect(await enviar('whsec_otro')).toBe(401);
  });
});
