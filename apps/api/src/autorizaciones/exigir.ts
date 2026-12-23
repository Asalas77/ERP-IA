import { HttpException } from '@nestjs/common';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { type Permiso, tienePermiso } from '../permisos/catalogo';

/** Los permisos que otra persona puede prestar para una sola operación, y cómo se le explica. */
export const AUTORIZABLES = {
  'descuentos.sobre_tope': (v: number) => `Descuento de ${v.toLocaleString('es-CL')} %`,
  'devoluciones.crear': (v: number) => `Devolución por ${pesos(v)}`,
  'caja.retirar': (v: number) => `Retiro de caja por ${pesos(v)}`,
  'credito.autorizar': (v: number) => `Venta a crédito sin cupo por ${pesos(v)}`,
} satisfies Partial<Record<Permiso, (valor: number) => string>>;
export type PermisoAutorizable = keyof typeof AUTORIZABLES;
export const PERMISOS_AUTORIZABLES = Object.keys(AUTORIZABLES) as [PermisoAutorizable, ...PermisoAutorizable[]];

const pesos = (n: number) => `$${n.toLocaleString('es-CL')}`;

/** Condición SQL: la persona `usuario` sigue activa en la empresa y tiene el permiso `permiso`. */
export const CON_PERMISO = (usuario: string, permiso: string) =>
  `EXISTS (SELECT 1 FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
            WHERE m.usuario_id = ${usuario} AND m.activa AND u.activo AND (r.es_dueno OR ${permiso} = ANY (r.permisos)))`;

interface Exigencia {
  valor: number;
  referencia: string | null;
  mensaje: string;
  estado?: 403 | 409;
  /** Regla de la empresa: hasta `limite` no se pide autorización, contando lo ya hecho sin ella (`usado`). */
  libre?: { limite: number; usado(): Promise<number>; por: string };
}

/**
 * Exige el permiso para esta operación. Si la persona no lo tiene, gasta una autorización vigente de las que trae la
 * petición (cabecera X-Autorizacion): del mismo permiso, la misma operación y por al menos ese valor. Sin ella responde
 * 403 con `codigo: 'requiere_autorizacion'` y lo que la web necesita para pedirla.
 *
 * Va dentro de la transacción de la operación: si esta falla, la autorización queda sin usar. Devuelve quién autorizó, o null si no hizo falta: tiene el
 * permiso, o cabe en el monto libre.
 */
export async function exigirPermiso(q: Q, s: Sesion, permiso: PermisoAutorizable, o: Exigencia): Promise<string | null> {
  if (tienePermiso(s, permiso)) return null;
  const limite = o.libre?.limite ?? 0;
  if (o.libre && o.valor <= limite && (await o.libre.usado()) + o.valor <= limite) return null;
  if (s.autorizaciones?.length) {
    const [a] = await q<{ decidida_por: string }>(
      `UPDATE autorizaciones SET usada_en = now()
        WHERE id = (SELECT a.id FROM autorizaciones a
                     WHERE a.id = ANY($1::uuid[]) AND a.solicitante_id = $2 AND a.permiso = $3 AND a.estado = 'aprobada' AND a.usada_en IS NULL
                       AND a.vence_en > now() AND a.valor >= $4 AND a.referencia IS NOT DISTINCT FROM $5::uuid AND ${CON_PERMISO('a.decidida_por', '$3')}
                     ORDER BY a.valor LIMIT 1 FOR UPDATE)
          AND usada_en IS NULL
        RETURNING decidida_por`,
      [s.autorizaciones, s.usuarioId, permiso, o.valor, o.referencia],
    );
    if (a) return a.decidida_por;
  }
  throw new HttpException(
    { message: limite ? `${o.mensaje}: con él, lo hecho sin autorización pasaría de ${pesos(limite)} ${o.libre!.por}` : o.mensaje, codigo: 'requiere_autorizacion', permiso, valor: o.valor, referencia: o.referencia, detalle: AUTORIZABLES[permiso](o.valor) },
    o.estado ?? 403,
  );
}
