import * as fs from 'node:fs';
import * as path from 'node:path';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import type { PGlite } from '@electric-sql/pglite';
import { Pool, type PoolConfig, types } from 'pg';
import { limiteDe } from '../permisos/sucursales';
import { abrirContexto, antesDeConfirmar, compartir, contextoDe, type ContextoTx, transaccionCompartida } from './contexto-tx';

export type Q = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;

/**
 * Ejecuta `fn` con cada elemento, uno después del otro. Dentro de una transacción hay una sola conexión: con Promise.all
 * las consultas igual esperarían su turno, y `pg` dejará de aceptarlo en su versión 9.
 */
export async function enOrden<T, R>(elementos: readonly T[], fn: (elemento: T) => Promise<R>): Promise<R[]> {
  const resultados: R[] = [];
  for (const x of elementos) resultados.push(await fn(x));
  return resultados;
}

export interface Transaccion {
  q: Q;
  /** Fija la empresa de la transacción: desde ese momento la RLS solo deja ver y escribir sus filas. */
  fijarTenant(tenantId: string): Promise<void>;
}

/** Códigos de Postgres que se resuelven repitiendo la transacción completa: deadlock y fallo de serialización. */
export const CODIGOS_REINTENTABLES = ['40P01', '40001'];
const MAX_INTENTOS = 3;

export function esReintentable(e: unknown): boolean {
  return typeof e === 'object' && e !== null && CODIGOS_REINTENTABLES.includes(String((e as { code?: unknown }).code));
}

/**
 * Ejecuta `fn` y, si falla por deadlock (40P01) o por serialización (40001), la repite hasta `intentos` veces con una
 * espera aleatoria corta para que las transacciones en conflicto no vuelvan a chocar al mismo tiempo. Postgres ya
 * revirtió la transacción fallida, así que repetirla completa es seguro siempre que `fn` no haga nada fuera de la base
 * antes del commit (las llamadas a API_SII, webhooks y correos van después de la transacción).
 */
export async function conReintento<T>(
  fn: () => Promise<T>,
  opciones: { intentos?: number; esperar?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const intentos = opciones.intentos ?? MAX_INTENTOS;
  const esperar = opciones.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let intento = 1; ; intento++) {
    try {
      return await fn();
    } catch (e) {
      if (intento >= intentos || !esReintentable(e)) throw e;
      await esperar(10 + Math.floor(Math.random() * 40 * intento));
    }
  }
}

const INFRA_DB = path.resolve(__dirname, '..', '..', '..', '..', 'infra', 'db');
/** De paso trae los eventos que a alguien le interesan (ver contexto-tx.ts). */
const FIJAR_TENANT = `SELECT set_config('app.tenant_id', $1::text, true), (SELECT t.eventos_avisar FROM tenants t WHERE t.id = $1::text::uuid) AS eventos`;

/**
 * Acceso a PostgreSQL. Todo lo que toca datos de una empresa pasa por `tx(tenantId, ...)`, que fija app.tenant_id
 * en la transacción para que la Row Level Security aísle los datos.
 *
 * Dentro de una transacción se usa solo el `q` recibido. Volver a llamar al DbService ahí abre otra conexión
 * (con Postgres) o se bloquea (con PGlite, que tiene una sola).
 */
export abstract class DbService implements OnModuleDestroy {
  abstract readonly motor: 'postgres' | 'pglite';

  /** Una sentencia, sin transacción ni empresa. Solo para tablas sin RLS: tenants, usuarios, membresias y jobs. */
  abstract query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;

  /** Transacción que empieza sin empresa: alta de una empresa nueva y trabajos del sistema. */
  abstract transaccion<T>(fn: (t: Transaccion) => Promise<T>): Promise<T>;

  abstract onModuleDestroy(): Promise<void>;

  /**
   * Transacción dentro de una empresa. Si Postgres la aborta por deadlock o serialización, se repite completa (hasta 3
   * intentos): `fn` debe poder ejecutarse de nuevo, sin efectos fuera de la base antes del commit.
   */
  tx<T>(tenantId: string, fn: (q: Q) => Promise<T>): Promise<T> {
    const compartida = transaccionCompartida(tenantId);
    if (compartida) return fn(compartida);
    return conReintento(() =>
      this.transaccion(async (t) => {
        await t.fijarTenant(tenantId);
        const limite = limiteDe(tenantId);
        // Como parámetro y solo de esta transacción: no queda en la conexión del pool.
        if (limite) await t.q(`SELECT set_config('app.sucursales', $1, true)`, [limite]);
        const resultado = await fn(t.q);
        await antesDeConfirmar(t.q);
        return resultado;
      }),
    );
  }

