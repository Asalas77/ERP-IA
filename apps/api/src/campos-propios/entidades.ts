import { ForbiddenException } from '@nestjs/common';
import type { Sesion } from '../comun/decoradores';
import { Permiso, tienePermiso } from '../permisos/catalogo';

/**
 * Dónde se pueden agregar campos: su tabla, y con qué permiso (basta uno) se ven y se llenan. Los mismos del registro; sin permisos,
 * cualquiera con sesión. `marca`: la API de integración los lee, así que cambiarlos mueve la fecha de actualización del registro.
 */
export const ENTIDADES = {
  producto: { tabla: 'productos', ver: [], editar: ['productos.editar'], marca: true },
  cliente: { tabla: 'clientes', ver: ['clientes.editar', 'cobranza.ver', 'credito.autorizar'], editar: ['clientes.editar'], marca: true },
  proveedor: { tabla: 'proveedores', ver: ['compras.ver'], editar: ['compras.editar'], marca: true },
  pedido: { tabla: 'pedidos', ver: ['pedidos.ver'], editar: ['pedidos.crear'], marca: true },
  orden_compra: { tabla: 'ordenes_compra', ver: ['compras.ver'], editar: ['compras.editar'], marca: false },
  contrato: { tabla: 'contratos', ver: ['pedidos.ver', 'compras.ver'], editar: ['contratos.gestionar'], marca: false },
  activo: { tabla: 'activos', ver: ['contabilidad.ver'], editar: ['activos.gestionar'], marca: false },
} as const satisfies Record<string, { tabla: string; ver: Permiso[]; editar: Permiso[]; marca: boolean }>;
export type EntidadConCampos = keyof typeof ENTIDADES;

export function puedeConCampos(s: Pick<Sesion, 'esDueno' | 'permisos'>, entidad: EntidadConCampos, accion: 'ver' | 'editar'): boolean {
  const permisos: readonly Permiso[] = ENTIDADES[entidad][accion];
  return !permisos.length || permisos.some((p) => tienePermiso(s, p));
}

export function exigirCampos(s: Pick<Sesion, 'esDueno' | 'permisos'>, entidad: EntidadConCampos, accion: 'ver' | 'editar'): void {
  if (!puedeConCampos(s, entidad, accion)) throw new ForbiddenException('No tienes permiso para los datos de este registro');
}
