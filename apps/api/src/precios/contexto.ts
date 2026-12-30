import { ContextoPrecios, ListaPrecios, Momento, momentoEnChile, Promocion } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { sumarDias } from '../comun/fechas';
import { lineasVigentes } from '../contratos/vigentes';
import { impuestosDeVenta } from '../impuestos/adicionales-venta';

/**
 * Lee de la base lo que `preciar` (@erpia/dominio) necesita para poner precio a una venta: la lista que corresponde, los
 * precios por cantidad y las promociones que pueden aplicar. Lo usan la venta, la cotización y los pedidos, y
 * GET /precios/vigentes para que el POS calcule lo mismo.
 */

export interface AmbitoPrecios {
  sucursalId: string;
  clienteId?: string | null;
  /** Solo lo de estos productos (una venta). Sin indicar, todo el catálogo (el POS). */
  productoIds?: string[];
  /** Fecha y hora en Chile; por defecto, ahora. */
  momento?: Momento;
}

/** De cada categoría, ella misma y sus superiores, de la más cercana a la más lejana. */
export async function categoriasConSuperiores(q: Q): Promise<Map<string, string[]>> {
  const filas = await q<{ id: string; padre_id: string | null }>(`SELECT id, padre_id FROM categorias`);
  const padre = new Map(filas.map((c) => [c.id, c.padre_id]));
  return new Map(
    filas.map((c) => {
      const cadena: string[] = [];
      for (let id: string | null | undefined = c.id; id && !cadena.includes(id); id = padre.get(id)) cadena.push(id);
      return [c.id, cadena];
    }),
  );
}

export interface FilaLista {
  id: string;
  nombre: string;
  ajuste_porcentaje: string;
  redondeo: number;
}

/** Las listas con sus ajustes por categoría y sus precios propios (todos o solo los de unos productos), como las usa `precioDeLista`. */
export async function completarListas(q: Q, filas: FilaLista[], productoIds?: string[], superiores = () => categoriasConSuperiores(q)): Promise<ListaPrecios[]> {
  if (!filas.length) return [];
  const ids = filas.map((l) => l.id);
  const ajustes = await q<{ lista_id: string; categoria_id: string; ajuste_porcentaje: string }>(
    `SELECT lista_id, categoria_id, ajuste_porcentaje FROM lista_precio_categorias WHERE lista_id = ANY($1::uuid[])`,
    [ids],
  );
  const propios = await q<{ lista_id: string; producto_id: string; precio: string }>(
    `SELECT lista_id, producto_id, precio FROM lista_precio_productos
      WHERE lista_id = ANY($1::uuid[]) AND ($2::uuid[] IS NULL OR producto_id = ANY($2::uuid[]))`,
    [ids, productoIds ?? null],
  );
  const cadenas = ajustes.length ? await superiores() : new Map<string, string[]>();
  return filas.map((l) => {
    // El ajuste de una categoría vale también para sus subcategorías, salvo que tengan el suyo.
    const deCategoria = new Map(ajustes.filter((x) => x.lista_id === l.id).map((x) => [x.categoria_id, Number(x.ajuste_porcentaje)]));
    const categorias: Record<string, number> = {};
    for (const [id, cadena] of cadenas) {
      const cercana = cadena.find((c) => deCategoria.has(c));
      if (cercana) categorias[id] = deCategoria.get(cercana)!;
    }
    return {
      id: l.id, nombre: l.nombre, ajustePorcentaje: Number(l.ajuste_porcentaje), redondeo: Number(l.redondeo), categorias,
      productos: Object.fromEntries(propios.filter((x) => x.lista_id === l.id).map((x) => [x.producto_id, Number(x.precio)])),
    };
  });
}

/** La lista del cliente, si tiene una activa; si no, la de la sucursal; si tampoco, ninguna (precio de góndola). */
async function listaQueCorresponde(q: Q, a: AmbitoPrecios, superiores: () => Promise<Map<string, string[]>>): Promise<ListaPrecios | null> {
  const filas = await q<FilaLista>(
    `SELECT l.id, l.nombre, l.ajuste_porcentaje, l.redondeo FROM listas_precios l
      WHERE l.activa AND l.id IN ((SELECT lista_precio_id FROM clientes WHERE id = $2), (SELECT lista_precio_id FROM sucursales WHERE id = $1))
      ORDER BY (l.id = (SELECT lista_precio_id FROM clientes WHERE id = $2)) DESC NULLS LAST LIMIT 1`,
    [a.sucursalId, a.clienteId ?? null],
  );
  return (await completarListas(q, filas, a.productoIds, superiores))[0] ?? null;
}

