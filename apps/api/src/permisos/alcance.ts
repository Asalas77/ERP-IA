import { ForbiddenException } from '@nestjs/common';
import { Autorizacion } from './catalogo';

export interface RolEvaluado {
  esDueno: boolean;
  permisos: readonly string[];
}

/**
 * Regla contra la escalada de privilegios: quien no es dueño solo administra roles (y usuarios con esos roles) cuyos
 * permisos estén todos dentro de los suyos, y nunca el rol Dueño. Así nadie puede darse más poder del que tiene.
 */
export function dentroDeAlcance(actor: Autorizacion, rol: RolEvaluado): boolean {
  if (actor.esDueno) return true;
  if (rol.esDueno) return false;
  return rol.permisos.every((p) => actor.permisos.includes(p));
}

export function exigirAlcance(actor: Autorizacion, rol: RolEvaluado, accion: string): void {
  if (dentroDeAlcance(actor, rol)) return;
  if (rol.esDueno) throw new ForbiddenException(`Solo un dueño puede ${accion} con el rol Dueño`);
  const ajenos = rol.permisos.filter((p) => !actor.permisos.includes(p));
  throw new ForbiddenException(`No puedes ${accion}: incluye permisos que no tienes (${ajenos.join(', ')})`);
}
