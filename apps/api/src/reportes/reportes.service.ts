import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile } from '../comun/fechas';
import { veCostos } from '../catalogo/productos.service';
import { EstadosService, haceUnAnio, SIN_CIERRES } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import { baseDesdeEstados, calcularIndicadores, diasPeriodo } from './indicadores';
import { FiltroMargen, lineasVendidas, margenPct, porcentaje, totalesPorProducto } from './margen';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const IndicadoresSchema = z.object({
  hasta: Fecha.optional(),
  libro: z.enum(['ifrs', 'tributario']).default('ifrs'),
});

export const MesesSchema = z.object({ anio: z.coerce.number().int().min(2000).max(2100).optional() });
export const MargenSchema = z.object({
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  sucursalId: z.string().uuid().optional(),
  categoriaId: z.string().uuid().optional(),
  orden: z.enum(['margen', 'venta', 'unidades', 'margen_pct']).default('margen'),
  direccion: z.enum(['desc', 'asc']).default('desc'),
  limite: z.coerce.number().int().min(1).max(500).default(50),
  /** Desde qué fila (paginación). */
  desde_n: z.coerce.number().int().min(0).default(0),
});

/** Rango más largo que admite el margen por producto. */
const MAX_DIAS_MARGEN = 366;

export interface MargenProducto {
  productoId: string;
  sku: string;
  nombre: string;
  categoriaId: string | null;
  categoria: string | null;
  unidades: number;
  venta: number;
  costo: number;
  margen: number;
  margenPct: number | null;
  participacionVenta: number | null;
  participacionMargen: number | null;
  alerta: 'margen_negativo' | null;
  /** Hito C8.2: en el rango se vendió con receta, así que su costo es el de los insumos descontados (no basta que hoy tenga receta). */
  conReceta: boolean;
}

export interface MargenCategoria {
  categoriaId: string | null;
  nombre: string;
  venta: number;
  costo: number;
  margen: number;
  margenPct: number | null;
}

export interface MargenRango {
  desde: string;
  hasta: string;
  /** Todos los productos con movimiento, de mayor a menor margen. */
  productos: MargenProducto[];
  totales: { venta: number; costo: number; margen: number; margenPct: number | null };
  porCategoria: MargenCategoria[];
}

/**
 * Margen por producto de un rango en una transacción ya abierta (lo usan el reporte, su CSV y el panel del dueño).
 * Ver reportes/margen.ts para la fuente de la venta y del costo.
 */