  /**
   * Una sola transacción para varias operaciones: mientras corre `fn`, cada `tx` de esta empresa que abra cualquier servicio va
   * dentro de ella, y si algo falla se deshace todo. Lo usa la API de integración, para que lo escrito y la respuesta que se
   * guarda para no repetirlo queden juntos. Las operaciones van de a una, y ninguna puede hablar con servicios externos.
   */
  txUnida<T>(tenantId: string, fn: (q: Q) => Promise<T>, contexto: Pick<ContextoTx, 'llave'> = {}): Promise<T> {
    return this.tx(tenantId, async (q) => {
      Object.assign(contextoDe(q)!, contexto);
      return compartir(tenantId, q, () => fn(q));
    });
  }
}

/** Entero positivo de una variable de entorno, o el valor por defecto si falta o no es válido. */
export function enteroEntorno(nombre: string, porDefecto: number, entorno: NodeJS.ProcessEnv = process.env): number {
  const n = Number(entorno[nombre]);
  return Number.isInteger(n) && n >= 0 && entorno[nombre]?.trim() ? n : porDefecto;
}

/**
 * Configuración del pool de Postgres desde variables de entorno (ver apps/api/.env.example):
 * - DB_POOL_MAX: conexiones máximas por instancia (10).
 * - DB_STATEMENT_TIMEOUT_MS: tiempo máximo de una sentencia (60 s; 0 = sin límite).
 * - DB_IDLE_TX_TIMEOUT_MS: Postgres corta una transacción abierta e inactiva pasado este tiempo (60 s; 0 = sin límite).
 * - DB_CONNECT_TIMEOUT_MS: espera máxima para obtener una conexión, nueva o del pool (10 s).
 * - DB_IDLE_TIMEOUT_MS: cierra las conexiones libres pasado este tiempo (30 s).
 * - DB_APPLICATION_NAME: nombre visible en pg_stat_activity ("erpia-api").
 */
export function opcionesPool(url: string, entorno: NodeJS.ProcessEnv = process.env): PoolConfig {
  return {
    connectionString: url,
    max: Math.max(1, enteroEntorno('DB_POOL_MAX', 10, entorno)),
    statement_timeout: enteroEntorno('DB_STATEMENT_TIMEOUT_MS', 60_000, entorno),
    idle_in_transaction_session_timeout: enteroEntorno('DB_IDLE_TX_TIMEOUT_MS', 60_000, entorno),
    connectionTimeoutMillis: enteroEntorno('DB_CONNECT_TIMEOUT_MS', 10_000, entorno),
    idleTimeoutMillis: enteroEntorno('DB_IDLE_TIMEOUT_MS', 30_000, entorno),
    application_name: entorno.DB_APPLICATION_NAME?.trim() || 'erpia-api',
  };
}

/** PostgreSQL real: la API se conecta como erpia_app, sujeto a RLS. */
// bigint (int8) llega como texto desde pg; PGlite lo entrega como número. Los montos en pesos y los conteos caben
// holgados en un número de JavaScript (hasta 2^53), así que se convierten para que ambos motores se comporten igual.
types.setTypeParser(types.builtins.INT8, (v) => Number(v));

export class PostgresDb extends DbService {
  readonly motor = 'postgres' as const;
  private readonly pool: Pool;
  private readonly log = new Logger('BaseDeDatos');
  private cerrado = false;

  constructor(url: string) {
    super();
    this.pool = new Pool(opcionesPool(url));
    // Un error en una conexión libre del pool (reinicio de Postgres, red cortada) se emite aquí. Sin este manejador,
    // Node lo trataría como excepción no capturada y terminaría el proceso. El pool descarta esa conexión y abre otra.
    this.pool.on('error', (e) => this.log.error(`Error en una conexión libre del pool: ${e.message}`));
  }

  async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params as any[])).rows as T[];
  }

  async transaccion<T>(fn: (t: Transaccion) => Promise<T>): Promise<T> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const q: Q = async (sql, params = []) => (await cliente.query(sql, params as any[])).rows;
      const resultado = await fn({
        q,
        fijarTenant: async (id) => abrirContexto(q, id, (await q<{ eventos: string[] | null }>(FIJAR_TENANT, [id]))[0].eventos),
      });
      await cliente.query('COMMIT');
      return resultado;
    } catch (e) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      cliente.release();
    }
  }

  /** Cierre ordenado: espera a que se devuelvan las conexiones en uso y luego las cierra. Se puede llamar dos veces. */
  async onModuleDestroy() {
    if (this.cerrado) return;
    this.cerrado = true;
    await this.pool.end();
  }
}

