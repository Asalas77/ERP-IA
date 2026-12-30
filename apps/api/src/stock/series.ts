import { BadRequestException, ConflictException } from '@nestjs/common';
import { NUMERO_SERIE, seriesPorLinea } from '@erpia/dominio';
import { z } from 'zod';
import { Q } from '../comun/db.service';

export const NumeroSerieSchema = z.string().trim().toUpperCase().regex(NUMERO_SERIE, 'Un número de serie tiene hasta 60 caracteres, sin espacios ni comas');
export const SeriesSchema = z.array(NumeroSerieSchema).max(1000);

export type TipoMovimientoSerie = 'ingreso' | 'venta' | 'devolucion' | 'baja' | 'alta' | 'traslado' | 'entrega' | 'devolucion_proveedor';

interface LineaConSeries {
  linea: number;
  productoId: string;
  descripcion: string;
  cantidad: number;
  series: string[];
}

interface FilaSerie {
  id: string;
  producto_id: string;
  numero: string;
  estado: 'disponible' | 'vendida' | 'baja' | 'en_camino' | 'entregada';
}

const ESTADO = { disponible: 'está disponible', vendida: 'ya se vendió', baja: 'está dada de baja', en_camino: 'va en camino entre sucursales', entregada: 'ya se entregó con una guía por facturar' };

export async function anotarHistoria(
  q: Q, tenantId: string, serieIds: string[],
  m: { tipo: TipoMovimientoSerie; sucursalId: string; usuarioId: string; ventaId?: string; devolucionId?: string; despachoId?: string; motivo?: string },
) {
  await q(
    `INSERT INTO movimientos_serie (tenant_id, serie_id, tipo, sucursal_id, venta_id, devolucion_id, motivo, usuario_id, despacho_id)
     SELECT $1, x, $3, $4, $5, $6, $7, $8, $9 FROM unnest($2::uuid[]) AS x`,
    [tenantId, serieIds, m.tipo, m.sucursalId, m.ventaId ?? null, m.devolucionId ?? null, m.motivo ?? null, m.usuarioId, m.despachoId ?? null],
  );
}

/** Los productos con control de series entre los indicados. Un pack responde por su producto base, que es el que tiene los números. */
export async function productosConSeries(q: Q, productoIds: string[]) {
  const filas = await q<{ id: string; base_id: string; pack_cantidad: string | null; garantia_meses: number | null }>(
    `SELECT p.id, b.id AS base_id, p.pack_cantidad, b.garantia_meses FROM productos p JOIN productos b ON b.id = COALESCE(p.pack_de, p.id)
      WHERE p.id = ANY($1::uuid[]) AND b.control_series`,
    [[...new Set(productoIds)]],
  );
  return new Map(filas.map((p) => [p.id, { baseId: p.base_id, packCantidad: p.pack_cantidad === null ? null : Number(p.pack_cantidad), garantiaMeses: p.garantia_meses }]));
}

/**
 * Bloquea los números de cada línea que va a salir. Un número que no estaba ingresado se crea aquí: la mercadería pudo
 * entrar sin rotular. Con `estricto`, lo que no calza (faltan números, o uno ya se vendió) se rechaza; sin él, entrega lo
 * que se puede marcar y `calza` en falso para que alguien lo revise.
 */
