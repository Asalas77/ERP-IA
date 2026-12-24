import { calcularTotales } from '@erpia/dominio';
import { FilaLineaGuardada, lineaGuardada } from '../caja/lineas-guardadas';
import { Q } from '../comun/db.service';
import { prorratear } from '../contabilidad/motor';

/**
 * Margen por producto (hito C5.3). La venta es la neta (sin IVA) de las ventas vigentes del rango, menos las
 * devoluciones del rango; el costo es el que registró el kardex al vender (el costo del movimiento de stock de la venta)
 * menos el de lo que reingresó con las devoluciones. Es la misma fuente del costo de ventas contable
 * (`agregarCosto` en contabilidad/automaticos.ts), así la suma del costo coincide con el costo de ventas del libro. Lo
 * entregado con guía cuenta cuando se factura, con el costo del kardex de la guía (hito M3).
 *
 * Sobre la fecha: la venta cuenta el día en que se hizo. Las boletas se contabilizan al cerrar el turno, así que un
 * turno que cruza la medianoche del fin de mes, o que sigue abierto, puede dejar una diferencia contra el libro.
 */

const FECHA_CL = (columna: string) => `(${columna} AT TIME ZONE 'America/Santiago')::date`;

/** Una línea vendida (o devuelta, con signo negativo) con su venta neta y su costo. */
export interface LineaVendida {
  fecha: string;
  productoId: string;
  /** Unidades del producto vendido (negativas en una devolución). */
  unidades: number;
  /** Venta neta sin IVA, en pesos enteros (negativa en una devolución). */
  venta: number;
  /** Costo del kardex sin redondear (negativo en una devolución). */
  costo: number;
  /**
   * Asiento y categoría donde la contabilidad agrupa y redondea este costo: turno (boletas), venta (facturas), guía de
   * despacho o devolución, y la categoría del producto que movió el stock.
   */
  grupoCosto: string;
}

export interface FiltroMargen {
  sucursalId?: string | null;
  categoriaId?: string | null;
}

interface Movimiento {
  origen_id: string;
  producto_id: string;
  /** Hito C8.2: el plato con receta cuyo consumo originó el movimiento del insumo. */
  producto_venta_id: string | null;
  /**
   * Categorías con que la contabilidad agrupa y redondea el costo: la del costo de ventas (la del plato si el movimiento
   * es un insumo de una receta, hito C8.2) y la del inventario (la del producto que movió el stock).
   */
  categorias: string;
  costo: string;
}

const CATEGORIAS_COSTO = `COALESCE((CASE WHEN m.producto_venta_id IS NULL THEN p.categoria_id ELSE pv.categoria_id END)::text, '') || ':' || COALESCE(p.categoria_id::text, '')`;

/**
 * Una línea vendida por cada grupo de costo de sus movimientos (casi siempre uno): la primera lleva las unidades y la
 * venta; las demás, solo su costo. Así cada costo se redondea en su grupo, como el asiento.
 */
function porGrupo(base: Omit<LineaVendida, 'costo' | 'grupoCosto'>, grupo: string, movs: Movimiento[]): LineaVendida[] {
  if (!movs.length) return [{ ...base, costo: 0, grupoCosto: grupo }];
  const grupos = new Map<string, number>();
  for (const m of movs) grupos.set(m.categorias, (grupos.get(m.categorias) ?? 0) + Number(m.costo));
  return [...grupos].map(([categorias, costo], i) =>
    i === 0 ? { ...base, costo, grupoCosto: `${grupo}:${categorias}` } : { ...base, unidades: 0, venta: 0, costo, grupoCosto: `${grupo}:${categorias}` },
  );
}

/**
 * Empareja cada movimiento del kardex de un documento con la primera línea con stock aún libre del mismo producto (un
 * pack mueve su producto base). Un movimiento sin línea (el producto cambió de tipo, por ejemplo) queda suelto y su
 * costo se asigna al producto del kardex, para no perderlo.
 *
 * Hito C8.2: los insumos de un plato con receta (`producto_venta_id`) van todos a una línea de ese plato: el costo del
 * plato es la suma de sus insumos. Las líneas del mismo plato suman igual en el margen por producto.
 */
