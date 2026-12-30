import { createHash } from 'node:crypto';
import { ConflictException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Q } from './db.service';

/*
 * Edición simultánea: dos personas abren la misma ficha y las dos guardan. Cada ficha que se edita lleva su `version`, un texto
 * opaco que sale de lo que en ella se edita (no de fechas: un cambio de stock no es una edición de la ficha). Quien guarda la
 * devuelve en el encabezado If-Match; si ya no calza, la API responde 409 con quién la cambió y cómo está ahora.
 */

/** Con las claves ordenadas: el mismo contenido da siempre el mismo texto. */
function canonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonico).join(',')}]`;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonico(x)}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
export const resumenDe = (contenido: unknown) => createHash('sha256').update(canonico(contenido)).digest('base64url').slice(0, 22);

/** Las versiones de un encabezado If-Match, sin comillas ni prefijo débil; null si no viene. */
export function versionesPedidas(ifMatch: string | undefined): string[] | null {
  const xs = (ifMatch ?? '').split(',').map((x) => x.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1')).filter(Boolean);
  return xs.length ? xs : null;
}

/** El encabezado If-Match de la petición, si viene. */
export const VersionLeida = createParamDecorator((_: unknown, ctx: ExecutionContext): string | undefined => {
  const v = ctx.switchToHttp().getRequest().headers['if-match'];
  return typeof v === 'string' ? v.slice(0, 500) : undefined;
});

/** Documenta el encabezado en la especificación. */
export const ConVersion = () =>
  ApiHeader({
    name: 'If-Match', required: false,
    description: 'Opcional: la `version` con que se abrió la ficha. Si otra persona la cambió entre medio, responde 409 con `codigo: "editado_por_otro"`, `por`, `en` y `actual`.',
  });

/** Cambios que no son de la ficha, aunque queden anotados en ella. */
const NO_SON_EDICION = ['cambiar_foto', 'quitar_foto', 'conflicto_integracion', 'cambiar_precios'];

interface Ficha<F> {
  /** Lo que trae If-Match; sin él no se revisa nada. */
  leida: string | undefined;
  /** Con qué nombre queda en la auditoría. */
  entidad: string;
  id: string;
  /** Cómo está ahora, con la forma del GET. Se llama con la fila ya bloqueada. */
  actual: () => Promise<F>;
  /** Si la versión tiene partes (la de una lista de precios), cuál se compara. */
  parte?: (version: string) => string;
  /** Lo que se busca en la auditoría, si no son las ediciones de siempre. */
  acciones?: string[];
}

/**
 * Compara la versión que leyó quien guarda con la vigente. Va dentro de la transacción y con la fila bloqueada: entre la
 * comparación y el cambio nadie más puede guardar.
 */
export async function exigirVersion<F extends { version: string }>(q: Q, f: Ficha<F>): Promise<void> {
  const leidas = versionesPedidas(f.leida);
  if (!leidas || leidas.includes('*')) return;
  const actual = await f.actual();
  const parte = f.parte ?? ((v: string) => v);
  if (leidas.some((v) => parte(v) === parte(actual.version))) return;
  // Un cambio de muchos a la vez (precios, importación) se anota sin decir en cuáles fue.
  const [a] = await q<{ nombre: string | null; cambios: { llave?: string }; creado_en: Date }>(
    `SELECT u.nombre, a.cambios, a.creado_en FROM audit_logs a LEFT JOIN usuarios u ON u.id = a.actor_id
      WHERE a.entidad = $1 AND (a.entidad_id = $2::uuid OR (a.entidad_id IS NULL AND $1 = 'producto') OR a.cambios->>'productoId' = $2::text)
        AND CASE WHEN $4::text[] IS NULL THEN a.accion <> ALL($3::text[]) ELSE a.accion = ANY($4::text[]) END
      ORDER BY a.id DESC LIMIT 1`,
    [f.entidad, f.id, NO_SON_EDICION, f.acciones ?? null],
  );
  const por = a ? (a.nombre ?? a.cambios.llave ?? null) : null;
  throw new ConflictException({
    message: `${por ?? 'Otra persona'} cambió esto mientras lo editabas`, codigo: 'editado_por_otro', por, en: a ? new Date(a.creado_en).toISOString() : null, actual,
  });
}