async function tomarSeries(
  q: Q, c: { tenantId: string; sucursalId: string; estricto: boolean; permitirMenos?: boolean }, lineas: LineaConSeries[],
) {
  const productos = await productosConSeries(q, lineas.map((l) => l.productoId));
  let calza = true;
  const falla = (error: Error) => {
    if (c.estricto) throw error;
    calza = false;
  };
  const pedidas: { linea: number; productoId: string; numero: string; garantiaMeses: number | null; descripcion: string }[] = [];
  const vistas = new Set<string>();
  for (const l of lineas) {
    const p = productos.get(l.productoId);
    if (!p) {
      if (l.series.length) falla(new BadRequestException(`${l.descripcion} no lleva números de serie`));
      continue;
    }
    const pide = seriesPorLinea(l.cantidad, p.packCantidad);
    if (l.series.length > pide || (l.series.length < pide && !c.permitirMenos)) {
      falla(new BadRequestException(`${l.descripcion} lleva ${pide === 1 ? 'un número de serie' : `${pide} números de serie`} y ${l.series.length === 1 ? 'se indicó 1' : `se indicaron ${l.series.length}`}`));
    }
    for (const numero of l.series) {
      const clave = `${p.baseId}:${numero}`;
      if (vistas.has(clave)) {
        falla(new BadRequestException(`La serie ${numero} está repetida`));
        continue;
      }
      vistas.add(clave);
      pedidas.push({ linea: l.linea, productoId: p.baseId, numero, garantiaMeses: p.garantiaMeses, descripcion: l.descripcion });
    }
  }
  if (!pedidas.length) return { calza, listas: [] };
  // En un orden fijo: dos ventas a la vez con los mismos números se esperan en vez de trabarse.
  pedidas.sort((a, b) => a.productoId.localeCompare(b.productoId) || (a.numero < b.numero ? -1 : 1));
  const claves = JSON.stringify(pedidas.map((x) => ({ p: x.productoId, n: x.numero })));
  await q(
    `INSERT INTO series (tenant_id, producto_id, numero, sucursal_id)
     SELECT $1, x.p, x.n, $2 FROM ROWS FROM (jsonb_to_recordset($3::jsonb) AS (p uuid, n text)) WITH ORDINALITY AS x(p, n, orden) ORDER BY x.orden
     ON CONFLICT (tenant_id, producto_id, numero) DO NOTHING`,
    [c.tenantId, c.sucursalId, claves],
  );
  const filas = await q<FilaSerie>(
    `SELECT s.id, s.producto_id, s.numero, s.estado FROM series s JOIN jsonb_to_recordset($1::jsonb) AS x(p uuid, n text) ON s.producto_id = x.p AND s.numero = x.n
      ORDER BY s.producto_id, s.numero FOR UPDATE OF s`,
    [claves],
  );
  const porClave = new Map(filas.map((f) => [`${f.producto_id}:${f.numero}`, f]));
  const listas = pedidas.flatMap((x) => {
    const s = porClave.get(`${x.productoId}:${x.numero}`)!;
    if (s.estado === 'disponible') return [{ ...x, id: s.id }];
    falla(new ConflictException(`La serie ${x.numero} de ${x.descripcion} ${ESTADO[s.estado]}`));
    return [];
  });
  return { calza, listas };
}

/** Marca como vendidos los números de cada línea y hace correr su garantía. Entrega si todo calzó (ver `tomarSeries`). */
export async function venderSeries(
  q: Q,
  c: { tenantId: string; sucursalId: string; ventaId: string; usuarioId: string; fecha: string; estricto: boolean; permitirMenos?: boolean },
  lineas: LineaConSeries[],
): Promise<boolean> {
  const { calza, listas } = await tomarSeries(q, c, lineas);
  if (!listas.length) return calza;
  await q(
    `UPDATE series s SET estado = 'vendida', sucursal_id = $2, venta_id = $3, venta_linea = x.linea, vendida_el = $4::date,
            garantia_hasta = ($4::date + make_interval(months => x.meses))::date
       FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, linea int, meses int) WHERE s.id = x.id`,
    [JSON.stringify(listas.map((x) => ({ id: x.id, linea: x.linea, meses: x.garantiaMeses }))), c.sucursalId, c.ventaId, c.fecha],
  );
  await anotarHistoria(q, c.tenantId, listas.map((x) => x.id), { tipo: 'venta', sucursalId: c.sucursalId, usuarioId: c.usuarioId, ventaId: c.ventaId });
  return calza;
}

