import { AsyncLocalStorage } from 'node:async_hooks';
import type { LoggerService, LogLevel } from '@nestjs/common';

/** Datos de la petición en curso, disponibles para cualquier log que se escriba mientras se atiende. */
export interface ContextoPeticion {
  idPeticion: string;
}

export const contextoPeticion = new AsyncLocalStorage<ContextoPeticion>();

/** Id de la petición en curso, si el código corre dentro de una. */
export function idPeticionActual(): string | undefined {
  return contextoPeticion.getStore()?.idPeticion;
}

const NIVELES: Record<LogLevel, string> = {
  fatal: 'fatal',
  error: 'error',
  warn: 'warn',
  log: 'info',
  debug: 'debug',
  verbose: 'verbose',
};

type Escribir = (linea: string) => void;

/**
 * Logger de Nest que escribe una línea JSON por evento: { ts, nivel, contexto, mensaje, idPeticion?, ... }. Pensado
 * para producción (LOG_FORMATO=json), donde los logs los recoge Docker, journald o un agregador.
 *
 * Los errores van a stderr y el resto a stdout. Nunca recibe cuerpos ni cabeceras: quien registra decide qué incluir.
 */
export class LoggerJson implements LoggerService {
  constructor(
    private readonly salida: Escribir = (l) => process.stdout.write(l),
    private readonly salidaError: Escribir = (l) => process.stderr.write(l),
  ) {}

  log(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('log', mensaje, resto);
  }
  error(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('error', mensaje, resto);
  }
  warn(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('warn', mensaje, resto);
  }
  debug(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('debug', mensaje, resto);
  }
  verbose(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('verbose', mensaje, resto);
  }
  fatal(mensaje: unknown, ...resto: unknown[]) {
    this.escribir('fatal', mensaje, resto);
  }

  private escribir(nivel: LogLevel, mensaje: unknown, resto: unknown[]) {
    // Nest pasa el contexto como último argumento (string). En error(), el penúltimo puede ser el stack.
    const args = [...resto];
    const contexto = typeof args[args.length - 1] === 'string' ? (args.pop() as string) : undefined;
    const stack = (nivel === 'error' || nivel === 'fatal') && typeof args[0] === 'string' ? (args.shift() as string) : undefined;

    const linea: Record<string, unknown> = { ts: new Date().toISOString(), nivel: NIVELES[nivel] };
    if (contexto) linea.contexto = contexto;
    const idPeticion = idPeticionActual();
    if (idPeticion) linea.idPeticion = idPeticion;
    if (mensaje instanceof Error) {
      linea.mensaje = mensaje.message;
      linea.stack = mensaje.stack;
    } else if (typeof mensaje === 'object' && mensaje !== null) {
      // Eventos estructurados (log de acceso): sus campos van al primer nivel.
      Object.assign(linea, mensaje);
    } else {
      linea.mensaje = String(mensaje);
    }
    if (stack) linea.stack = stack;

    const texto = `${JSON.stringify(linea)}\n`;
    if (nivel === 'error' || nivel === 'fatal') this.salidaError(texto);
    else this.salida(texto);
  }
}

/** ¿Logs en JSON? LOG_FORMATO=json|texto; por defecto json en producción y texto en desarrollo. */
export function usarLogsJson(entorno: NodeJS.ProcessEnv = process.env): boolean {
  const formato = entorno.LOG_FORMATO?.trim().toLowerCase();
  if (formato === 'json') return true;
  if (formato === 'texto' || formato === 'text') return false;
  return entorno.NODE_ENV === 'production';
}
