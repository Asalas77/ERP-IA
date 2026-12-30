import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { aPesos, redondearMoneda, seriesPorLinea, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { prorratear } from '../contabilidad/motor';
import { FacturacionService } from '../facturacion/facturacion.service';
import { AduanaVenta } from '../facturacion/mapeo';
import { anotarEvento } from '../integracion/anotar';
import { valoresVentas } from '../monedas/saldos';
import { tipoCambioDe } from '../monedas/tipos-cambio';
import { exigirSeriesDeLineas, liberarSeries, productosConSeries, SeriesSchema, seriesDeVenta, venderSeries } from '../stock/series';
import { bloquearProductos, registrarMovimiento } from '../stock/movimientos';
import { existeEnAduana, nombreAduana, TablaAduana, UNIDAD_KILOGRAMO } from './tablas';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
const Codigo = z.number().int().min(1).max(9999);
const MontoOrigen = z.number().positive().max(1e12);

export const AduanaSchema = z.object({
  /** Modalidad de venta (Anexo 51-26): por defecto 1, a firme. */
  modalidad: Codigo.default(1),
  /** Cláusula de compraventa (Anexo 51-21): por defecto 5, FOB. */
  clausula: Codigo.default(5),
  /** Total según la cláusula, en la moneda de la venta; por defecto, el total de la venta. */
  totalClausula: MontoOrigen.optional(),
  /** Vía de transporte (Anexo 51-13): por defecto 1, marítima. */
  via: Codigo.default(1),
  puertoEmbarque: Codigo,
  puertoDesembarque: Codigo,
  /** País de destino; por defecto, el del cliente. */
  paisDestino: Codigo.optional(),
  /** Forma de pago de exportación (Anexo 51-22): por defecto 1, cobranza hasta 1 año. */
  formaPago: Codigo.default(1),
  flete: MontoOrigen.nullish(),
  seguro: MontoOrigen.nullish(),
  totalBultos: z.number().int().min(1).max(1e9).nullish(),
  tipoBulto: Codigo.nullish(),
  pesoBruto: z.number().positive().max(1e9).nullish(),
  pesoNeto: z.number().positive().max(1e9).nullish(),
  unidadPeso: Codigo.nullish(),
  nombreTransporte: z.string().trim().max(40).nullish(),
});

export const ExportacionSchema = z.object({
  /** Opcional: el mismo id reenviado no duplica la venta. */
  id: z.string().uuid().optional(),
  clienteId: z.string().uuid(),
  /** Sucursal de donde sale la mercadería. */
  sucursalId: z.string().uuid(),
  moneda: z.enum(['USD', 'EUR']),
  /** Pesos por unidad de la moneda; por defecto, el vigente de hoy. */
  tipoCambio: z.number().positive().max(1e11).optional(),
  condicion: z.enum(['contado', 'credito']).default('credito'),
  vencimiento: Fecha.optional(),
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(),
        descripcion: z.string().trim().min(1).max(80).optional(),
        cantidad: z.number().positive().max(1e9),
        /** En la moneda de la venta (hasta 4 decimales). */
        precioUnitario: z.number().min(0).max(1e10),
        /** Los números de serie que se exportan, si el producto los lleva. */
        series: SeriesSchema.default([]),
      }),
    )
    .min(1)
    .max(300),
  /** Emite sin todos los números de serie: se anotan después en la venta, y el documento no los lleva. */
  seriesDespues: z.boolean().default(false),
  aduana: AduanaSchema,
  nota: z.string().trim().max(300).optional(),
});

