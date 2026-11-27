import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { EmailSchema, PasswordSchema } from '../auth/auth.esquemas';
import { DbService } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { exigirAlcance } from '../permisos/alcance';
import { buscarRol, evaluar } from '../roles/roles.consultas';

export const InvitarSchema = z.object({
  nombre: z.string().trim().min(2).max(120),
  email: EmailSchema,
  password: PasswordSchema,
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
   * Suma una persona a la empresa con un rol. Si el correo ya tiene cuenta, se usa esa cuenta y su contraseña no cambia.
   * Mientras no haya envío de correos, quien invita define la contraseña inicial.
   */
  async invitar(s: Sesion, datos: z.infer<typeof InvitarSchema>) {
    const hash = await bcrypt.hash(datos.password, costoBcrypt());
    return this.db.tx(s.tenantId, async (q) => {
      const rol = await buscarRol(q, datos.rolId);
      exigirAlcance(s, evaluar(rol), 'asignar ese rol');

      let [usuario] = await q<{ id: string }>(`SELECT id FROM usuarios WHERE email = $1`, [datos.email]);
      const existente = Boolean(usuario);
      if (!usuario) {
        [usuario] = await q<{ id: string }>(
          `INSERT INTO usuarios (email, password_hash, nombre) VALUES ($1,$2,$3) RETURNING id`,
          [datos.email, hash, datos.nombre],
        );
      }
      const [yaEsta] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1 AND tenant_id = $2`, [usuario.id, s.tenantId]);
      if (yaEsta) throw new ConflictException('Esa persona ya es parte de la empresa');
      await q(`INSERT INTO membresias (usuario_id, tenant_id, rol_id) VALUES ($1,$2,$3)`, [usuario.id, s.tenantId, rol.id]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: usuario.id, accion: 'invitar',
        cambios: { email: datos.email, rol: rol.nombre, cuentaExistente: existente }, ip: s.ip,
      });
      return { id: usuario.id, cuentaExistente: existente };
    });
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