/** Los números salen con una guía de despacho: no se pueden vender de nuevo, y la factura de la guía los da por vendidos. */
export async function entregarSeries(
  q: Q, c: { tenantId: string; sucursalId: string; despachoId: string; usuarioId: string; motivo: string; permitirMenos: boolean }, lineas: LineaConSeries[],
) {
  const { listas } = await tomarSeries(q, { ...c, estricto: true }, lineas);
  if (!listas.length) return;
  await q(
    `UPDATE series s SET estado = 'entregada', sucursal_id = $2, despacho_id = $3, despacho_linea = x.linea FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, linea int) WHERE s.id = x.id`,
    [JSON.stringify(listas.map((x) => ({ id: x.id, linea: x.linea }))), c.sucursalId, c.despachoId],
  );
  await anotarHistoria(q, c.tenantId, listas.map((x) => x.id), { tipo: 'entrega', sucursalId: c.sucursalId, usuarioId: c.usuarioId, despachoId: c.despachoId, motivo: c.motivo });
}

/** La factura de unas guías da por vendidos sus números. La garantía corre desde que el cliente recibió, no desde la factura. */
export async function facturarEntregadas(
  q: Q, c: { tenantId: string; sucursalId: string; ventaId: string; usuarioId: string; fecha: string },
) {
  const filas = await q<{ id: string }>(
    `WITH x AS (
       SELECT s.id, vl.linea, (d.fecha + make_interval(months => p.garantia_meses))::date AS garantia
         FROM venta_lineas vl JOIN series s ON s.despacho_id = vl.despacho_id AND s.despacho_linea = vl.despacho_linea
              JOIN despachos d ON d.id = vl.despacho_id JOIN productos p ON p.id = s.producto_id
        WHERE vl.venta_id = $1 ORDER BY s.producto_id, s.numero FOR UPDATE OF s
     )
     UPDATE series s SET estado = 'vendida', despacho_id = NULL, despacho_linea = NULL, venta_id = $1, venta_linea = x.linea, vendida_el = $2::date, garantia_hasta = x.garantia
       FROM x WHERE s.id = x.id RETURNING s.id`,
    [c.ventaId, c.fecha],
  );
  if (filas.length) await anotarHistoria(q, c.tenantId, filas.map((x) => x.id), { tipo: 'venta', sucursalId: c.sucursalId, usuarioId: c.usuarioId, ventaId: c.ventaId });
}

/** Una guía que se anula devuelve sus números. */
export async function recuperarEntregadas(q: Q, c: { tenantId: string; sucursalId: string; despachoId: string; usuarioId: string; motivo: string }) {
  const filas = await q<{ id: string }>(
    `UPDATE series SET estado = 'disponible', despacho_id = NULL, despacho_linea = NULL WHERE despacho_id = $1 RETURNING id`, [c.despachoId],
  );
  if (filas.length) await anotarHistoria(q, c.tenantId, filas.map((x) => x.id), { tipo: 'devolucion', sucursalId: c.sucursalId, usuarioId: c.usuarioId, despachoId: c.despachoId, motivo: c.motivo });
}

/** Falta decir qué números salen: la pantalla los pide con estos datos y repite la petición. */
export interface SeriesPorIndicar {
  productoId: string;
  nombre: string;
  minimo: number;
  maximo: number;
}
/** En la venta a empresas se pide un número por unidad, salvo que se elija anotarlos después. */
export async function exigirSeriesDeLineas(q: Q, lineas: { productoId: string; descripcion: string; cantidad: number; series: string[] }[]) {
  const productos = await productosConSeries(q, lineas.map((l) => l.productoId));
  exigirSeries(lineas.flatMap((l) => {
    const p = productos.get(l.productoId);
    const pide = p ? seriesPorLinea(l.cantidad, p.packCantidad) : 0;
    return l.series.length < pide ? [{ productoId: l.productoId, nombre: l.descripcion, minimo: pide, maximo: pide }] : [];
  }));
}
export function exigirSeries(faltan: SeriesPorIndicar[]) {
  if (!faltan.length) return;
  const [f] = faltan;
  throw new ConflictException({
    message: `Indica ${f.minimo === 1 ? 'el número de serie que sale' : `los ${f.minimo} números de serie que salen`} de ${f.nombre}${faltan.length > 1 ? ` y de ${faltan.length - 1} más` : ''}`,
    codigo: 'faltan_series', productos: faltan,
  });
}

