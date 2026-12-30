import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, enteroEntorno, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { cifrar, claveMaestra, descifrar } from '../facturacion/secretos';
import { parametros } from '../parametros/parametros';
import { ClaveActualIncorrecta } from './cuenta.service';
import { ConClaveYCodigo, IngresoConCodigo } from './segundo-factor.esquemas';
import { intervaloDelCodigo, secretoNuevo } from './totp';

const DURACION_PASE_MIN = 5;
const USO_PASE = 'segundo-factor';
/** Con otra clave de firma que las sesiones: un pase no puede pasar por token de acceso, ni al revés. */
const claveDelPase = () => `${process.env.JWT_ACCESS_SECRET}:${USO_PASE}`;
const RESPALDOS = 10;
const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Días que dura «Confiar en este equipo»; 0 lo desactiva. */
export const diasDeConfianza = () => enteroEntorno('SEGUNDO_FACTOR_DIAS', 30);

const sha = (texto: string) => createHash('sha256').update(texto, 'utf8').digest('hex');
const hashRespaldo = (usuarioId: string, codigo: string) => sha(`${usuarioId}:${codigo.toLowerCase().replace(/[^a-z0-9]/g, '')}`);
const aad = (usuarioId: string) => `segundo-factor:${usuarioId}`;

export class CodigoIncorrecto extends BadRequestException {
  constructor() {
    super({ message: 'El código no es correcto o ya se usó', errores: { codigo: ['El código no es correcto o ya se usó'] } });
  }
}

/** Borra los equipos de confianza de la persona: al cambiar la contraseña, desactivar o cerrar todas las sesiones. */
export const olvidarEquipos = (q: Q, usuarioId: string) => q(`DELETE FROM equipos_confianza WHERE usuario_id = $1`, [usuarioId]);

/** Le quita el segundo factor a una persona, con sus códigos, equipos y pases. Devuelve si lo tenía activo. */
export async function borrarSegundoFactor(q: Q, usuarioId: string): Promise<boolean> {
  const [f] = await q<{ activo: boolean }>(`DELETE FROM segundos_factores WHERE usuario_id = $1 RETURNING activado_en IS NOT NULL AS activo`, [usuarioId]);
  await olvidarEquipos(q, usuarioId);
  await q(`DELETE FROM pases_segundo_factor WHERE usuario_id = $1`, [usuarioId]);
  return Boolean(f?.activo);
}

