import * as fs from 'node:fs';
import * as path from 'node:path';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import type { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';

export type Q = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;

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
const FIJAR_TENANT = `SELECT set_config('app.tenant_id', $1, true)`;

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
    return conReintento(() =>
      this.transaccion(async (t) => {
        await t.fijarTenant(tenantId);
        return fn(t.q);
      }),
    );
  }
}

/** PostgreSQL real: la API se conecta como erpia_app, sujeto a RLS. */
export class PostgresDb extends DbService {
  readonly motor = 'postgres' as const;
  private readonly pool: Pool;

  constructor(url: string) {
    super();
    this.pool = new Pool({ connectionString: url });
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
        fijarTenant: async (id) => {
          await cliente.query(FIJAR_TENANT, [id]);
        },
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

  async onModuleDestroy() {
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
          fijarTenant: async (id) => {
            await this.pg.query(FIJAR_TENANT, [id]);
          },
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

export function listarMigraciones(): string[] {
  return fs
    .readdirSync(path.join(INFRA_DB, 'migrations'))
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
}

/** Crea el rol de la API y aplica las migraciones pendientes en una base PGlite (modo embebido y pruebas). */
export async function prepararEsquema(pg: PGlite): Promise<void> {
  const { rows } = await pg.query<{ existe: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erpia_app') AS existe`,
  );
  if (!rows[0].existe) await pg.exec(fs.readFileSync(path.join(INFRA_DB, '00-roles.sql'), 'utf8'));
  await pg.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())',
  );
  const hechas = new Set((await pg.query<{ nombre: string }>('SELECT nombre FROM schema_migrations')).rows.map((r) => r.nombre));
  for (const archivo of listarMigraciones()) {
    if (hechas.has(archivo)) continue;
    const sql = fs.readFileSync(path.join(INFRA_DB, 'migrations', archivo), 'utf8');
    await pg.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [archivo]);
    });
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