/**
 * Los números disponibles de una sucursal que salen sin venderse (merma, ajuste o traslado). Puede haber mercadería sin
 * número: solo se exigen los que no se explican por ella. Los productos ya deben estar bloqueados y el stock, sin descontar.
 */
export async function seriesQueSalen(
  q: Q, c: { productoId: string; nombre: string; sucursalId: string; cantidad: number; numeros: string[] },
): Promise<{ ids: string[]; falta: SeriesPorIndicar | null }> {
  const numeros = [...new Set(c.numeros)].sort();
  if (numeros.length !== c.numeros.length) throw new BadRequestException(`Hay números repetidos de ${c.nombre}`);
  const [{ stock, disponibles }] = await q<{ stock: string; disponibles: number }>(
    `SELECT COALESCE((SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2), 0) AS stock,
            (SELECT count(*)::int FROM series WHERE producto_id = $1 AND sucursal_id = $2 AND estado = 'disponible') AS disponibles`,
    [c.productoId, c.sucursalId],
  );
  const sinNumero = Math.max(0, Math.max(0, Number(stock)) - disponibles);
  const minimo = Math.min(disponibles, Math.max(0, c.cantidad - sinNumero));
  if (numeros.length > c.cantidad) throw new BadRequestException(`De ${c.nombre} salen ${c.cantidad} y se indicaron ${numeros.length} números`);
  if (numeros.length) {
    const filas = await q<FilaSerie & { sucursal_id: string }>(
      `SELECT id, producto_id, numero, estado, sucursal_id FROM series WHERE producto_id = $1 AND numero = ANY($2::text[]) ORDER BY producto_id, numero FOR UPDATE`, [c.productoId, numeros],
    );
    for (const n of numeros) {
      const s = filas.find((f) => f.numero === n);
      if (!s) throw new BadRequestException(`La serie ${n} de ${c.nombre} no está ingresada: anótala en la ficha del producto`);
      if (s.estado !== 'disponible') throw new ConflictException(`La serie ${n} de ${c.nombre} ${ESTADO[s.estado]}`);
      if (s.sucursal_id !== c.sucursalId) throw new ConflictException(`La serie ${n} de ${c.nombre} figura en otra sucursal`);
    }
    if (numeros.length >= minimo) return { ids: filas.map((f) => f.id), falta: null };
  }
  return { ids: [], falta: minimo ? { productoId: c.productoId, nombre: c.nombre, minimo, maximo: Math.min(c.cantidad, disponibles) } : null };
}

export interface ConteoSeries {
  nuevas: string[];
  recuperadas: { id: string; numero: string }[];
  deOtraSucursal: { id: string; numero: string; sucursal: string }[];
  noEncontradas: { id: string; numero: string }[];
}

/**
 * Compara los números encontrados al contar con los que deberían estar en la sucursal. Todavía no cambia nada. Los que se
 * van a dar de baja o a traer de otra sucursal se confirman antes. Los productos ya deben estar bloqueados.
 */
