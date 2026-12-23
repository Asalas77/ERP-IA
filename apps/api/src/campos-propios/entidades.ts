import { ForbiddenException } from '@nestjs/common';
import type { Sesion } from '../comun/decoradores';
import { Permiso, tienePermiso } from '../permisos/catalogo';

/** Dónde se pueden agregar campos: su tabla, y con qué permiso (basta uno) se ven y se llenan. Los mismos del registro; sin permisos, cualquiera con sesión. */
export const ENTIDADES = {
  producto: { tabla: 'productos', ver: [], editar: ['productos.editar'] },
  cliente: { tabla: 'clientes', ver: ['clientes.editar', 'cobranza.ver', 'credito.autorizar'], editar: ['clientes.editar'] },
  proveedor: { tabla: 'proveedores', ver: ['compras.ver'], editar: ['compras.editar'] },
  pedido: { tabla: 'pedidos', ver: ['pedidos.ver'], editar: ['pedidos.crear'] },
  orden_compra: { tabla: 'ordenes_compra', ver: ['compras.ver'], editar: ['compras.editar'] },
  activo: { tabla: 'activos', ver: ['contabilidad.ver'], editar: ['activos.gestionar'] },
} as const satisfies Record<string, { tabla: string; ver: Permiso[]; editar: Permiso[] }>;
export type EntidadConCampos = keyof typeof ENTIDADES;

export function puedeConCampos(s: Pick<Sesion, 'esDueno' | 'permisos'>, entidad: EntidadConCampos, accion: 'ver' | 'editar'): boolean {
  const permisos: readonly Permiso[] = ENTIDADES[entidad][accion];
  return !permisos.length || permisos.some((p) => tienePermiso(s, p));
}

export function exigirCampos(s: Pick<Sesion, 'esDueno' | 'permisos'>, entidad: EntidadConCampos, accion: 'ver' | 'editar'): void {
  if (!puedeConCampos(s, entidad, accion)) throw new ForbiddenException('No tienes permiso para los datos de este registro');
}
