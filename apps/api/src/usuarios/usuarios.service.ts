import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { ClaveNuevaSchema, EmailSchema } from '../auth/auth.esquemas';
import { generarClaveTemporal, validarClaveNueva } from '../auth/cuenta.service';
import { TokensService } from '../auth/tokens.service';
import { DbService } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { exigirAlcance } from '../permisos/alcance';
import { buscarRol, evaluar } from '../roles/roles.consultas';

export const InvitarSchema = z.object({
  nombre: z.string().trim().min(2).max(120),
  email: EmailSchema,
  /** Contraseña temporal para una cuenta nueva (no se usa si el correo ya tiene cuenta). */
  password: ClaveNuevaSchema,
  rolId: z.string().uuid(),
});

export const ActualizarMiembroSchema = z
  .object({ rolId: z.string().uuid().optional(), activa: z.boolean().optional() })
  .refine((d) => d.rolId !== undefined || d.activa !== undefined, { message: 'Indica el rol o el estado' });

@Injectable()
export class UsuariosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly tokens: TokensService,
  ) {}

  async listar(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string; email: string; activa: boolean; rol_id: string; rol_nombre: string; es_dueno: boolean; creado_en: Date }>(
        // membresias no tiene RLS: el filtro por empresa es explícito.
        `SELECT u.id, u.nombre, u.email, m.activa, m.rol_id, r.nombre AS rol_nombre, r.es_dueno, m.creado_en
           FROM membresias m
           JOIN usuarios u ON u.id = m.usuario_id
           JOIN roles r ON r.id = m.rol_id
          WHERE m.tenant_id = $1
          ORDER BY m.activa DESC, u.nombre`,
        [s.tenantId],
      ),
    );
    return filas.map((f) => ({
      id: f.id,
      nombre: f.nombre,
      email: f.email,
      activa: f.activa,
      rol: { id: f.rol_id, nombre: f.rol_nombre, esDueno: f.es_dueno },
      desde: f.creado_en,
      esUstedMismo: f.id === s.usuarioId,
    }));
  }

  /**
   * Invita a una persona a la empresa con un rol. La respuesta es la misma exista o no una cuenta con ese correo, para
   * no revelar quién usa el sistema:
   * - si el correo ya tiene cuenta, queda una invitación pendiente que la persona acepta o rechaza al iniciar sesión (su
   *   contraseña no cambia y la clave indicada no se usa);
   * - si no tiene, se crea la cuenta con la contraseña temporal indicada (debe cambiarla al entrar) y la invitación se
   *   acepta sola en su primer ingreso.
   * Mientras no haya envío de correos, quien invita entrega la contraseña temporal en persona.
   */
  async invitar(s: Sesion, datos: z.infer<typeof InvitarSchema>) {
    validarClaveNueva(datos.password, { email: datos.email, campo: 'password' });
    const hash = await bcrypt.hash(datos.password, costoBcrypt());
    return this.db.tx(s.tenantId, async (q) => {
      const rol = await buscarRol(q, datos.rolId);
      exigirAlcance(s, evaluar(rol), 'asignar ese rol');

      let [usuario] = await q<{ id: string; debe_cambiar_clave: boolean }>(
        `SELECT id, debe_cambiar_clave FROM usuarios WHERE email = $1 FOR UPDATE`,
        [datos.email],
      );
      const creaCuenta = !usuario;
      if (!usuario) {
        [usuario] = await q<{ id: string; debe_cambiar_clave: boolean }>(
          `INSERT INTO usuarios (email, password_hash, nombre, debe_cambiar_clave) VALUES ($1,$2,$3,true) RETURNING id, debe_cambiar_clave`,
          [datos.email, hash, datos.nombre],
        );
      }
      // Quien ya es parte de la empresa aparece en la lista de usuarios: decirlo no revela nada nuevo.
      const [yaEsta] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1 AND tenant_id = $2`, [usuario.id, s.tenantId]);
      if (yaEsta) throw new ConflictException('Esa persona ya es parte de la empresa');

      const [pendiente] = await q<{ id: string; crea_cuenta: boolean }>(
        `SELECT id, crea_cuenta FROM invitaciones WHERE tenant_id = $1 AND usuario_id = $2 AND estado = 'pendiente' FOR UPDATE`,
        [s.tenantId, usuario.id],
      );
      if (pendiente) {
        // Invitar de nuevo renueva la invitación (rol y nombre). Si esta empresa creó la cuenta y nadie ha entrado
        // todavía con ella, también reemplaza la contraseña temporal (por ejemplo, si se perdió antes de entregarla).
        await q(`UPDATE invitaciones SET rol_id = $2, nombre = $3, invitado_por = $4, creado_en = now() WHERE id = $1`, [
          pendiente.id, rol.id, datos.nombre, s.usuarioId,
        ]);
        if (pendiente.crea_cuenta && usuario.debe_cambiar_clave) {
          const [enUso] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1`, [usuario.id]);
          if (!enUso) await q(`UPDATE usuarios SET password_hash = $2 WHERE id = $1`, [usuario.id, hash]);
        }
      } else {
        await q(
          `INSERT INTO invitaciones (tenant_id, usuario_id, nombre, rol_id, invitado_por, crea_cuenta) VALUES ($1,$2,$3,$4,$5,$6)`,
          [s.tenantId, usuario.id, datos.nombre, rol.id, s.usuarioId, creaCuenta],
        );
      }
      // Sin "cuenta existente" en la auditoría: quien la lee también podría deducir quién usa el sistema.
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: null, accion: 'invitar',
        cambios: { email: datos.email, rol: rol.nombre }, ip: s.ip,
      });
      return { mensaje: 'Invitación creada' };
    });
  }

  /** Invitaciones de la empresa que aún no se aceptan ni rechazan. */
  async listarInvitaciones(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string; email: string; rol_nombre: string; invitado_por: string | null; creado_en: Date }>(
        `SELECT i.id, i.nombre, u.email, r.nombre AS rol_nombre, p.nombre AS invitado_por, i.creado_en
           FROM invitaciones i
           JOIN usuarios u ON u.id = i.usuario_id
           JOIN roles r ON r.id = i.rol_id
           LEFT JOIN usuarios p ON p.id = i.invitado_por
          WHERE i.tenant_id = $1 AND i.estado = 'pendiente'
          ORDER BY i.creado_en DESC`,
        [s.tenantId],
      ),
    );
    return filas.map((f) => ({ id: f.id, nombre: f.nombre, email: f.email, rol: f.rol_nombre, invitadoPor: f.invitado_por, creadoEn: f.creado_en }));
  }

  async cancelarInvitacion(s: Sesion, invitacionId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      // La RLS ya limita a las invitaciones de la empresa; el filtro explícito lo deja a la vista.
      const [inv] = await q<{ usuario_id: string }>(
        `UPDATE invitaciones SET estado = 'cancelada', respondido_en = now()
          WHERE id = $1 AND tenant_id = $2 AND estado = 'pendiente' RETURNING usuario_id`,
        [invitacionId, s.tenantId],
      );
      if (!inv) throw new NotFoundException('Esa invitación ya no está pendiente');
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: null, accion: 'cancelar_invitacion',
        cambios: { invitacion: invitacionId }, ip: s.ip,
      });
      return { ok: true };
    });
  }

  /**
   * Restablece la contraseña de una persona de la empresa (no hay envío de correos): genera una contraseña temporal que
   * se muestra una sola vez para entregarla en persona, obliga a cambiarla al entrar y cierra todas sus sesiones.
   *
   * La contraseña es una sola para todas las empresas de la persona. Por eso no se puede restablecer si la persona
   * también es parte de otra empresa: así el administrador de una empresa no puede tomar el control de una cuenta que
   * tiene acceso a otras.
   */
  async restablecerClave(s: Sesion, usuarioId: string) {
    if (usuarioId === s.usuarioId) throw new BadRequestException('Para cambiar tu propia contraseña usa «Mi cuenta»');
    const clave = generarClaveTemporal();
    const hash = await bcrypt.hash(clave, costoBcrypt());
    await this.db.tx(s.tenantId, async (q) => {
      const [m] = await q<{ rol_id: string }>(
        `SELECT rol_id FROM membresias WHERE usuario_id = $1 AND tenant_id = $2 FOR UPDATE`,
        [usuarioId, s.tenantId],
      );
      if (!m) throw new NotFoundException('Esa persona no es parte de la empresa');
      const rol = await buscarRol(q, m.rol_id);
      if (rol.es_dueno && !s.esDueno) throw new ForbiddenException('Solo un dueño puede restablecer la contraseña de otro dueño');
      exigirAlcance(s, evaluar(rol), 'restablecer la contraseña de esa persona');

      // Membresías en otras empresas, activas o no (una desactivada se puede reactivar).
      const [{ n }] = await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM membresias WHERE usuario_id = $1 AND tenant_id <> $2`,
        [usuarioId, s.tenantId],
      );
      if (n > 0) {
        throw new ConflictException(
          'Esta persona también trabaja con otra empresa en ERP-IA y usa la misma contraseña en todas. Por seguridad, ' +
            'no se puede restablecer desde aquí: ella puede cambiarla en «Mi cuenta», o pedir ayuda al soporte de ERP-IA si la olvidó.',
        );
      }
      await q(`UPDATE usuarios SET password_hash = $2, debe_cambiar_clave = true, version_token = version_token + 1 WHERE id = $1`, [
        usuarioId, hash,
      ]);
      // Sin la contraseña en el registro: solo que se restableció.
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: usuarioId, accion: 'restablecer_clave', ip: s.ip,
      });
    });
    await this.tokens.revocarTodos(usuarioId);
    return { claveTemporal: clave };
  }

  /** Cambia el rol de una persona o la activa/desactiva en la empresa. Una membresía desactivada pierde el acceso al instante. */
  async actualizar(s: Sesion, usuarioId: string, datos: z.infer<typeof ActualizarMiembroSchema>) {
    if (usuarioId === s.usuarioId) throw new BadRequestException('No puedes cambiar tu propio rol ni desactivarte');
    return this.db.tx(s.tenantId, async (q) => {
      const [actual] = await q<{ rol_id: string; activa: boolean }>(
        `SELECT rol_id, activa FROM membresias WHERE usuario_id = $1 AND tenant_id = $2 FOR UPDATE`,
        [usuarioId, s.tenantId],
      );
      if (!actual) throw new NotFoundException('Esa persona no es parte de la empresa');
      const rolActual = await buscarRol(q, actual.rol_id);
      if (rolActual.es_dueno && !s.esDueno) throw new ForbiddenException('Solo un dueño puede modificar a otro dueño');
      exigirAlcance(s, evaluar(rolActual), 'modificar a esa persona');

      const rolNuevo = datos.rolId && datos.rolId !== actual.rol_id ? await buscarRol(q, datos.rolId) : rolActual;
      if (rolNuevo !== rolActual) exigirAlcance(s, evaluar(rolNuevo), 'asignar ese rol');
      const activa = datos.activa ?? actual.activa;

      if (rolActual.es_dueno && actual.activa && (!rolNuevo.es_dueno || !activa)) {
        const [{ n }] = await q<{ n: number }>(
          `SELECT count(*)::int AS n FROM membresias m JOIN roles r ON r.id = m.rol_id
            WHERE m.tenant_id = $1 AND m.activa AND r.es_dueno AND m.usuario_id <> $2`,
          [s.tenantId, usuarioId],
        );
        if (n === 0) throw new BadRequestException('La empresa debe tener al menos un dueño activo');
      }

      await q(`UPDATE membresias SET rol_id = $3, activa = $4 WHERE usuario_id = $1 AND tenant_id = $2`, [
        usuarioId, s.tenantId, rolNuevo.id, activa,
      ]);
      const cambios = this.auditoria.diferencias(
        { rol: rolActual.nombre, activa: actual.activa },
        { rol: rolNuevo.nombre, activa },
      );
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: usuarioId, accion: 'editar_acceso', cambios, ip: s.ip,
        });
      }
      return { ok: true };
    });
  }
}
