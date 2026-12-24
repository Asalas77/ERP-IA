import { type Parametros, PARAMETROS_INICIALES } from '@erpia/dominio';
import { useAuth } from './auth';

/** Topes y plazos de la empresa: llegan con la sesión. Una copia sin conexión guardada antes puede no traerlos todos. */
export function useParametros(): Parametros {
  return { ...PARAMETROS_INICIALES, ...useAuth().yo?.parametros };
}
