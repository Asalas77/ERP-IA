import { diaDeLaSemana } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { prorratear } from '../contabilidad/motor';
import { parametros } from '../parametros/parametros';
import { porcentaje, redondear2, redondear3 } from '../produccion/calculo';
import { Alcance, SQL_ALCANCE } from './comun';

/**
 * Qué dejó una promoción: lo vendido con ella (neto, descuento y costo, menos lo devuelto) y si se vendieron más unidades
 * por día que antes. La venta neta y el costo salen de las mismas fuentes que el margen por producto (reportes/margen.ts):
 * el neto de cada venta repartido entre sus líneas y el costo que registró el kardex. Suma la base y no JavaScript, porque
 * una promoción de todo el local puede tener cientos de miles de líneas.
 */

export interface PromocionResultados {
  id: string;
  alcance: Alcance;
  /** Productos o categorías del alcance. */
  ids: string[];
  sucursalIds: string[];
  /** Unidades de medida que la promoción ignora (las de peso, en un "lleva N, paga M"). */
  porPeso: string[];
  desde: string;
  hasta: string | null;
  dias: number[];
  horaDesde: string | null;
  horaHasta: string | null;
  activa: boolean;
}

/** Productos que se detallan (los de mayor venta); los totales son de todos. */
const MAX_PRODUCTOS = 200;

/**
 * `l`: todas las líneas de las ventas que tienen la promoción (no solo las suyas: el neto y el costo se reparten entre las
 * líneas del documento). `d`: lo devuelto de esas ventas, con signo negativo. `documento` es el que movió el stock: la
 * venta, la guía de despacho que la entregó o la devolución.
 */
const SQL_VENDIDO = `
  WITH v AS (
    SELECT v.id, v.neto, tasa_impuesto('iva', (v.creada_en AT TIME ZONE 'America/Santiago')::date) AS iva, v.tipo_documento <> 'boleta' OR EXISTS (SELECT 1 FROM documentos x WHERE x.venta_id = v.id) AS devuelve_neto
      FROM ventas v WHERE v.estado = 'pagada' AND v.id IN (SELECT venta_id FROM venta_lineas WHERE promocion_id = $1)
  ), l AS (
    SELECT l.venta_id, l.linea, l.producto_id, l.cantidad, l.exento, l.promocion_id IS NOT DISTINCT FROM $1 AS suya, v.devuelve_neto, v.iva,
           COALESCE(l.despacho_id, l.venta_id) AS documento, COALESCE(l.despacho_linea, l.linea) AS documento_linea,
           COALESCE(p.pack_de, p.id) AS base_id, COALESCE(p.pack_cantidad, 1) AS por_pack,
           CASE WHEN l.exento THEN l.total ELSE v.neto * l.total / NULLIF(sum(l.total) FILTER (WHERE NOT l.exento) OVER (PARTITION BY l.venta_id), 0) END AS neto,
           -- Una línea de una cotización o un pedido trae la promoción dentro de su precio: su descuento es lo que bajó del de góndola.
           CASE WHEN l.descuento_promocion > 0 THEN l.descuento_promocion ELSE GREATEST(round(l.precio_base * l.cantidad) - l.total, 0) END AS descuento
      FROM venta_lineas l JOIN v ON v.id = l.venta_id JOIN productos p ON p.id = l.producto_id
  ), d AS (
    SELECT l.venta_id, l.producto_id, l.suya, l.base_id, l.por_pack, -dl.cantidad AS cantidad, d.id AS documento, l.linea AS documento_linea,
           -- Con nota de crédito, la línea devuelta ya se guardó neta; sin ella, con IVA (caja/devoluciones.service.ts).
           -CASE WHEN l.exento OR l.devuelve_neto THEN dl.total
                 ELSE round(sum(dl.total) FILTER (WHERE NOT l.exento) OVER (PARTITION BY d.id) * 100 / (100 + l.iva)) * dl.total
                      / NULLIF(sum(dl.total) FILTER (WHERE NOT l.exento) OVER (PARTITION BY d.id), 0) END AS neto,
           -CASE WHEN dl.descuento_promocion > 0 THEN dl.descuento_promocion ELSE l.descuento * dl.cantidad / l.cantidad END AS descuento
      FROM devoluciones d JOIN devolucion_lineas dl ON dl.devolucion_id = d.id JOIN l ON l.venta_id = d.venta_id AND l.linea = dl.linea
  ), lineas AS (
    SELECT venta_id, producto_id, suya, base_id, cantidad, cantidad * por_pack AS peso, documento, documento_linea, neto, descuento FROM l
    UNION ALL
    SELECT venta_id, producto_id, suya, base_id, cantidad, cantidad * por_pack, documento, documento_linea, neto, descuento FROM d
  ), kardex AS (
    SELECT m.origen_id, m.producto_id, m.producto_venta_id, m.venta_linea, sum(-m.cantidad * m.costo_unitario) AS costo
      FROM movimientos_stock m
     WHERE m.origen_tipo IN ('venta', 'despacho', 'devolucion') AND m.origen_id IN (SELECT documento FROM lineas) GROUP BY 1, 2, 3, 4
  ), propio AS (
    SELECT origen_id, producto_id, costo FROM kardex WHERE producto_venta_id IS NULL
  ), plato AS (
    SELECT origen_id, venta_linea, sum(costo) AS costo FROM kardex WHERE producto_venta_id IS NOT NULL GROUP BY 1, 2
  ), costeadas AS (
    -- El kardex solo dice de qué línea es cada salida en los platos con receta: entre líneas del mismo producto se reparte por cantidad.
    SELECT x.*, COALESCE(plato.costo, propio.costo * x.peso / sum(x.peso) OVER (PARTITION BY x.documento, x.base_id), 0) AS costo
      FROM lineas x LEFT JOIN propio ON propio.origen_id = x.documento AND propio.producto_id = x.base_id
      LEFT JOIN plato ON plato.origen_id = x.documento AND plato.venta_linea = x.documento_linea
  )
  SELECT c.producto_id AS id, p.sku, p.nombre, p.unidad, count(DISTINCT c.venta_id)::int AS ventas, sum(c.cantidad)::text AS unidades, sum(c.neto)::text AS neto,
         sum(c.descuento)::text AS descuento, sum(c.costo)::text AS costo
    FROM costeadas c JOIN productos p ON p.id = c.producto_id WHERE c.suya
   GROUP BY GROUPING SETS ((c.producto_id, p.sku, p.nombre, p.unidad), ())`;

