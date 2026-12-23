import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

/**
 * USD por millón de tokens: entrada, escritura en caché (5 minutos), lectura de caché y salida.
 * Fuente: https://platform.claude.com/docs/en/about-claude/pricing, consultada el 2026-12-22.
 * Están los modelos que se pueden elegir y los que pueden responder como respaldo.
 */
const PRECIOS: Record<string, { entrada: number; escritura: number; lectura: number; salida: number }> = {
  'claude-opus-5-6': { entrada: 4, escritura: 5, lectura: 0.2, salida: 20 },
  'claude-opus-5-5': { entrada: 4, escritura: 5, lectura: 0.2, salida: 20 },
  'claude-opus-5': { entrada: 5, escritura: 6.25, lectura: 0.5, salida: 25 },
  'claude-opus-4-8': { entrada: 5, escritura: 6.25, lectura: 0.5, salida: 25 },
  'claude-sonnet-5-6': { entrada: 2, escritura: 2.5, lectura: 0.1, salida: 10 },
  'claude-sonnet-5-5': { entrada: 2, escritura: 2.5, lectura: 0.1, salida: 10 },
  'claude-sonnet-5': { entrada: 2, escritura: 2.5, lectura: 0.2, salida: 10 },
};
/** Si respondiera un modelo sin precio, se cobra como el más caro: el tope nunca se pasa por eso. */
const MAS_CARO = PRECIOS['claude-opus-5'];

export const MODELO = 'claude-opus-5-6';
/** Los que aceptan los mismos parámetros que el principal. Se cambia con ASISTENTE_MODELO. */
export const ELEGIBLES = [MODELO, 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5'];

export interface Gasto {
  entrada: number;
  salida: number;
  cacheLectura: number;
  cacheEscritura: number;
  usd: number;
}

/**
 * Lo que costó una respuesta. Si actuó un modelo de respaldo, `iterations` trae cada intento con su modelo, y el uso
 * general solo el último. `salidaMinima` es la salida estimada de una respuesta cortada, que no alcanzó a informar la suya.
 */
export function medirGasto(modelo: string, uso: BetaUsage, salidaMinima = 0): Gasto {
  const intentos = (uso.iterations ?? []).flatMap((i) => (i.type === 'message' || i.type === 'fallback_message' ? [{ ...i, model: i.model ?? modelo }] : []));
  const gasto: Gasto = { entrada: 0, salida: 0, cacheLectura: 0, cacheEscritura: 0, usd: 0 };
  for (const i of intentos.length ? intentos : [{ ...uso, model: modelo, output_tokens: Math.max(uso.output_tokens, Math.ceil(salidaMinima)) }]) {
    const p = PRECIOS[i.model] ?? MAS_CARO;
    const lectura = i.cache_read_input_tokens ?? 0;
    const escritura = i.cache_creation_input_tokens ?? 0;
    gasto.entrada += i.input_tokens;
    gasto.salida += i.output_tokens;
    gasto.cacheLectura += lectura;
    gasto.cacheEscritura += escritura;
    gasto.usd += (i.input_tokens * p.entrada + escritura * p.escritura + lectura * p.lectura + i.output_tokens * p.salida) / 1_000_000;
  }
  return gasto;
}
