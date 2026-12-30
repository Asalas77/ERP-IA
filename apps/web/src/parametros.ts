import { type Parametros, PARAMETROS_INICIALES } from '@erpia/dominio';
import { useAuth } from './auth';

/** Los que esta pantalla necesita aunque el catálogo del dominio o una copia guardada todavía no los traigan. */
const DE_RESPALDO = { segundoFactorGraciaDias: 7, aprobacionRecordatorioHoras: 24 };

/** Topes y plazos de la empresa: llegan con la sesión. Una copia sin conexión guardada antes puede no traerlos todos. */
export function useParametros(): Parametros & typeof DE_RESPALDO {
  return { ...DE_RESPALDO, ...PARAMETROS_INICIALES, ...useAuth().yo?.parametros };
}
