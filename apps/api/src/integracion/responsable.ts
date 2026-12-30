import { ForbiddenException } from '@nestjs/common';
import type { DbService } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { permisosDeSucursal } from '../permisos/catalogo';
import { faltanPara, permisoIntegracion, permisosDeLlave, type PermisoIntegracion } from './permisos';

/** La persona a cuyo nombre queda lo que escribe una llave. */
export interface Responsable {
  usuarioId: string;
  nombre: string;
  /** Su cuenta y su lugar en la empresa siguen activos. */
  activo: boolean;
  rolId: string;
  rolNombre: string;
  esDueno: boolean;
  permisos: string[];
  sucursales: string[] | null;
}

/** Con el rol que tiene hoy, en esa empresa; null si no pertenece a ella. */
export async function responsableDe(db: DbService, tenantId: string, usuarioId: string | null): Promise<Responsable | null> {
  if (!usuarioId) return null;
  const [r] = await db.tx(tenantId, (q) =>
    q<{ nombre: string; activo: boolean; rol_id: string; rol: string; es_dueno: boolean; permisos: string[]; sucursales: string[] | null }>(
      `SELECT u.nombre, m.activa AND u.activo AS activo, r.id AS rol_id, r.nombre AS rol, r.es_dueno, r.permisos,
              CASE WHEN r.es_dueno OR m.todas_sucursales THEN NULL
                   ELSE ARRAY(SELECT ms.sucursal_id::text FROM membresia_sucursales ms WHERE ms.usuario_id = m.usuario_id AND ms.tenant_id = m.tenant_id) END AS sucursales
         FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id WHERE m.usuario_id = $1 AND m.tenant_id = $2`,
      [usuarioId, tenantId],
    ),
  );
  return r ? { usuarioId, nombre: r.nombre, activo: r.activo, rolId: r.rol_id, rolNombre: r.rol, esDueno: r.es_dueno,
    permisos: r.sucursales ? permisosDeSucursal(r.permisos) : r.permisos, sucursales: r.sucursales } : null;
}

interface Llave {
  tenantId: string;
  responsableId: string | null;
  permisos: readonly PermisoIntegracion[];
  ip: string;
}

/**
 * Revisa que la persona responsable de la llave pueda lo mismo en la app. Para leer basta su rol; para escribir, además debe
 * seguir activa.
 */
export function exigirResponsable(r: Responsable | null, permiso: PermisoIntegracion): asserts r is Responsable {
  const { escribe } = permisoIntegracion(permiso);
  if (escribe && !r?.activo) {
    throw new ForbiddenException('La persona responsable de esta llave ya no está activa en la empresa: elige otra en Configuración › Integraciones para seguir escribiendo');
  }
  const faltan = r ? faltanPara(r, permiso) : ['pertenecer a la empresa'];
  if (faltan.length) throw new ForbiddenException(`La persona responsable de esta llave no tiene permiso para esto (${faltan.join(', ')})`);
}

/** Con qué escribe la llave: a nombre de su responsable y con los permisos que tienen los dos. Nunca como dueño, aunque la persona lo sea. */
export const sesionDeLlave = (l: Llave, r: Responsable): Sesion => ({
  usuarioId: r.usuarioId, tenantId: l.tenantId, rolId: r.rolId, rolNombre: r.rolNombre, esDueno: false, permisos: permisosDeLlave(r, l.permisos), sucursales: r.sucursales, ip: l.ip,
});
