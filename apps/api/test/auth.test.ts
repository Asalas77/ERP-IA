import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLAVE, Contexto, crearContexto, registrarEmpresa, rutDePrueba } from './harness';

describe('registro y sesiones', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  it('rechaza un RUT con dígito verificador incorrecto, con el error en el campo', async () => {
    const r = await ctx.http('POST', '/auth/registro', {
      cuerpo: {
        empresa: { rut: '76.086.428-4', razonSocial: 'Mal RUT SpA', rubro: 'minimarket' },
        usuario: { nombre: 'Ana', email: 'ana@prueba.test', password: CLAVE },
      },
    });
    expect(r.estado).toBe(400);
    expect(r.cuerpo.errores['empresa.rut'][0]).toMatch(/RUT inválido/);
  });

  it('crea la empresa con sus roles, la casa matriz y una caja en el modo de su rubro', async () => {
    const d = await registrarEmpresa(ctx, { rubro: 'ferreteria', razonSocial: 'Ferretería Sur Ltda' });
    expect(d.yo.empresa).toMatchObject({
      razonSocial: 'Ferretería Sur Ltda',
      rubro: 'ferreteria',
      ambienteSii: 'certificacion',
      estado: 'puesta_en_marcha',
    });
    expect(d.yo.rol).toMatchObject({ nombre: 'Dueño', esDueno: true });
    expect(d.yo.rol.permisos).toContain('usuarios.gestionar');

    const sucursales = await ctx.http('GET', '/sucursales', { token: d.tokens.accessToken });
    expect(sucursales.cuerpo).toMatchObject([{ nombre: 'Casa matriz', cajas: [{ nombre: 'Caja 1', modoPos: 'meson' }] }]);
    const roles = await ctx.http('GET', '/roles', { token: d.tokens.accessToken });
    expect(roles.cuerpo.map((r: { nombre: string }) => r.nombre)).toEqual(['Dueño', 'Bodega', 'Cajero', 'Contador', 'Encargado']);
  });

  it('no repite correo ni RUT, y un registro fallido no deja nada a medias', async () => {
    const d = await registrarEmpresa(ctx);
    const mismoCorreo = await ctx.http('POST', '/auth/registro', {
      cuerpo: { empresa: { rut: rutDePrueba(), razonSocial: 'Otra SpA', rubro: 'botilleria' }, usuario: { nombre: 'Otro', email: d.email, password: CLAVE } },
    });
    expect(mismoCorreo.estado).toBe(409);

    const mismoRut = await ctx.http('POST', '/auth/registro', {
      cuerpo: { empresa: { rut: d.yo.empresa.rut, razonSocial: 'Otra SpA', rubro: 'botilleria' }, usuario: { nombre: 'Otro', email: 'nuevo@prueba.test', password: CLAVE } },
    });
    expect(mismoRut.estado).toBe(409);
    const login = await ctx.http('POST', '/auth/login', { cuerpo: { email: 'nuevo@prueba.test', password: CLAVE } });
    expect(login.estado).toBe(401);
  });

  it('inicia sesión, refresca y separa los tokens de acceso y de refresco', async () => {
    const d = await registrarEmpresa(ctx);
    expect((await ctx.http('POST', '/auth/login', { cuerpo: { email: d.email, password: 'otra-clave-123' } })).estado).toBe(401);
    expect((await ctx.http('POST', '/auth/login', { cuerpo: { email: 'nadie@prueba.test', password: CLAVE } })).estado).toBe(401);

    const login = await ctx.http('POST', '/auth/login', { cuerpo: { email: d.email.toUpperCase(), password: CLAVE } });
    expect(login.estado).toBe(200);
    const refresco = await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: login.cuerpo.refreshToken } });
    expect(refresco.estado).toBe(200);
    expect((await ctx.http('GET', '/auth/yo', { token: refresco.cuerpo.accessToken })).estado).toBe(200);

    expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: login.cuerpo.accessToken } })).estado).toBe(401);
    expect((await ctx.http('GET', '/auth/yo', { token: login.cuerpo.refreshToken })).estado).toBe(401);
  });

  it('crea una segunda empresa y cambia entre ellas', async () => {
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket Uno SpA' });
    const nueva = await ctx.http('POST', '/empresas', {
      token: d.tokens.accessToken,
      cuerpo: { rut: rutDePrueba(), razonSocial: 'Botillería Dos SpA', rubro: 'botilleria' },
    });
    expect(nueva.estado).toBe(201);
    const yo = await ctx.http('GET', '/auth/yo', { token: nueva.cuerpo.accessToken });
    expect(yo.cuerpo.empresa.razonSocial).toBe('Botillería Dos SpA');
    expect(yo.cuerpo.empresas.map((e: { razonSocial: string }) => e.razonSocial)).toEqual(['Botillería Dos SpA', 'Minimarket Uno SpA']);

    const vuelta = await ctx.http('POST', '/auth/cambiar-empresa', { token: nueva.cuerpo.accessToken, cuerpo: { tenantId: d.tenantId } });
    expect(vuelta.estado).toBe(200);
    expect((await ctx.http('GET', '/auth/yo', { token: vuelta.cuerpo.accessToken })).cuerpo.empresa.id).toBe(d.tenantId);

    const login = await ctx.http('POST', '/auth/login', { cuerpo: { email: d.email, password: CLAVE, tenantId: yo.cuerpo.empresa.id } });
    expect((await ctx.http('GET', '/auth/yo', { token: login.cuerpo.accessToken })).cuerpo.empresa.id).toBe(yo.cuerpo.empresa.id);
  });

  it('no deja cambiar a una empresa ajena', async () => {
    const d = await registrarEmpresa(ctx);
    const otra = await registrarEmpresa(ctx);
    const r = await ctx.http('POST', '/auth/cambiar-empresa', { token: d.tokens.accessToken, cuerpo: { tenantId: otra.tenantId } });
    expect(r.estado).toBe(403);
  });

  it('cerrar sesiones invalida todos los tokens anteriores', async () => {
    const d = await registrarEmpresa(ctx);
    expect((await ctx.http('POST', '/auth/cerrar-sesiones', { token: d.tokens.accessToken })).estado).toBe(204);
    expect((await ctx.http('GET', '/auth/yo', { token: d.tokens.accessToken })).estado).toBe(401);
    expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: d.tokens.refreshToken } })).estado).toBe(401);
    const login = await ctx.http('POST', '/auth/login', { cuerpo: { email: d.email, password: CLAVE } });
    expect((await ctx.http('GET', '/auth/yo', { token: login.cuerpo.accessToken })).estado).toBe(200);
  });

  it('sin token responde 401, y la salud es pública', async () => {
    expect((await ctx.http('GET', '/auth/yo')).estado).toBe(401);
    expect(await ctx.http('GET', '/salud')).toEqual({ estado: 200, cuerpo: { ok: true, baseDeDatos: ctx.db.motor } });
  });
});
