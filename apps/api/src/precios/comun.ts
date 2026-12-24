import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import { Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { tienePermiso } from '../permisos/catalogo';
import { costoInsumo, margen, precioNeto, redondear2 } from '../produccion/calculo';
import { cargarCosteo, costoActual } from '../produccion/datos';

/** Piezas que comparten las listas, las promociones y el cambio masivo de precios (hito M1). */

/** El mismo máximo que acepta la ficha del producto. */
export const PRECIO_MAXIMO = 999_999_999;
export const PrecioSchema = z.number().int('El precio va en pesos, sin decimales').min(0, 'El precio no puede ser negativo').max(PRECIO_MAXIMO, 'El precio es demasiado alto');
/** Ajuste sobre el precio de góndola: -10 rebaja un 10 %, 10 lo recarga. */
export const AjusteSchema = z
  .number()
  .gt(-100, 'La rebaja debe ser menor que 100 %')
  .max(500, 'El recargo puede ser de hasta 500 %')
  .multipleOf(0.01, 'Usa hasta dos decimales');
export const RedondeoSchema = z.number().refine((r) => [1, 10, 50, 100].includes(r), 'El redondeo es a $1, $10, $50 o $100');

export type Alcance = 'todo' | 'categorias' | 'productos';

/** Un producto con lo necesario para calcular su precio y su margen. */
export interface ProductoPrecio {
  id: string;
  sku: string;
  nombre: string;
  unidad: string;
  categoriaId: string | null;
  precio: number;
  exento: boolean;
}

export const aProductoPrecio = (p: Record<string, any>): ProductoPrecio => ({
  id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad, categoriaId: p.categoria_id, precio: Number(p.precio), exento: p.exento,
});

/** Subconsulta con las categorías del parámetro y todas sus subcategorías. */
export const CON_SUBCATEGORIAS = (parametro: string) =>
  `(WITH RECURSIVE cats AS (SELECT id FROM categorias WHERE id = ANY(${parametro}::uuid[]) UNION SELECT c.id FROM categorias c JOIN cats ON c.padre_id = cats.id) SELECT id FROM cats)`;

/** Condición sobre `p` (productos) para los del alcance; `parametro` lleva los ids de las categorías o de los productos. */
export const SQL_ALCANCE = (alcance: Alcance, parametro: string) =>
  ({
    // Sin restricción, pero nombra el parámetro: Postgres rechaza los que sobran.
    todo: `${parametro}::uuid[] IS NOT NULL`,
    categorias: `p.categoria_id IN ${CON_SUBCATEGORIAS(parametro)}`,
    productos: `p.id = ANY(${parametro}::uuid[])`,
  })[alcance];

/** Productos activos del alcance, por nombre. */
export async function productosDelAlcance(q: Q, alcance: Alcance, ids: string[]): Promise<ProductoPrecio[]> {
  const filas = await q(
    `SELECT p.id, p.sku, p.nombre, p.unidad, p.categoria_id, p.precio, p.exento FROM productos p
      WHERE p.activo AND ${SQL_ALCANCE(alcance, '$1')} ORDER BY lower(p.nombre), p.id`,
    [ids],
  );
  return filas.map(aProductoPrecio);
}

/** Costo de hoy por unidad: el promedio (un pack, el de su base por su cantidad) o, en un plato, el de su receta. 0 si no se conoce. */
export async function costosDeHoy(q: Q, productoIds: string[]): Promise<Map<string, number>> {
  const costeo = await cargarCosteo(q, productoIds);
  return new Map(productoIds.map((id) => [id, costeo.recetas.get(id)?.modo === 'venta' ? costoActual(costeo, id) : costoInsumo(id, costeo).costo]));
}

/** Costo y margen % sobre el precio neto (los precios llevan IVA). Nulos si no se conoce el costo: no es un margen de 100 %. */
export function costoYMargen(p: { precio: number; exento: boolean }, costo: number, tasaIva: number): { costo: number | null; margenPct: number | null } {
  if (!(costo > 0)) return { costo: null, margenPct: null };
  return { costo: redondear2(costo), margenPct: margen(precioNeto(p.precio, p.exento, tasaIva), costo).margenPct };
}

/** Las palabras buscadas como patrones de LIKE, sin tildes; null si no se buscó nada. */
export const patronesDe = (texto?: string) =>
  texto
    ? texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).map((p) => `%${p.replace(/[\\%_]/g, '\\$&')}%`)
    : null;
export const SIN_TILDES = (columna: string) => `translate(lower(${columna}), 'áéíóúüñ', 'aeiouun')`;

/** Una lista se asigna a un cliente, una sucursal o una promoción solo si existe y está activa. */
export async function exigirListaActiva(q: Q, listaId: string): Promise<void> {
  const [lista] = await q(`SELECT 1 FROM listas_precios WHERE id = $1 AND activa`, [listaId]);
  if (!lista) throw new BadRequestException('La lista de precios no existe o está inactiva');
}

/**
 * Al crear o editar un cliente o una sucursal: cambiar su lista exige precios.editar. Si no, un cajero podría vender a
 * precio mayorista poniéndole esa lista a cualquier cliente. Entrega el cambio con los nombres, para la auditoría.
 */
export async function cambioDeLista(
  q: Q, s: Sesion, antes: string | null, nueva: string | null | undefined,
): Promise<{ listaPrecios?: { antes: string | null; despues: string | null } }> {
  if (nueva === undefined || nueva === antes) return {};
  if (!tienePermiso(s, 'precios.editar')) throw new ForbiddenException('Solo quien edita precios puede cambiar la lista de precios');
  if (nueva) await exigirListaActiva(q, nueva);
  const listas = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM listas_precios WHERE id = ANY($1::uuid[])`, [[antes, nueva].filter(Boolean)]);
  const nombre = (id: string | null) => listas.find((l) => l.id === id)?.nombre ?? null;
  return { listaPrecios: { antes: nombre(antes), despues: nombre(nueva) } };
}
