import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DbService } from '../comun/db.service';
import { PayloadToken } from '../comun/sesion.guard';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const DURACION_ACCESO = '15m';
const USO_PASE = 'sin-empresa';
const DIAS_REFRESCO = 7;

/** Fila de sesiones_refresco que se acaba de canjear. */
export interface Refresco {
  id: string;
  usuarioId: string;
  tenantId: string;
  versionToken: number;
  familia: string;
}

export type ResultadoCanje = { ok: true; refresco: Refresco } | { ok: false; reutilizado?: Refresco };

/** Cada cuánto se borran los tokens de refresco vencidos (junto con el worker: WORKER_ENABLED=false lo apaga). */
const PURGA_CADA_MS = 60 * 60_000;

/** Segundos en que un token recién canjeado se acepta de nuevo (reintento por red inestable) sin tomarlo por robo. */
const MARGEN_REINTENTO_S = 30;

const hashRefresco = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * Tokens de sesión:
 * - acceso: JWT de 15 minutos con la versión de token del usuario (al subirla, "cerrar sesión en todos los
 *   dispositivos", dejan de servir).
 * - refresco: valor opaco al azar, de un solo uso, que dura 7 días. En la base queda solo su hash (sesiones_refresco).
 *   Cada canje lo marca usado y emite otro de la misma familia (rotación). Si llega uno ya usado, alguien lo copió:
 *   se revoca toda la familia (el ladrón y el dueño legítimo vuelven a iniciar sesión).
 */
@Injectable()
export class TokensService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Sesiones');
  private temporizador?: NodeJS.Timeout;

  constructor(
    private readonly jwt: JwtService,
    private readonly db: DbService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    this.temporizador = setInterval(() => {
      this.purgarVencidos().catch((e) => this.log.warn(`No se pudieron purgar los tokens vencidos: ${e instanceof Error ? e.message : String(e)}`));
    }, PURGA_CADA_MS);
    this.temporizador.unref();
  }

  onModuleDestroy() {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Tokens nuevos. Sin `familia`, empieza una sesión nueva (login, registro, cambio de empresa). */
  async emitir(usuarioId: string, tenantId: string, versionToken: number, familia: string = randomUUID()): Promise<Tokens> {
    const payload: PayloadToken = { sub: usuarioId, tid: tenantId, tv: versionToken, fam: familia };
    const refreshToken = randomBytes(32).toString('base64url');
    const [accessToken] = await Promise.all([
      this.jwt.signAsync(payload, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: DURACION_ACCESO }),
      this.db.query(
        `INSERT INTO sesiones_refresco (usuario_id, tenant_id, version_token, hash, familia, expira_en)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))`,
        [usuarioId, tenantId, versionToken, hashRefresco(refreshToken), familia, DIAS_REFRESCO],
      ),
    ]);
    return { accessToken, refreshToken };
  }

  /**
   * Pase para quien se identificó pero no tiene ninguna empresa activa. No es una sesión: solo sirve para responder sus
   * invitaciones o crear su empresa. Dura lo mismo que un token de acceso y no se renueva.
   */
  emitirPase(usuarioId: string, versionToken: number): Promise<string> {
    return this.jwt.signAsync({ sub: usuarioId, tv: versionToken, uso: USO_PASE }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: DURACION_ACCESO });
  }

  /** El usuario de un pase vigente. */
  async leerPase(pase: string): Promise<{ usuarioId: string; debeCambiarClave: boolean }> {
    const vencido = () => new UnauthorizedException('Pasó mucho tiempo: vuelve a iniciar sesión');
    const p = await this.jwt.verifyAsync<{ sub: string; tv: number; uso?: string }>(pase, { secret: process.env.JWT_ACCESS_SECRET }).catch(() => null);
    if (p?.uso !== USO_PASE) throw vencido();
    const [u] = await this.db.query<{ debe_cambiar_clave: boolean }>(
      `SELECT debe_cambiar_clave FROM usuarios WHERE id = $1 AND activo AND version_token = $2`,
      [p.sub, p.tv],
    );
    if (!u) throw vencido();
    return { usuarioId: p.sub, debeCambiarClave: u.debe_cambiar_clave };
  }

  async emitirParaUsuario(usuarioId: string, tenantId: string): Promise<Tokens> {
    const [u] = await this.db.query<{ version_token: number }>(`SELECT version_token FROM usuarios WHERE id = $1 AND activo`, [usuarioId]);
    if (!u) throw new UnauthorizedException('La sesión ya no es válida');
    return this.emitir(usuarioId, tenantId, u.version_token);
  }

  /**
   * Canjea un token de refresco: si está vigente y sin usar lo marca usado. Si ya estaba usado, revoca su familia y
   * avisa (`reutilizado`). La revocación queda guardada aunque quien llama responda 401 después.
   */
  canjear(token: string): Promise<ResultadoCanje> {
    return this.db.transaccion(async (t) => {
      const [f] = await t.q<{
        id: string; usuario_id: string; tenant_id: string; version_token: number; familia: string;
        usado: boolean; usado_reciente: boolean; revocado: boolean; vencido: boolean;
      }>(
        `SELECT id, usuario_id, tenant_id, version_token, familia, usado_en IS NOT NULL AS usado,
                usado_en > now() - make_interval(secs => ${MARGEN_REINTENTO_S}) AS usado_reciente,
                revocado_en IS NOT NULL AS revocado, expira_en <= now() AS vencido
           FROM sesiones_refresco WHERE hash = $1 FOR UPDATE`,
        [hashRefresco(token)],
      );
      if (!f || f.revocado || f.vencido) return { ok: false };
      const refresco: Refresco = { id: f.id, usuarioId: f.usuario_id, tenantId: f.tenant_id, versionToken: f.version_token, familia: f.familia };
      // Un reintento dentro del margen (la respuesta del canje anterior se perdió por la red) no es un robo: se emite
      // otro token de la misma familia sin revocarla.
      if (f.usado && f.usado_reciente) return { ok: true, refresco };
      if (f.usado) {
        await t.q(`UPDATE sesiones_refresco SET revocado_en = now() WHERE familia = $1 AND revocado_en IS NULL`, [f.familia]);
        return { ok: false, reutilizado: refresco };
      }
      await t.q(`UPDATE sesiones_refresco SET usado_en = now() WHERE id = $1`, [f.id]);
      return { ok: true, refresco };
    });
  }

  /** Revoca la familia del token (cerrar sesión en este dispositivo). Idempotente: un token desconocido no es error. */
  async revocar(token: string): Promise<void> {
    await this.db.query(
      `UPDATE sesiones_refresco SET revocado_en = now()
        WHERE familia = (SELECT familia FROM sesiones_refresco WHERE hash = $1) AND revocado_en IS NULL`,
      [hashRefresco(token)],
    );
  }

  async revocarFamilia(familia: string): Promise<void> {
    await this.db.query(`UPDATE sesiones_refresco SET revocado_en = now() WHERE familia = $1 AND revocado_en IS NULL`, [familia]);
  }

  /** Revoca todos los tokens de refresco del usuario (cerrar sesión en todos los dispositivos). */
  async revocarTodos(usuarioId: string): Promise<void> {
    await this.db.query(`UPDATE sesiones_refresco SET revocado_en = now() WHERE usuario_id = $1 AND revocado_en IS NULL`, [usuarioId]);
  }

  /** Borra los enlaces de recuperación y los tokens vencidos: pasado su vencimiento ya no sirven ni para detectar una reutilización. */
  async purgarVencidos(): Promise<number> {
    await this.db.query(`DELETE FROM recuperaciones_clave WHERE expira_en < now()`);
    const filas = await this.db.query(`DELETE FROM sesiones_refresco WHERE expira_en < now() RETURNING 1`);
    return filas.length;
  }
}
