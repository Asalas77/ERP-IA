import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitesAuth } from '../src/auth/limites-auth';
import { base32, codigoDe, desdeBase32, intervaloDe, intervaloDelCodigo } from '../src/auth/totp';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('TOTP', () => {
  // Vector de la RFC 6238 (SHA-1), recortado a 6 dígitos.
  const secreto = base32(Buffer.from('12345678901234567890'));
  it('calcula los códigos de la RFC y va y vuelve de base32', () => {
    expect(desdeBase32(secreto).toString()).toBe('12345678901234567890');
    expect(codigoDe(secreto, intervaloDe(59_000))).toBe('287082');
    expect(codigoDe(secreto, intervaloDe(1_111_111_109_000))).toBe('081804');
  });
  it('acepta un intervalo a cada lado y nunca dos veces', () => {
    const t = 1_111_111_109_000;
    const i = intervaloDe(t);
    expect(intervaloDelCodigo(secreto, codigoDe(secreto, i - 1), 0, t)).toBe(i - 1);
    expect(intervaloDelCodigo(secreto, codigoDe(secreto, i + 1), 0, t)).toBe(i + 1);
    expect(intervaloDelCodigo(secreto, codigoDe(secreto, i - 2), 0, t)).toBeNull();
    expect(intervaloDelCodigo(secreto, codigoDe(secreto, i), i, t)).toBeNull();
  });
});

