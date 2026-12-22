/**
 * Latidos de los procesos de fondo de esta instancia (por ahora, el worker de la cola). Cada proceso registra un latido
 * al completar un ciclo y /api/salud/lista revisa que el último sea reciente.
 */
const latidos = new Map<string, number>();

export function registrarLatido(proceso: string, ahora = Date.now()): void {
  latidos.set(proceso, ahora);
}

/** Momento (ms desde epoch) del último latido, o undefined si todavía no hubo. */
export function ultimoLatido(proceso: string): number | undefined {
  return latidos.get(proceso);
}

export const LATIDO_WORKER = 'worker';
