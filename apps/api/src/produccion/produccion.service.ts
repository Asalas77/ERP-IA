import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { CodigoLoteSchema, VencimientoSchema } from '../stock/lotes';
import { bloquearProductos, registrarMovimiento } from '../stock/movimientos';
import { consumoPorUnidad, porcentaje, redondear2, redondear3, separarVariacion } from './calculo';
import { costosPromedio, recetasVigentes } from './datos';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
const Cantidad = z.number().positive().max(1_000_000);

export const PlanificarOrdenSchema = z.object({
  productoId: z.string().uuid(),
  sucursalId: z.string().uuid(),
  cantidad: Cantidad,
  fecha: Fecha.optional(),
  nota: z.string().trim().max(500).optional(),
});

export const TerminarOrdenSchema = z.object({
  cantidadProducida: z.number().positive('La cantidad producida debe ser mayor que cero').max(1_000_000),
  consumos: z.array(z.object({ productoId: z.string().uuid(), cantidadReal: z.number().min(0, 'El consumo real no puede ser negativo').max(1_000_000) })).max(60).default([]),
  nota: z.string().trim().max(500).optional(),
  /** Lote en que entra lo elaborado, si el producto los controla. Por defecto, OP-<número> con vencimiento hoy más su vida útil. */
  lote: z.object({ codigo: CodigoLoteSchema.optional(), vencimiento: VencimientoSchema.nullable().optional() }).optional(),
});

export const AnularOrdenSchema = z.object({ motivo: z.string().trim().max(300).optional() });

export const ListarOrdenesProduccionSchema = z.object({
  estado: z.enum(['planificada', 'en_proceso', 'terminada', 'anulada']).optional(),
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  productoId: z.string().uuid().optional(),
});

export const VariacionesSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional() });

const corto = (p: { id: string; sku: string; nombre: string; unidad: string; tipo: string }) => ({ id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad, tipo: p.tipo });
const iso = (f: Date | string | null) => (f ? new Date(f).toISOString() : null);
const num = (v: string | number | null) => (v === null ? null : Number(v));

/** Lote que se propone para lo elaborado en una orden (hito M2). */
const loteDeOrden = (numero: string | number, vidaUtilDias: number | null) => ({
  codigo: `OP-${numero}`, vencimiento: vidaUtilDias === null ? null : sumarDias(hoyEnChile(), Number(vidaUtilDias)),
});

const CABECERA_SQL = `
  SELECT o.*, p.sku, p.nombre, p.unidad, p.tipo, p.control_lotes, p.vida_util_dias, r.version, r.rendimiento, su.nombre AS sucursal, u.nombre AS creada_por_nombre, t.nombre AS terminada_por_nombre
    FROM ordenes_produccion o JOIN productos p ON p.id = o.producto_id JOIN recetas r ON r.id = o.receta_id JOIN sucursales su ON su.id = o.sucursal_id
    JOIN usuarios u ON u.id = o.creada_por LEFT JOIN usuarios t ON t.id = o.terminada_por`;

function aResumen(o: Record<string, any>) {
  const costoReal = num(o.costo_real);
  const variacion = num(o.variacion);
  return {
    id: o.id as string,
    numero: Number(o.numero),
    estado: o.estado as 'planificada' | 'en_proceso' | 'terminada' | 'anulada',
    producto: corto({ id: o.producto_id, sku: o.sku, nombre: o.nombre, unidad: o.unidad, tipo: o.tipo }),
    receta: { id: o.receta_id as string, version: Number(o.version), rendimiento: Number(o.rendimiento) },
    sucursal: { id: o.sucursal_id as string, nombre: o.sucursal as string },
    cantidadPlanificada: Number(o.cantidad_planificada),
    cantidadProducida: num(o.cantidad_producida),
    fecha: fechaIso(o.fecha)!,
    costoEstandarUnitario: redondear2(Number(o.costo_estandar_unitario)),
    costoEstandar: Number(o.costo_estandar),
    costoReal,
    variacion,
    variacionPct: costoReal === null || variacion === null ? null : porcentaje(variacion, costoReal - variacion),
    creadaPor: o.creada_por_nombre as string,
    creadaEn: iso(o.creada_en)!,
  };
}

/**
 * Órdenes de producción del hito C8.2: planificar con una receta de producción vigente (consumos teóricos y costo
 * estándar), iniciar, terminar (consumo real al costo del kardex, ingreso del terminado al costo real, variación y
 * asiento) y anular; y el informe de estándar contra real.
 */
