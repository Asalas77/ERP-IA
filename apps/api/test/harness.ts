import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PGlite } from '@electric-sql/pglite';
import { calcularDv } from '@erpia/dominio';
import { AppModule } from '../src/app.module';
import { Client, Pool } from 'pg';
import { DbService, listarMigraciones, PgliteDb, PostgresDb, prepararEsquema } from '../src/comun/db.service';
import { configurarApp } from '../src/configurar-app';
import { TrabajosWorker } from '../src/trabajos/trabajos.worker';

process.env.JWT_ACCESS_SECRET = 'prueba-acceso-0123456789abcdefghijklmnopq';
process.env.JWT_REFRESH_SECRET = 'prueba-refresco-0123456789abcdefghijklmnop';
process.env.BCRYPT_COST = '4';
process.env.WORKER_ENABLED = 'false';
// Las pruebas hacen muchos logins: los límites de intentos se prueban aparte (test/auth-seguridad.test.ts).
process.env.LIMITES_AUTH = 'off';
process.env.FACTURACION_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
// Las pruebas no salen a internet: el portal de indicadores se simula en test/indicadores.test.ts.
process.env.INDICADORES_URL = 'off';
process.env.API_SII_PLATAFORMA_KEY = 'plataforma-de-prueba';

/** Contraseña de las cuentas que crean las pruebas. */
export const CLAVE = 'clave-de-prueba-123';

export interface Respuesta<T = any> {
  estado: number;
  cuerpo: T;
}
export type Http = <T = any>(metodo: string, ruta: string, opciones?: { cuerpo?: unknown; token?: string; cabeceras?: Record<string, string> }) => Promise<Respuesta<T>>;

/**
 * URL de superusuario de un PostgreSQL real (vacío o de pruebas). Si está definida, cada contexto crea su propia base,
 * aplica infra/db y conecta la API como erpia_app; si no, se usa PGlite en memoria.
 */
const URL_PRUEBAS = process.env.PRUEBAS_DATABASE_URL;
export const conPostgres = Boolean(URL_PRUEBAS);

/** Acceso de superusuario a la base de la prueba (sin RLS ni rol erpia_app). En PGlite es la instancia misma. */
export interface ConsultaSuperusuario {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export type DbPrueba = DbService & { pg: ConsultaSuperusuario };

export interface Contexto {
  app: INestApplication;
  db: DbPrueba;
  http: Http;
  worker: TrabajosWorker;
  cerrar(): Promise<void>;
}

const INFRA_DB = path.resolve(__dirname, '..', '..', '..', 'infra', 'db');

function urlConBase(url: string, base: string, credenciales?: { usuario: string; clave: string }): string {
  const u = new URL(url);
  u.pathname = `/${base}`;
  if (credenciales) {
    u.username = encodeURIComponent(credenciales.usuario);
    u.password = encodeURIComponent(credenciales.clave);
  }
  return u.toString();
}

/** Ejecuta infra/db/00-roles.sql si erpia_app no existe. Los roles son del clúster: varios archivos pueden competir. */
async function asegurarRolApp(admin: Client): Promise<void> {
  const { rows } = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'erpia_app'`);
  if (rows.length) return;
  try {
    await admin.query(fs.readFileSync(path.join(INFRA_DB, '00-roles.sql'), 'utf8'));
  } catch (e) {
    // 42710: el rol ya existe; 23505: otro proceso lo creó al mismo tiempo (choque en pg_authid).
    if (!['42710', '23505'].includes(String((e as { code?: unknown }).code))) throw e;
  }
}

/** Crea una base nueva en el PostgreSQL de PRUEBAS_DATABASE_URL con el rol y las migraciones, igual que scripts/migrate.js. */
async function crearBasePostgres(url: string) {
  const nombre = `erpia_prueba_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    await asegurarRolApp(admin);
    await admin.query(`CREATE DATABASE ${nombre}`);
  } finally {
    await admin.end();
  }

