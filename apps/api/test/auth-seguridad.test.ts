import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LimitesAuth } from '../src/auth/limites-auth';
import { TokensService } from '../src/auth/tokens.service';
import { LimitadorVentana } from '../src/comun/limitador';
import { esRutaImportacion } from '../src/configurar-app';
import { CLAVE, Contexto, crearContexto, registrarEmpresa, rutDePrueba } from './harness';

describe('limitador con ventana deslizante', () => {
  it('cuenta los intentos de la ventana y libera los más antiguos', () => {
    const l = new LimitadorVentana(3, 60_000);
    expect([l.consumir('a', 0), l.consumir('a', 10_000), l.consumir('a', 20_000)]).toEqual([0, 0, 0]);
    expect(l.consumir('a', 30_000)).toBe(30); // el primero sale de la ventana a los 60 s
    expect(l.consumir('b', 30_000)).toBe(0);
    expect(l.consumir('a', 60_000)).toBe(0);
    expect(l.espera('a', 61_000)).toBe(9);
    l.reiniciar('a');
    expect(l.espera('a', 61_000)).toBe(0);
  });
});

describe('seguridad de la autenticación', () => {
  let ctx: Contexto;
  let base: string;
  let limites: LimitesAuth;

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    limites = ctx.app.get(LimitesAuth);
  });
  afterAll(() => ctx.cerrar());
  afterEach(() => {
    limites.activo = false;
    limites.reiniciar();
  });

  const pedir = async (metodo: string, ruta: string, cuerpo?: unknown, crudo?: string) => {
    const res = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { 'content-type': 'application/json' },
      body: crudo ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)),
    });
    const texto = await res.text();
    return { estado: res.status, cuerpo: texto ? JSON.parse(texto) : undefined, encabezados: res.headers };
  };

  describe('límite de intentos', () => {
    it('login: 5 fallidos por correo en 15 minutos dan 429 con Retry-After, aunque la clave sea correcta', async () => {
      const d = await registrarEmpresa(ctx);
      limites.activo = true;
      for (let i = 0; i < 5; i++) {
        expect((await pedir('POST', '/auth/login', { email: d.email, password: 'mala-clave-999' })).estado).toBe(401);
      }
      const r = await pedir('POST', '/auth/login', { email: d.email, password: CLAVE });
      expect(r.estado).toBe(429);
      expect(r.cuerpo).toMatchObject({ estado: 429 });
      expect(r.cuerpo.mensaje).toMatch(/intentos fallidos/);
      expect(Number(r.encabezados.get('retry-after'))).toBeGreaterThan(800);
      // Otro correo, desde la misma IP, sigue pudiendo entrar.
      const otra = await registrarEmpresa(ctx);
      expect((await pedir('POST', '/auth/login', { email: otra.email, password: CLAVE })).estado).toBe(200);
    });

    it('login: un acierto limpia los fallidos del correo', async () => {
      const d = await registrarEmpresa(ctx);
      limites.activo = true;
      for (let i = 0; i < 4; i++) await pedir('POST', '/auth/login', { email: d.email, password: 'mala-clave-999' });
      expect((await pedir('POST', '/auth/login', { email: d.email, password: CLAVE })).estado).toBe(200);
      for (let i = 0; i < 4; i++) expect((await pedir('POST', '/auth/login', { email: d.email, password: 'mala-clave-999' })).estado).toBe(401);
    });

    it('login: más de 10 por minuto desde la misma IP da 429', async () => {
      limites.activo = true;
      const estados: number[] = [];
      for (let i = 0; i < 11; i++) estados.push((await pedir('POST', '/auth/login', { email: `nadie${i}@prueba.test`, password: 'x' })).estado);
      expect(estados.slice(0, 10).every((e) => e === 401)).toBe(true);
      expect(estados[10]).toBe(429);
    });

    it('registro: más de 5 por hora desde la misma IP da 429', async () => {
      limites.activo = true;
      for (let i = 0; i < 5; i++) await registrarEmpresa(ctx);
      const r = await pedir('POST', '/auth/registro', {
        empresa: { rut: rutDePrueba(), razonSocial: 'Una Más SpA', rubro: 'minimarket' },
        usuario: { nombre: 'Otra', email: 'otra-mas@prueba.test', password: CLAVE },
      });
      expect(r.estado).toBe(429);
      expect(Number(r.encabezados.get('retry-after'))).toBeGreaterThan(3000);
    });

    it('refrescar: más de 30 por minuto desde la misma IP da 429', async () => {
      limites.activo = true;
      for (let i = 0; i < 30; i++) expect((await pedir('POST', '/auth/refrescar', { refreshToken: `x${i}` })).estado).toBe(401);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: 'y' })).estado).toBe(429);
    });
  });

  describe('tokens de refresco con rotación', () => {
    it('refrescar rota el token: el nuevo sirve una vez y el anterior ya no', async () => {
      const d = await registrarEmpresa(ctx);
      const r1 = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect(r1.estado).toBe(200);
      expect(r1.cuerpo.refreshToken).not.toBe(d.tokens.refreshToken);
      expect((await ctx.http('GET', '/auth/yo', { token: r1.cuerpo.accessToken })).estado).toBe(200);
      const r2 = await pedir('POST', '/auth/refrescar', { refreshToken: r1.cuerpo.refreshToken });
      expect(r2.estado).toBe(200);

      const filas = await ctx.db.pg.query<{ familia: string; hash: string; usado: boolean }>(
        `SELECT familia, hash, usado_en IS NOT NULL AS usado FROM sesiones_refresco s JOIN usuarios u ON u.id = s.usuario_id
          WHERE u.email = $1 ORDER BY s.creado_en`,
        [d.email],
      ).then((r) => r.rows);
      expect(filas).toHaveLength(3);
      expect(new Set(filas.map((f) => f.familia)).size).toBe(1);
      expect(filas.map((f) => f.usado)).toEqual([true, true, false]);
      // En la base queda solo el hash.
      expect(filas.every((f) => /^[0-9a-f]{64}$/.test(f.hash))).toBe(true);
      expect(JSON.stringify(filas)).not.toContain(r2.cuerpo.refreshToken);
    });

    it('reusar un token ya usado revoca toda la familia y responde 401', async () => {
      const d = await registrarEmpresa(ctx);
      const r1 = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect(r1.estado).toBe(200);
      // Pasado el margen de reintento (30 s), el token viejo ya no se toma por un reintento de red.
      await ctx.db.pg.query(`UPDATE sesiones_refresco SET usado_en = now() - interval '1 minute' WHERE usado_en IS NOT NULL`);
      // El atacante (o una segunda pestaña) usa el token viejo: 401 y se revoca la familia completa...
      const robo = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect(robo.estado).toBe(401);
      // ...así que el token nuevo del dueño legítimo tampoco sirve.
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: r1.cuerpo.refreshToken })).estado).toBe(401);
      const [aud] = await ctx.db.tx(d.tenantId, (q) => q(`SELECT accion FROM audit_logs WHERE accion = 'reutilizacion_token_refresco'`));
      expect(aud).toBeDefined();
      // Otra sesión del mismo usuario (otra familia) sigue viva.
      const login = await pedir('POST', '/auth/login', { email: d.email, password: CLAVE });
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: login.cuerpo.refreshToken })).estado).toBe(200);
    });

    it('un reintento dentro del margen (respuesta perdida por la red) no revoca la sesión', async () => {
      const d = await registrarEmpresa(ctx);
      const r1 = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect(r1.estado).toBe(200);
      const reintento = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect(reintento.estado).toBe(200);
      expect(reintento.cuerpo.refreshToken).not.toBe(r1.cuerpo.refreshToken);
      // Ambos tokens nuevos siguen siendo válidos: no hubo revocación.
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: reintento.cuerpo.refreshToken })).estado).toBe(200);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: r1.cuerpo.refreshToken })).estado).toBe(200);
    });

    it('cerrar sesión revoca el token de este dispositivo, es idempotente y no toca otras sesiones', async () => {
      const d = await registrarEmpresa(ctx);
      const otra = await pedir('POST', '/auth/login', { email: d.email, password: CLAVE });
      const r1 = await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken });
      expect((await pedir('POST', '/auth/cerrar-sesion', { refreshToken: r1.cuerpo.refreshToken })).estado).toBe(204);
      expect((await pedir('POST', '/auth/cerrar-sesion', { refreshToken: r1.cuerpo.refreshToken })).estado).toBe(204);
      expect((await pedir('POST', '/auth/cerrar-sesion', { refreshToken: 'token-que-no-existe' })).estado).toBe(204);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: r1.cuerpo.refreshToken })).estado).toBe(401);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: otra.cuerpo.refreshToken })).estado).toBe(200);
    });

    it('cerrar todas las sesiones revoca todos los tokens de refresco del usuario', async () => {
      const d = await registrarEmpresa(ctx);
      const otra = await pedir('POST', '/auth/login', { email: d.email, password: CLAVE });
      expect((await ctx.http('POST', '/auth/cerrar-sesiones', { token: d.tokens.accessToken })).estado).toBe(204);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: otra.cuerpo.refreshToken })).estado).toBe(401);
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken })).estado).toBe(401);
    });

    it('un token vencido no sirve y la purga lo borra', async () => {
      const d = await registrarEmpresa(ctx);
      await ctx.db.pg.query(
        `UPDATE sesiones_refresco SET expira_en = now() - interval '1 minute'
          WHERE usuario_id = (SELECT id FROM usuarios WHERE email = $1)`,
        [d.email],
      );
      expect((await pedir('POST', '/auth/refrescar', { refreshToken: d.tokens.refreshToken })).estado).toBe(401);
      expect(await ctx.app.get(TokensService).purgarVencidos()).toBeGreaterThanOrEqual(1);
      const { rows } = await ctx.db.pg.query(`SELECT 1 FROM sesiones_refresco WHERE usuario_id = (SELECT id FROM usuarios WHERE email = $1)`, [d.email]);
      expect(rows).toHaveLength(0);
    });
  });

  describe('cabeceras y tamaño del cuerpo', () => {
    it('responde con las cabeceras de seguridad básicas', async () => {
      const r = await pedir('GET', '/salud');
      expect(r.encabezados.get('x-content-type-options')).toBe('nosniff');
      expect(r.encabezados.get('x-frame-options')).toBe('DENY');
      expect(r.encabezados.get('referrer-policy')).toBe('no-referrer');
      expect(r.encabezados.get('x-powered-by')).toBeNull();
      // Strict-Transport-Security solo en producción.
      expect(r.encabezados.get('strict-transport-security')).toBeNull();
    });

    it('fuera de las rutas de importación el cuerpo JSON se limita a 1 MB', async () => {
      const grande = JSON.stringify({ email: 'a@prueba.test', password: 'x'.repeat(1_200_000) });
      const r = await pedir('POST', '/auth/login', undefined, grande);
      expect(r.estado).toBe(413);
      expect(r.cuerpo).toMatchObject({ estado: 413 });
      // En una ruta de importación pasa el parser (y responde según los datos, no por tamaño).
      const d = await registrarEmpresa(ctx);
      const res = await fetch(`${base}/productos/importar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${d.tokens.accessToken}` },
        body: JSON.stringify({ soloValidar: true, filas: [{ nombre: 'x'.repeat(1_200_000), precio: '1' }] }),
      });
      expect(res.status).not.toBe(413);
    });

    it('reconoce las rutas de importación', () => {
      expect(esRutaImportacion('POST', '/api/productos/importar')).toBe(true);
      expect(esRutaImportacion('POST', '/api/impuestos/rcv/compras')).toBe(true);
      expect(esRutaImportacion('POST', '/api/impuestos/rcv/compras/cuadrar')).toBe(false);
      expect(esRutaImportacion('POST', '/api/tesoreria/cuentas/abc/cartolas?x=1')).toBe(true);
      expect(esRutaImportacion('PUT', '/api/presupuestos/abc/lineas')).toBe(true);
      expect(esRutaImportacion('POST', '/api/adjuntos')).toBe(true);
      expect(esRutaImportacion('GET', '/api/productos/importar')).toBe(false);
      expect(esRutaImportacion('POST', '/api/auth/login')).toBe(false);
    });
  });
});