export async function compararConteo(
  q: Q, c: { productoId: string; nombre: string; sucursalId: string; contadas: number; numeros: string[]; confirmado: boolean },
): Promise<ConteoSeries> {
  const numeros = [...new Set(c.numeros)].sort();
  if (numeros.length !== c.numeros.length) throw new BadRequestException(`Hay números repetidos de ${c.nombre}`);
  if (numeros.length > c.contadas) throw new BadRequestException(`Contaste ${c.contadas} y se indicaron ${numeros.length} números de serie`);
  const filas = await q<FilaSerie & { sucursal_id: string; sucursal: string }>(
    `SELECT s.id, s.producto_id, s.numero, s.estado, s.sucursal_id, su.nombre AS sucursal FROM series s JOIN sucursales su ON su.id = s.sucursal_id
      WHERE s.producto_id = $1 AND (s.numero = ANY($2::text[]) OR (s.sucursal_id = $3 AND s.estado = 'disponible')) ORDER BY s.producto_id, s.numero FOR UPDATE OF s`,
    [c.productoId, numeros, c.sucursalId],
  );
  const encontrados = new Set(numeros);
  const conocidos = new Set(filas.map((f) => f.numero));
  const r: ConteoSeries = { nuevas: numeros.filter((n) => !conocidos.has(n)), recuperadas: [], deOtraSucursal: [], noEncontradas: [] };
  for (const f of filas) {
    if (!encontrados.has(f.numero)) r.noEncontradas.push({ id: f.id, numero: f.numero });
    else if (f.estado === 'vendida') throw new ConflictException(`La serie ${f.numero} de ${c.nombre} ya se vendió: si volvió, registra primero su devolución`);
    else if (f.estado === 'en_camino') throw new ConflictException(`La serie ${f.numero} de ${c.nombre} va en camino entre sucursales: recibe primero su traslado`);
    else if (f.estado === 'entregada') throw new ConflictException(`La serie ${f.numero} de ${c.nombre} ya se entregó con una guía: si volvió, anula primero la guía`);
    else if (f.estado === 'baja') r.recuperadas.push({ id: f.id, numero: f.numero });
    else if (f.sucursal_id !== c.sucursalId) r.deOtraSucursal.push({ id: f.id, numero: f.numero, sucursal: f.sucursal });
  }
  if (!c.confirmado && (r.noEncontradas.length || r.deOtraSucursal.length)) {
    throw new ConflictException({
      message: r.noEncontradas.length
        ? `${r.noEncontradas.length === 1 ? 'Un número de serie no se encontró y quedará de baja' : `${r.noEncontradas.length} números de serie no se encontraron y quedarán de baja`}: confírmalo`
        : 'Hay números de serie que figuran en otra sucursal: confirma que están aquí',
      codigo: 'confirmar_series',
      noEncontradas: r.noEncontradas.map((x) => x.numero),
      deOtraSucursal: r.deOtraSucursal.map(({ numero, sucursal }) => ({ numero, sucursal })),
      nuevas: r.nuevas,
      sinNumero: c.contadas - numeros.length,
    });
  }
  return r;
}

/** Deja los números como se encontraron al contar y entrega cuántos cambiaron. */
export async function aplicarConteo(
  q: Q, c: { tenantId: string; productoId: string; sucursalId: string; usuarioId: string; motivo: string }, r: ConteoSeries,
) {
  const anotar = (ids: string[], tipo: TipoMovimientoSerie) =>
    anotarHistoria(q, c.tenantId, ids, { tipo, sucursalId: c.sucursalId, usuarioId: c.usuarioId, motivo: c.motivo });
  if (r.nuevas.length) {
    const filas = await q<{ id: string }>(
      `INSERT INTO series (tenant_id, producto_id, numero, sucursal_id) SELECT $1, $2, n, $3 FROM unnest($4::text[]) AS n RETURNING id`,
      [c.tenantId, c.productoId, c.sucursalId, r.nuevas],
    );
    await anotar(filas.map((x) => x.id), 'ingreso');
  }
  for (const [lista, estado, tipo] of [[r.recuperadas, 'disponible', 'alta'], [r.deOtraSucursal, 'disponible', 'traslado'], [r.noEncontradas, 'baja', 'baja']] as const) {
    if (!lista.length) continue;
    const ids = lista.map((x) => x.id);
    await q(`UPDATE series SET estado = $2, sucursal_id = $3 WHERE id = ANY($1::uuid[])`, [ids, estado, c.sucursalId]);
    await anotar(ids, tipo);
  }
  return { nuevas: r.nuevas.length, recuperadas: r.recuperadas.length, deOtraSucursal: r.deOtraSucursal.length, bajas: r.noEncontradas.length };
}

