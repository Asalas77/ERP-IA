import { esPermiso, permisosDeSucursal } from '../permisos/catalogo';
import { parametros } from '../parametros/parametros';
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
): Promise<(Omit<Sesion, 'ip'> & { versionToken: number; debeCambiarClave: boolean; segundoFactorPendiente: boolean }) | null> {
  return db.tx(tenantId, async (q) => {
    const [fila] = await q<{ version_token: number; debe_cambiar_clave: boolean; rol_id: string; rol_nombre: string; es_dueno: boolean; permisos: string[];
      sucursales: string[] | null; segundo_factor_desde: Date | null }>(
      `SELECT u.version_token, u.debe_cambiar_clave, r.id AS rol_id, r.nombre AS rol_nombre, r.es_dueno, r.permisos,
              CASE WHEN r.es_dueno OR m.todas_sucursales THEN NULL
                   ELSE ARRAY(SELECT ms.sucursal_id::text FROM membresia_sucursales ms WHERE ms.usuario_id = m.usuario_id AND ms.tenant_id = m.tenant_id) END AS sucursales,
              CASE WHEN EXISTS (SELECT 1 FROM segundos_factores f WHERE f.usuario_id = u.id AND f.activado_en IS NOT NULL) THEN NULL
                   ELSE m.segundo_factor_desde END AS segundo_factor_desde
         FROM membresias m
         JOIN usuarios u ON u.id = m.usuario_id
         JOIN tenants t ON t.id = m.tenant_id
         JOIN roles r ON r.id = m.rol_id
        WHERE m.usuario_id = $1 AND m.tenant_id = $2 AND m.activa AND u.activo AND t.estado <> 'suspendida'`,
      [usuarioId, tenantId],
    );
    if (!fila) return null;
    let segundoFactorPendiente = false;
    if (fila.segundo_factor_desde) {
      const { segundoFactorGraciaDias: dias } = await parametros(q);
      segundoFactorPendiente = fila.segundo_factor_desde.getTime() + dias * 86_400_000 <= Date.now();
    }
    const permisos = fila.permisos.filter(esPermiso);
    return {
      usuarioId,
      tenantId,
      rolId: fila.rol_id,
      rolNombre: fila.rol_nombre,
      esDueno: fila.es_dueno,
      permisos: fila.sucursales ? permisosDeSucursal(permisos) : permisos,
      sucursales: fila.sucursales,
      segundoFactorPendiente,
      versionToken: fila.version_token,
      debeCambiarClave: fila.debe_cambiar_clave,
    };
  });
}