export const ListarExportacionesSchema = z.object({
  clienteId: z.string().uuid().optional(),
  estadoCobro: z.enum(['pendiente', 'pagada']).optional(),
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

export const AnularExportacionSchema = z.object({ motivo: z.string().trim().min(3).max(300) });

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const fila = (tabla: TablaAduana, codigo: number | null | undefined) => (codigo === null || codigo === undefined ? null : { codigo, nombre: nombreAduana(tabla, codigo) ?? String(codigo) });

/**
 * Exportaciones (hito C7.2): factura de exportación (DTE 110) en dólares o euros, sin caja ni turno, toda exenta. Se
 * contabiliza contra clientes en la moneda de la venta, sale del stock de la sucursal elegida y queda por cobrar en
 * Cobranza (contado = vence hoy). Las notas de crédito y débito de exportación (112 y 111) quedan fuera de este hito.
 */
@Injectable()
export class ExportacionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
  ) {}

  async crear(s: Sesion, d: z.infer<typeof ExportacionSchema>) {
    const id = d.id ?? randomUUID();
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [repetida] = await q(`SELECT 1 FROM ventas WHERE id = $1`, [id]);
      if (repetida) return null;
      const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1 FOR UPDATE`, [d.clienteId]);
      if (!c) throw new BadRequestException('El cliente no existe');
      if (!c.extranjero) throw new BadRequestException(`${c.razon_social} no es un cliente extranjero: la factura de exportación es para clientes en el extranjero`);
      if (!c.activo) throw new BadRequestException(`El cliente ${c.razon_social} está inactivo`);
      if (c.bloqueado) throw new ConflictException(`El cliente ${c.razon_social} está bloqueado${c.motivo_bloqueo ? ` (${c.motivo_bloqueo})` : ''}`);
      if (!c.direccion) throw new BadRequestException(`Indica la dirección de ${c.razon_social} en el extranjero: la factura de exportación la exige`);
      const [su] = await q<{ activa: boolean; nombre: string }>(`SELECT activa, nombre FROM sucursales WHERE id = $1`, [d.sucursalId]);
      if (!su) throw new BadRequestException('La sucursal no existe');
      if (!su.activa) throw new BadRequestException(`La sucursal ${su.nombre} está inactiva`);

      const ids = [...new Set(d.lineas.map((l) => l.productoId))];
      const productos = new Map(
        (await q<{ id: string; nombre: string; tipo: string; unidad: string; activo: boolean }>(`SELECT id, nombre, tipo, unidad, activo FROM productos WHERE id = ANY($1::uuid[])`, [ids])).map((p) => [p.id, p]),
      );
      for (const l of d.lineas) {
        const p = productos.get(l.productoId);
        if (!p) throw new BadRequestException('Uno de los productos no existe');
        if (!p.activo) throw new BadRequestException(`${p.nombre} está inactivo`);
        if (p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} es un servicio: la exportación de servicios aún no está disponible`);
        if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) throw new BadRequestException(`${p.nombre} se vende por unidades: la cantidad debe ser entera`);
      }
      const conSeries = d.lineas.map((l, i) => ({ linea: i + 1, productoId: l.productoId, descripcion: productos.get(l.productoId)!.nombre, cantidad: l.cantidad, series: l.series }));
      if (!d.seriesDespues) await exigirSeriesDeLineas(q, conSeries);

      const hoy = hoyEnChile();
      const tipoCambio = await tipoCambioDe(q, d.moneda, hoy, d.tipoCambio);
      const origen = d.lineas.map((l) => redondearMoneda(l.cantidad * l.precioUnitario, d.moneda));
      const totalOrigen = redondearMoneda(origen.reduce((t, m) => t + m, 0), d.moneda);
      if (!(totalOrigen > 0)) throw new BadRequestException('La venta no tiene monto');
      const total = aPesos(totalOrigen, tipoCambio);
      const pesosLineas = prorratear(total, origen);
      const aduana = this.armarAduana(d.aduana, Number(c.pais), totalOrigen, d.condicion);
      const vencimiento = d.condicion === 'contado' ? hoy : (d.vencimiento ?? sumarDias(hoy, Number(c.dias_credito)));
      if (vencimiento < hoy) throw new BadRequestException('El vencimiento no puede ser anterior a hoy');

      const numero = await siguiente(q, s.tenantId, 'venta');
      await q(
        `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, vendedor_id, tipo_documento, descuento, neto, exento, iva, total, cliente_id, condicion, vencimiento,
                             saldo, estado_cobro, moneda, tipo_cambio, total_origen, saldo_origen, aduana, nota)
         VALUES ($1,$2,$3,$4,$5,'factura_exportacion',0,0,$6,0,$6,$7,'credito',$8,$6,'pendiente',$9,$10,$11,$11,$12,$13)`,
        [id, s.tenantId, numero, d.sucursalId, s.usuarioId, total, d.clienteId, vencimiento, d.moneda, tipoCambio, totalOrigen, JSON.stringify(aduana), d.nota ?? null],
      );
      await q(
        `INSERT INTO venta_lineas (tenant_id, venta_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento,
                                   precio_unitario_origen, total_origen, series)
         SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, 0, 0, x.total, true, x.precio_origen, x.total_origen,
                ARRAY(SELECT jsonb_array_elements_text(x.series))
           FROM jsonb_to_recordset($3::jsonb)
             AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, total bigint, precio_origen numeric, total_origen numeric, series jsonb)`,
        [
          s.tenantId, id,
          JSON.stringify(
            d.lineas.map((l, i) => ({
              linea: i + 1, producto_id: l.productoId, descripcion: (l.descripcion ?? productos.get(l.productoId)!.nombre).slice(0, 80), cantidad: l.cantidad,
              precio: Math.round(l.precioUnitario * tipoCambio), total: pesosLineas[i], precio_origen: l.precioUnitario, total_origen: origen[i], series: l.series,
            })),
          ),
        ],
      );
      await venderSeries(
        q, { tenantId: s.tenantId, sucursalId: d.sucursalId, ventaId: id, usuarioId: s.usuarioId, fecha: hoy, estricto: true, permitirMenos: d.seriesDespues }, conSeries,
      );
      // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
      await bloquearProductos(q, d.lineas.map((l) => l.productoId));
      for (const l of d.lineas) {
        await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: d.sucursalId, tipo: 'venta', cantidad: -l.cantidad,
          motivo: `Exportación ${numero}`, usuarioId: s.usuarioId, origen: { tipo: 'venta', id },
        });
      }
      anotarEvento(q, 'venta.registrada', id);
      await contabilizar(q, s.tenantId, { tipo: 'venta', id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: id, accion: 'exportacion',
        cambios: { numero, clienteId: d.clienteId, moneda: d.moneda, tipoCambio, totalOrigen, total, condicion: d.condicion }, ip: s.ip,
      });
      if (!(await this.facturacion.activa(q, s.tenantId))) return null;
      return this.facturacion.prepararDocumento(q, s.tenantId, { ventaId: id, tipoDte: 110, total });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, id);
  }

  /** Datos de Aduana con sus valores por defecto, validados contra las tablas. */
  private armarAduana(a: z.infer<typeof AduanaSchema>, paisCliente: number, totalOrigen: number, condicion: 'contado' | 'credito'): AduanaVenta {
    const revisar: [TablaAduana, number | null | undefined, string][] = [
      ['modalidades', a.modalidad, 'La modalidad de venta'], ['clausulas', a.clausula, 'La cláusula de venta'], ['vias', a.via, 'La vía de transporte'],
      ['puertos', a.puertoEmbarque, 'El puerto de embarque'], ['puertos', a.puertoDesembarque, 'El puerto de desembarque'],
      ['paises', a.paisDestino, 'El país de destino'], ['formasPago', a.formaPago, 'La forma de pago'], ['tiposBulto', a.tipoBulto, 'El tipo de bulto'],
      ['unidades', a.unidadPeso, 'La unidad de peso'],
    ];
    for (const [tabla, codigo, nombre] of revisar) {
      if (codigo !== null && codigo !== undefined && !existeEnAduana(tabla, codigo)) throw new BadRequestException(`${nombre} (${codigo}) no está en las tablas de Aduana`);
    }
    return {
      modalidad: a.modalidad, clausula: a.clausula, totalClausula: a.totalClausula ?? totalOrigen, via: a.via, puertoEmbarque: a.puertoEmbarque,
      puertoDesembarque: a.puertoDesembarque, paisDestino: a.paisDestino ?? paisCliente, formaPago: a.formaPago, flete: a.flete ?? null, seguro: a.seguro ?? null,
      totalBultos: a.totalBultos ?? null, tipoBulto: a.tipoBulto ?? null, pesoBruto: a.pesoBruto ?? null, pesoNeto: a.pesoNeto ?? null,
      unidadPeso: a.pesoBruto || a.pesoNeto ? (a.unidadPeso ?? UNIDAD_KILOGRAMO) : (a.unidadPeso ?? null), nombreTransporte: a.nombreTransporte || null, condicion,
    };
  }

  listar(s: Sesion, f: z.infer<typeof ListarExportacionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(
        `SELECT id FROM ventas WHERE tipo_documento = 'factura_exportacion'
            AND ($1::uuid IS NULL OR cliente_id = $1) AND ($2::text IS NULL OR (estado = 'pagada' AND estado_cobro = $2))
            AND ($3::date IS NULL OR (creada_en AT TIME ZONE 'America/Santiago')::date >= $3) AND ($4::date IS NULL OR (creada_en AT TIME ZONE 'America/Santiago')::date <= $4)
          ORDER BY creada_en DESC, numero DESC LIMIT $5`,
        [f.clienteId ?? null, f.estadoCobro ?? null, f.desde ?? null, f.hasta ?? null, f.limite],
      );
      const datos = [];
      for (const { id } of filas) {
        const { sucursal: _s, lineas: _l, aduana: _a, cobros: _c, saldoRegistrado: _r, asientoId: _x, nota: _n, anulacion: _y, ...resumen } = await this.detalleEn(q, id);
        datos.push({ ...resumen, cliente: { id: resumen.cliente.id, razonSocial: resumen.cliente.razonSocial, pais: resumen.cliente.pais, paisNombre: resumen.cliente.paisNombre } });
      }
      return { datos };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalleEn(q, id));
  }

  /**
   * Anula una factura de exportación que aún no se emitió: devuelve la mercadería al stock y reversa el asiento. Una ya
   * emitida se anula con una nota de crédito de exportación (112), que aún no está disponible.
   */
  anular(s: Sesion, id: string, d: z.infer<typeof AnularExportacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [v] = await q<Record<string, any>>(`SELECT * FROM ventas WHERE id = $1 AND tipo_documento = 'factura_exportacion' FOR UPDATE`, [id]);
      if (!v) throw new NotFoundException('La exportación no existe');
      if (v.estado === 'anulada') throw new ConflictException(`La factura de exportación N° ${v.numero} ya está anulada`);
      const [doc] = await q<{ folio: string | null; estado: string }>(`SELECT folio, estado FROM documentos WHERE venta_id = $1`, [id]);
      if (doc && (doc.folio !== null || doc.estado !== 'por_emitir')) {
        throw new ConflictException(
          `La factura de exportación N° ${v.numero} ya se emitió: se anula con una nota de crédito de exportación (112), que aún no está disponible en ERP-IA`,
        );
      }
      const [cobro] = await q(`SELECT 1 FROM cobro_aplicaciones a JOIN cobros c ON c.id = a.cobro_id WHERE a.venta_id = $1 AND c.estado = 'vigente' LIMIT 1`, [id]);
      if (cobro) throw new ConflictException(`La factura de exportación N° ${v.numero} tiene cobros: anúlalos primero`);
      const movimientos = await q<{ producto_id: string; sucursal_id: string; cantidad: string }>(
        `SELECT producto_id, sucursal_id, cantidad FROM movimientos_stock WHERE origen_tipo = 'venta' AND origen_id = $1`,
        [id],
      );
      // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
      await bloquearProductos(q, movimientos.map((m) => m.producto_id));
      for (const m of movimientos) {
        await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: m.producto_id, sucursalId: m.sucursal_id, tipo: 'devolucion', cantidad: -Number(m.cantidad),
          motivo: `Anulación de la exportación ${v.numero}`, usuarioId: s.usuarioId, origen: { tipo: 'anulacion_venta', id }, devuelveDe: { tipo: 'venta', id },
        });
      }
      await liberarSeries(q, { tenantId: s.tenantId, sucursalId: v.sucursal_id, ventaId: id, usuarioId: s.usuarioId, motivo: `Anulación de la exportación ${v.numero}` });
      await q(`UPDATE ventas SET estado = 'anulada', saldo = 0, saldo_origen = 0, motivo_anulacion = $2, anulada_en = now() WHERE id = $1`, [id, d.motivo]);
      anotarEvento(q, 'venta.anulada', id);
      await anularContabilizacion(q, s.tenantId, { tipo: 'venta', id }, { glosa: `Anulación de la factura de exportación N° ${v.numero}: ${d.motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: id, accion: 'anular', cambios: { motivo: d.motivo }, ip: s.ip });
      return this.detalleEn(q, id);
    });
  }

  private async detalleEn(q: Q, id: string) {
    const [v] = await q<Record<string, any>>(
      `SELECT v.*, (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, c.razon_social, c.pais, c.identificador_fiscal, c.direccion, su.nombre AS sucursal,
              (SELECT a.id FROM asientos a WHERE a.origen = 'venta' AND a.origen_id = v.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
         FROM ventas v JOIN clientes c ON c.id = v.cliente_id JOIN sucursales su ON su.id = v.sucursal_id
        WHERE v.id = $1 AND v.tipo_documento = 'factura_exportacion'`,
      [id],
    );
    if (!v) throw new NotFoundException('La exportación no existe');
    const lineas = await q<Record<string, any>>(`SELECT * FROM venta_lineas WHERE venta_id = $1 ORDER BY linea`, [id]);
    const [doc] = await q<Record<string, any>>(`SELECT id, tipo_dte, folio, estado, ultimo_error FROM documentos WHERE venta_id = $1`, [id]);
    const cobros = await q<Record<string, any>>(
      `SELECT c.id, c.numero, c.fecha::text AS fecha, c.estado, c.tipo_cambio, a.monto, a.monto_origen
         FROM cobro_aplicaciones a JOIN cobros c ON c.id = a.cobro_id WHERE a.venta_id = $1 ORDER BY c.fecha, c.numero`,
      [id],
    );
    const anulada = v.estado === 'anulada';
    const conSeries = await productosConSeries(q, anulada ? [] : lineas.map((l) => l.producto_id));
    const vendidas = conSeries.size ? await seriesDeVenta(q, id) : new Map<number, { numero: string }[]>();
    const valor = anulada ? null : (await valoresVentas(q, [id], hoyEnChile())).get(id);
    const a = (v.aduana ?? {}) as AduanaVenta;
    const pais = num(v.pais);
    return {
      id: v.id as string,
      numero: Number(v.numero),
      fecha: v.fecha as string,
      estado: (anulada ? 'anulada' : 'emitida') as 'emitida' | 'anulada',
      cliente: {
        id: v.cliente_id as string, razonSocial: v.razon_social as string, pais, paisNombre: nombreAduana('paises', pais),
        identificadorFiscal: (v.identificador_fiscal ?? null) as string | null, direccion: (v.direccion ?? null) as string | null,
      },
      sucursal: { id: v.sucursal_id as string, nombre: v.sucursal as string },
      moneda: v.moneda as 'USD' | 'EUR',
      tipoCambio: Number(v.tipo_cambio),
      totalOrigen: Number(v.total_origen),
      total: Number(v.total),
      saldoOrigen: Number(v.saldo_origen),
      saldo: Number(v.saldo),
      saldoRegistrado: valor?.saldoPesos ?? 0,
      condicion: (a.condicion ?? 'credito') as 'contado' | 'credito',
      vencimiento: fechaIso(v.vencimiento)!,
      estadoCobro: anulada ? null : ((v.estado_cobro ?? null) as 'pendiente' | 'pagada' | null),
      documento: doc
        ? { id: doc.id as string, tipoDte: 110 as const, folio: num(doc.folio), estado: doc.estado as string, error: (doc.ultimo_error ?? null) as string | null }
        : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id as string, descripcion: l.descripcion as string, cantidad: Number(l.cantidad),
        precioUnitario: Number(l.precio_unitario_origen), totalOrigen: Number(l.total_origen), total: Number(l.total),
        /** Números de serie exportados y cuántos faltan por anotar. */
        series: l.series as string[],
        seriesPorAnotar: conSeries.has(l.producto_id)
          ? Math.max(0, seriesPorLinea(Number(l.cantidad), conSeries.get(l.producto_id)!.packCantidad) - (vendidas.get(Number(l.linea))?.length ?? 0))
          : 0,
      })),
      aduana: {
        modalidad: fila('modalidades', a.modalidad), clausula: fila('clausulas', a.clausula), totalClausula: Number(a.totalClausula ?? 0), via: fila('vias', a.via),
        puertoEmbarque: fila('puertos', a.puertoEmbarque), puertoDesembarque: fila('puertos', a.puertoDesembarque), paisDestino: fila('paises', a.paisDestino),
        formaPago: fila('formasPago', a.formaPago), flete: a.flete ?? null, seguro: a.seguro ?? null, totalBultos: a.totalBultos ?? null,
        tipoBulto: fila('tiposBulto', a.tipoBulto), pesoBruto: a.pesoBruto ?? null, pesoNeto: a.pesoNeto ?? null, unidadPeso: fila('unidades', a.unidadPeso),
        nombreTransporte: a.nombreTransporte ?? null,
      },
      cobros: cobros.map((c) => {
        const montoOrigen = Number(c.monto_origen ?? 0);
        const tc = Number(c.tipo_cambio ?? v.tipo_cambio);
        const recibido = aPesos(montoOrigen, tc);
        return {
          id: c.id as string, numero: Number(c.numero), fecha: c.fecha as string, estado: c.estado as string, montoOrigen, tipoCambio: tc,
          monto: recibido, montoRebajado: Number(c.monto), diferenciaCambio: recibido - Number(c.monto),
        };
      }),
      asientoId: (v.asiento_id ?? null) as string | null,
      nota: (v.nota ?? null) as string | null,
      anulacion: anulada ? { fecha: fechaIso(v.anulada_en ? new Date(v.anulada_en).toISOString() : null) ?? '', motivo: (v.motivo_anulacion ?? '') as string } : null,
    };
  }
}