interface FilaVendido {
  /** Nulo en la fila del total. */
  id: string | null;
  sku: string;
  nombre: string;
  unidad: string;
  ventas: number;
  unidades: string | null;
  neto: string | null;
  descuento: string | null;
  costo: string | null;
}

interface Periodo {
  desde: string;
  hasta: string;
  /** Días del período en que corre la promoción (si es solo los lunes, los lunes). */
  dias: number;
}

/** Los días de la promoción que hay entre dos fechas; null si no hay ninguno. */
function periodo(desde: string, hasta: string, dias: number[]): Periodo | null {
  let cuantos = 0;
  for (let i = 0; i <= diasEntre(desde, hasta); i++) if (!dias.length || dias.includes(diaDeLaSemana(sumarDias(desde, i)))) cuantos++;
  return cuantos ? { desde, hasta, dias: cuantos } : null;
}

export async function resultadosPromocion(q: Q, p: PromocionResultados, conCostos: boolean) {
  const filas = await q<FilaVendido>(SQL_VENDIDO, [p.id]);
  const total = filas.find((f) => f.id === null);
  const productos = filas.filter((f) => f.id !== null).sort((a, b) => Number(b.neto) - Number(a.neto));
  // Cada columna se redondea una vez, en el total, y se reparte: así los productos suman el total.
  const columna = (campo: 'neto' | 'descuento' | 'costo') => {
    const suma = Math.round(Number(total?.[campo] ?? 0));
    return { suma, partes: prorratear(suma, productos.map((f) => Number(f[campo]))) };
  };
  const [neto, descuento, costo] = [columna('neto'), columna('descuento'), columna('costo')];
  const montos = (n: number, d: number, c: number) => ({ neto: n, descuento: d, ...(conCostos ? { costo: c, margen: n - c, margenPct: porcentaje(n - c, n) } : {}) });

  const { antes, durante, porProducto } = await comparar(q, p);
  const porDia = (unidades: number, x: Periodo | null) => (x ? redondear2(unidades / x.dias) : null);
  const resumen = (x: Periodo | null, cual: 'antes' | 'durante') => {
    if (!x) return null;
    const unidades = redondear3([...porProducto.values()].reduce((t, u) => t + u[cual], 0));
    return { ...x, unidades, porDia: porDia(unidades, x) };
  };
  return {
    /** Documentos con la promoción, aunque después se haya devuelto algo. */
    ventas: total?.ventas ?? 0,
    unidades: Number(total?.unidades ?? 0),
    ...montos(neto.suma, descuento.suma, costo.suma),
    /** Unidades de los productos de la promoción en todas sus ventas, antes de ella y mientras corre. */
    comparacion: { antes: resumen(antes, 'antes'), durante: resumen(durante, 'durante') },
    totalProductos: productos.length,
    productos: productos.slice(0, MAX_PRODUCTOS).map((f, i) => {
      const u = porProducto.get(f.id!);
      return {
        id: f.id!, sku: f.sku, nombre: f.nombre, unidad: f.unidad, unidades: Number(f.unidades), ...montos(neto.partes[i], descuento.partes[i], costo.partes[i]),
        antesPorDia: porDia(u?.antes ?? 0, antes), durantePorDia: porDia(u?.durante ?? 0, durante),
      };
    }),
  };
}