  const borrarBase = async () => {
    const c = new Client({ connectionString: url });
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
    } finally {
      await c.end();
    }
  };

  const urlSuper = urlConBase(url, nombre);
  const migrador = new Client({ connectionString: urlSuper });
  try {
    await migrador.connect();
    await migrador.query(
      'CREATE TABLE schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())',
    );
    // Como scripts/migrate.js: la salud (/salud/lista) lee las migraciones aplicadas con el rol de la API.
    await migrador.query('GRANT SELECT ON schema_migrations TO erpia_app');
    for (const archivo of listarMigraciones()) {
      const sql = fs.readFileSync(path.join(INFRA_DB, 'migrations', archivo), 'utf8');
      await migrador.query('BEGIN');
      try {
        await migrador.query(sql);
        await migrador.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [archivo]);
        await migrador.query('COMMIT');
      } catch (e) {
        await migrador.query('ROLLBACK');
        throw new Error(`La migración ${archivo} falló en PostgreSQL: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    // Una migración que falla no deja la base a medias en el servidor.
    await migrador.end().catch(() => undefined);
    await borrarBase().catch(() => undefined);
    throw e;
  }
  await migrador.end();

  const superusuario = new Pool({ connectionString: urlSuper, max: 2 });
  const db = new PostgresDb(urlConBase(url, nombre, { usuario: 'erpia_app', clave: 'erpia_app' })) as PostgresDb & { pg: ConsultaSuperusuario };
  db.pg = superusuario;
  // Nest ya cierra el pool al cerrar la app; cerrar() lo vuelve a pedir y pg no admite un segundo end().
  const cerrarPool = db.onModuleDestroy.bind(db);
  let cerrado: Promise<void> | undefined;
  db.onModuleDestroy = () => (cerrado ??= cerrarPool());
  return {
    db,
    async borrar() {
      await superusuario.end();
      await borrarBase();
    },
  };
}

/** Solo la base de la prueba (PGlite o PostgreSQL real), con las migraciones aplicadas y sin levantar la API. */
export async function crearBase(): Promise<{ db: DbPrueba; borrar(): Promise<void> }> {
  if (URL_PRUEBAS) return crearBasePostgres(URL_PRUEBAS);
  const pg = new PGlite();
  await prepararEsquema(pg);
  return { db: new PgliteDb(pg), borrar: async () => undefined };
}

/**
 * La API completa, por HTTP, sobre PostgreSQL con las migraciones reales y la RLS activa: PGlite en memoria o, con
 * PRUEBAS_DATABASE_URL, una base propia en un PostgreSQL real que se borra al cerrar.
 */
export async function crearContexto(opciones: { controladores?: Type[] } = {}): Promise<Contexto> {
  const { db, borrar } = await crearBase();
  let app: INestApplication;
  try {
    const modulo = await Test.createTestingModule({ imports: [AppModule], controllers: opciones.controladores ?? [] })
      .overrideProvider(DbService)
      .useValue(db)
      .compile();
    app = modulo.createNestApplication({ logger: false });
    configurarApp(app);
    await app.listen(0, '127.0.0.1');
  } catch (e) {
    // Si la app no arranca, la base de PostgreSQL no queda huérfana en el servidor.
    await db.onModuleDestroy().catch(() => undefined);
    await borrar().catch(() => undefined);
    throw e;
  }
  const base = `${await app.getUrl()}/api`;

  const http: Http = async (metodo, ruta, o = {}) => {
    const res = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.cabeceras },
      body: o.cuerpo === undefined ? undefined : JSON.stringify(o.cuerpo),
    });
    const texto = await res.text();
    return { estado: res.status, cuerpo: texto ? JSON.parse(texto) : undefined };
  };

  return {
    app,
    db,
    http,
    worker: app.get(TrabajosWorker),
    async cerrar() {
      await app.close();
      await db.onModuleDestroy();
      await borrar();
    },
  };
}

let correlativo = 0;

/** Un RUT válido y distinto en cada llamada. */
export function rutDePrueba(): string {
  const cuerpo = 76_000_000 + ++correlativo * 7;
  return `${cuerpo}-${calcularDv(cuerpo)}`;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/** Registra una cuenta con su empresa y devuelve sus tokens y la respuesta de /auth/yo. */
export async function registrarEmpresa(
  ctx: Contexto,
  o: { email?: string; rubro?: string; razonSocial?: string; rut?: string } = {},
) {
  const email = o.email ?? `dueno${++correlativo}@prueba.test`;
  const r = await ctx.http<Tokens>('POST', '/auth/registro', {
    cuerpo: {
      empresa: { rut: o.rut ?? rutDePrueba(), razonSocial: o.razonSocial ?? 'Empresa de Prueba SpA', rubro: o.rubro ?? 'minimarket' },
      usuario: { nombre: 'Dueño de Prueba', email, password: CLAVE },
    },
  });
  if (r.estado !== 201) throw new Error(`El registro falló: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
  const yo = await ctx.http('GET', '/auth/yo', { token: r.cuerpo.accessToken });
  return { email, tokens: r.cuerpo, tenantId: yo.cuerpo.empresa.id as string, yo: yo.cuerpo };
}

/** Contraseña temporal con que `invitar` crea las cuentas nuevas (la persona la cambia a CLAVE al entrar). */
export const CLAVE_TEMPORAL = `${CLAVE}-temporal`;

/**
 * Invita a una persona con un rol (por nombre), completa su ingreso e inicia sesión con ella (contraseña CLAVE):
 * - cuenta nueva: entra con la contraseña temporal y la cambia a CLAVE (cambio obligatorio);
 * - cuenta existente: entra con CLAVE y acepta la invitación pendiente.
 */
export async function invitar(ctx: Contexto, tokenAdmin: string, o: { rol: string; email?: string }) {
  const roles = await ctx.http<{ id: string; nombre: string }[]>('GET', '/roles', { token: tokenAdmin });
  const rol = roles.cuerpo.find((r) => r.nombre === o.rol);
  if (!rol) throw new Error(`No existe el rol ${o.rol}`);
  const email = o.email ?? `persona${++correlativo}@prueba.test`;
  const r = await ctx.http('POST', '/usuarios', {
    token: tokenAdmin,
    cuerpo: { nombre: `${o.rol} de Prueba`, email, password: CLAVE_TEMPORAL, rolId: rol.id },
  });
  if (r.estado !== 201) throw new Error(`La invitación falló: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
  const temporal = await ctx.http<Tokens>('POST', '/auth/login', { cuerpo: { email, password: CLAVE_TEMPORAL } });
  if (temporal.estado === 200) {
    const cambio = await ctx.http('POST', '/auth/cambiar-clave', { token: temporal.cuerpo.accessToken, cuerpo: { actual: CLAVE_TEMPORAL, nueva: CLAVE } });
    if (cambio.estado !== 200) throw new Error(`El cambio de clave falló: ${cambio.estado} ${JSON.stringify(cambio.cuerpo)}`);
  } else {
    const previo = await ctx.http<Tokens>('POST', '/auth/login', { cuerpo: { email, password: CLAVE } });
    const pendientes = await ctx.http<{ id: string }[]>('GET', '/auth/invitaciones', { token: previo.cuerpo.accessToken });
    for (const inv of pendientes.cuerpo) {
      await ctx.http('POST', `/auth/invitaciones/${inv.id}/aceptar`, { token: previo.cuerpo.accessToken });
    }
  }
  const login = await ctx.http<Tokens>('POST', '/auth/login', { cuerpo: { email, password: CLAVE } });
  const yo = await ctx.http('GET', '/auth/yo', { token: login.cuerpo.accessToken });
  return { email, usuarioId: yo.cuerpo.usuario.id as string, tokens: login.cuerpo };
}
