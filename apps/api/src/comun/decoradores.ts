import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Acceso } from './documentacion';
import type { Permiso } from '../permisos/catalogo';

export const META_PUBLICO = 'erpia:publico';
export const META_SOLO_SESION = 'erpia:solo-sesion';
export const META_PERMISOS = 'erpia:permisos';
/** Ruta de integración (/api/integracion/v1): se autentica con llave, nunca con sesión. Ver integracion/llave.guard.ts. */
export const META_INTEGRACION = 'erpia:integracion';
/** Ruta que se atiende aunque la persona deba cambiar su contraseña temporal (ver SesionGuard). */
export const META_CLAVE_PENDIENTE = 'erpia:clave-pendiente';

/** Ruta que se atiende aunque su rol exija un segundo factor que no ha activado y el plazo ya venció. */
export const META_SEGUNDO_FACTOR_PENDIENTE = 'erpia:segundo-factor-pendiente';
export const PermiteSegundoFactorPendiente = () => SetMetadata(META_SEGUNDO_FACTOR_PENDIENTE, true);

/** Ruta abierta, sin sesión. */
export const Publico = () => applyDecorators(SetMetadata(META_PUBLICO, true), Acceso('publico'));

/** Ruta que solo exige una sesión válida en la empresa, sin un permiso en particular. */
export const SoloSesion = () => applyDecorators(SetMetadata(META_SOLO_SESION, true), Acceso('sesion'));

/**
 * Ruta que se atiende mientras la persona tiene pendiente el cambio de su contraseña temporal. Sin esto, el guard la
 * rechaza con 403 y `codigo: 'cambio_clave_pendiente'`. Solo para /auth/yo, /auth/cambiar-clave y el cierre de sesión.
 */
export const PermiteClavePendiente = () => SetMetadata(META_CLAVE_PENDIENTE, true);

/** Ruta que exige todos los permisos indicados. El rol dueño los tiene todos. */
export const Requiere = (...permisos: [Permiso, ...Permiso[]]) => applyDecorators(SetMetadata(META_PERMISOS, permisos), Acceso('permisos', permisos));

/** Quién hace la petición y en qué empresa. Se arma en cada petición, así un cambio de rol aplica de inmediato. */
export interface Sesion {
  usuarioId: string;
  tenantId: string;
  rolId: string;
  rolNombre: string;
  esDueno: boolean;
  permisos: Permiso[];
  /** Las sucursales a las que tiene acceso; null o sin indicar: todas. Con límite, `permisos` ya viene sin los de empresa. */
  sucursales?: string[] | null;
  /** La familia de su token de refresco: identifica este equipo. */
  familia?: string;
  /** Autorizaciones de otras personas que trae la petición (cabecera X-Autorizacion). */
  autorizaciones?: string[];
  /** No ve costos aunque su rol los muestre: un reporte que lee otro sistema con una llave que no los incluye. */
  sinCostos?: boolean;
  ip?: string;
}

export const SesionActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Sesion => ctx.switchToHttp().getRequest().sesion,
);
