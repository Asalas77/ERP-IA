import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q, Transaccion } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { CambiarClave } from './auth.esquemas';
import { olvidarEquipos } from './segundo-factor.service';
import { Tokens, TokensService } from './tokens.service';

/** Error de validación con el detalle en un campo del formulario, en el formato de errores del proyecto. */
const errorEnCampo = (campo: string, mensaje: string) =>
  new BadRequestException({ message: mensaje, errores: { [campo]: [mensaje] } });

/** La contraseña actual no coincide: el controlador lo cuenta para el límite de intentos. */
export class ClaveActualIncorrecta extends BadRequestException {
  constructor() {
    super({ message: 'La contraseña actual no es correcta', errores: { actual: ['La contraseña actual no es correcta'] } });
  }
}

/**
 * Política de contraseñas (además del largo mínimo del esquema): no puede ser el propio correo ni repetir la actual.
 * `campo` es el nombre del campo del formulario donde se muestra el error.
 */
export function validarClaveNueva(nueva: string, o: { email: string; actual?: string; campo?: string }): void {
  const campo = o.campo ?? 'nueva';
  if (nueva.trim().toLowerCase() === o.email.trim().toLowerCase()) throw errorEnCampo(campo, 'La contraseña no puede ser tu correo');
  if (o.actual !== undefined && nueva === o.actual) throw errorEnCampo(campo, 'La contraseña nueva debe ser distinta de la actual');
}

/** Letras y números sin los que se confunden al dictarlos o leerlos (0/o, 1/l/i). */
const ALFABETO_TEMPORAL = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Contraseña temporal al azar, fácil de leer y dictar: tres grupos de cuatro, por ejemplo «k7mp-x3qa-9tfw». */
export function generarClaveTemporal(): string {
  const grupo = () => Array.from({ length: 4 }, () => ALFABETO_TEMPORAL[randomInt(ALFABETO_TEMPORAL.length)]).join('');
  return `${grupo()}-${grupo()}-${grupo()}`;
}

/** Invitación pendiente, vista por la persona invitada. */
export interface MiInvitacion {
  id: string;
  empresa: string;
  rol: string;
  invitadoPor: string | null;
  creadoEn: Date;
}

/**
 * La cuenta de la persona que tiene la sesión: cambio de contraseña e invitaciones que recibió.
 *
 * Las invitaciones tienen RLS: la persona invitada solo las ve dentro de `enUsuario`, que fija app.usuario_id.
 */
