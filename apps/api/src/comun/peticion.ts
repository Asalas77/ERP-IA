import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { contextoPeticion, usarLogsJson } from './registro';

export const CABECERA_ID_PETICION = 'X-Request-Id';

/** Un id recibido se acepta solo si es corto y seguro de registrar (evita inyectar saltos de línea o textos enormes). */
const ID_VALIDO = /^[A-Za-z0-9._:-]{1,100}$/;

export function idDePeticion(recibido: unknown): string {
  return typeof recibido === 'string' && ID_VALIDO.test(recibido) ? recibido : randomUUID();
}

/** Peticiones que no se registran en el log de acceso: los chequeos de salud, que llegan cada pocos segundos. */
const SIN_LOG_ACCESO = /^\/api\/salud(\/|$)/;

const log = new Logger('Acceso');

/**
 * Asigna un id a cada petición (el de la cabecera X-Request-Id si viene de un proxy, o uno nuevo), lo devuelve en la
 * respuesta y lo deja disponible para los logs. Al terminar registra una línea de acceso: método, ruta sin query,
 * estado, duración y empresa si hubo sesión. No registra cuerpos, query ni cabeceras.
 */
export function middlewarePeticion(req: Request, res: Response, siguiente: NextFunction) {
  const json = usarLogsJson();
  const idPeticion = idDePeticion(req.headers['x-request-id']);
  (req as Request & { idPeticion?: string }).idPeticion = idPeticion;
  res.setHeader(CABECERA_ID_PETICION, idPeticion);
  const inicio = process.hrtime.bigint();
  const ruta = (req.originalUrl ?? req.url ?? '').split('?')[0];

  res.on('finish', () => {
    if (SIN_LOG_ACCESO.test(ruta) && res.statusCode < 500) return;
    const ms = Math.round(Number(process.hrtime.bigint() - inicio) / 1e5) / 10;
    const sesion = (req as Request & { sesion?: { tenantId?: string } }).sesion;
    const evento = {
      mensaje: `${req.method} ${ruta} ${res.statusCode} ${ms} ms`,
      idPeticion,
      metodo: req.method,
      ruta,
      estado: res.statusCode,
      ms,
      ...(sesion?.tenantId ? { tenant: sesion.tenantId } : {}),
    };
    // El logger JSON recibe todos los campos; el de texto (desarrollo), solo el mensaje.
    const salida = json ? evento : evento.mensaje;
    if (res.statusCode >= 500) log.error(salida);
    else log.log(salida);
  });

  contextoPeticion.run({ idPeticion }, siguiente);
}