function emparejar<L extends { productoId: string; packDe: string | null; conStock: boolean }>(lineas: L[], movimientos: Movimiento[]) {
  const libres = lineas.filter((l) => l.conStock);
  const asignados = new Map<L, Movimiento[]>();
  const sueltos: Movimiento[] = [];
  for (const m of movimientos) {
    if (m.producto_venta_id) {
      const plato = lineas.find((l) => l.productoId === m.producto_venta_id);
      if (!plato) sueltos.push({ ...m, producto_id: m.producto_venta_id });
      else asignados.set(plato, [...(asignados.get(plato) ?? []), m]);
      continue;
    }
    const i = libres.findIndex((l) => m.producto_id === l.productoId || m.producto_id === l.packDe);
    if (i < 0) {
      sueltos.push(m);
      continue;
    }
    const [l] = libres.splice(i, 1);
    asignados.set(l, [...(asignados.get(l) ?? []), m]);
  }
  return { asignados, sueltos };
}

/** Las líneas vendidas y devueltas del rango, con su venta neta y su costo. */
export async function lineasVendidas(q: Q, desde: string, hasta: string, f: FiltroMargen = {}): Promise<LineaVendida[]> {
  const sucursal = f.sucursalId ?? null;
  const resultado: LineaVendida[] = [];

  /* ------------------------------------------------------------ ventas */
  const ventas = await q<{ id: string; tipo_documento: string; turno_id: string | null; neto: string; fecha: string }>(
    `SELECT v.id, v.tipo_documento, v.turno_id, v.neto, ${FECHA_CL('v.creada_en')}::text AS fecha FROM ventas v
      WHERE v.estado = 'pagada' AND v.tipo_documento IN ('boleta', 'factura', 'factura_exportacion') AND ${FECHA_CL('v.creada_en')} BETWEEN $1::date AND $2::date
        AND ($3::uuid IS NULL OR v.sucursal_id = $3)`,
    [desde, hasta, sucursal],
  );
  if (ventas.length) {
    const ids = ventas.map((v) => v.id);
    const lineas = await q<{ venta_id: string; despacho_id: string | null; producto_id: string; cantidad: string; total: string; exento: boolean; tipo: string; pack_de: string | null }>(
      `SELECT l.venta_id, l.despacho_id, l.producto_id, l.cantidad, l.total, l.exento, p.tipo, p.pack_de
         FROM venta_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.venta_id = ANY($1::uuid[]) ORDER BY l.venta_id, l.linea`,
      [ids],
    );
    const movimientos = await q<Movimiento>(
      `SELECT m.origen_id, m.producto_id, m.producto_venta_id, ${CATEGORIAS_COSTO} AS categorias, (-m.cantidad * m.costo_unitario)::text AS costo
         FROM movimientos_stock m JOIN productos p ON p.id = m.producto_id LEFT JOIN productos pv ON pv.id = m.producto_venta_id
        WHERE ((m.origen_tipo = 'venta' AND m.origen_id = ANY($1::uuid[])) OR (m.origen_tipo = 'despacho' AND m.origen_id = ANY($2::uuid[]) AND m.tipo = 'venta'))
        ORDER BY m.origen_id, m.id`,
      [ids, [...new Set(lineas.flatMap((l) => l.despacho_id ?? []))]],
    );
    const lineasDe = agrupar(lineas, (l) => l.venta_id);
    const movsDe = agrupar(movimientos, (m) => m.origen_id);
    for (const v of ventas) {
      const ls = (lineasDe.get(v.id) ?? []).map((l) => ({ ...l, productoId: l.producto_id, packDe: l.pack_de, conStock: l.tipo !== 'servicio' }));
      // Venta neta de cada línea: las exentas por su total; el neto de la venta repartido entre las afectas según su
      // total (como reparte los ingresos el asiento).
      const afectas = ls.filter((l) => !l.exento);
      const netos = prorratear(Number(v.neto), afectas.map((l) => Number(l.total)));
      const netoDe = new Map(afectas.map((l, i) => [l, netos[i]]));
      for (const [origen, lineasOrigen] of agrupar(ls, (l) => l.despacho_id ?? v.id)) {
        const grupo = origen !== v.id ? `g:${origen}` : v.tipo_documento === 'boleta' ? `t:${v.turno_id}` : `v:${v.id}`;
        const { asignados, sueltos } = emparejar(lineasOrigen, movsDe.get(origen) ?? []);
        for (const l of lineasOrigen) {
          const base = { fecha: v.fecha, productoId: l.producto_id, unidades: Number(l.cantidad), venta: l.exento ? Number(l.total) : netoDe.get(l)! };
          resultado.push(...porGrupo(base, grupo, asignados.get(l) ?? []));
        }
        for (const m of sueltos) {
          resultado.push({ fecha: v.fecha, productoId: m.producto_id, unidades: 0, venta: 0, costo: Number(m.costo), grupoCosto: `${grupo}:${m.categorias}` });
        }
      }
    }
  }

  /* ------------------------------------------------------------ devoluciones */
  const devoluciones = await q<{ id: string; venta_id: string; tipo_documento: string; con_documento: boolean; fecha: string; iva: string }>(
    `SELECT d.id, d.venta_id, v.tipo_documento, tasa_impuesto('iva', ${FECHA_CL('v.creada_en')}) AS iva, ${FECHA_CL('d.creada_en')}::text AS fecha,
            EXISTS (SELECT 1 FROM documentos doc WHERE doc.venta_id = v.id) AS con_documento
       FROM devoluciones d JOIN ventas v ON v.id = d.venta_id
      WHERE v.tipo_documento IN ('boleta', 'factura') AND ${FECHA_CL('d.creada_en')} BETWEEN $1::date AND $2::date
        AND ($3::uuid IS NULL OR v.sucursal_id = $3)`,
    [desde, hasta, sucursal],
  );
  if (devoluciones.length) {
    const ids = devoluciones.map((d) => d.id);
    const lineas = await q<FilaLineaGuardada & { devolucion_id: string; producto_id: string; tipo: string; pack_de: string | null }>(
      `SELECT dl.devolucion_id, vl.producto_id, dl.cantidad, vl.precio_unitario, vl.descuento_porcentaje, dl.descuento_promocion, vl.exento, p.tipo, p.pack_de
         FROM devolucion_lineas dl JOIN devoluciones d ON d.id = dl.devolucion_id
         JOIN venta_lineas vl ON vl.venta_id = d.venta_id AND vl.linea = dl.linea JOIN productos p ON p.id = vl.producto_id
        WHERE dl.devolucion_id = ANY($1::uuid[]) ORDER BY dl.devolucion_id, dl.linea`,
      [ids],
    );
    const movimientos = await q<Movimiento>(
      `SELECT m.origen_id, m.producto_id, m.producto_venta_id, ${CATEGORIAS_COSTO} AS categorias, (-m.cantidad * m.costo_unitario)::text AS costo
         FROM movimientos_stock m JOIN productos p ON p.id = m.producto_id LEFT JOIN productos pv ON pv.id = m.producto_venta_id
        WHERE m.origen_tipo = 'devolucion' AND m.origen_id = ANY($1::uuid[]) ORDER BY m.origen_id, m.id`,
      [ids],
    );
    const lineasDe = agrupar(lineas, (l) => l.devolucion_id);
    const movsDe = agrupar(movimientos, (m) => m.origen_id);
    for (const d of devoluciones) {
      const ls = (lineasDe.get(d.id) ?? []).map((l) => ({ ...l, productoId: l.producto_id, packDe: l.pack_de, conStock: l.tipo !== 'servicio' }));
      // Mismo cálculo que el asiento de la devolución: con documento tributario, la nota de crédito usa precios netos.
      const modo = d.con_documento ? 'factura' : (d.tipo_documento as 'boleta' | 'factura');
      const totales = calcularTotales(ls.map(lineaGuardada), modo, Number(d.iva));
      const afectas = ls.map((l, i) => ({ l, peso: totales.lineas[i].total })).filter((x) => !x.l.exento);
      const netos = prorratear(totales.neto, afectas.map((x) => x.peso));
      const netoDe = new Map(afectas.map((x, i) => [x.l, netos[i]]));
      // Solo reingresan al stock las líneas de una devolución que lo pidió: sin movimientos, el costo no se revierte.
      const movs = movsDe.get(d.id) ?? [];
      const { asignados, sueltos } = emparejar(movs.length ? ls : [], movs);
      ls.forEach((l, i) => {
        const base = { fecha: d.fecha, productoId: l.producto_id, unidades: -Number(l.cantidad), venta: -(l.exento ? totales.lineas[i].total : netoDe.get(l)!) };
        resultado.push(...porGrupo(base, `d:${d.id}`, asignados.get(l) ?? []));
      });
      for (const m of sueltos) {
        resultado.push({ fecha: d.fecha, productoId: m.producto_id, unidades: 0, venta: 0, costo: Number(m.costo), grupoCosto: `d:${d.id}:${m.categorias}` });
      }
    }
  }

  if (!f.categoriaId) return resultado;
  // La categoría incluye sus subcategorías.
  const productos = new Set(
    (
      await q<{ id: string }>(
        `WITH RECURSIVE cats AS (SELECT id FROM categorias WHERE id = $1 UNION SELECT c.id FROM categorias c JOIN cats ON c.padre_id = cats.id)
         SELECT id FROM productos WHERE categoria_id IN (SELECT id FROM cats) AND id = ANY($2::uuid[])`,
        [f.categoriaId, [...new Set(resultado.map((l) => l.productoId))]],
      )
    ).map((p) => p.id),
  );
  return resultado.filter((l) => productos.has(l.productoId));
}

