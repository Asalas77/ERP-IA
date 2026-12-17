import { Q } from '../comun/db.service';
import { costoReceta, FuentesCosto, Grafo, RecetaGrafo } from './calculo';

/** Receta vigente con sus insumos, tal como está guardada. */
export interface RecetaVigente extends RecetaGrafo {
  id: string;
  version: number;
  modo: 'venta' | 'produccion';
  costoEstandar: number;
  insumos: { linea: number; productoId: string; cantidad: number; mermaPct: number; costoUnitario: number }[];
}

/** Las recetas vigentes de la empresa y los costos de sus insumos: lo necesario para costear y validar. */
export interface Costeo extends FuentesCosto {
  recetas: Map<string, RecetaVigente>;
}

/** Recetas vigentes con sus insumos, por producto. */
export async function recetasVigentes(q: Q, productoIds?: string[]): Promise<Map<string, RecetaVigente>> {
  const filas = await q<{
    id: string; producto_id: string; version: number; modo: 'venta' | 'produccion'; rendimiento: string; costo_estandar: string;
    insumos: { linea: number; productoId: string; cantidad: number; mermaPct: number; costoUnitario: number }[];
  }>(
    `SELECT r.id, r.producto_id, r.version, r.modo, r.rendimiento, r.costo_estandar,
            COALESCE((SELECT json_agg(json_build_object('linea', i.linea, 'productoId', i.producto_id, 'cantidad', i.cantidad, 'mermaPct', i.merma_pct,
                                                        'costoUnitario', i.costo_unitario) ORDER BY i.linea)
                        FROM receta_insumos i WHERE i.receta_id = r.id), '[]') AS insumos
       FROM recetas r WHERE r.vigente AND ($1::uuid[] IS NULL OR r.producto_id = ANY($1::uuid[]))`,
    [productoIds ?? null],
  );
  return new Map(
    filas.map((r) => [
      r.producto_id,
      {
        id: r.id, productoId: r.producto_id, version: Number(r.version), modo: r.modo, rendimiento: Number(r.rendimiento), costoEstandar: Number(r.costo_estandar),
        insumos: r.insumos.map((i) => ({ linea: Number(i.linea), productoId: i.productoId, cantidad: Number(i.cantidad), mermaPct: Number(i.mermaPct), costoUnitario: Number(i.costoUnitario) })),
      },
    ]),
  );
}

/** Costo promedio de cada producto indicado; un pack vale el costo de su base por su cantidad. */
export async function costosPromedio(q: Q, productoIds: string[]): Promise<Map<string, number>> {
  if (!productoIds.length) return new Map();
  const filas = await q<{ id: string; costo: string }>(
    `SELECT p.id, CASE WHEN p.tipo = 'pack' THEN b.costo_promedio * p.pack_cantidad ELSE p.costo_promedio END AS costo
       FROM productos p LEFT JOIN productos b ON b.id = p.pack_de WHERE p.id = ANY($1::uuid[])`,
    [productoIds],
  );
  return new Map(filas.map((f) => [f.id, Number(f.costo ?? 0)]));
}

/** Todas las recetas vigentes y el costo promedio de todos sus insumos (y de los productos extra indicados). */
export async function cargarCosteo(q: Q, extra: string[] = []): Promise<Costeo> {
  const recetas = await recetasVigentes(q);
  const ids = new Set(extra);
  for (const r of recetas.values()) for (const i of r.insumos) ids.add(i.productoId);
  const costos = await costosPromedio(q, [...ids]);
  const produccion = new Map([...recetas].filter(([, r]) => r.modo === 'produccion'));
  return { recetas, costos, produccion };
}

/** Grafo producto → insumos de las recetas vigentes. */
export const grafoDe = (c: Costeo): Grafo => new Map([...c.recetas].map(([id, r]) => [id, r.insumos.map((i) => i.productoId)]));

/** Costo por unidad de hoy de la receta vigente de un producto (0 si no tiene). */
export function costoActual(c: Costeo, productoId: string): number {
  const r = c.recetas.get(productoId);
  return r ? costoReceta(r, c).costo : 0;
}