/**
 * PostgreSQL embebido (PGlite, en WebAssembly) para desarrollo y pruebas. Tiene una sola conexión, así que las
 * operaciones corren en serie. Cada una se ejecuta como erpia_app, igual que con Postgres, para que la RLS aplique.
 */
export class PgliteDb extends DbService {
  readonly motor = 'pglite' as const;
  private cola: Promise<unknown> = Promise.resolve();
  private cerrada = false;

  constructor(readonly pg: PGlite) {
    super();
  }

  private enSerie<T>(fn: () => Promise<T>): Promise<T> {
    const resultado = this.cola.then(fn, fn);
    this.cola = resultado.catch(() => undefined);
    return resultado;
  }

  query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.transaccion((t) => t.q<T>(sql, params));
  }

  transaccion<T>(fn: (t: Transaccion) => Promise<T>): Promise<T> {
    return this.enSerie(async () => {
      await this.pg.query('BEGIN');
      try {
        await this.pg.query('SET LOCAL ROLE erpia_app');
        const q: Q = async (sql, params = []) => (await this.pg.query(sql, params as any[])).rows as any[];
        const resultado = await fn({
          q,
          fijarTenant: async (id) => abrirContexto(q, id, (await q<{ eventos: string[] | null }>(FIJAR_TENANT, [id]))[0].eventos),
        });
        await this.pg.query('COMMIT');
        return resultado;
      } catch (e) {
        await this.pg.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
    });
  }

  async onModuleDestroy() {
    if (this.cerrada) return;
    this.cerrada = true;
    await this.cola;
    await this.pg.close();
  }
}

/**
 * Llave del candado consultivo (pg_advisory_lock) que toman scripts/migrate.js y el arranque en modo embebido: dos
 * procesos no aplican migraciones a la vez. Debe ser el mismo número en ambos lados.
 */
export const CANDADO_MIGRACIONES = 72_011_001;

/**
 * Archivos de migración en el orden en que se aplican: orden lexicográfico por nombre ("019_" < "019a_" < "019b_" <
 * "020_"), igual que scripts/migrate.js. Las versiones llevan siempre tres dígitos.
 */
export function listarMigraciones(): string[] {
  return ordenarMigraciones(fs.readdirSync(path.join(INFRA_DB, 'migrations')));
}

export function ordenarMigraciones(archivos: string[]): string[] {
  return archivos.filter((f) => /^\d+[a-z]?_.+\.sql$/.test(f)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Crea el rol de la API y aplica las migraciones pendientes en una base PGlite (modo embebido y pruebas). */
export async function prepararEsquema(pg: PGlite): Promise<void> {
  // PGlite tiene un solo proceso, pero se toma el mismo candado que scripts/migrate.js por si alguien apunta ambos a la
  // misma base (y para que el procedimiento sea uno solo).
  await pg.query('SELECT pg_advisory_lock($1)', [CANDADO_MIGRACIONES]);
  try {
    const { rows } = await pg.query<{ existe: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erpia_app') AS existe`,
    );
    if (!rows[0].existe) await pg.exec(fs.readFileSync(path.join(INFRA_DB, '00-roles.sql'), 'utf8'));
    await pg.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())',
    );
    // La API (erpia_app) lee la tabla para el chequeo de salud /api/salud/lista.
    await pg.exec('GRANT SELECT ON schema_migrations TO erpia_app');
    const hechas = new Set((await pg.query<{ nombre: string }>('SELECT nombre FROM schema_migrations')).rows.map((r) => r.nombre));
    for (const archivo of listarMigraciones()) {
      if (hechas.has(archivo)) continue;
      const sql = fs.readFileSync(path.join(INFRA_DB, 'migrations', archivo), 'utf8');
      await pg.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [archivo]);
      });
    }
  } finally {
    await pg.query('SELECT pg_advisory_unlock($1)', [CANDADO_MIGRACIONES]);
  }
}

/** Postgres si hay DATABASE_URL; si no, PGlite embebido con las migraciones al día. */
export async function crearDb(): Promise<DbService> {
  const url = process.env.DATABASE_URL;
  if (url) return new PostgresDb(url);
  const dir = process.env.PGLITE_DIR ?? path.resolve(__dirname, '..', '..', '.pglite');
  new Logger('BaseDeDatos').warn(`Sin DATABASE_URL: se usa PostgreSQL embebido (PGlite) en ${dir}. Sirve solo para desarrollo.`);
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(dir);
  await prepararEsquema(pg);
  return new PgliteDb(pg);
}
