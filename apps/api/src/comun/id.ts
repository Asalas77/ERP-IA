import { z } from 'zod';

const IdSchema = z.string().uuid();

/** Valida un id de la ruta (UUID) con el mismo formato de error que el resto de la API. */
export function parsearId(valor: unknown): string {
  return IdSchema.parse(valor);
}