/** El segundo factor de una persona (TOTP). Es de ella, no de una empresa: vale en todas. El secreto nunca sale después de activarlo. */
@Injectable()
export class SegundoFactorService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------------------------------------------- ingreso */

  async activo(usuarioId: string): Promise<boolean> {
    const [f] = await this.db.query(`SELECT 1 FROM segundos_factores WHERE usuario_id = $1 AND activado_en IS NOT NULL`, [usuarioId]);
    return Boolean(f);
  }

  async equipoDeConfianza(usuarioId: string, equipo: string | undefined): Promise<boolean> {
    const dias = diasDeConfianza();
    if (!equipo || !dias) return false;
    const [f] = await this.db.query(
      `SELECT 1 FROM equipos_confianza
        WHERE hash = $1 AND usuario_id = $2 AND vence_en > now() AND creado_en > now() - make_interval(days => $3)`,
      [sha(equipo), usuarioId, dias],
    );
    return Boolean(f);
  }

  async emitirPase(usuarioId: string, versionToken: number): Promise<string> {
    const id = randomUUID();
    await this.db.query(`DELETE FROM pases_segundo_factor WHERE vence_en < now()`);
    await this.db.query(`INSERT INTO pases_segundo_factor (id, usuario_id, vence_en) VALUES ($1, $2, now() + make_interval(mins => $3))`, [
      id, usuarioId, DURACION_PASE_MIN,
    ]);
    return this.jwt.signAsync({ sub: usuarioId, tv: versionToken, jti: id, uso: USO_PASE }, { secret: claveDelPase(), expiresIn: `${DURACION_PASE_MIN}m` });
  }

  async leerPase(pase: string): Promise<{ usuarioId: string; versionToken: number; id: string }> {
    const p = await this.jwt.verifyAsync<{ sub: string; tv: number; jti: string; uso?: string }>(pase, { secret: claveDelPase() }).catch(() => null);
    if (p?.uso !== USO_PASE) throw this.paseVencido();
    return { usuarioId: p.sub, versionToken: p.tv, id: p.jti };
  }

  private paseVencido() {
    return new UnauthorizedException('Pasó mucho tiempo: vuelve a iniciar sesión');
  }

  /**
   * Gasta el pase y el código (o el respaldo) en una sola transacción: con dos peticiones a la vez solo entra una, y un código
   * incorrecto no gasta el pase. Devuelve el equipo de confianza si se pidió.
   */
  canjear(p: { usuarioId: string; versionToken: number; id: string }, datos: IngresoConCodigo) {
    return this.db.transaccion(async (t) => {
      const [pase] = await t.q(`DELETE FROM pases_segundo_factor WHERE id = $1 AND usuario_id = $2 AND vence_en > now() RETURNING 1`, [p.id, p.usuarioId]);
      if (!pase) throw this.paseVencido();
      const [u] = await t.q<{ debe_cambiar_clave: boolean }>(`SELECT debe_cambiar_clave FROM usuarios WHERE id = $1 AND activo AND version_token = $2`, [
        p.usuarioId, p.versionToken,
      ]);
      if (!u) throw this.paseVencido();
      if (datos.codigo !== undefined) await this.usarCodigo(t.q, p.usuarioId, datos.codigo);
      else {
        const [r] = await t.q(
          `UPDATE segundo_factor_respaldos SET usado_en = now() WHERE usuario_id = $1 AND hash = $2 AND usado_en IS NULL RETURNING 1`,
          [p.usuarioId, hashRespaldo(p.usuarioId, datos.respaldo!)],
        );
        if (!r) throw new CodigoIncorrecto();
      }
      let equipo: string | undefined;
      const dias = diasDeConfianza();
      if (datos.confiar && dias) {
        equipo = randomBytes(32).toString('base64url');
        await t.q(`DELETE FROM equipos_confianza WHERE vence_en < now()`);
        await t.q(`INSERT INTO equipos_confianza (hash, usuario_id, vence_en) VALUES ($1, $2, now() + make_interval(days => $3))`, [
          sha(equipo), p.usuarioId, dias,
        ]);
      }
      return { debeCambiarClave: u.debe_cambiar_clave, equipo };
    });
  }

  /** Comprueba el código y anota su intervalo. La condición del UPDATE impide que sirva dos veces, aun a la vez. */
  private async usarCodigo(q: Q, usuarioId: string, codigo: string, activado = true): Promise<void> {
    const [f] = await q<{ secreto_cifrado: string; ultimo_intervalo: string }>(
      `SELECT secreto_cifrado, ultimo_intervalo FROM segundos_factores WHERE usuario_id = $1 AND (activado_en IS NOT NULL) = $2 FOR UPDATE`,
      [usuarioId, activado],
    );
    if (!f) throw new CodigoIncorrecto();
    const secreto = descifrar(f.secreto_cifrado, aad(usuarioId), claveMaestra(), 'el segundo factor');
    const intervalo = intervaloDelCodigo(secreto, codigo, Number(f.ultimo_intervalo));
    if (intervalo === null) throw new CodigoIncorrecto();
    const [ok] = await q(`UPDATE segundos_factores SET ultimo_intervalo = $2 WHERE usuario_id = $1 AND ultimo_intervalo < $2 RETURNING 1`, [usuarioId, intervalo]);
    if (!ok) throw new CodigoIncorrecto();
  }

  /* ---------------------------------------------------------------------------------------------------- con sesión */

  async estado(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const [f] = await q<{ activado_en: Date; respaldos: number }>(
        `SELECT f.activado_en, (SELECT count(*)::int FROM segundo_factor_respaldos r WHERE r.usuario_id = f.usuario_id AND r.usado_en IS NULL) AS respaldos
           FROM segundos_factores f WHERE f.usuario_id = $1 AND f.activado_en IS NOT NULL`,
        [s.usuarioId],
      );
      const [m] = await q<{ desde: Date | null }>(`SELECT segundo_factor_desde AS desde FROM membresias WHERE usuario_id = $1 AND tenant_id = $2`, [
        s.usuarioId, s.tenantId,
      ]);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM equipos_confianza WHERE usuario_id = $1 AND vence_en > now()`, [s.usuarioId]);
      const exigido = await this.exigidoEnAlguna(q, s.usuarioId);
      const gracia = m?.desde && !f ? (await parametros(q)).segundoFactorGraciaDias : 0;
      return {
        activo: Boolean(f),
        activadoEn: f?.activado_en ?? null,
        respaldosRestantes: f?.respaldos ?? 0,
        exigido,
        venceGracia: m?.desde && !f ? new Date(m.desde.getTime() + gracia * 86_400_000).toISOString() : null,
        equipos: n,
      };
    });
  }

  private async exigidoEnAlguna(q: Q, usuarioId: string): Promise<boolean> {
    // membresias no tiene RLS: la fecha la mantiene la base desde el rol de cada empresa.
    const [f] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1 AND activa AND segundo_factor_desde IS NOT NULL LIMIT 1`, [usuarioId]);
    return Boolean(f);
  }

  /** La contraseña actual; devuelve el correo. */
  private async exigirClave(usuarioId: string, password: string): Promise<string> {
    const [u] = await this.db.query<{ email: string; password_hash: string }>(`SELECT email, password_hash FROM usuarios WHERE id = $1 AND activo`, [usuarioId]);
    if (!u) throw new UnauthorizedException('La sesión ya no es válida');
    if (!(await bcrypt.compare(password, u.password_hash))) throw new ClaveActualIncorrecta();
    return u.email;
  }

  async preparar(s: Sesion, password: string) {
    const email = await this.exigirClave(s.usuarioId, password);
    const secreto = secretoNuevo();
    let cifrado: string;
    try {
      cifrado = cifrar(secreto, aad(s.usuarioId));
    } catch {
      throw new ServiceUnavailableException('Falta configurar el cifrado en el servidor: avisa a quien administra la instalación');
    }
    const [f] = await this.db.query(
      `INSERT INTO segundos_factores (usuario_id, secreto_cifrado) VALUES ($1, $2)
       ON CONFLICT (usuario_id) DO UPDATE SET secreto_cifrado = EXCLUDED.secreto_cifrado, ultimo_intervalo = 0, creado_en = now()
         WHERE segundos_factores.activado_en IS NULL
       RETURNING 1`,
      [s.usuarioId, cifrado],
    );
    if (!f) throw new ConflictException('Ya tienes el segundo factor activado');
    const uri = `otpauth://totp/${encodeURIComponent(`ERP-IA:${email}`)}?secret=${secreto}&issuer=ERP-IA&algorithm=SHA1&digits=6&period=30`;
    return { secreto, uri };
  }

  async activar(s: Sesion, codigo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.usarCodigo(q, s.usuarioId, codigo, false);
      await q(`UPDATE segundos_factores SET activado_en = now() WHERE usuario_id = $1`, [s.usuarioId]);
      const respaldos = await this.nuevosRespaldos(q, s.usuarioId);
      await olvidarEquipos(q, s.usuarioId);
      // Las sesiones abiertas antes en otros equipos no pasaron por el código: no se pueden renovar.
      await q(`UPDATE sesiones_refresco SET revocado_en = now() WHERE usuario_id = $1 AND revocado_en IS NULL AND familia IS DISTINCT FROM $2`, [
        s.usuarioId, s.familia ?? null,
      ]);
      await this.anotar(q, s, 'activar_segundo_factor');
      return { respaldos };
    });
  }

  private async nuevosRespaldos(q: Q, usuarioId: string): Promise<string[]> {
    const grupo = () => Array.from({ length: 5 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
    const codigos = Array.from({ length: RESPALDOS }, () => `${grupo()}-${grupo()}`);
    await q(`DELETE FROM segundo_factor_respaldos WHERE usuario_id = $1`, [usuarioId]);
    await q(`INSERT INTO segundo_factor_respaldos (usuario_id, hash) SELECT $1, unnest($2::text[])`, [
      usuarioId, codigos.map((c) => hashRespaldo(usuarioId, c)),
    ]);
    return codigos;
  }

  async respaldos(s: Sesion, datos: ConClaveYCodigo) {
    await this.exigirClave(s.usuarioId, datos.password);
    return this.db.tx(s.tenantId, async (q) => {
      await this.usarCodigo(q, s.usuarioId, datos.codigo);
      const respaldos = await this.nuevosRespaldos(q, s.usuarioId);
      await this.anotar(q, s, 'regenerar_respaldos');
      return { respaldos };
    });
  }

  async desactivar(s: Sesion, datos: ConClaveYCodigo) {
    await this.exigirClave(s.usuarioId, datos.password);
    return this.db.tx(s.tenantId, async (q) => {
      if (await this.exigidoEnAlguna(q, s.usuarioId)) {
        throw new ConflictException('Tu rol exige el segundo factor: no lo puedes desactivar');
      }
      await this.usarCodigo(q, s.usuarioId, datos.codigo);
      await borrarSegundoFactor(q, s.usuarioId);
      await this.anotar(q, s, 'desactivar_segundo_factor');
      return { ok: true };
    });
  }

  olvidarMisEquipos(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      await olvidarEquipos(q, s.usuarioId);
      await this.anotar(q, s, 'olvidar_equipos');
      return { ok: true };
    });
  }

  private anotar(q: Q, s: Sesion, accion: string) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion, ip: s.ip });
  }
}
