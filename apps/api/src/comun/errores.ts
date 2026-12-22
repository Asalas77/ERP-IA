import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { DemasiadosIntentos } from './limitador';

export interface CuerpoError {
  estado: number;
  mensaje: string;
  /** Errores por campo, con la ruta del campo como clave ("empresa.rut"). */
  errores?: Record<string, string[]>;
}

function respuesta(estado: number, mensaje: string, errores?: Record<string, string[]>, extra: Record<string, unknown> = {}) {
  return { estado, cuerpo: { ...extra, estado, mensaje, ...(errores ? { errores } : {}) } satisfies CuerpoError };
}

function erroresPorCampo(err: ZodError): Record<string, string[]> {
  const errores: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const campo = issue.path.join('.') || '_';
    (errores[campo] ??= []).push(issue.message);
  }
  return errores;
}

/** Convierte cualquier error en una respuesta JSON en español: { estado, mensaje, errores? }. */
@Catch()
export class FiltroErrores implements ExceptionFilter {
  private readonly log = new Logger('Errores');

  catch(err: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const { estado, cuerpo } = this.traducir(err);
    if (err instanceof DemasiadosIntentos) res.setHeader('Retry-After', String(err.reintentarEnSegundos));
    if (estado >= 500) {
      // El id de la petición (cabecera X-Request-Id) va en el log y en la respuesta: el usuario lo informa y soporte
      // encuentra el error en los logs.
      const idPeticion = http.getRequest<{ idPeticion?: string }>()?.idPeticion;
      const mensaje = `${idPeticion ? `[${idPeticion}] ` : ''}${err instanceof Error ? err.message : String(err)}`;
      if (err instanceof Error && err.stack) this.log.error(mensaje, err.stack);
      else this.log.error(mensaje);
      res.status(estado).json(idPeticion ? { ...cuerpo, idPeticion } : cuerpo);
      return;
    }
    res.status(estado).json(cuerpo);
  }

  private traducir(err: unknown) {
    if (err instanceof ZodError) return respuesta(400, 'Revisa los datos ingresados', erroresPorCampo(err));
    if (err instanceof HttpException) {
      const r = err.getResponse() as string | { message?: string | string[] };
      const mensaje = typeof r === 'string' ? r : Array.isArray(r.message) ? r.message.join(', ') : (r.message ?? err.message);
      // Datos adicionales del error (por ejemplo, las verificaciones de un cierre de mes que no pasó). Se omiten los
      // campos que agrega Nest a sus excepciones.
      const { message: _m, error: _e, statusCode: _s, ...extra } = typeof r === 'string' ? ({} as Record<string, unknown>) : (r as Record<string, unknown>);
      return respuesta(err.getStatus(), mensaje, undefined, extra);
    }
    const e = err as { code?: string; type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return respuesta(400, 'El cuerpo de la petición no es un JSON válido');
    if (e?.type === 'entity.too.large') return respuesta(413, 'La petición es demasiado grande');
    switch (e?.code) {
      case '23505':
        return respuesta(409, 'Ya existe un registro con ese valor');
      case '23503':
        return respuesta(400, 'El registro relacionado no existe');
      case '23514':
      case '22P02':
        return respuesta(400, 'Hay un valor no permitido');
      case '42501':
        // Permiso denegado o violación de RLS: indica un error de programación o un intento de acceso indebido.
        this.log.warn(`Acceso denegado por la base de datos: ${(err as Error).message}`);
        return respuesta(403, 'Operación no permitida');
      default:
        return respuesta(500, 'Error interno');
    }
  }
}