@Injectable()
export class ProduccionService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Receta de producción vigente, consumos teóricos y costo estándar de una cantidad. */
  private async preparar(q: Q, d: z.infer<typeof PlanificarOrdenSchema>) {
    const [p] = await q<{ id: string; sku: string; nombre: string; unidad: string; tipo: string }>(`SELECT id, sku, nombre, unidad, tipo FROM productos WHERE id = $1`, [d.productoId]);
    if (!p) throw new NotFoundException('El producto no existe');
    const receta = (await recetasVigentes(q, [d.productoId])).get(d.productoId);
    if (!receta || receta.modo !== 'produccion') throw new BadRequestException(`${p.nombre} no tiene una receta de producción vigente`);
    if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(d.cantidad)) throw new BadRequestException(`${p.nombre} se cuenta por unidades: la cantidad debe ser entera`);
    const [sucursal] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [d.sucursalId]);
    if (!sucursal?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
    const insumos = new Map(
      (
        await q<{ id: string; sku: string; nombre: string; unidad: string; tipo: string; stock: string }>(
          `SELECT p.id, p.sku, p.nombre, p.unidad, p.tipo,
                  COALESCE((SELECT st.cantidad FROM stock st WHERE st.producto_id = CASE WHEN p.tipo = 'pack' THEN p.pack_de ELSE p.id END AND st.sucursal_id = $2), 0)
                    / CASE WHEN p.tipo = 'pack' THEN p.pack_cantidad ELSE 1 END AS stock
             FROM productos p WHERE p.id = ANY($1::uuid[])`,
          [receta.insumos.map((i) => i.productoId), d.sucursalId],
        )
      ).map((i) => [i.id, i]),
    );
    const consumos = receta.insumos.map((i, n) => {
      const teorica = redondear3(d.cantidad * consumoPorUnidad(i.cantidad, i.mermaPct, receta.rendimiento));
      const ip = insumos.get(i.productoId)!;
      return {
        linea: n + 1, producto: corto(ip), cantidadTeorica: teorica, costoEstandarUnitario: redondear2(i.costoUnitario), costoUnitarioExacto: i.costoUnitario,
        costoTeorico: Math.round(teorica * i.costoUnitario), stock: redondear3(Number(ip.stock)),
      };
    });
    return {
      producto: corto(p), receta: { id: receta.id, version: receta.version, rendimiento: receta.rendimiento }, cantidad: d.cantidad,
      costoEstandarUnitario: receta.costoEstandar, costoEstandar: Math.round(d.cantidad * receta.costoEstandar), consumos,
    };
  }

  simular(s: Sesion, d: z.infer<typeof PlanificarOrdenSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.preparar(q, d);
      return { ...r, costoEstandarUnitario: redondear2(r.costoEstandarUnitario), consumos: r.consumos.map(({ costoUnitarioExacto: _c, ...c }) => c) };
    });
  }

  planificar(s: Sesion, d: z.infer<typeof PlanificarOrdenSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.preparar(q, d);
      const numero = await siguiente(q, s.tenantId, 'orden_produccion');
      const [o] = await q<{ id: string }>(
        `INSERT INTO ordenes_produccion (tenant_id, numero, receta_id, producto_id, sucursal_id, fecha, cantidad_planificada, costo_estandar_unitario, costo_estandar, nota, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [s.tenantId, numero, r.receta.id, d.productoId, d.sucursalId, d.fecha ?? hoyEnChile(), d.cantidad, r.costoEstandarUnitario, r.costoEstandar, d.nota ?? null, s.usuarioId],
      );
      await q(
        `INSERT INTO orden_produccion_consumos (tenant_id, orden_id, linea, producto_id, cantidad_teorica, costo_estandar_unitario)
         SELECT $1, $2, x.linea, x.producto_id, x.teorica, x.costo FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, teorica numeric, costo numeric)`,
        [s.tenantId, o.id, JSON.stringify(r.consumos.map((c) => ({ linea: c.linea, producto_id: c.producto.id, teorica: c.cantidadTeorica, costo: c.costoUnitarioExacto })))],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_produccion', entidadId: o.id, accion: 'planificar',
        cambios: { numero, productoId: d.productoId, cantidad: d.cantidad, recetaVersion: r.receta.version, costoEstandar: r.costoEstandar }, ip: s.ip,
      });
      return this.detalle(q, o.id);
    });
  }

  iniciar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      if (o.estado !== 'planificada') throw new ConflictException(`La orden N° ${o.numero} no está planificada: está ${o.estado.replace('_', ' ')}`);
      await q(`UPDATE ordenes_produccion SET estado = 'en_proceso', iniciada_en = now() WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_produccion', entidadId: id, accion: 'iniciar', cambios: { numero: Number(o.numero) }, ip: s.ip });
      return this.detalle(q, id);
    });
  }

  anular(s: Sesion, id: string, d: z.infer<typeof AnularOrdenSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      if (!['planificada', 'en_proceso'].includes(o.estado)) throw new ConflictException(`La orden N° ${o.numero} ya está ${o.estado}: no se puede anular`);
      await q(`UPDATE ordenes_produccion SET estado = 'anulada', anulada_en = now(), motivo_anulacion = $2 WHERE id = $1`, [id, d.motivo || null]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_produccion', entidadId: id, accion: 'anular', cambios: { numero: Number(o.numero), motivo: d.motivo ?? null }, ip: s.ip,
      });
      return this.detalle(q, id);
    });
  }

  private async bloquear(q: Q, id: string) {
    const [o] = await q<Record<string, any>>(`SELECT * FROM ordenes_produccion WHERE id = $1 FOR UPDATE`, [id]);
    if (!o) throw new NotFoundException('La orden de producción no existe');
    return o;
  }

  /**
   * Termina la orden en una transacción: consume cada insumo (la cantidad real, o la teórica si no viene) al costo
   * promedio del kardex, ingresa el producto terminado al costo real unitario (recalcula su costo promedio), guarda la
   * variación contra el estándar separada en consumo, precio y rendimiento, y registra el asiento. El stock puede quedar
   * negativo, como en todo el sistema: la respuesta lo advierte.
   */
  terminar(s: Sesion, id: string, d: z.infer<typeof TerminarOrdenSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      if (!['planificada', 'en_proceso'].includes(o.estado)) throw new ConflictException(`La orden N° ${o.numero} ya está ${o.estado}`);
      const consumos = await q<{ linea: number; producto_id: string; cantidad_teorica: string; nombre: string; unidad: string }>(
        `SELECT c.linea, c.producto_id, c.cantidad_teorica, p.nombre, p.unidad FROM orden_produccion_consumos c JOIN productos p ON p.id = c.producto_id
          WHERE c.orden_id = $1 ORDER BY c.linea`,
        [id],
      );
      const reales = new Map<string, number>();
      for (const c of d.consumos) {
        if (!consumos.some((x) => x.producto_id === c.productoId)) throw new BadRequestException('Uno de los consumos no es un insumo de la orden');
        if (reales.has(c.productoId)) throw new BadRequestException('Hay un insumo repetido en los consumos');
        reales.set(c.productoId, c.cantidadReal);
      }
      const [producto] = await q<{ nombre: string; unidad: string; control_lotes: boolean; vida_util_dias: number | null }>(
        `SELECT nombre, unidad, control_lotes, vida_util_dias FROM productos WHERE id = $1`,
        [o.producto_id],
      );
      if (!unidadAdmiteDecimales(producto.unidad) && !Number.isInteger(d.cantidadProducida)) {
        throw new BadRequestException(`${producto.nombre} se cuenta por unidades: la cantidad producida debe ser entera`);
      }
      const motivo = `Orden de producción N° ${o.numero}`;
      const origen = { tipo: 'orden_produccion', id };
      const advertencias: string[] = [];
      const sinConsumo = await costosPromedio(q, consumos.filter((c) => !(reales.get(c.producto_id) ?? Number(c.cantidad_teorica))).map((c) => c.producto_id));
      const calculo = [];
      // Insumos y terminado bloqueados en orden de id antes de mover el stock: evita deadlocks con ventas simultáneas.
      await bloquearProductos(q, [...consumos.map((c) => c.producto_id), o.producto_id]);
      for (const c of consumos) {
        const real = redondear3(reales.get(c.producto_id) ?? Number(c.cantidad_teorica));
        let costo = sinConsumo.get(c.producto_id) ?? 0;
        if (real > 0) {
          const m = await registrarMovimiento(q, {
            tenantId: s.tenantId, productoId: c.producto_id, sucursalId: o.sucursal_id, tipo: 'produccion_consumo', cantidad: -real, motivo,
            usuarioId: s.usuarioId, origen, fraccionable: true,
          });
          // El kardex valoriza en la unidad del producto base (un pack mueve su base): el costo por unidad del insumo.
          costo = (m.costoUnitario * Math.abs(m.cantidad)) / real;
          if (m.saldo < 0) advertencias.push(`El stock de ${c.nombre} quedó en ${m.saldo.toLocaleString('es-CL')} ${c.unidad}`);
        }
        await q(`UPDATE orden_produccion_consumos SET cantidad_real = $3, costo_unitario = $4 WHERE orden_id = $1 AND linea = $2`, [id, c.linea, real, Math.round(costo * 10_000) / 10_000]);
        calculo.push({ cantidadTeorica: Number(c.cantidad_teorica), cantidadReal: real, costoUnitario: costo });
      }
      const v = separarVariacion({
        costoEstandarUnitario: Number(o.costo_estandar_unitario), cantidadPlanificada: Number(o.cantidad_planificada), cantidadProducida: d.cantidadProducida, consumos: calculo,
      });
      // El terminado entra al costo real exacto (sin redondear al peso) por unidad.
      const costoExacto = calculo.reduce((t, c) => t + c.cantidadReal * c.costoUnitario, 0);
      await registrarMovimiento(q, {
        tenantId: s.tenantId, productoId: o.producto_id, sucursalId: o.sucursal_id, tipo: 'produccion_ingreso', cantidad: d.cantidadProducida,
        costoUnitario: costoExacto / d.cantidadProducida, motivo, usuarioId: s.usuarioId, origen,
        lotes: producto.control_lotes || d.lote ? [{ ...loteDeOrden(o.numero, producto.vida_util_dias), ...d.lote, cantidad: d.cantidadProducida }] : undefined,
      });
      await q(
        `UPDATE ordenes_produccion SET estado = 'terminada', cantidad_producida = $2, costo_real = $3, variacion = $4, variacion_consumo = $5, variacion_precio = $6,
                variacion_rendimiento = $7, terminada_por = $8, terminada_en = now(), nota = COALESCE($9, nota)
          WHERE id = $1`,
        [id, d.cantidadProducida, v.costoReal, v.variacion, v.consumo, v.precio, v.rendimiento, s.usuarioId, d.nota || null],
      );
      // Debe inventario del terminado / Haber inventario de los insumos, al costo real.
      await contabilizar(q, s.tenantId, { tipo: 'orden_produccion', id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_produccion', entidadId: id, accion: 'terminar',
        cambios: { numero: Number(o.numero), cantidadProducida: d.cantidadProducida, costoReal: v.costoReal, variacion: v.variacion, advertencias }, ip: s.ip,
      });
      return { ...(await this.detalle(q, id)), advertencias };
    });
  }

  async listar(s: Sesion, f: z.infer<typeof ListarOrdenesProduccionSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `${CABECERA_SQL}
          WHERE ($1::text IS NULL OR o.estado = $1) AND ($2::date IS NULL OR o.fecha >= $2) AND ($3::date IS NULL OR o.fecha <= $3) AND ($4::uuid IS NULL OR o.producto_id = $4)
          ORDER BY o.fecha DESC, o.numero DESC LIMIT 200`,
        [f.estado ?? null, f.desde ?? null, f.hasta ?? null, f.productoId ?? null],
      ),
    );
    return filas.map(aResumen);
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, id));
  }

  private async detalle(q: Q, id: string) {
    const [o] = await q<Record<string, any>>(`${CABECERA_SQL} WHERE o.id = $1`, [id]);
    if (!o) throw new NotFoundException('La orden de producción no existe');
    const consumos = await q<Record<string, any>>(
      `SELECT c.*, p.sku, p.nombre, p.unidad, p.tipo,
              COALESCE((SELECT st.cantidad FROM stock st WHERE st.producto_id = CASE WHEN p.tipo = 'pack' THEN p.pack_de ELSE p.id END AND st.sucursal_id = $2), 0)
                / CASE WHEN p.tipo = 'pack' THEN p.pack_cantidad ELSE 1 END AS stock
         FROM orden_produccion_consumos c JOIN productos p ON p.id = c.producto_id WHERE c.orden_id = $1 ORDER BY c.linea`,
      [id, o.sucursal_id],
    );
    const [asiento] = await q<{ id: string }>(`SELECT id FROM asientos WHERE origen = 'orden_produccion' AND origen_id = $1 AND vigente AND tipo <> 'reversa' LIMIT 1`, [id]);
    const terminada = o.estado === 'terminada';
    const producida = num(o.cantidad_producida);
    // El lote en que entró lo elaborado; antes de terminar, el que se propone.
    const [entro] = terminada
      ? await q<{ id: string; codigo: string; vencimiento: string | null }>(
          `SELECT l.id, l.codigo, l.vencimiento::text AS vencimiento
             FROM movimientos_stock m JOIN movimientos_lote ml ON ml.tenant_id = m.tenant_id AND ml.movimiento_id = m.id JOIN lotes l ON l.id = ml.lote_id
            WHERE m.origen_tipo = 'orden_produccion' AND m.origen_id = $1 AND m.tipo = 'produccion_ingreso'`,
          [id],
        )
      : [];
    const lote = terminada ? (entro ?? null) : o.control_lotes ? { id: null, ...loteDeOrden(o.numero, o.vida_util_dias) } : null;
    return {
      ...aResumen(o),
      iniciadaEn: iso(o.iniciada_en),
      terminadaEn: iso(o.terminada_en),
      anuladaEn: iso(o.anulada_en),
      terminadaPor: (o.terminada_por_nombre as string | null) ?? null,
      nota: (o.nota as string | null) ?? null,
      motivoAnulacion: (o.motivo_anulacion as string | null) ?? null,
      costoRealUnitario: terminada && producida ? redondear2(Number(o.costo_real) / producida) : null,
      costoEstandarProducido: terminada ? Number(o.costo_real) - Number(o.variacion) : null,
      variaciones: terminada ? { consumo: Number(o.variacion_consumo), precio: Number(o.variacion_precio), rendimiento: Number(o.variacion_rendimiento) } : null,
      asientoId: asiento?.id ?? null,
      lote,
      consumos: consumos.map((c) => {
        const teorica = Number(c.cantidad_teorica);
        const real = num(c.cantidad_real);
        const costo = num(c.costo_unitario);
        return {
          linea: Number(c.linea), producto: corto({ id: c.producto_id, sku: c.sku, nombre: c.nombre, unidad: c.unidad, tipo: c.tipo }), cantidadTeorica: teorica, cantidadReal: real,
          costoEstandarUnitario: redondear2(Number(c.costo_estandar_unitario)), costoUnitario: costo === null ? null : redondear2(costo),
          costoTeorico: Math.round(teorica * Number(c.costo_estandar_unitario)), costoReal: real === null || costo === null ? null : Math.round(real * costo),
          variacionConsumo: real === null || costo === null ? null : Math.round((real - teorica) * costo), stock: redondear3(Number(c.stock)),
        };
      }),
    };
  }

  /** Estándar contra real por producto de las órdenes terminadas en el rango (por defecto, el mes en curso). */
  variaciones(s: Sesion, f: z.infer<typeof VariacionesSchema>) {
    const hoy = hoyEnChile();
    const desde = f.desde ?? `${hoy.slice(0, 7)}-01`;
    const hasta = f.hasta ?? hoy;
    if (desde > hasta) throw new BadRequestException('La fecha desde no puede ser posterior a la fecha hasta');
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, p.tipo, count(*)::int AS ordenes, sum(o.cantidad_planificada) AS planificada, sum(o.cantidad_producida) AS producida,
                sum(o.costo_real - o.variacion) AS estandar, sum(o.costo_real) AS real, sum(o.variacion) AS variacion, sum(o.variacion_consumo) AS consumo,
                sum(o.variacion_precio) AS precio, sum(o.variacion_rendimiento) AS rendimiento
           FROM ordenes_produccion o JOIN productos p ON p.id = o.producto_id
          WHERE o.estado = 'terminada' AND (o.terminada_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1::date AND $2::date
          GROUP BY p.id`,
        [desde, hasta],
      );
      const sentido = (v: number) => (v > 0 ? ('desfavorable' as const) : v < 0 ? ('favorable' as const) : ('sin_variacion' as const));
      const datos = filas
        .map((f) => {
          const planificada = Number(f.planificada);
          const producida = Number(f.producida);
          const estandar = Number(f.estandar);
          const variacion = Number(f.variacion);
          return {
            producto: corto(f as any), ordenes: f.ordenes, cantidadPlanificada: redondear3(planificada), cantidadProducida: redondear3(producida),
            rendimientoPct: porcentaje(producida, planificada), costoEstandar: estandar, costoReal: Number(f.real), variacion, variacionPct: porcentaje(variacion, estandar),
            consumo: Number(f.consumo), precio: Number(f.precio), rendimiento: Number(f.rendimiento), sentido: sentido(variacion),
          };
        })
        .sort((a, b) => Math.abs(b.variacion) - Math.abs(a.variacion) || a.producto.nombre.localeCompare(b.producto.nombre, 'es'));
      const suma = (k: 'ordenes' | 'costoEstandar' | 'costoReal' | 'variacion' | 'consumo' | 'precio' | 'rendimiento') => datos.reduce((t, x) => t + x[k], 0);
      const variacion = suma('variacion');
      return {
        desde, hasta, filas: datos,
        totales: {
          ordenes: suma('ordenes'), costoEstandar: suma('costoEstandar'), costoReal: suma('costoReal'), variacion, variacionPct: porcentaje(variacion, suma('costoEstandar')),
          consumo: suma('consumo'), precio: suma('precio'), rendimiento: suma('rendimiento'), sentido: sentido(variacion),
        },
      };
    });
  }
}
