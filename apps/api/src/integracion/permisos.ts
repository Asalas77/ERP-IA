import { type PermisoIntegracion, PERMISOS_INTEGRACION } from '@erpia/dominio';
import { type Autorizacion, type Permiso, tienePermiso } from '../permisos/catalogo';

/**
 * Permisos de las llaves de integración. Es un catálogo aparte del de las personas (permisos/catalogo.ts): una llave
 * autentica a otro sistema, no a un usuario, y solo puede tener estos. La lista está en @erpia/dominio: la usa también la web.
 */
export { CLAVES_PERMISOS_INTEGRACION, PERMISOS_INTEGRACION, type PermisoIntegracion } from '@erpia/dominio';

const POR_CLAVE = new Map(PERMISOS_INTEGRACION.map((p) => [p.clave, p]));
export const permisoIntegracion = (clave: PermisoIntegracion) => POR_CLAVE.get(clave)!;

/** Lo que a esa persona le falta en la app para poder lo que el permiso de la llave deja hacer. */
export function faltanPara(persona: Autorizacion, clave: PermisoIntegracion): string[] {
  const { requiere, requiereAlguno } = permisoIntegracion(clave);
  const tiene = (p: string) => tienePermiso(persona, p as Permiso);
  return [...requiere.filter((p) => !tiene(p)), ...(requiereAlguno?.length && !requiereAlguno.some(tiene) ? [requiereAlguno.join(' o ')] : [])];
}

/** Los permisos de la app con que escribe una llave: los que dan sus permisos y además tiene su responsable. Nunca más. */
export function permisosDeLlave(responsable: Autorizacion, claves: readonly PermisoIntegracion[]): Permiso[] {
  const posibles = new Set(claves.flatMap((c) => [...permisoIntegracion(c).requiere, ...(permisoIntegracion(c).admite ?? [])]));
  return ([...posibles] as Permiso[]).filter((p) => tienePermiso(responsable, p));
}

/** Sistemas con los que ERP-IA se conecta (webhooks en ambos sentidos). */
export const SISTEMAS = ['crmv', 'rrhh', 'inventario'] as const;
export type Sistema = (typeof SISTEMAS)[number];

/** Una llave puede ser también para un sistema sin conexión (por ejemplo, un programa propio de la empresa). */
export const SISTEMAS_LLAVE = ['crmv', 'rrhh', 'inventario', 'otro'] as const;
export type SistemaLlave = (typeof SISTEMAS_LLAVE)[number];

export const esSistema = (v: unknown): v is Sistema => typeof v === 'string' && (SISTEMAS as readonly string[]).includes(v);