/** Los números que siguen vendidos en una venta (sin los devueltos), por línea. */
export async function seriesDeVenta(q: Q, ventaId: string): Promise<Map<number, { id: string; numero: string }[]>> {
  const filas = await q<{ id: string; numero: string; venta_linea: number }>(`SELECT id, numero, venta_linea FROM series WHERE venta_id = $1 ORDER BY numero`, [ventaId]);
  const mapa = new Map<number, { id: string; numero: string }[]>();
  for (const f of filas) mapa.set(Number(f.venta_linea), [...(mapa.get(Number(f.venta_linea)) ?? []), { id: f.id, numero: f.numero }]);
  return mapa;
}

/**
 * Devuelve los números de las líneas que vuelven: a disponible si la mercadería reingresa, o de baja si no. Si vuelve todo
 * lo que quedaba de una línea no hace falta decir cuáles; si vuelve una parte, sí.
 */
export async function devolverSeries(
  q: Q,
  c: { tenantId: string; sucursalId: string; ventaId: string; devolucionId: string; usuarioId: string; reingresa: boolean; motivo: string },
  lineas: { linea: number; productoId: string; descripcion: string; cantidad: number; quedaban: number; series?: string[] }[],
) {
  const vendidas = await seriesDeVenta(q, c.ventaId);
  const productos = await q<{ id: string; pack_cantidad: string | null }>(`SELECT id, pack_cantidad FROM productos WHERE id = ANY($1::uuid[])`, [[...new Set(lineas.map((l) => l.productoId))]]);
  const pack = new Map(productos.map((p) => [p.id, p.pack_cantidad === null ? null : Number(p.pack_cantidad)]));
  const vuelven: string[] = [];
  for (const l of lineas) {
    const suyas = vendidas.get(l.linea) ?? [];
    const indicadas = [...new Set(l.series ?? [])];
    const ajena = indicadas.find((n) => !suyas.some((s) => s.numero === n));
    if (ajena) throw new BadRequestException(`La serie ${ajena} no está entre las vendidas de ${l.descripcion}`);
    if (!suyas.length) continue;
    if (Math.abs(l.cantidad - l.quedaban) < 1e-9) {
      vuelven.push(...suyas.map((s) => s.id));
      continue;
    }
    const unidades = seriesPorLinea(l.cantidad, pack.get(l.productoId));
    // Puede haber unidades vendidas sin número anotado: esas también pueden ser las que vuelven.
    const sinNumero = seriesPorLinea(l.quedaban, pack.get(l.productoId)) - suyas.length;
    const minimo = Math.max(0, unidades - sinNumero);
    if (indicadas.length < minimo || indicadas.length > unidades) {
      throw new BadRequestException(`Indica ${unidades === 1 ? 'el número de serie que vuelve' : `los ${unidades} números de serie que vuelven`} de ${l.descripcion}`);
    }
    vuelven.push(...suyas.filter((s) => indicadas.includes(s.numero)).map((s) => s.id));
  }
  await liberar(q, c, vuelven);
}

/** Una venta que se anula completa devuelve todos sus números. */
export async function liberarSeries(q: Q, c: { tenantId: string; sucursalId: string; ventaId: string; usuarioId: string; motivo: string }) {
  const ids = [...(await seriesDeVenta(q, c.ventaId)).values()].flat().map((x) => x.id);
  await liberar(q, { ...c, reingresa: true }, ids);
}

async function liberar(
  q: Q, c: { tenantId: string; sucursalId: string; ventaId: string; devolucionId?: string; usuarioId: string; reingresa: boolean; motivo: string }, vuelven: string[],
) {
  if (!vuelven.length) return;
  await q(`UPDATE series SET estado = $2, sucursal_id = $3, venta_id = NULL, venta_linea = NULL, vendida_el = NULL, garantia_hasta = NULL WHERE id = ANY($1::uuid[])`, [
    vuelven, c.reingresa ? 'disponible' : 'baja', c.sucursalId,
  ]);
  await anotarHistoria(q, c.tenantId, vuelven, {
    tipo: 'devolucion', sucursalId: c.sucursalId, usuarioId: c.usuarioId, ventaId: c.ventaId, devolucionId: c.devolucionId, motivo: c.reingresa ? c.motivo : `${c.motivo} (no vuelve al stock)`,
  });
}
