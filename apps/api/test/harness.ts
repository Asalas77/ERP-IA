import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PGlite } from '@electric-sql/pglite';
import { calcularDv } from '@erpia/dominio';
import { AppModule } from '../src/app.module';
import { DbService, PgliteDb, prepararEsquema } from '../src/comun/db.service';
import { configurarApp } from '../src/configurar-app';
import { TrabajosWorker } from '../src/trabajos/trabajos.worker';

process.env.JWT_ACCESS_SECRET = 'prueba-acceso-0123456789abcdefghijklmnopq';
process.env.JWT_REFRESH_SECRET = 'prueba-refresco-0123456789abcdefghijklmnop';
process.env.BCRYPT_COST = '4';
process.env.WORKER_ENABLED = 'false';
// Las pruebas hacen muchos logins: los límites de intentos se prueban aparte (test/auth-seguridad.test.ts).
process.env.LIMITES_AUTH = 'off';
process.env.FACTURACION_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.API_SII_PLATAFORMA_KEY = 'plataforma-de-prueba';

/** Contraseña de las cuentas que crean las pruebas. */
export const CLAVE = 'clave-de-prueba-123';

export interface Respuesta<T = any> {
  estado: number;
  cuerpo: T;
}
export type Http = <T = any>(metodo: string, ruta: string, opciones?: { cuerpo?: unknown; token?: string }) => Promise<Respuesta<T>>;

export interface Contexto {
  app: INestApplication;
  db: PgliteDb;
  http: Http;
  worker: TrabajosWorker;
  cerrar(): Promise<void>;
}

/** La API completa, por HTTP, sobre PostgreSQL en memoria (PGlite) con las migraciones reales y la RLS activa. */
export async function crearContexto(opciones: { controladores?: Type[] } = {}): Promise<Contexto> {
  const pg = new PGlite();
  await prepararEsquema(pg);
  const db = new PgliteDb(pg);
  const modulo = await Test.createTestingModule({ imports: [AppModule], controllers: opciones.controladores ?? [] })
    .overrideProvider(DbService)
    .useValue(db)
    .compile();
  const app = modulo.createNestApplication({ logger: false });
  configurarApp(app);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`;

  const http: Http = async (metodo, ruta, o = {}) => {
    const res = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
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

/** Invita a una persona con un rol (por nombre) e inicia sesión con ella. */
export async function invitar(ctx: Contexto, tokenAdmin: string, o: { rol: string; email?: string }) {
  const roles = await ctx.http<{ id: string; nombre: string }[]>('GET', '/roles', { token: tokenAdmin });
  const rol = roles.cuerpo.find((r) => r.nombre === o.rol);
  if (!rol) throw new Error(`No existe el rol ${o.rol}`);
  const email = o.email ?? `persona${++correlativo}@prueba.test`;
  const r = await ctx.http('POST', '/usuarios', {
    token: tokenAdmin,
    cuerpo: { nombre: `${o.rol} de Prueba`, email, password: CLAVE, rolId: rol.id },
  });
  if (r.estado !== 201) throw new Error(`La invitación falló: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
  const login = await ctx.http<Tokens>('POST', '/auth/login', { cuerpo: { email, password: CLAVE } });
  return { email, usuarioId: r.cuerpo.id as string, tokens: login.cuerpo };
}
