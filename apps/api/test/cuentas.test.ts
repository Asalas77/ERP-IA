import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitesAuth } from '../src/auth/limites-auth';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa, Tokens } from './harness';

/** Cuentas: cambio de contraseña, cambio obligatorio, restablecimiento por el administrador e invitaciones con aceptación. */
describe('cuentas', () => {
  let ctx: Contexto;
  let correlativo = 0;
  const correo = () => `cuenta${++correlativo}-${Date.now()}@prueba.test`;
  const TEMPORAL = 'temporal-de-prueba-1';

  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  const login = (email: string, password = CLAVE) => ctx.http<Tokens & { debeCambiarClave: boolean }>('POST', '/auth/login', { cuerpo: { email, password } });
  const rolId = async (token: string, nombre: string) =>
    ((await ctx.http<{ id: string; nombre: string }[]>('GET', '/roles', { token })).cuerpo.find((r) => r.nombre === nombre)!).id;
  const invitarCrudo = async (token: string, email: string, rol = 'Cajero', password = TEMPORAL) =>
    ctx.http('POST', '/usuarios', { token, cuerpo: { nombre: 'Persona Invitada', email, password, rolId: await rolId(token, rol) } });
  const auditoria = async (accion: string, entidadId: string) =>
    (await ctx.db.pg.query(`SELECT cambios FROM audit_logs WHERE accion = $1 AND entidad_id = $2`, [accion, entidadId])).rows;

  describe('cambio de contraseña', () => {
    it('exige la actual y la política, cierra las demás sesiones y devuelve tokens nuevos', async () => {
      const d = await registrarEmpresa(ctx);
      const otra = (await login(d.email)).cuerpo; // otro dispositivo
      const t = d.tokens.accessToken;
      const cambiar = (actual: string, nueva: string, token = t) => ctx.http('POST', '/auth/cambiar-clave', { token, cuerpo: { actual, nueva } });

      const mala = await cambiar('no-es-la-clave', 'nueva-clave-segura-1');
      expect(mala.estado).toBe(400);
      expect(mala.cuerpo.errores.actual).toBeDefined();
      expect((await cambiar(CLAVE, 'corta')).cuerpo.errores.nueva[0]).toMatch(/10 caracteres/);
      expect((await cambiar(CLAVE, CLAVE)).cuerpo.errores.nueva[0]).toMatch(/distinta/);
      expect((await cambiar(CLAVE, d.email.toUpperCase())).cuerpo.errores.nueva[0]).toMatch(/correo/);

      const ok = await cambiar(CLAVE, 'nueva-clave-segura-1');
      expect(ok.estado).toBe(200);
      // Las sesiones anteriores (esta y la del otro dispositivo) dejan de servir.
      expect((await ctx.http('GET', '/auth/yo', { token: t })).estado).toBe(401);
      expect((await ctx.http('GET', '/auth/yo', { token: otra.accessToken })).estado).toBe(401);
      expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: otra.refreshToken } })).estado).toBe(401);
      expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: d.tokens.refreshToken } })).estado).toBe(401);
      // La sesión actual sigue con los tokens nuevos.
      expect((await ctx.http('GET', '/auth/yo', { token: ok.cuerpo.accessToken })).estado).toBe(200);
      expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: ok.cuerpo.refreshToken } })).estado).toBe(200);

      expect((await login(d.email)).estado).toBe(401);
      expect((await login(d.email, 'nueva-clave-segura-1')).estado).toBe(200);
      expect(await auditoria('cambiar_clave', d.yo.usuario.id)).toEqual([{ cambios: { obligatorio: false } }]);
    });

    it('limita los intentos con la contraseña actual incorrecta', async () => {
      const limites = ctx.app.get(LimitesAuth);
      const d = await registrarEmpresa(ctx);
      limites.activo = true;
      try {
        const cuerpo = { actual: 'no-es-la-clave', nueva: 'nueva-clave-segura-1' };
        for (let i = 0; i < 5; i++) expect((await ctx.http('POST', '/auth/cambiar-clave', { token: d.tokens.accessToken, cuerpo })).estado).toBe(400);
        const bloqueado = await ctx.http('POST', '/auth/cambiar-clave', { token: d.tokens.accessToken, cuerpo: { ...cuerpo, actual: CLAVE } });
        expect(bloqueado.estado).toBe(429);
      } finally {
        limites.activo = false;
        limites.reiniciar();
      }
    });
  });

  describe('cambio obligatorio de la contraseña temporal', () => {
    it('la cuenta nueva entra con la temporal y solo puede ver su perfil, cambiar la clave o salir', async () => {
      const admin = await registrarEmpresa(ctx);
      const email = correo();
      expect((await invitarCrudo(admin.tokens.accessToken, email)).estado).toBe(201);

      const l = await login(email, TEMPORAL);
      expect(l.estado).toBe(200);
      expect(l.cuerpo.debeCambiarClave).toBe(true);
      const t = l.cuerpo.accessToken;
      const yo = await ctx.http('GET', '/auth/yo', { token: t });
      expect(yo.estado).toBe(200);
      expect(yo.cuerpo.usuario.debeCambiarClave).toBe(true);
      expect(yo.cuerpo.empresa.id).toBe(admin.tenantId); // la invitación que creó la cuenta se aceptó al entrar

      const bloqueada = await ctx.http('GET', '/sucursales', { token: t });
      expect(bloqueada.estado).toBe(403);
      expect(bloqueada.cuerpo.codigo).toBe('cambio_clave_pendiente');
      expect((await ctx.http('GET', '/auth/invitaciones', { token: t })).estado).toBe(403);
      expect((await ctx.http('POST', '/auth/cambiar-empresa', { token: t, cuerpo: { tenantId: admin.tenantId } })).estado).toBe(403);
      expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: l.cuerpo.refreshToken } })).estado).toBe(200);

      const cambio = await ctx.http('POST', '/auth/cambiar-clave', { token: t, cuerpo: { actual: TEMPORAL, nueva: CLAVE } });
      expect(cambio.estado).toBe(200);
      const t2 = cambio.cuerpo.accessToken;
      expect((await ctx.http('GET', '/sucursales', { token: t2 })).estado).toBe(200);
      expect((await ctx.http('GET', '/auth/yo', { token: t2 })).cuerpo.usuario.debeCambiarClave).toBe(false);
      expect((await login(email)).cuerpo.debeCambiarClave).toBe(false);
    });
  });

  describe('restablecer la contraseña desde la empresa', () => {
    it('genera una temporal legible, cierra las sesiones y obliga a cambiarla', async () => {
      const admin = await registrarEmpresa(ctx);
      const cajero = await invitar(ctx, admin.tokens.accessToken, { rol: 'Cajero' });
      const r = await ctx.http('POST', `/usuarios/${cajero.usuarioId}/restablecer-clave`, { token: admin.tokens.accessToken });
      expect(r.estado).toBe(200);
      expect(r.cuerpo.claveTemporal).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);

      expect((await ctx.http('GET', '/auth/yo', { token: cajero.tokens.accessToken })).estado).toBe(401);
      expect((await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: cajero.tokens.refreshToken } })).estado).toBe(401);
      expect((await login(cajero.email)).estado).toBe(401);
      const l = await login(cajero.email, r.cuerpo.claveTemporal);
      expect(l.cuerpo.debeCambiarClave).toBe(true);
      expect((await ctx.http('GET', '/sucursales', { token: l.cuerpo.accessToken })).estado).toBe(403);
      // La auditoría registra el restablecimiento, nunca la contraseña.
      const filas = await auditoria('restablecer_clave', cajero.usuarioId);
      expect(filas).toHaveLength(1);
      expect(JSON.stringify(filas)).not.toContain(r.cuerpo.claveTemporal);
    });

    it('no se puede si la persona también es parte de otra empresa, ni a uno mismo, ni sin el permiso', async () => {
      const a = await registrarEmpresa(ctx);
      const b = await registrarEmpresa(ctx);
      const email = correo();
      const enA = await invitar(ctx, a.tokens.accessToken, { rol: 'Cajero', email });
      await invitar(ctx, b.tokens.accessToken, { rol: 'Bodega', email });

      const r = await ctx.http('POST', `/usuarios/${enA.usuarioId}/restablecer-clave`, { token: a.tokens.accessToken });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toMatch(/otra empresa/);
      expect((await login(email)).estado).toBe(200); // la contraseña no cambió

      expect((await ctx.http('POST', `/usuarios/${a.yo.usuario.id}/restablecer-clave`, { token: a.tokens.accessToken })).estado).toBe(400);
      // Alguien de otra empresa: no es parte de esta.
      expect((await ctx.http('POST', `/usuarios/${b.yo.usuario.id}/restablecer-clave`, { token: a.tokens.accessToken })).estado).toBe(404);
      const cajero = await invitar(ctx, a.tokens.accessToken, { rol: 'Cajero' });
      expect((await ctx.http('POST', `/usuarios/${a.yo.usuario.id}/restablecer-clave`, { token: cajero.tokens.accessToken })).estado).toBe(403);
    });
  });

  describe('invitaciones', () => {
    it('la respuesta es la misma exista o no la cuenta, y las dos quedan pendientes para la empresa', async () => {
      const a = await registrarEmpresa(ctx);
      const existente = await registrarEmpresa(ctx);
      const nueva = await invitarCrudo(a.tokens.accessToken, correo());
      const conCuenta = await invitarCrudo(a.tokens.accessToken, existente.email);
      expect(conCuenta.estado).toBe(nueva.estado);
      expect(conCuenta.cuerpo).toEqual(nueva.cuerpo);
      expect(conCuenta.cuerpo).toEqual({ mensaje: 'Invitación creada' });

      const pendientes = (await ctx.http('GET', '/usuarios/invitaciones', { token: a.tokens.accessToken })).cuerpo;
      expect(pendientes).toHaveLength(2);
      // Se muestra el nombre con que se invitó, no el de la cuenta.
      expect(pendientes.map((p: { nombre: string }) => p.nombre)).toEqual(['Persona Invitada', 'Persona Invitada']);
      const miembros = (await ctx.http('GET', '/usuarios', { token: a.tokens.accessToken })).cuerpo;
      expect(miembros).toHaveLength(1);
      // La auditoría tampoco dice si la cuenta existía.
      const filas = (await ctx.db.pg.query(`SELECT cambios FROM audit_logs WHERE tenant_id = $1 AND accion = 'invitar'`, [a.tenantId])).rows;
      expect(filas.every((f: { cambios: object }) => !('cuentaExistente' in f.cambios))).toBe(true);
    });

    it('a una cuenta existente: no da acceso ni cambia su clave hasta que la acepta; puede rechazarla', async () => {
      const a = await registrarEmpresa(ctx, { razonSocial: 'Empresa Que Invita SpA' });
      const x = await registrarEmpresa(ctx);
      expect((await invitarCrudo(a.tokens.accessToken, x.email, 'Contador')).estado).toBe(201);

      expect((await login(x.email, TEMPORAL)).estado).toBe(401);
      const lx = await login(x.email);
      expect(lx.cuerpo.debeCambiarClave).toBe(false);
      const tx = lx.cuerpo.accessToken;
      const yo = (await ctx.http('GET', '/auth/yo', { token: tx })).cuerpo;
      expect(yo.empresa.id).toBe(x.tenantId);
      expect(yo.empresas).toHaveLength(1);
      expect(yo.invitacionesPendientes).toBe(1);
      expect((await ctx.http('POST', '/auth/cambiar-empresa', { token: tx, cuerpo: { tenantId: a.tenantId } })).estado).toBe(403);

      const [inv] = (await ctx.http('GET', '/auth/invitaciones', { token: tx })).cuerpo;
      expect(inv).toMatchObject({ empresa: 'Empresa Que Invita SpA', rol: 'Contador', invitadoPor: 'Dueño de Prueba' });
      expect((await ctx.http('POST', `/auth/invitaciones/${inv.id}/rechazar`, { token: tx })).estado).toBe(200);
      expect((await ctx.http('POST', `/auth/invitaciones/${inv.id}/aceptar`, { token: tx })).estado).toBe(404);
      expect((await ctx.http('POST', '/auth/cambiar-empresa', { token: tx, cuerpo: { tenantId: a.tenantId } })).estado).toBe(403);
      expect((await ctx.http('GET', '/usuarios/invitaciones', { token: a.tokens.accessToken })).cuerpo).toEqual([]);

      // Una nueva invitación, aceptada: entra con el rol de la invitación.
      await invitarCrudo(a.tokens.accessToken, x.email, 'Contador');
      const [otra] = (await ctx.http('GET', '/auth/invitaciones', { token: tx })).cuerpo;
      const acepta = await ctx.http('POST', `/auth/invitaciones/${otra.id}/aceptar`, { token: tx });
      expect(acepta.cuerpo).toEqual({ tenantId: a.tenantId });
      const cambio = await ctx.http('POST', '/auth/cambiar-empresa', { token: tx, cuerpo: { tenantId: a.tenantId } });
      expect(cambio.estado).toBe(200);
      expect((await ctx.http('GET', '/auth/yo', { token: cambio.cuerpo.accessToken })).cuerpo.rol.nombre).toBe('Contador');
      expect((await ctx.http('GET', '/usuarios', { token: a.tokens.accessToken })).cuerpo).toHaveLength(2);
    });

    it('la empresa puede cancelar una invitación pendiente', async () => {
      const a = await registrarEmpresa(ctx);
      const x = await registrarEmpresa(ctx);
      await invitarCrudo(a.tokens.accessToken, x.email);
      const [pendiente] = (await ctx.http('GET', '/usuarios/invitaciones', { token: a.tokens.accessToken })).cuerpo;
      expect((await ctx.http('DELETE', `/usuarios/invitaciones/${pendiente.id}`, { token: a.tokens.accessToken })).estado).toBe(200);
      expect((await ctx.http('DELETE', `/usuarios/invitaciones/${pendiente.id}`, { token: a.tokens.accessToken })).estado).toBe(404);
      const tx = (await login(x.email)).cuerpo.accessToken;
      expect((await ctx.http('GET', '/auth/invitaciones', { token: tx })).cuerpo).toEqual([]);
      expect((await ctx.http('POST', `/auth/invitaciones/${pendiente.id}/aceptar`, { token: tx })).estado).toBe(404);
    });

    it('invitar de nuevo una cuenta nueva que nadie ha usado reemplaza la contraseña temporal', async () => {
      const a = await registrarEmpresa(ctx);
      const email = correo();
      await invitarCrudo(a.tokens.accessToken, email, 'Cajero', 'temporal-perdida-1');
      expect((await invitarCrudo(a.tokens.accessToken, email, 'Bodega', 'temporal-nueva-22')).estado).toBe(201);
      expect((await login(email, 'temporal-perdida-1')).estado).toBe(401);
      const l = await login(email, 'temporal-nueva-22');
      expect(l.estado).toBe(200);
      expect((await ctx.http('GET', '/auth/yo', { token: l.cuerpo.accessToken })).cuerpo.rol.nombre).toBe('Bodega');
    });

    it('aislamiento: otra empresa no ve ni cancela las invitaciones, y nadie responde una invitación ajena', async () => {
      const a = await registrarEmpresa(ctx);
      const c = await registrarEmpresa(ctx);
      const x = await registrarEmpresa(ctx);
      const y = await registrarEmpresa(ctx);
      await invitarCrudo(a.tokens.accessToken, x.email);
      const [inv] = (await ctx.http('GET', '/usuarios/invitaciones', { token: a.tokens.accessToken })).cuerpo;

      expect((await ctx.http('GET', '/usuarios/invitaciones', { token: c.tokens.accessToken })).cuerpo).toEqual([]);
      expect((await ctx.http('DELETE', `/usuarios/invitaciones/${inv.id}`, { token: c.tokens.accessToken })).estado).toBe(404);
      expect((await ctx.http('POST', `/auth/invitaciones/${inv.id}/aceptar`, { token: y.tokens.accessToken })).estado).toBe(404);
      expect((await ctx.http('GET', '/auth/invitaciones', { token: y.tokens.accessToken })).cuerpo).toEqual([]);

      // La RLS, directo en la base como erpia_app: con la empresa C fijada no se ve la invitación de A.
      const filas = await ctx.db.transaccion(async (t) => {
        await t.fijarTenant(c.tenantId);
        return t.q(`SELECT id FROM invitaciones`);
      });
      expect(filas).toEqual([]);
      const sinContexto = await ctx.db.transaccion((t) => t.q(`SELECT id FROM invitaciones`));
      expect(sinContexto).toEqual([]);
      // La invitación sigue pendiente para su destinatario.
      expect((await ctx.http('GET', '/auth/invitaciones', { token: x.tokens.accessToken })).cuerpo).toHaveLength(1);
    });
  });
});
