import { BadRequestException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { Q } from '../comun/db.service';

/**
 * Forma de los datos que ve otro sistema: la misma en las rutas GET de integración y en el campo `datos` de los
 * eventos salientes. Cambiarla rompe a los otros sistemas: se agrega, no se renombra.
 */

/** Marca de tiempo con microsegundos, para que el cursor no salte ni repita filas con el mismo milisegundo. */
const MARCA = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export const SQL_CLIENTE = `
  SELECT c.*, ${MARCA('c.actualizado_en')} AS marca,
         COALESCE((SELECT json_agg(json_build_object('sistema', x.sistema, 'externoId', x.externo_id) ORDER BY x.sistema)
                     FROM ids_externos x WHERE x.recurso = 'cliente' AND x.recurso_id = c.id::text), '[]'::json) AS externos
    FROM clientes c`;

export const SQL_PRODUCTO = `
  SELECT p.id, p.sku, p.nombre, p.precio, p.exento, p.activo, p.actualizado_en, ${MARCA('p.actualizado_en')} AS marca,
         COALESCE((SELECT array_agg(cb.codigo ORDER BY cb.codigo) FROM codigos_barra cb WHERE cb.producto_id = p.id), '{}') AS codigos
    FROM productos p`;

export interface ClienteIntegracion {
  id: string;
  /** null en los clientes extranjeros (hito C7.2). */
  rut: string | null;
  razonSocial: string;
  giro: string | null;
  direccion: string | null;
  comuna: string | null;
  ciudad: string | null;
  email: string | null;
  telefono: string | null;
  actualizadoEn: string;
  externos: { sistema: string; externoId: string }[];
}

export const aClienteIntegracion = (c: Record<string, any>): ClienteIntegracion => ({
  id: c.id,
  rut: c.rut === null ? null : normalizarRut({ cuerpo: c.rut, dv: c.dv }),
  razonSocial: c.razon_social,
  giro: c.giro,
  direccion: c.direccion,
  comuna: c.comuna,
  ciudad: c.ciudad,
  email: c.email,
  telefono: c.telefono,
  actualizadoEn: new Date(c.actualizado_en).toISOString(),
  externos: c.externos ?? [],
});

export const aProductoIntegracion = (p: Record<string, any>) => ({
  id: p.id as string,
  sku: p.sku as string,
  nombre: p.nombre as string,
  codigosBarra: (p.codigos as string[] | null) ?? [],
  precio: Number(p.precio),
  exento: p.exento as boolean,
  activo: p.activo as boolean,
  actualizadoEn: new Date(p.actualizado_en).toISOString(),
});

export async function clienteIntegracion(q: Q, id: string): Promise<ClienteIntegracion | null> {
  const [c] = await q(`${SQL_CLIENTE} WHERE c.id = $1`, [id]);
  return c ? aClienteIntegracion(c) : null;
}

export async function productoIntegracion(q: Q, id: string) {
  const [p] = await q(`${SQL_PRODUCTO} WHERE p.id = $1`, [id]);
  return p ? aProductoIntegracion(p) : null;
}

/** Varios productos a la vez, listos para `OutboxService.encolarLote`. */
export async function productosIntegracion(q: Q, ids: string[]) {
  const filas = await q(`${SQL_PRODUCTO} WHERE p.id = ANY($1::uuid[]) ORDER BY p.id`, [ids]);
  return filas.map((p) => ({ recursoId: p.id as string, cuerpo: aProductoIntegracion(p) }));
}

/* ------------------------------------------------------------------ paginación */

export const PaginaSchema = z.object({
  desde: z.string().datetime({ offset: true }).optional(),
  cursor: z.string().max(200).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

/** Cursor opaco: base64url de "marca|id". */
export const crearCursor = (marca: string, id: string) => Buffer.from(`${marca}|${id}`, 'utf8').toString('base64url');

export function leerCursor(cursor: string | undefined): { marca: string; id: string } | null {
  if (!cursor) return null;
  const [marca, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!marca || !id || Number.isNaN(Date.parse(marca)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new BadRequestException('El cursor no es válido');
  }
  return { marca, id };
}

/** Página ordenada por (actualizado_en, id), desde una fecha y después de un cursor. */
export async function paginar<T>(
  q: Q,
  base: string,
  alias: string,
  f: z.infer<typeof PaginaSchema>,
  mapear: (fila: Record<string, any>) => T,
): Promise<{ datos: T[]; siguiente: string | null }> {
  const c = leerCursor(f.cursor);
  const filas = await q(
    `${base}
      WHERE ($1::timestamptz IS NULL OR ${alias}.actualizado_en >= $1::timestamptz)
        AND ($2::timestamptz IS NULL OR (${alias}.actualizado_en, ${alias}.id) > ($2::timestamptz, $3::uuid))
      ORDER BY ${alias}.actualizado_en, ${alias}.id
      LIMIT $4`,
    [f.desde ?? null, c?.marca ?? null, c?.id ?? null, f.limite + 1],
  );
  const pagina = filas.slice(0, f.limite);
  const ultima = pagina[pagina.length - 1];
  return { datos: pagina.map(mapear), siguiente: filas.length > f.limite && ultima ? crearCursor(ultima.marca, ultima.id) : null };
}