function agrupar<T>(xs: T[], clave: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = clave(x);
    const lista = m.get(k);
    if (lista) lista.push(x);
    else m.set(k, [x]);
  }
  return m;
}

/* ------------------------------------------------------------------ agregación (pura) */

export interface TotalProducto {
  productoId: string;
  unidades: number;
  venta: number;
  costo: number;
}

/**
 * Suma por producto. El costo total se redondea como lo hace la contabilidad (por asiento y categoría) y se reparte
 * entre los productos en proporción a su costo exacto, así la suma de los costos por producto es la del libro al peso.
 */
export function totalesPorProducto(lineas: LineaVendida[]): TotalProducto[] {
  const porGrupo = new Map<string, number>();
  const porProducto = new Map<string, { unidades: number; venta: number; costo: number }>();
  for (const l of lineas) {
    porGrupo.set(l.grupoCosto, (porGrupo.get(l.grupoCosto) ?? 0) + l.costo);
    const p = porProducto.get(l.productoId) ?? { unidades: 0, venta: 0, costo: 0 };
    p.unidades += l.unidades;
    p.venta += l.venta;
    p.costo += l.costo;
    porProducto.set(l.productoId, p);
  }
  // El asiento redondea el costo de cada grupo (y omite los que no dan más de 0, con su signo).
  const costoTotal = [...porGrupo.entries()].reduce((t, [grupo, c]) => {
    const redondeado = Math.round(Math.abs(c)) * Math.sign(c);
    return t + (grupo.startsWith('d:') ? (redondeado < 0 ? redondeado : 0) : redondeado > 0 ? redondeado : 0);
  }, 0);
  const ids = [...porProducto.keys()];
  const costos = prorratear(costoTotal, ids.map((id) => porProducto.get(id)!.costo));
  return ids.map((id, i) => {
    const p = porProducto.get(id)!;
    return { productoId: id, unidades: Math.round(p.unidades * 1000) / 1000, venta: p.venta, costo: costos[i] };
  });
}

/** Porcentaje con un decimal; null si el denominador no es positivo. */
export const porcentaje = (parte: number, total: number): number | null => (total > 0 ? Math.round((parte / total) * 1000) / 10 : null);
/** Margen % sobre la venta (con un decimal). La venta puede ser negativa si hubo más devoluciones que ventas. */
export const margenPct = (margen: number, venta: number): number | null => (venta === 0 ? null : Math.round((margen / Math.abs(venta)) * 1000) / 10);
