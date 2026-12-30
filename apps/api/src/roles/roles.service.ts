import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { exigirVersion, resumenDe } from '../comun/version';
import { dentroDeAlcance, exigirAlcance } from '../permisos/alcance';
import { esPermiso, Permiso, permisosEfectivos } from '../permisos/catalogo';
import { buscarRol, evaluar } from './roles.consultas';

const PermisosSchema = z
  .array(z.string())
  .max(100)
  .transform((lista, ctx) => {
    const desconocidos = lista.filter((p) => !esPermiso(p));
    if (desconocidos.length) {
      ctx.addIssue({ code: 'custom', message: `Permisos desconocidos: ${desconocidos.join(', ')}` });
      return z.NEVER;
    }
    return [...new Set(lista)] as Permiso[];
  });

export const RolSchema = z.object({ nombre: z.string().trim().min(2).max(60), permisos: PermisosSchema, exigeSegundoFactor: z.boolean().optional() });
export const ActualizarRolSchema = z.object({
  nombre: z.string().trim().min(2).max(60).optional(),
  permisos: PermisosSchema.optional(),
  exigeSegundoFactor: z.boolean().optional(),
});

const versionRol = (nombre: string, permisos: string[], exige: boolean) => resumenDe([nombre, [...permisos].sort(), exige]);

@Injectable()
export class RolesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.listarEn(q, s));
  }

  private async listarEn(q: Q, s: Sesion, id: string | null = null) {
    const filas = await q<{ id: string; nombre: string; es_dueno: boolean; predeterminado: boolean; permisos: string[]; exige_segundo_factor: boolean; usuarios: number }>(
      `SELECT r.id, r.nombre, r.es_dueno, r.predeterminado, r.permisos, r.exige_segundo_factor,
              (SELECT count(*)::int FROM membresias m WHERE m.tenant_id = r.tenant_id AND m.rol_id = r.id AND m.activa) AS usuarios
         FROM roles r WHERE $1::uuid IS NULL OR r.id = $1
        ORDER BY r.es_dueno DESC, r.predeterminado DESC, r.nombre`,
      [id],
    );
    return filas.map((r) => ({
      id: r.id,
      nombre: r.nombre,
      esDueno: r.es_dueno,
      predeterminado: r.predeterminado,
      permisos: permisosEfectivos({ esDueno: r.es_dueno, permisos: r.permisos }),
      exigeSegundoFactor: r.exige_segundo_factor,
      usuarios: r.usuarios,
      editable: !r.es_dueno && dentroDeAlcance(s, { esDueno: r.es_dueno, permisos: r.permisos }),
      version: versionRol(r.nombre, r.permisos, r.exige_segundo_factor),
    }));
  }

  crear(s: Sesion, datos: z.infer<typeof RolSchema>) {
    exigirAlcance(s, { esDueno: false, permisos: datos.permisos }, 'crear ese rol');
    return this.db.tx(s.tenantId, async (q) => {
      const [rol] = await q<{ id: string }>(
        `INSERT INTO roles (tenant_id, nombre, permisos, exige_segundo_factor) VALUES ($1,$2,$3,$4) RETURNING id`,
        [s.tenantId, datos.nombre, datos.permisos, datos.exigeSegundoFactor ?? false],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rol', entidadId: rol.id, accion: 'crear', cambios: datos, ip: s.ip });
      return { id: rol.id };
    });
  }

  actualizar(s: Sesion, id: string, datos: z.infer<typeof ActualizarRolSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(`SELECT 1 FROM roles WHERE id = $1 FOR NO KEY UPDATE`, [id]);
      const rol = await buscarRol(q, id);
      // Del rol Dueño solo se puede cambiar, por un dueño, si exige el segundo factor.
      if (rol.es_dueno && (!s.esDueno || datos.nombre !== undefined || datos.permisos !== undefined || datos.exigeSegundoFactor === undefined)) {
        throw new BadRequestException('El rol Dueño no se modifica');
      }
      exigirAlcance(s, evaluar(rol), 'modificar ese rol');
      const [{ exige }] = await q<{ exige: boolean }>(`SELECT exige_segundo_factor AS exige FROM roles WHERE id = $1`, [id]);
      await exigirVersion(q, { leida: version, entidad: 'rol', id, actual: async () => (await this.listarEn(q, s, id))[0] });
      if (datos.permisos) exigirAlcance(s, { esDueno: false, permisos: datos.permisos }, 'dar esos permisos');
      await q(`UPDATE roles SET nombre = COALESCE($2, nombre), permisos = COALESCE($3, permisos) WHERE id = $1`, [
        id,
        datos.nombre ?? null,
        datos.permisos ?? null,
      ]);
      // Aparte: el disparador que anota desde cuándo se exige solo corre si se escribe la columna.
      if (datos.exigeSegundoFactor !== undefined) await q(`UPDATE roles SET exige_segundo_factor = $2 WHERE id = $1`, [id, datos.exigeSegundoFactor]);
      const cambios = this.auditoria.diferencias({ nombre: rol.nombre, permisos: rol.permisos, exigeSegundoFactor: exige }, datos);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rol', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return { ok: true, version: versionRol(datos.nombre ?? rol.nombre, datos.permisos ?? rol.permisos, datos.exigeSegundoFactor ?? exige) };
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const rol = await buscarRol(q, id);
      if (rol.es_dueno) throw new BadRequestException('El rol Dueño no se elimina');
      exigirAlcance(s, evaluar(rol), 'eliminar ese rol');
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM membresias WHERE tenant_id = $1 AND rol_id = $2`, [s.tenantId, id]);
      if (n > 0) throw new ConflictException('El rol tiene usuarios asignados: cámbialos de rol antes de eliminarlo');
      await q(`DELETE FROM roles WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rol', entidadId: id, accion: 'eliminar', cambios: { nombre: rol.nombre }, ip: s.ip });
    });
  }
}
