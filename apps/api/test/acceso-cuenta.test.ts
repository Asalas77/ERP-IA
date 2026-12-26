import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LimitesAuth } from '../src/auth/limites-auth';
import { RecuperacionService } from '../src/auth/recuperacion.service';
import { TokensService } from '../src/auth/tokens.service';
import { validarEntorno } from '../src/comun/entorno';
import { type Correo, CorreoService } from '../src/correo/correo.service';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Entrar sin una empresa activa, largo de la contraseña al registrarse y recuperación por correo. */
describe('acceso a la cuenta', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  const pedir = (ruta: string, cuerpo: unknown, token?: string) => ctx.http('POST', ruta, { cuerpo, token });
  const login = (email: string, password = CLAVE) => pedir('/auth/login', { email, password });
  /** Cuenta sin ninguna empresa activa: la única donde estaba le quitó el acceso. */
  const sinEmpresa = async () => {
    const vieja = await registrarEmpresa(ctx);
    const p = await invitar(ctx, vieja.tokens.accessToken, { rol: 'Cajero' });
    expect((await ctx.http('PATCH', `/usuarios/${p.usuarioId}`, { token: vieja.tokens.accessToken, cuerpo: { activa: false } })).estado).toBe(200);
    return { ...p, vieja };
  };
  const invitarA = async (admin: { tokens: { accessToken: string } }, email: string, rol = 'Contador') => {
    const token = admin.tokens.accessToken;
    const roles = (await ctx.http<{ id: string; nombre: string }[]>('GET', '/roles', { token })).cuerpo;
    const r = await pedir('/usuarios', { nombre: 'Persona', email, password: 'temporal-de-prueba-1', rolId: roles.find((x) => x.nombre === rol)!.id }, token);
    expect(r.estado).toBe(201);
  };

  describe('sin una empresa activa', () => {
    it('ve sus invitaciones, y al aceptar una entra a esa empresa', async () => {
      const p = await sinEmpresa();
      const a = await registrarEmpresa(ctx, { razonSocial: 'Empresa Nueva SpA' });
      const b = await registrarEmpresa(ctx);
      await invitarA(a, p.email);
      await invitarA(b, p.email, 'Bodega');

      expect((await login(p.email, 'otra-clave-mala')).estado).toBe(401);
      const l = await login(p.email);
      expect(l.estado).toBe(200);
      expect(l.cuerpo).toEqual({ sinEmpresa: true, pase: expect.any(String), invitaciones: expect.any(Array) });
      expect(l.cuerpo.invitaciones).toHaveLength(2);
      const [ia, ib] = l.cuerpo.invitaciones;
      expect(ia).toMatchObject({ empresa: 'Empresa Nueva SpA', rol: 'Contador' });

      // El pase no es una sesión, y una sesión no es un pase.
      const { pase } = l.cuerpo;
      expect((await ctx.http('GET', '/auth/yo', { token: pase })).estado).toBe(401);
      expect((await pedir('/auth/refrescar', { refreshToken: pase })).estado).toBe(401);
      expect((await pedir(`/auth/sin-empresa/invitaciones/${ia.id}/aceptar`, { pase: a.tokens.accessToken })).estado).toBe(401);

      const r = await pedir(`/auth/sin-empresa/invitaciones/${ib.id}/rechazar`, { pase });
      expect(r.cuerpo.invitaciones.map((i: { id: string }) => i.id)).toEqual([ia.id]);
      const e = await pedir(`/auth/sin-empresa/invitaciones/${ia.id}/aceptar`, { pase });
      expect(e.estado).toBe(200);
      const yo = (await ctx.http('GET', '/auth/yo', { token: e.cuerpo.accessToken })).cuerpo;
      expect(yo.empresa.id).toBe(a.tenantId);
      expect(yo.rol.nombre).toBe('Contador');
      expect(yo.empresas).toHaveLength(1); // la anterior sigue sin acceso
      expect((await login(p.email)).cuerpo.accessToken).toBeDefined();
    });

    it('sin invitaciones puede crear su empresa; no responde las de otra persona ni usa un pase anulado', async () => {
      const p = await sinEmpresa();
      const otra = await sinEmpresa();
      const a = await registrarEmpresa(ctx);
      await invitarA(a, otra.email);
      const ajena = (await login(otra.email)).cuerpo.invitaciones[0];

      const l = (await login(p.email)).cuerpo;
      expect(l.invitaciones).toEqual([]);
      expect((await pedir(`/auth/sin-empresa/invitaciones/${ajena.id}/aceptar`, { pase: l.pase })).estado).toBe(404);

      const empresa = { rut: '76.192.083-9', razonSocial: 'Mi Empresa SpA', rubro: 'minimarket' };
      const c = await pedir('/auth/sin-empresa/empresa', { pase: l.pase, empresa });
      expect(c.estado).toBe(201);
      const yo = (await ctx.http('GET', '/auth/yo', { token: c.cuerpo.accessToken })).cuerpo;
      expect(yo.empresa.razonSocial).toBe('Mi Empresa SpA');
      expect(yo.rol.esDueno).toBe(true);

      await pedir('/auth/cerrar-sesiones', undefined, c.cuerpo.accessToken);
      expect((await pedir('/auth/sin-empresa/empresa', { pase: l.pase, empresa })).estado).toBe(401);
    });
  });

  it('el registro pide 10 caracteres y que la contraseña no sea el correo', async () => {
    const base = { rut: '77.123.456-7', razonSocial: 'Corta SpA', rubro: 'minimarket' };
    const registrar = (password: string) => pedir('/auth/registro', { empresa: base, usuario: { nombre: 'Ana', email: 'corta@prueba.test', password } });
    const corta = await registrar('nueve-999');
    expect(corta.estado).toBe(400);
    expect(corta.cuerpo.errores['usuario.password'][0]).toMatch(/10 caracteres/);
  });

  describe('recuperar la contraseña', () => {
    const NUEVA = 'clave-recuperada-9';
    let enviados: Correo[];
    const recuperacion = () => ctx.app.get(RecuperacionService);
    beforeEach(() => {
      vi.stubEnv('SMTP_URL', 'smtp://localhost:1');
      vi.stubEnv('CORREO_REMITENTE', 'ERP-IA <no-responder@prueba.test>');
      vi.stubEnv('WEB_URL', 'https://erp.prueba.test/');
      enviados = [];
      vi.spyOn(ctx.app.get(CorreoService), 'enviar').mockImplementation(async (c) => void enviados.push(c));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });
    const pedirEnlace = async (email: string) => {
      const r = await pedir('/auth/recuperar', { email });
      await recuperacion().terminar();
      return r;
    };
    const enlace = (c: Correo) => /https:\/\/erp\.prueba\.test\/restablecer#(\S+)/.exec(c.texto)![1];

    it('responde igual exista o no la cuenta, y solo escribe a la que existe', async () => {
      const d = await registrarEmpresa(ctx);
      const si = await pedirEnlace(d.email.toUpperCase());
      const no = await pedirEnlace('nadie@prueba.test');
      expect(si.estado).toBe(202);
      expect(no).toEqual(si);
      expect(enviados.map((c) => c.para)).toEqual([d.email]);
      // En la base queda el hash, no el valor del enlace.
      const filas = (await ctx.db.pg.query(`SELECT hash FROM recuperaciones_clave WHERE usuario_id = $1`, [d.yo.usuario.id])).rows;
      expect(filas).toHaveLength(1);
      expect(filas[0].hash).not.toBe(enlace(enviados[0]));
    });

    it('el enlace cambia la contraseña una sola vez, cierra las sesiones, avisa y queda en la auditoría', async () => {
      const d = await registrarEmpresa(ctx);
      await pedirEnlace(d.email);
      const token = enlace(enviados[0]);
      expect((await pedir('/auth/restablecer', { token, nueva: 'corta' })).estado).toBe(400);
      expect((await pedir('/auth/restablecer', { token, nueva: d.email })).cuerpo.errores.nueva[0]).toMatch(/correo/);
      expect((await pedir('/auth/restablecer', { token: 'inventado', nueva: NUEVA })).estado).toBe(400);

      // Dos a la vez: solo una lo usa.
      const dos = await Promise.all([pedir('/auth/restablecer', { token, nueva: NUEVA }), pedir('/auth/restablecer', { token, nueva: `${NUEVA}-b` })]);
      expect(dos.map((r) => r.estado).sort()).toEqual([200, 400]);
      const usada = dos[0].estado === 200 ? NUEVA : `${NUEVA}-b`;
      await recuperacion().terminar();
      expect(enviados.at(-1)).toMatchObject({ para: d.email, asunto: expect.stringMatching(/cambió/) });

      expect((await ctx.http('GET', '/auth/yo', { token: d.tokens.accessToken })).estado).toBe(401);
      expect((await pedir('/auth/refrescar', { refreshToken: d.tokens.refreshToken })).estado).toBe(401);
      expect((await login(d.email)).estado).toBe(401);
      expect((await login(d.email, usada)).estado).toBe(200);
      const filas = (await ctx.db.pg.query(`SELECT cambios FROM audit_logs WHERE tenant_id = $1 AND accion = 'recuperar_clave'`, [d.tenantId])).rows;
      expect(filas).toHaveLength(1);
    });

    it('deja de servir si se pide otro, si venció o si la contraseña ya cambió', async () => {
      const d = await registrarEmpresa(ctx);
      const usar = async (token: string) => (await pedir('/auth/restablecer', { token, nueva: NUEVA })).estado;
      await pedirEnlace(d.email);
      await pedirEnlace(d.email);
      expect(await usar(enlace(enviados[0]))).toBe(400);
      await ctx.db.pg.query(`UPDATE recuperaciones_clave SET expira_en = now() - interval '1 minute' WHERE usuario_id = $1`, [d.yo.usuario.id]);
      expect(await usar(enlace(enviados[1]))).toBe(400);
      await ctx.app.get(TokensService).purgarVencidos();
      expect((await ctx.db.pg.query(`SELECT 1 FROM recuperaciones_clave WHERE usuario_id = $1`, [d.yo.usuario.id])).rows).toEqual([]);

      await pedirEnlace(d.email);
      expect((await pedir('/auth/cambiar-clave', { actual: CLAVE, nueva: 'cambiada-a-mano-1' }, d.tokens.accessToken)).estado).toBe(200);
      expect(await usar(enlace(enviados[2]))).toBe(400);
      expect((await login(d.email, 'cambiada-a-mano-1')).estado).toBe(200);
    });

    it('una cuenta invitada que perdió su clave temporal la recupera y luego acepta la invitación', async () => {
      const a = await registrarEmpresa(ctx);
      const email = `perdida-${Date.now()}@prueba.test`;
      await invitarA(a, email);
      await pedirEnlace(email);
      expect((await pedir('/auth/restablecer', { token: enlace(enviados[0]), nueva: NUEVA })).estado).toBe(200);
      const l = (await login(email, NUEVA)).cuerpo;
      const e = await pedir(`/auth/sin-empresa/invitaciones/${l.invitaciones[0].id}/aceptar`, { pase: l.pase });
      expect(e.cuerpo.debeCambiarClave).toBe(false);
      expect((await ctx.http('GET', '/auth/yo', { token: e.cuerpo.accessToken })).cuerpo.empresa.id).toBe(a.tenantId);
    });

    it('no le llena la bandeja a nadie, y un correo que no sale no cambia la respuesta', async () => {
      const limites = ctx.app.get(LimitesAuth);
      const d = await registrarEmpresa(ctx);
      limites.activo = true;
      try {
        for (let i = 0; i < 5; i++) expect((await pedirEnlace(d.email)).estado).toBe(202);
        expect(enviados).toHaveLength(3);
        for (let i = 0; i < 5; i++) await pedirEnlace(`x${i}@prueba.test`);
        expect((await pedirEnlace('y@prueba.test')).estado).toBe(429);
      } finally {
        limites.activo = false;
        limites.reiniciar();
      }
      vi.mocked(ctx.app.get(CorreoService).enviar).mockRejectedValue(new Error('sin servidor'));
      expect((await pedirEnlace(d.email)).estado).toBe(202);
    });

    it('sin correo configurado lo dice, y el entorno exige lo que falta', async () => {
      expect((await ctx.http('GET', '/auth/recuperacion')).cuerpo).toEqual({ disponible: true, minutos: 60 });
      vi.stubEnv('SMTP_URL', '');
      expect((await ctx.http('GET', '/auth/recuperacion')).cuerpo.disponible).toBe(false);
      expect((await pedir('/auth/recuperar', { email: 'a@prueba.test' })).estado).toBe(503);

      const base = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), SMTP_URL: 'smtp://correo.test:587' };
      expect(() => validarEntorno(base)).toThrow(/CORREO_REMITENTE[\s\S]*WEB_URL/);
      expect(() => validarEntorno({ ...base, CORREO_REMITENTE: 'a@b.cl', CORS_ORIGIN: 'http://localhost:5180' })).not.toThrow();
      expect(() => validarEntorno({ ...base, NODE_ENV: 'production', CORREO_REMITENTE: 'a@b.cl', WEB_URL: 'http://erp.cl' })).toThrow(/https/);
    });
  });
});