/**
 * Promociones activas alrededor de la fecha. Trae también las de ayer y las de mañana: una franja que cruza la medianoche
 * pertenece al día en que empezó, y el POS puede quedar abierto de un día para otro. `preciar` decide cuál corre.
 */
async function promocionesCercanas(q: Q, a: AmbitoPrecios, fecha: string, superiores: () => Promise<Map<string, string[]>>): Promise<Promocion[]> {
  const filas = await q<Record<string, any>>(
    `SELECT p.id, p.nombre, p.tipo, p.porcentaje, p.precio, p.lleva, p.paga, p.combinable, p.alcance, p.desde::text AS desde, p.hasta::text AS hasta, p.dias,
            to_char(p.hora_desde, 'HH24:MI') AS hora_desde, to_char(p.hora_hasta, 'HH24:MI') AS hora_hasta, p.lista_id,
            COALESCE((SELECT jsonb_agg(x.producto_id) FROM promocion_productos x WHERE x.promocion_id = p.id AND ($2::uuid[] IS NULL OR x.producto_id = ANY($2::uuid[]))), '[]') AS productos,
            COALESCE((SELECT jsonb_agg(x.categoria_id) FROM promocion_categorias x WHERE x.promocion_id = p.id), '[]') AS categorias,
            COALESCE((SELECT jsonb_agg(x.sucursal_id) FROM promocion_sucursales x WHERE x.promocion_id = p.id), '[]') AS sucursales
       FROM promociones p
      WHERE p.activa AND p.desde <= $3::date AND (p.hasta IS NULL OR p.hasta >= $4::date)
        AND (NOT EXISTS (SELECT 1 FROM promocion_sucursales x WHERE x.promocion_id = p.id)
             OR EXISTS (SELECT 1 FROM promocion_sucursales x WHERE x.promocion_id = p.id AND x.sucursal_id = $1))
      ORDER BY p.id`,
    [a.sucursalId, a.productoIds ?? null, sumarDias(fecha, 1), sumarDias(fecha, -1)],
  );
  const cadenas = filas.some((f) => f.alcance === 'categorias') ? await superiores() : new Map<string, string[]>();
  return filas.map((f) => ({
    id: f.id, nombre: f.nombre, tipo: f.tipo,
    porcentaje: f.porcentaje === null ? null : Number(f.porcentaje),
    precio: f.precio === null ? null : Number(f.precio),
    lleva: f.lleva === null ? null : Number(f.lleva),
    paga: f.paga === null ? null : Number(f.paga),
    combinable: f.combinable, alcance: f.alcance, productoIds: f.productos,
    // Una promoción de una categoría vale para todas sus subcategorías.
    categoriaIds: f.alcance === 'categorias' ? [...cadenas].filter(([, cadena]) => cadena.some((c) => f.categorias.includes(c))).map(([id]) => id) : [],
    sucursalIds: f.sucursales, listaId: f.lista_id, desde: f.desde, hasta: f.hasta, dias: (f.dias as number[]).map(Number),
    horaDesde: f.hora_desde, horaHasta: f.hora_hasta,
  }));
}

export async function cargarContextoPrecios(q: Q, a: AmbitoPrecios): Promise<ContextoPrecios> {
  const momento = a.momento ?? momentoEnChile();
  let leidas: Promise<Map<string, string[]>> | undefined;
  const superiores = () => (leidas ??= categoriasConSuperiores(q));
  const lista = await listaQueCorresponde(q, a, superiores);
  const tramos = await q<{ producto_id: string; lista_id: string | null; desde: string; precio: string }>(
    `SELECT producto_id, lista_id, desde, precio FROM precios_cantidad
      WHERE (lista_id IS NULL OR lista_id = $1) AND ($2::uuid[] IS NULL OR producto_id = ANY($2::uuid[])) ORDER BY producto_id, desde`,
    [lista?.id ?? null, a.productoIds ?? null],
  );
  const contratos = a.clienteId
    ? await lineasVigentes(q, { tipo: 'venta', parteId: a.clienteId, sucursalId: a.sucursalId, fecha: momento.fecha, productoIds: a.productoIds })
    : {};
  return {
    ...(Object.keys(contratos).length ? { contratos } : {}),
    lista,
    tramos: tramos.map((t) => ({ productoId: t.producto_id, listaId: t.lista_id, desde: Number(t.desde), precio: Number(t.precio) })),
    promociones: await promocionesCercanas(q, a, momento.fecha, superiores),
    sucursalId: a.sucursalId,
    momento,
    impuestos: await impuestosDeVenta(q, a.clienteId, momento.fecha, a.productoIds),
  };
}