/**
 * Unidades vendidas de los productos del alcance, con y sin la promoción, en los días en que corre y en los mismos días de
 * la semana de los días anteriores (parámetro `promocionDiasAntes`). Cuenta el día completo aunque la promoción sea de unas horas: si la gente solo cambió la
 * hora de comprar, no se vendió más.
 */
async function comparar(q: Q, p: PromocionResultados) {
  const porProducto = new Map<string, { antes: number; durante: number }>();
  // Si la franja cruza la medianoche, su día termina cuando termina ella: la 01:00 del sábado es del viernes.
  const corte = p.horaDesde && p.horaHasta && p.horaHasta < p.horaDesde ? p.horaHasta : '00:00';
  const sucursales = p.sucursalIds.length ? p.sucursalIds : null;
  const [{ primera, ultima }] = await q<{ primera: string | null; ultima: string | null }>(
    `SELECT (SELECT ((min(v.creada_en) AT TIME ZONE 'America/Santiago') - $3::interval)::date::text FROM ventas v
              WHERE v.estado = 'pagada' AND ($2::uuid[] IS NULL OR v.sucursal_id = ANY($2::uuid[]))) AS primera,
            (SELECT ((max(v.creada_en) AT TIME ZONE 'America/Santiago') - $3::interval)::date::text FROM ventas v
              WHERE v.estado = 'pagada' AND v.id IN (SELECT venta_id FROM venta_lineas WHERE promocion_id = $1)) AS ultima`,
    [p.id, sucursales, corte],
  );
  // Hoy no cuenta mientras haya días completos: a media mañana haría parecer que se vende menos.
  const hoy = hoyEnChile();
  let fin = p.hasta && p.hasta < hoy ? p.hasta : p.desde < hoy ? sumarDias(hoy, -1) : hoy;
  // Si se desactivó antes de terminar, llega hasta su última venta.
  if (!p.activa && (ultima ?? '') < fin) fin = ultima ?? '';
  const durante = p.desde <= hoy && fin >= p.desde ? periodo(p.desde, fin, p.dias) : null;
  if (!durante) return { antes: null, durante, porProducto };
  // Un negocio que partió hace 10 días no tiene todos los días con los que comparar.
  const inicio = sumarDias(p.desde, -(await parametros(q)).promocionDiasAntes);
  const antes = primera && primera < p.desde ? periodo(primera > inicio ? primera : inicio, sumarDias(p.desde, -1), p.dias) : null;

  const filas = await q<{ producto_id: string; antes: string; durante: string }>(
    `SELECT x.producto_id, COALESCE(sum(x.cantidad) FILTER (WHERE x.dia < $4::date), 0)::text AS antes,
            COALESCE(sum(x.cantidad) FILTER (WHERE x.dia >= $4::date), 0)::text AS durante
       FROM (SELECT l.producto_id, l.cantidad - COALESCE(d.cantidad, 0) AS cantidad, ((v.creada_en AT TIME ZONE 'America/Santiago') - $6::interval)::date AS dia
               FROM ventas v JOIN venta_lineas l ON l.venta_id = v.id JOIN productos p ON p.id = l.producto_id
               LEFT JOIN (SELECT d.venta_id, dl.linea, sum(dl.cantidad) AS cantidad FROM devoluciones d JOIN devolucion_lineas dl ON dl.devolucion_id = d.id GROUP BY 1, 2) d
                      ON d.venta_id = l.venta_id AND d.linea = l.linea
              WHERE v.estado = 'pagada' AND v.creada_en >= ($3::date + $6::interval) AT TIME ZONE 'America/Santiago'
                AND v.creada_en < ($5::date + 1 + $6::interval) AT TIME ZONE 'America/Santiago'
                AND ($2::uuid[] IS NULL OR v.sucursal_id = ANY($2::uuid[])) AND p.unidad <> ALL($8::text[]) AND ${SQL_ALCANCE(p.alcance, '$1')}) x
      WHERE cardinality($7::int[]) = 0 OR extract(isodow FROM x.dia)::int = ANY($7::int[])
      GROUP BY x.producto_id`,
    [p.ids, sucursales, (antes ?? durante).desde, p.desde, durante.hasta, corte, p.dias, p.porPeso],
  );
  for (const f of filas) porProducto.set(f.producto_id, { antes: Number(f.antes), durante: Number(f.durante) });
  return { antes, durante, porProducto };
}
