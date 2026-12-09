import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Acceso } from './documentacion';
import type { Permiso } from '../permisos/catalogo';

export const META_PUBLICO = 'erpia:publico';
export const META_SOLO_SESION = 'erpia:solo-sesion';
export const META_PERMISOS = 'erpia:permisos';
/** Ruta de integración (/api/integracion/v1): se autentica con llave, nunca con sesión. Ver integracion/llave.guard.ts. */
export const META_INTEGRACION = 'erpia:integracion';

/** Ruta abierta, sin sesión. */
export const Publico = () => applyDecorators(SetMetadata(META_PUBLICO, true), Acceso('publico'));

/** Ruta que solo exige una sesión válida en la empresa, sin un permiso en particular. */
export const SoloSesion = () => applyDecorators(SetMetadata(META_SOLO_SESION, true), Acceso('sesion'));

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
  ip?: string;
}

export const SesionActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Sesion => ctx.switchToHttp().getRequest().sesion,
);