@Injectable()
export class CuentaService {
  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Cambia la contraseña con la actual. Cierra todas las demás sesiones (sube la versión de token y revoca los tokens
   * de refresco) y devuelve tokens nuevos para seguir en esta. También resuelve un cambio obligatorio pendiente.
   */
  async cambiarClave(s: Sesion, datos: CambiarClave): Promise<Tokens> {
    const [u] = await this.db.query<{ email: string; password_hash: string; debe_cambiar_clave: boolean }>(
      `SELECT email, password_hash, debe_cambiar_clave FROM usuarios WHERE id = $1 AND activo`,
      [s.usuarioId],
    );
    if (!u) throw new UnauthorizedException('La sesión ya no es válida');
    // 400 y no 401: un 401 haría que la web intente refrescar la sesión.
    if (!(await bcrypt.compare(datos.actual, u.password_hash))) throw new ClaveActualIncorrecta();
    validarClaveNueva(datos.nueva, { email: u.email, actual: datos.actual });

    const hash = await bcrypt.hash(datos.nueva, costoBcrypt());
    const version = await this.db.tx(s.tenantId, async (q) => {
      // Con el hash anterior en la condición: si otro cambio ganó la carrera, este no lo pisa.
      const [f] = await q<{ version_token: number }>(
        `UPDATE usuarios SET password_hash = $2, debe_cambiar_clave = false, version_token = version_token + 1
          WHERE id = $1 AND password_hash = $3 RETURNING version_token`,
        [s.usuarioId, hash, u.password_hash],
      );
      if (!f) throw new ConflictException('Tu contraseña cambió hace un momento: vuelve a intentarlo');
      await olvidarEquipos(q, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion: 'cambiar_clave',
        cambios: { obligatorio: u.debe_cambiar_clave }, ip: s.ip,
      });
      return f.version_token;
    });
    await this.tokens.revocarTodos(s.usuarioId);
    return this.tokens.emitir(s.usuarioId, s.tenantId, version);
  }

  async misInvitaciones(usuarioId: string): Promise<MiInvitacion[]> {
    return this.enUsuario(usuarioId, async (t) => {
      const filas = await t.q<{
        id: string; tenant_id: string; rol_id: string; creado_en: Date; razon_social: string; nombre_fantasia: string | null; invitado_por: string | null;
      }>(
        `SELECT i.id, i.tenant_id, i.rol_id, i.creado_en, te.razon_social, te.nombre_fantasia, u.nombre AS invitado_por
           FROM invitaciones i
           JOIN tenants te ON te.id = i.tenant_id
           LEFT JOIN usuarios u ON u.id = i.invitado_por
          WHERE i.usuario_id = $1 AND i.estado = 'pendiente' AND te.estado <> 'suspendida'
          ORDER BY i.creado_en`,
        [usuarioId],
      );
      const lista: MiInvitacion[] = [];
      for (const f of filas) {
        // Los roles tienen RLS por empresa: se lee el nombre dentro de la empresa que invita.
        await t.fijarTenant(f.tenant_id);
        const [rol] = await t.q<{ nombre: string }>(`SELECT nombre FROM roles WHERE id = $1`, [f.rol_id]);
        lista.push({ id: f.id, empresa: f.nombre_fantasia || f.razon_social, rol: rol?.nombre ?? '', invitadoPor: f.invitado_por, creadoEn: f.creado_en });
      }
      return lista;
    });
  }

  async contarInvitaciones(usuarioId: string): Promise<number> {
    return this.enUsuario(usuarioId, async (t) => {
      const [{ n }] = await t.q<{ n: number }>(
        `SELECT count(*)::int AS n FROM invitaciones i JOIN tenants te ON te.id = i.tenant_id
          WHERE i.usuario_id = $1 AND i.estado = 'pendiente' AND te.estado <> 'suspendida'`,
        [usuarioId],
      );
      return n;
    });
  }

  /** Acepta o rechaza una invitación. Al aceptar, la persona queda en la empresa con el rol de la invitación. */
  async responder(usuarioId: string, invitacionId: string, aceptar: boolean, ip?: string): Promise<{ tenantId: string }> {
    return this.enUsuario(usuarioId, async (t) => {
      const [inv] = await t.q<{ id: string; tenant_id: string; rol_id: string; crea_cuenta: boolean; sucursal_ids: string[] | null }>(
        `SELECT i.id, i.tenant_id, i.rol_id, i.crea_cuenta, i.sucursal_ids::text[] AS sucursal_ids FROM invitaciones i JOIN tenants te ON te.id = i.tenant_id
          WHERE i.id = $1 AND i.usuario_id = $2 AND i.estado = 'pendiente' AND te.estado <> 'suspendida'
          FOR UPDATE OF i`,
        [invitacionId, usuarioId],
      );
      if (!inv) throw new NotFoundException('Esa invitación ya no está disponible');
      await this.resolver(t, usuarioId, inv, aceptar, ip);
      return { tenantId: inv.tenant_id };
    });
  }

  /**
   * En el ingreso con una contraseña temporal: acepta las invitaciones que crearon la cuenta. Quien entra con esa
   * contraseña es la persona invitada (la recibió de la empresa), y sin esto no tendría ninguna empresa donde entrar.
   */
  async aceptarInvitacionesDeCuentaNueva(usuarioId: string, ip?: string): Promise<void> {
    await this.enUsuario(usuarioId, async (t) => {
      const invitaciones = await t.q<{ id: string; tenant_id: string; rol_id: string; sucursal_ids: string[] | null }>(
        `SELECT id, tenant_id, rol_id, sucursal_ids::text[] AS sucursal_ids FROM invitaciones WHERE usuario_id = $1 AND estado = 'pendiente' AND crea_cuenta FOR UPDATE`,
        [usuarioId],
      );
      for (const inv of invitaciones) await this.resolver(t, usuarioId, inv, true, ip);
    });
  }

  private async resolver(t: Transaccion, usuarioId: string, inv: { id: string; tenant_id: string; rol_id: string; sucursal_ids: string[] | null }, aceptar: boolean, ip?: string) {
    await t.fijarTenant(inv.tenant_id);
    const q: Q = t.q;
    if (aceptar) {
      // Si ya era parte de la empresa (por otra vía), se respeta su membresía actual.
      const [nueva] = await q(
        `INSERT INTO membresias (usuario_id, tenant_id, rol_id, todas_sucursales) VALUES ($1, $2, $3, $4)
         ON CONFLICT (usuario_id, tenant_id) DO NOTHING RETURNING 1`,
        [usuarioId, inv.tenant_id, inv.rol_id, !inv.sucursal_ids],
      );
      if (nueva && inv.sucursal_ids) {
        // Las que se borraron desde la invitación no entran: si no queda ninguna, no ve ninguna.
        await q(
          `INSERT INTO membresia_sucursales (tenant_id, usuario_id, sucursal_id) SELECT $1, $2, id FROM sucursales WHERE id = ANY($3::uuid[])`,
          [inv.tenant_id, usuarioId, inv.sucursal_ids],
        );
      }
    }
    await q(`UPDATE invitaciones SET estado = $2, respondido_en = now() WHERE id = $1`, [inv.id, aceptar ? 'aceptada' : 'rechazada']);
    await this.auditoria.registrar(q, {
      tenantId: inv.tenant_id, actorId: usuarioId, entidad: 'usuario', entidadId: usuarioId,
      accion: aceptar ? 'aceptar_invitacion' : 'rechazar_invitacion', cambios: { invitacion: inv.id }, ip,
    });
  }

  /** Transacción con app.usuario_id fijado: la política `invitado` de la RLS deja ver solo las invitaciones propias. */
  private enUsuario<T>(usuarioId: string, fn: (t: Transaccion) => Promise<T>): Promise<T> {
    return this.db.transaccion(async (t) => {
      await t.q(`SELECT set_config('app.usuario_id', $1, true)`, [usuarioId]);
      return fn(t);
    });
  }
}
