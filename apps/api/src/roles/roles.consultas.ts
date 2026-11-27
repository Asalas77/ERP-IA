import { BadRequestException } from '@nestjs/common';
import { Q } from '../comun/db.service';
import { RolEvaluado } from '../permisos/alcance';

export interface FilaRol {
  id: string;
  nombre: string;
  es_dueno: boolean;
  predeterminado: boolean;
  permisos: string[];
}

/** Rol de la empresa de la transacción (la RLS oculta los de otras empresas). */
export async function buscarRol(q: Q, rolId: string): Promise<FilaRol> {
  const [rol] = await q<FilaRol>(`SELECT id, nombre, es_dueno, predeterminado, permisos FROM roles WHERE id = $1`, [rolId]);
  if (!rol) throw new BadRequestException('El rol no existe en esta empresa');
  return rol;
}

export function evaluar(rol: FilaRol): RolEvaluado {
  return { esDueno: rol.es_dueno, permisos: rol.permisos };
}
