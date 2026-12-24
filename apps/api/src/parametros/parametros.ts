import { CLAVES_PARAMETROS, type Parametros, PARAMETROS_INICIALES } from '@erpia/dominio';
import { Q } from '../comun/db.service';

/** Los parámetros de la empresa de la sesión: lo que cambió, y el resto con su valor inicial. */
export async function parametros(q: Q): Promise<Parametros> {
  const filas = await q<{ clave: string; valor: string }>(`SELECT clave, valor FROM parametros`);
  const cambiados = new Map(filas.map((f) => [f.clave, Number(f.valor)]));
  return Object.fromEntries(CLAVES_PARAMETROS.map((c) => [c, cambiados.get(c) ?? PARAMETROS_INICIALES[c]])) as Parametros;
}
