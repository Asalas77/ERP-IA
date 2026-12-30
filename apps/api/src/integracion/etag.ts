import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { map, type Observable } from 'rxjs';
import { resumenDe, versionesPedidas } from '../comun/version';

/** Versión de un recurso, para `If-Match`. No cuenta `actualizadoEn`: un ingreso de stock mueve la fecha de un producto sin cambiar nada de él. */
export function etagDe(recurso: object): string {
  const { actualizadoEn: _, ...contenido } = recurso as Record<string, unknown>;
  return `"${resumenDe(contenido)}"`;
}

/** Con `If-Match`, el recurso debe seguir como lo leyó quien escribe; si no, 412 y no se cambia nada. */
export function exigirIgual(ifMatch: string | undefined, recurso: object | null, que: string): void {
  const pedidas = versionesPedidas(ifMatch);
  if (!pedidas || (recurso && (pedidas.includes('*') || pedidas.includes(etagDe(recurso).slice(1, -1))))) return;
  throw new HttpException(
    { message: recurso ? `${que} cambió después de que lo leíste: vuelve a leerlo antes de escribir` : `${que} no existe`, codigo: 'version_distinta' }, 412,
  );
}

@Injectable()
class EtagInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, siguiente: CallHandler): Observable<unknown> {
    const res = ctx.switchToHttp().getResponse<Response>();
    return siguiente.handle().pipe(
      map((r: unknown) => {
        if (r && typeof r === 'object') res.setHeader('ETag', etagDe(r));
        return r;
      }),
    );
  }
}

/** La respuesta es un solo recurso: lleva su versión en el encabezado ETag. */
export const ConEtag = () => UseInterceptors(EtagInterceptor);