describe('segundo factor', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  const http = (...a: Parameters<Contexto['http']>) => ctx.http(...a);
  /** Para no esperar 30 segundos entre códigos: se olvida el último usado. */
  const olvidarUltimo = () => ctx.db.pg.query(`UPDATE segundos_factores SET ultimo_intervalo = 0`);
  const codigo = (secreto: string) => codigoDe(secreto, intervaloDe());

  async function activar(token: string) {
    const p = await http('POST', '/auth/segundo-factor/preparar', { token, cuerpo: { password: CLAVE } });
    expect(p.estado).toBe(200);
    expect(p.cuerpo.uri).toContain(`secret=${p.cuerpo.secreto}`);
    const a = await http('POST', '/auth/segundo-factor/activar', { token, cuerpo: { codigo: codigo(p.cuerpo.secreto) } });
    expect(a.estado).toBe(200);
    expect(a.cuerpo.respaldos).toHaveLength(10);
    await olvidarUltimo();
    return { secreto: p.cuerpo.secreto as string, respaldos: a.cuerpo.respaldos as string[] };
  }
  const entrar = (email: string, extra: object = {}) => http('POST', '/auth/login', { cuerpo: { email, password: CLAVE, ...extra } });

  it('pide el código, y el pase sirve una vez y solo para eso', async () => {
    const e = await registrarEmpresa(ctx);
    const { secreto } = await activar(e.tokens.accessToken);
    // El secreto no queda en claro ni en la auditoría.
    const guardado = await ctx.db.pg.query<{ t: string }>(`SELECT secreto_cifrado AS t FROM segundos_factores UNION ALL SELECT cambios::text FROM audit_logs`);
    expect(guardado.rows.some((r) => r.t.includes(secreto))).toBe(false);

    const l = await entrar(e.email);
    expect(l.cuerpo).toMatchObject({ requiereSegundoFactor: true });
    expect(l.cuerpo.accessToken).toBeUndefined();
    const pase = l.cuerpo.pase as string;
    expect((await http('GET', '/auth/yo', { token: pase })).estado).toBe(401);
    expect((await http('POST', '/auth/segundo-factor', { cuerpo: { pase: e.tokens.accessToken, codigo: codigo(secreto) } })).estado).toBe(401);
    expect((await http('POST', '/auth/sin-empresa/empresa', { cuerpo: { pase, empresa: { rut: '76000000-0', razonSocial: 'Otra', rubro: 'minimarket' } } })).estado).not.toBe(201);
    expect((await http('POST', '/auth/refrescar', { cuerpo: { refreshToken: pase } })).estado).toBe(401);

    expect((await http('POST', '/auth/segundo-factor', { cuerpo: { pase, codigo: '000000' } })).estado).toBe(400);
    const ok = await http('POST', '/auth/segundo-factor', { cuerpo: { pase, codigo: codigo(secreto) } });
    expect(ok.estado).toBe(200);
    expect(ok.cuerpo.accessToken).toBeTruthy();
    await olvidarUltimo();
    expect((await http('POST', '/auth/segundo-factor', { cuerpo: { pase, codigo: codigo(secreto) } })).estado).toBe(401);
  });

  it('dos a la vez con el mismo código o respaldo: solo una entra', async () => {
    const e = await registrarEmpresa(ctx);
    const { secreto, respaldos } = await activar(e.tokens.accessToken);
    for (const dato of [{ codigo: codigo(secreto) }, { respaldo: respaldos[0] }]) {
      const pases = await Promise.all([entrar(e.email), entrar(e.email)]);
      const r = await Promise.all(pases.map((p) => http('POST', '/auth/segundo-factor', { cuerpo: { pase: p.cuerpo.pase, ...dato } })));
      expect(r.map((x) => x.estado).sort()).toEqual([200, 400]);
    }
    const estado = await http('GET', '/auth/segundo-factor', { token: e.tokens.accessToken });
    expect(estado.cuerpo).toMatchObject({ activo: true, respaldosRestantes: 9 });
  });

  it('bloquea tras 5 fallos, también con el código correcto', async () => {
    const e = await registrarEmpresa(ctx);
    const { secreto } = await activar(e.tokens.accessToken);
    const limites = ctx.app.get(LimitesAuth);
    limites.reiniciar();
    limites.activo = true;
    try {
      const pase = (await entrar(e.email)).cuerpo.pase;
      const malos = await Promise.all(Array.from({ length: 7 }, () => http('POST', '/auth/segundo-factor', { cuerpo: { pase, codigo: '000000' } })));
      expect(malos.filter((x) => x.estado === 400)).toHaveLength(5);
      expect(malos.filter((x) => x.estado === 429)).toHaveLength(2);
      expect((await http('POST', '/auth/segundo-factor', { cuerpo: { pase, codigo: codigo(secreto) } })).estado).toBe(429);
    } finally {
      limites.activo = false;
      limites.reiniciar();
    }
  });

  it('confía en el equipo hasta que cambia la contraseña; desactivar pide clave y código', async () => {
    const e = await registrarEmpresa(ctx);
    const { secreto } = await activar(e.tokens.accessToken);
    const l = await entrar(e.email);
    const r = await http('POST', '/auth/segundo-factor', { cuerpo: { pase: l.cuerpo.pase, codigo: codigo(secreto), confiar: true } });
    const equipo = r.cuerpo.equipo as string;
    expect(equipo).toBeTruthy();
    expect((await entrar(e.email, { equipo })).cuerpo.accessToken).toBeTruthy();
    expect((await entrar(e.email, { equipo: 'otro' })).cuerpo.requiereSegundoFactor).toBe(true);
    const cambio = await http('POST', '/auth/cambiar-clave', { token: r.cuerpo.accessToken, cuerpo: { actual: CLAVE, nueva: `${CLAVE}-x` } });
    const conNueva = await http('POST', '/auth/login', { cuerpo: { email: e.email, password: `${CLAVE}-x`, equipo } });
    expect(conNueva.cuerpo.requiereSegundoFactor).toBe(true);

    await olvidarUltimo();
    const token = cambio.cuerpo.accessToken;
    expect((await http('POST', '/auth/segundo-factor/desactivar', { token, cuerpo: { password: CLAVE, codigo: codigo(secreto) } })).estado).toBe(400);
    expect((await http('POST', '/auth/segundo-factor/desactivar', { token, cuerpo: { password: `${CLAVE}-x`, codigo: codigo(secreto) } })).estado).toBe(200);
    expect((await http('POST', '/auth/login', { cuerpo: { email: e.email, password: `${CLAVE}-x` } })).cuerpo.accessToken).toBeTruthy();
  });

  it('el rol lo exige: pasado el plazo solo se puede activar; quitarlo respeta las reglas', async () => {
    const e = await registrarEmpresa(ctx);
    const admin = e.tokens.accessToken;
    const cajero = await invitar(ctx, admin, { rol: 'Cajero' });
    const roles = (await http('GET', '/roles', { token: admin })).cuerpo as any[];
    const rol = roles.find((x) => x.nombre === 'Cajero');
    expect((await http('PATCH', `/roles/${rol.id}`, { token: admin, cuerpo: { exigeSegundoFactor: true } })).estado).toBe(200);
    const token = cajero.tokens.accessToken;
    const estado = await http('GET', '/auth/segundo-factor', { token });
    expect(estado.cuerpo).toMatchObject({ activo: false, exigido: true });
    expect(estado.cuerpo.venceGracia).toBeTruthy();
    expect((await http('GET', '/sucursales', { token })).estado).toBe(200);

    await ctx.db.pg.query(`UPDATE membresias SET segundo_factor_desde = now() - interval '8 days' WHERE usuario_id = $1`, [cajero.usuarioId]);
    const bloqueado = await http('GET', '/sucursales', { token });
    expect(bloqueado).toMatchObject({ estado: 403, cuerpo: { codigo: 'segundo_factor_pendiente' } });
    expect((await http('POST', '/auth/cambiar-empresa', { token, cuerpo: { tenantId: e.tenantId } })).estado).toBe(403);
    expect((await http('GET', '/auth/yo', { token })).estado).toBe(200);
    const { secreto } = await activar(token);
    expect((await http('GET', '/sucursales', { token })).estado).toBe(200);
    expect((await http('POST', '/auth/segundo-factor/desactivar', { token, cuerpo: { password: CLAVE, codigo: codigo(secreto) } })).estado).toBe(409);
    // La sesión de antes en otro equipo ya no se renueva.
    expect((await http('GET', '/usuarios', { token: admin })).cuerpo.find((u: any) => u.id === cajero.usuarioId).segundoFactor).toBe(true);

    expect((await http('POST', `/usuarios/${cajero.usuarioId}/quitar-segundo-factor`, { token })).estado).toBe(403);
    expect((await http('POST', `/usuarios/${randomUUID()}/quitar-segundo-factor`, { token: admin })).estado).toBe(404);
    expect((await http('POST', `/usuarios/${cajero.usuarioId}/quitar-segundo-factor`, { token: admin })).estado).toBe(200);
    expect((await http('GET', '/auth/yo', { token })).estado).toBe(401);
    expect((await entrar(cajero.email)).cuerpo.accessToken).toBeTruthy();

    // El dueño se lo puede exigir a sí mismo, y nada más de su rol.
    const dueno = roles.find((x) => x.esDueno);
    expect((await http('PATCH', `/roles/${dueno.id}`, { token: admin, cuerpo: { nombre: 'Jefe' } })).estado).toBe(400);
    expect((await http('PATCH', `/roles/${dueno.id}`, { token: admin, cuerpo: { exigeSegundoFactor: true } })).estado).toBe(200);
  });
});
