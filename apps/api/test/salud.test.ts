import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Controller, Get } from '@nestjs/common';
import { Publico } from '../src/comun/decoradores';
import { opcionesPool, ordenarMigraciones } from '../src/comun/db.service';
import { LATIDO_WORKER, registrarLatido } from '../src/comun/latido';
import { idDePeticion } from '../src/comun/peticion';
import { LoggerJson, usarLogsJson } from '../src/comun/registro';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

/** Ruta que falla con un error no controlado, para probar la respuesta 500. */
@Controller('prueba-salud')
class RutaQueFalla {
  @Publico()
  @Get('falla')
  falla() {
    throw new Error('detalle interno que no debe llegar al cliente');
  }
}

describe('salud y operación', () => {
  let ctx: Contexto;
  let base: string;

  beforeAll(async () => {
    ctx = await crearContexto({ controladores: [RutaQueFalla] });
    base = `${await ctx.app.getUrl()}/api`;
  });
  afterAll(() => ctx.cerrar());

  it('/salud/lista responde 200 con las verificaciones, sin revelar el motor', async () => {
    const r = await fetch(`${base}/salud/lista`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const cuerpo = await r.json();
    expect(cuerpo).toEqual({
      ok: true,
      verificaciones: {
        baseDeDatos: { ok: true },
        migraciones: { ok: true, pendientes: 0 },
        worker: { ok: true, habilitado: false, atrasados: 0 },
      },
    });
    expect(JSON.stringify(cuerpo)).not.toMatch(/pglite|postgres/i);
  });

  it('/salud/lista responde 503 si hay una migración pendiente', async () => {
    const [{ nombre }] = (await ctx.db.pg.query<{ nombre: string }>('SELECT nombre FROM schema_migrations ORDER BY nombre DESC LIMIT 1')).rows;
    await ctx.db.pg.query('DELETE FROM schema_migrations WHERE nombre = $1', [nombre]);
    try {
      const r = await ctx.http('GET', '/salud/lista');
      expect(r.estado).toBe(503);
      expect(r.cuerpo.ok).toBe(false);
      expect(r.cuerpo.verificaciones.migraciones).toMatchObject({ ok: false, pendientes: 1 });
      // No revela el nombre de la migración.
      expect(JSON.stringify(r.cuerpo)).not.toContain(nombre);
    } finally {
      await ctx.db.pg.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [nombre]);
    }
  });

  it('/salud/lista responde 503 si la cola tiene demasiados trabajos atrasados', async () => {
    const { tenantId } = await registrarEmpresa(ctx);
    await ctx.db.pg.query(
      `INSERT INTO jobs (tenant_id, tipo, ejecutar_en) VALUES ($1, 'prueba-salud', now() - interval '1 hour')`,
      [tenantId],
    );
    process.env.SALUD_MAX_ATRASADOS = '0.5'; // se trunca a 0: un trabajo atrasado basta
    try {
      const r = await ctx.http('GET', '/salud/lista');
      expect(r.estado).toBe(503);
      expect(r.cuerpo.verificaciones.worker).toMatchObject({ ok: false, atrasados: 1 });
    } finally {
      delete process.env.SALUD_MAX_ATRASADOS;
      await ctx.db.pg.query(`DELETE FROM jobs WHERE tipo = 'prueba-salud'`);
    }
  });

  it('con el worker habilitado, /salud/lista informa su último ciclo y falla si se detuvo', async () => {
    process.env.WORKER_ENABLED = 'true';
    try {
      // El harness no arranca el temporizador del worker: se ejecuta un ciclo a mano (el método que llama el temporizador).
      const w = ctx.worker as unknown as { ciclo?: () => Promise<void> };
      await (typeof w.ciclo === 'function' ? w.ciclo() : ctx.worker.procesarPendientes());
      const r = await ctx.http('GET', '/salud/lista');
      expect(r.estado).toBe(200);
      expect(r.cuerpo.verificaciones.worker).toMatchObject({ ok: true, habilitado: true, ultimoCicloHaceSegundos: 0 });

      registrarLatido(LATIDO_WORKER, Date.now() - 10 * 60_000);
      const detenido = await ctx.http('GET', '/salud/lista');
      expect(detenido.estado).toBe(503);
      expect(detenido.cuerpo.verificaciones.worker).toMatchObject({ ok: false, habilitado: true, ultimoCicloHaceSegundos: 600 });
    } finally {
      process.env.WORKER_ENABLED = 'false';
    }
  });

  it('genera un X-Request-Id o devuelve el recibido', async () => {
    const generado = await fetch(`${base}/salud`);
    expect(generado.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);

    const propio = await fetch(`${base}/salud`, { headers: { 'X-Request-Id': 'proxy-abc.123' } });
    expect(propio.headers.get('x-request-id')).toBe('proxy-abc.123');

    // Un id con caracteres no permitidos se reemplaza por uno nuevo.
    const malo = await fetch(`${base}/salud`, { headers: { 'X-Request-Id': 'x'.repeat(200) } });
    expect(malo.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('un error 500 incluye el id de la petición y no el detalle interno', async () => {
    const r = await fetch(`${base}/prueba-salud/falla`, { headers: { 'X-Request-Id': 'id-de-prueba-500' } });
    expect(r.status).toBe(500);
    expect(r.headers.get('x-request-id')).toBe('id-de-prueba-500');
    expect(await r.json()).toEqual({ estado: 500, mensaje: 'Error interno', idPeticion: 'id-de-prueba-500' });
  });

  it('los errores 4xx mantienen su formato, sin idPeticion', async () => {
    const r = await ctx.http('GET', '/usuarios');
    expect(r.estado).toBe(401);
    expect(r.cuerpo.idPeticion).toBeUndefined();
  });
});

describe('piezas de operación', () => {
  it('idDePeticion acepta ids seguros y reemplaza los demás', () => {
    expect(idDePeticion('abc-123')).toBe('abc-123');
    expect(idDePeticion('con\nsalto')).not.toContain('\n');
    expect(idDePeticion(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(idDePeticion(['a', 'b'])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('LoggerJson escribe una línea JSON con nivel, contexto, mensaje y ts', () => {
    const lineas: string[] = [];
    const errores: string[] = [];
    const log = new LoggerJson((l) => lineas.push(l), (l) => errores.push(l));
    log.log('hola', 'Contexto');
    log.error('falló', 'Error: falló\n    at x', 'Errores');
    log.log({ mensaje: 'GET /api/x 200', metodo: 'GET', estado: 200 }, 'Acceso');
    expect(lineas).toHaveLength(2);
    expect(errores).toHaveLength(1);
    for (const l of [...lineas, ...errores]) expect(l.endsWith('\n') && !l.slice(0, -1).includes('\n')).toBe(true);
    const primera = JSON.parse(lineas[0]);
    expect(primera).toMatchObject({ nivel: 'info', contexto: 'Contexto', mensaje: 'hola' });
    expect(Date.parse(primera.ts)).not.toBeNaN();
    expect(JSON.parse(errores[0])).toMatchObject({ nivel: 'error', contexto: 'Errores', mensaje: 'falló', stack: 'Error: falló\n    at x' });
    expect(JSON.parse(lineas[1])).toMatchObject({ nivel: 'info', contexto: 'Acceso', metodo: 'GET', estado: 200 });
  });

  it('LOG_FORMATO decide el formato; por defecto JSON solo en producción', () => {
    expect(usarLogsJson({ NODE_ENV: 'production' })).toBe(true);
    expect(usarLogsJson({ NODE_ENV: 'production', LOG_FORMATO: 'texto' })).toBe(false);
    expect(usarLogsJson({})).toBe(false);
    expect(usarLogsJson({ LOG_FORMATO: 'json' })).toBe(true);
  });

  it('las migraciones con sufijo se ordenan entre las numeradas', () => {
    expect(ordenarMigraciones(['020_c.sql', '019b_b.sql', '019_a.sql', '019a_a.sql', 'README.md', '018_z.sql'])).toEqual([
      '018_z.sql',
      '019_a.sql',
      '019a_a.sql',
      '019b_b.sql',
      '020_c.sql',
    ]);
  });

  it('el pool toma su configuración del entorno, con valores por defecto', () => {
    expect(opcionesPool('postgres://x', {})).toMatchObject({
      max: 10,
      statement_timeout: 60_000,
      idle_in_transaction_session_timeout: 60_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'erpia-api',
    });
    expect(
      opcionesPool('postgres://x', { DB_POOL_MAX: '25', DB_STATEMENT_TIMEOUT_MS: '0', DB_APPLICATION_NAME: 'api-2', DB_CONNECT_TIMEOUT_MS: 'nada' }),
    ).toMatchObject({ max: 25, statement_timeout: 0, application_name: 'api-2', connectionTimeoutMillis: 10_000 });
  });
});
