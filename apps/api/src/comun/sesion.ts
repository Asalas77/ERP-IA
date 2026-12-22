import { esPermiso } from '../permisos/catalogo';
import { DbService } from './db.service';
import { Sesion } from './decoradores';

/**
 * Arma la sesión de un usuario en una empresa: rol y permisos vigentes. Devuelve null si el usuario o su membresía
 * están inactivos, o si la empresa está suspendida.
 */
export async function cargarSesion(
  db: DbService,
  usuarioId: string,
  tenantId: string,
): Promise<(Omit<Sesion, 'ip'> & { versionToken: number; debeCambiarClave: boolean }) | null> {
  return db.tx(tenantId, async (q) => {
    const [fila] = await q<{ version_token: number; debe_cambiar_clave: boolean; rol_id: string; rol_nombre: string; es_dueno: boolean; permisos: string[] }>(
      `SELECT u.version_token, u.debe_cambiar_clave, r.id AS rol_id, r.nombre AS rol_nombre, r.es_dueno, r.permisos
         FROM membresias m
         JOIN usuarios u ON u.id = m.usuario_id
         JOIN tenants t ON t.id = m.tenant_id
         JOIN roles r ON r.id = m.rol_id
        WHERE m.usuario_id = $1 AND m.tenant_id = $2 AND m.activa AND u.activo AND t.estado <> 'suspendida'`,
      [usuarioId, tenantId],
    );
    if (!fila) return null;
    return {
      usuarioId,
      tenantId,
      rolId: fila.rol_id,
      rolNombre: fila.rol_nombre,
      esDueno: fila.es_dueno,
      permisos: fila.permisos.filter(esPermiso),
      versionToken: fila.version_token,
      debeCambiarClave: fila.debe_cambiar_clave,
    };
  });
}