export async function margenEn(q: Q, desde: string, hasta: string, filtro: FiltroMargen = {}): Promise<MargenRango> {
  const totales = totalesPorProducto(await lineasVendidas(q, desde, hasta, filtro)).filter((t) => t.unidades !== 0 || t.venta !== 0 || t.costo !== 0);
  const info = new Map(
    (
      await q<{ id: string; sku: string; nombre: string; categoria_id: string | null; categoria: string | null; con_receta: boolean }>(
        `SELECT p.id, p.sku, p.nombre, p.categoria_id, c.nombre AS categoria,
                EXISTS (SELECT 1 FROM movimientos_stock m
                         WHERE m.producto_venta_id = p.id AND m.origen_tipo IN ('venta', 'despacho', 'devolucion')
                           AND (m.creado_en AT TIME ZONE 'America/Santiago')::date BETWEEN $2::date AND $3::date) AS con_receta
           FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
        [totales.map((t) => t.productoId), desde, hasta],
      )
    ).map((p) => [p.id, p]),
  );
  const venta = totales.reduce((t, p) => t + p.venta, 0);
  const costo = totales.reduce((t, p) => t + p.costo, 0);
  const margen = venta - costo;
  const productos: MargenProducto[] = totales
    .map((t) => {
      const p = info.get(t.productoId);
      const m = t.venta - t.costo;
      return {
        productoId: t.productoId, sku: p?.sku ?? '', nombre: p?.nombre ?? 'Producto eliminado', categoriaId: p?.categoria_id ?? null, categoria: p?.categoria ?? null,
        unidades: t.unidades, venta: t.venta, costo: t.costo, margen: m, margenPct: margenPct(m, t.venta),
        participacionVenta: porcentaje(t.venta, venta), participacionMargen: porcentaje(m, margen), alerta: m < 0 ? ('margen_negativo' as const) : null,
        conReceta: Boolean(p?.con_receta),
      };
    })
    .sort((a, b) => b.margen - a.margen || a.nombre.localeCompare(b.nombre, 'es'));
  const categorias = new Map<string, MargenCategoria>();
  for (const p of productos) {
    const clave = p.categoriaId ?? '';
    const c = categorias.get(clave) ?? { categoriaId: p.categoriaId, nombre: p.categoria ?? 'Sin categoría', venta: 0, costo: 0, margen: 0, margenPct: null };
    c.venta += p.venta;
    c.costo += p.costo;
    c.margen += p.margen;
    categorias.set(clave, c);
  }
  const porCategoria = [...categorias.values()].map((c) => ({ ...c, margenPct: margenPct(c.margen, c.venta) })).sort((a, b) => b.venta - a.venta);
  return { desde, hasta, productos, totales: { venta, costo, margen, margenPct: margenPct(margen, venta) }, porCategoria };
}

/** Ordena los productos del margen según la consulta (los sin margen % al final). */
export function ordenarMargen(productos: MargenProducto[], orden: z.infer<typeof MargenSchema>['orden'], direccion: 'asc' | 'desc'): MargenProducto[] {
  const valor = (p: MargenProducto): number | null =>
    orden === 'margen' ? p.margen : orden === 'venta' ? p.venta : orden === 'unidades' ? p.unidades : p.margenPct;
  const signo = direccion === 'desc' ? -1 : 1;
  return [...productos].sort((a, b) => {
    const va = valor(a), vb = valor(b);
    if (va === null || vb === null) return va === vb ? a.nombre.localeCompare(b.nombre, 'es') : va === null ? 1 : -1;
    return signo * (va - vb) || a.nombre.localeCompare(b.nombre, 'es');
  });
}

/** Indicadores financieros, margen por producto y su CSV (hito C5.3). */
@Injectable()
export class ReportesService {
  constructor(
    private readonly db: DbService,
    private readonly estados: EstadosService,
  ) {}

  /* ------------------------------------------------------------------ indicadores */

  indicadores(s: Sesion, f: z.infer<typeof IndicadoresSchema>) {
    // Salen de la contabilidad, que es de toda la empresa.
    if (s.sucursales) throw new ForbiddenException('Los indicadores son de toda la empresa, y tienes acceso solo a algunas sucursales');
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return this.indicadoresEn(q, s.tenantId, f.hasta ?? hoyEnChile(), f.libro);
    });
  }

  /** Los indicadores sobre los mismos saldos de los estados financieros (`estadosEn`), y los del mismo día del año anterior. */
  async indicadoresEn(q: Q, tenantId: string, hasta: string, libro: 'ifrs' | 'tributario') {
    const e = await this.estados.estadosEn(q, tenantId, { hasta, libro, comparativo: 'no' });
    const anteriorAl = haceUnAnio(hasta);
    // Sin asientos hasta esa fecha no hay con qué comparar.
    const [{ hay }] = await q<{ hay: boolean }>(`SELECT EXISTS (SELECT 1 FROM asientos WHERE fecha <= $1::date) AS hay`, [anteriorAl]);
    const anterior = hay ? baseDesdeEstados(await this.estados.estadosEn(q, tenantId, { hasta: anteriorAl, libro, comparativo: 'no' })) : null;
    return {
      hasta: e.hasta,
      libro,
      desde: e.desde,
      dias: diasPeriodo(e.desde, e.hasta),
      anteriorAl,
      grupos: calcularIndicadores(baseDesdeEstados(e), anterior),
      advertencias: e.advertencias,
    };
  }

  /* ------------------------------------------------------------------ mes a mes */

  /**
   * Los doce meses de un año, uno al lado del otro: ventas, costos, gastos y resultado del libro IFRS (los mismos saldos de los
   * estados financieros, sin el cierre anual), si el mes está cerrado y en qué va su F29.
   */
  meses(s: Sesion, f: z.infer<typeof MesesSchema>) {
    if (s.sucursales) throw new ForbiddenException('El resultado mes a mes es de toda la empresa, y tienes acceso solo a algunas sucursales');
    const hoy = hoyEnChile();
    const anio = f.anio ?? Number(hoy.slice(0, 4));
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ mes: number; ventas: string; otros: string; costo: string; gasto: string }>(
        `SELECT extract(month FROM a.fecha)::int AS mes,
                COALESCE(sum(l.haber - l.debe) FILTER (WHERE c.tipo = 'ingreso' AND c.codigo LIKE '4.1.%'), 0) AS ventas,
                COALESCE(sum(l.haber - l.debe) FILTER (WHERE c.tipo = 'ingreso' AND c.codigo NOT LIKE '4.1.%'), 0) AS otros,
                COALESCE(sum(l.debe - l.haber) FILTER (WHERE c.tipo = 'costo'), 0) AS costo,
                COALESCE(sum(l.debe - l.haber) FILTER (WHERE c.tipo = 'gasto'), 0) AS gasto
           FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
          WHERE l.libro IN ('ambos', 'ifrs') AND a.fecha BETWEEN $1::date AND $2::date AND c.tipo IN ('ingreso', 'costo', 'gasto') AND ${SIN_CIERRES}
          GROUP BY 1`,
        [`${anio}-01-01`, `${anio}-12-31`],
      );
      const cerrados = new Set((await q<{ mes: number }>(`SELECT mes FROM periodos WHERE anio = $1 AND estado = 'cerrado'`, [anio])).map((p) => Number(p.mes)));
      const f29 = new Map(
        (await q<{ periodo: string; estado: string }>(`SELECT periodo, estado FROM declaraciones WHERE formulario = 'F29' AND periodo LIKE $1 AND estado <> 'rectificada' ORDER BY CASE estado WHEN 'borrador' THEN 0 ELSE 1 END`, [`${anio}-%`]))
          .map((d) => [d.periodo, d.estado]),
      );
      const [{ primero }] = await q<{ primero: number | null }>(`SELECT extract(year FROM min(fecha))::int AS primero FROM asientos`);
      const porMes = new Map(filas.map((x) => [Number(x.mes), x]));
      const meses = Array.from({ length: 12 }, (_, i) => {
        const x = porMes.get(i + 1);
        const periodo = `${anio}-${String(i + 1).padStart(2, '0')}`;
        const [ventas, otros, costo, gastos] = [x?.ventas, x?.otros, x?.costo, x?.gasto].map((n) => Number(n ?? 0));
        return { periodo, ventas, costo, margen: ventas - costo, gastos, otros, resultado: ventas - costo - gastos + otros, conDatos: !!x, cerrado: cerrados.has(i + 1), f29: f29.get(periodo) ?? null };
      }).filter((m) => m.periodo <= hoy.slice(0, 7) || m.conDatos);
      const suma = (k: 'ventas' | 'costo' | 'margen' | 'gastos' | 'otros' | 'resultado') => meses.reduce((t, m) => t + m[k], 0);
      return {
        anio, desdeAnio: Math.min(primero ?? anio, anio), meses,
        total: { ventas: suma('ventas'), costo: suma('costo'), margen: suma('margen'), gastos: suma('gastos'), otros: suma('otros'), resultado: suma('resultado') },
      };
    });
  }

  /* ------------------------------------------------------------------ margen por producto */

  private rango(f: z.infer<typeof MargenSchema>) {
    const hoy = hoyEnChile();
    const desde = f.desde ?? `${hoy.slice(0, 7)}-01`;
    const hasta = f.hasta ?? hoy;
    if (desde > hasta) throw new BadRequestException('La fecha desde no puede ser posterior a la fecha hasta');
    if (diasEntre(desde, hasta) >= MAX_DIAS_MARGEN) throw new BadRequestException('El rango no puede superar un año');
    return { desde, hasta };
  }

  private async margenCompleto(s: Sesion, f: z.infer<typeof MargenSchema>) {
    // Defensa en profundidad: hoy reportes.ver ya da costos (ver veCostos en catalogo/productos.service.ts).
    if (!veCostos(s)) throw new ForbiddenException('No tienes permiso para ver costos y márgenes');
    const { desde, hasta } = this.rango(f);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await margenEn(q, desde, hasta, { sucursalId: f.sucursalId, categoriaId: f.categoriaId });
      const advertencias: string[] = [];
      const [{ abiertos }] = await q<{ abiertos: number }>(
        `SELECT count(*)::int AS abiertos FROM turnos_caja WHERE estado = 'abierto' AND (abierto_en AT TIME ZONE 'America/Santiago')::date <= $1::date`,
        [hasta],
      );
      if (abiertos) {
        advertencias.push(
          `Hay ${abiertos === 1 ? 'un turno de caja abierto' : `${abiertos} turnos de caja abiertos`}: sus boletas ya están en el margen, pero entran al costo de ventas contable al cerrar el turno`,
        );
      }
      return { ...r, advertencias };
    });
  }

  async margenProductos(s: Sesion, f: z.infer<typeof MargenSchema>) {
    const r = await this.margenCompleto(s, f);
    const ordenados = ordenarMargen(r.productos, f.orden, f.direccion);
    return {
      desde: r.desde, hasta: r.hasta, datos: ordenados.slice(f.desde_n, f.desde_n + f.limite), total: ordenados.length, totales: r.totales, porCategoria: r.porCategoria,
      advertencias: r.advertencias,
    };
  }

  /** El margen por producto en CSV para Excel: separador `;` y BOM UTF-8, como los libros. */
  async margenCsv(s: Sesion, f: z.infer<typeof MargenSchema>) {
    const r = await this.margenCompleto(s, f);
    const decimal = (n: number | null) => (n === null ? null : String(n).replace('.', ','));
    const filas: (string | number | null)[][] = [
      [`Margen por producto del ${r.desde} al ${r.hasta}`],
      ['SKU', 'Producto', 'Categoría', 'Unidades', 'Venta neta', 'Costo', 'Margen', 'Margen %', 'Participación en la venta %', 'Participación en el margen %', 'Alerta'],
    ];
    for (const p of ordenarMargen(r.productos, f.orden, f.direccion)) {
      filas.push([
        p.sku, p.nombre, p.categoria ?? 'Sin categoría', decimal(p.unidades), p.venta, p.costo, p.margen, decimal(p.margenPct), decimal(p.participacionVenta),
        decimal(p.participacionMargen), p.alerta ? 'Margen negativo' : null,
      ]);
    }
    filas.push(['Total', null, null, null, r.totales.venta, r.totales.costo, r.totales.margen, decimal(r.totales.margenPct), null, null, null]);
    const celda = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      const t = String(v);
      return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    return { contenido: `\uFEFF${filas.map((x) => x.map(celda).join(';')).join('\r\n')}\r\n`, nombre: `margen-productos-${r.desde}-${r.hasta}.csv` };
  }
}
