import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularTotales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente, validarCliente } from '../caja/lineas';
import { VentasService } from '../caja/ventas.service';
import { pagarConSaldoAFavor } from '../cobranza/anticipos';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile, instanteEnChile, sumarDias } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import { tipoDte } from '../facturacion/mapeo';
import { anotarEvento } from '../integracion/anotar';
import { descontarVenta } from '../produccion/consumo-venta';
import { exigirSeriesDeLineas, facturarEntregadas, venderSeries } from '../stock/series';
import { cerrarCompletos, Fecha, LineasParciales, MAX_LINEAS_DTE, SeriesDespues } from './comun';
import { ajustarPreparaciones, bloquearPreparacion } from './preparacion-ajuste';
import { bloquearGuias, lineasPedidas, sumarAlPedido } from './despachos.service';
import { fechaDeFactura, impedimentoDelMes } from './plazos';
import { impuestosDeVenta } from '../impuestos/adicionales-venta';
import { ajustarPedido, consumirVenta } from '../contratos/consumo';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';

const Pago = {
  /** Por defecto, la del pedido. Un pedido al contado no se factura a crédito: no se revisó su límite. */
  condicion: z.enum(['contado', 'credito']).optional(),
  /** Solo a crédito; por defecto, según los días de crédito del cliente. */
  vencimiento: Fecha.optional(),
  /** Paga la factura con el saldo a favor del cliente, hasta donde alcance. */
  aplicarSaldoAFavor: z.boolean().default(false),
};
/** `id` es un UUID generado por la pantalla: si la factura se reenvía, no se duplica. */
export const FacturarPedidoSchema = z.object({ id: z.string().uuid(), lineas: LineasParciales, seriesDespues: SeriesDespues, ...Pago });
export const FacturarGuiasSchema = z.object({
  id: z.string().uuid(),
  despachoIds: z.array(z.string().uuid()).min(1, 'Elige al menos una guía').max(200).transform((ids) => [...new Set(ids)]),
  /** Por defecto, la del mes de entrega si todavía hay plazo; si no, la de hoy. */
  fecha: z.enum(['hoy', 'mes_entrega']).optional(),
  /** Confirma que la factura sale después del plazo del SII, con fecha de hoy. */
  fueraDePlazo: z.boolean().default(false),
  ...Pago,
});

/** Cuántas guías y órdenes de compra puede referenciar una factura (límite del SII). */
const MAX_REFERENCIAS = 40;

/** Una línea por facturar, con los nombres de las columnas de `venta_lineas`. */
interface LineaFactura {
  producto_id: string;
  descripcion: string;
  cantidad: number;
  precio_unitario: number;
  descuento_porcentaje: number;
  exento: boolean;
  precio_base: number | null;
  lista_precio_id: string | null;
  promocion_id: string | null;
  promocion_nombre: string | null;
  pedido_id: string;
  pedido_linea: number;
  despacho_id: string | null;
  despacho_linea: number | null;
  /** Los números de serie entregados. */
  series: string[];
  contrato_linea_id: string | null;
}

/**
 * Facturación a empresas (hito M3): una factura para varias guías del mismo cliente, sucursal y mes, o directa de lo que
 * falta entregar de un pedido. No pasa por la caja: queda por cobrar en Cobranza y desde ahí sigue como cualquier otra.
 */
@Injectable()
export class FacturarService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
    private readonly ventas: VentasService,
  ) {}

  async guias(s: Sesion, d: z.infer<typeof FacturarGuiasSchema>) {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const guias = await bloquearGuias(q, d.despachoIds);
      if (await this.repetida(q, d.id)) return null;
      if (guias.length !== d.despachoIds.length) throw new NotFoundException('Una de las guías no existe');
      for (const g of guias) {
        if (g.tipo !== 'venta') throw new BadRequestException(`La guía N° ${g.numero} es de ${g.tipo === 'devolucion' ? 'una devolución a proveedor' : 'un traslado interno'}: no se factura`);
        if (g.estado !== 'emitido') throw new ConflictException(`La guía N° ${g.numero} ya está ${g.estado === 'facturado' ? 'facturada' : 'anulada'}`);
      }
      const [g] = guias;
      const mes = g.fecha.slice(0, 7) as string;
      if (guias.some((x) => x.cliente_id !== g.cliente_id)) throw new BadRequestException('Las guías son de distintos clientes: factúralas por separado');
      if (guias.some((x) => x.sucursal_id !== g.sucursal_id)) throw new BadRequestException('Las guías son de distintas sucursales: factúralas por separado');
      if (guias.some((x) => x.fecha.slice(0, 7) !== mes)) throw new BadRequestException('Las guías son de distintos meses de entrega: factúralas por separado');

      const hoy = hoyEnChile();
      const fecha = fechaDeFactura(mes, hoy, (await parametros(q)).guiasDiaLimite, d);
      if (fecha !== hoy) {
        const impedimento = await impedimentoDelMes(q, mes);
        if (impedimento) throw new ConflictException(impedimento);
      }
      if (await this.facturacion.activa(q, s.tenantId)) {
        // Una guía de antes de conectar la facturación no tiene documento: se factura sin referencia.
        const [sinFolio] = await q<{ numero: string }>(
          `SELECT d.numero FROM despachos d JOIN documentos doc ON doc.despacho_id = d.id WHERE d.id = ANY($1::uuid[]) AND doc.folio IS NULL ORDER BY d.numero LIMIT 1`,
          [d.despachoIds],
        );
        if (sinFolio) {
          throw new ConflictException({ message: `La guía N° ${sinFolio.numero} todavía no tiene folio del SII y la factura debe nombrarla: revísala en Documentos`, codigo: 'guia_sin_folio' });
        }
        const [{ n }] = await q<{ n: number }>(`SELECT count(DISTINCT orden_cliente)::int AS n FROM pedidos WHERE id = ANY($1::uuid[])`, [guias.map((x) => x.pedido_id)]);
        if (guias.length + n > MAX_REFERENCIAS) throw new BadRequestException(`Una factura electrónica nombra hasta ${MAX_REFERENCIAS} guías y órdenes de compra: elige menos guías`);
      }
      const lineas = await q<Record<string, any>>(
        `SELECT l.*, d.pedido_id, pl.precio_base, pl.lista_precio_id, pl.promocion_id, pl.promocion_nombre, pl.contrato_linea_id
           FROM despacho_lineas l JOIN despachos d ON d.id = l.despacho_id JOIN pedido_lineas pl ON pl.pedido_id = d.pedido_id AND pl.linea = l.pedido_linea
          WHERE l.despacho_id = ANY($1::uuid[]) ORDER BY d.fecha, d.numero, l.linea`,
        [d.despachoIds],
      );
      const factura = await this.registrar(q, s, d, {
        fecha, hoy, clienteId: g.cliente_id, sucursalId: g.sucursal_id, pedidoIds: guias.map((x) => x.pedido_id),
        lineas: lineas.map((l) => ({ ...aLinea(l), cantidad: Number(l.cantidad), pedido_linea: Number(l.pedido_linea), despacho_id: l.despacho_id, despacho_linea: Number(l.linea), series: l.series })),
      });
      await facturarEntregadas(q, { tenantId: s.tenantId, sucursalId: g.sucursal_id, ventaId: d.id, usuarioId: s.usuarioId, fecha });
      await q(`UPDATE despachos SET estado = 'facturado', venta_id = $2 WHERE id = ANY($1::uuid[])`, [d.despachoIds, d.id]);
      return this.terminar(q, s, d, { ...factura, clienteId: g.cliente_id }, lineas.map((l) => ({ pedidoId: l.pedido_id, linea: Number(l.pedido_linea), despachada: 0, facturada: Number(l.cantidad) })), {
        guias: guias.map((x) => Number(x.numero)), fecha, ...(d.fueraDePlazo && fecha === hoy ? { fueraDePlazo: true } : {}),
      });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.ventas.obtener(s, d.id);
  }

  /** Factura con fecha de hoy lo que falta entregar de un pedido: la mercadería sale con la misma factura. */
  async pedido(s: Sesion, pedidoId: string, d: z.infer<typeof FacturarPedidoSchema>) {
    const documentoId = await this.db.tx(s.tenantId, (q) => this.pedidoEn(q, s, pedidoId, d));
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.ventas.obtener(s, d.id);
  }

  /**
   * La facturación misma, dentro de una transacción abierta (la usan también las ventas recurrentes). Devuelve el documento por
   * emitir ante el SII, que se emite después de confirmar la transacción.
   */
  async pedidoEn(q: Q, s: Sesion, pedidoId: string, d: z.infer<typeof FacturarPedidoSchema>): Promise<string | null> {
      const [p] = await q<Record<string, any>>(`SELECT * FROM pedidos WHERE id = $1 FOR UPDATE`, [pedidoId]);
      if (!p) throw new NotFoundException('El pedido no existe');
      if (await this.repetida(q, d.id)) return null;
      if (p.estado !== 'confirmado') throw new ConflictException(`El pedido N° ${p.numero} no está confirmado: no se puede facturar`);
      await bloquearPreparacion(q, pedidoId);
      const lineas = await lineasPedidas(q, pedidoId, d.lineas);
      const conSeries = lineas.map((l, i) => ({ linea: i + 1, productoId: l.producto_id as string, descripcion: l.descripcion as string, cantidad: l.pedida, series: l.series }));
      if (!d.seriesDespues) await exigirSeriesDeLineas(q, conSeries);
      const hoy = hoyEnChile();
      const factura = await this.registrar(q, s, d, {
        fecha: hoy, hoy, clienteId: p.cliente_id, sucursalId: p.sucursal_id, pedidoIds: [pedidoId],
        lineas: lineas.map((l) => ({ ...aLinea(l), cantidad: l.pedida, pedido_linea: Number(l.linea), despacho_id: null, despacho_linea: null, series: l.series })),
      });
      await venderSeries(
        q, { tenantId: s.tenantId, sucursalId: p.sucursal_id, ventaId: d.id, usuarioId: s.usuarioId, fecha: hoy, estricto: true, permitirMenos: d.seriesDespues }, conSeries,
      );
      await descontarVenta(
        q,
        { tenantId: s.tenantId, sucursalId: p.sucursal_id, origen: { tipo: 'venta', id: d.id }, motivo: `Venta ${factura.numero}`, usuarioId: s.usuarioId },
        lineas.map((l, i) => ({ linea: i + 1, productoId: l.producto_id, tipo: l.tipo, cantidad: l.pedida, modificadores: [] })),
      );
      const documentoId = await this.terminar(q, s, d, { ...factura, clienteId: p.cliente_id }, lineas.map((l) => ({ pedidoId, linea: Number(l.linea), despachada: l.pedida, facturada: l.pedida })), { pedido: Number(p.numero) });
      await ajustarPreparaciones(q, pedidoId);
      return documentoId;
  }

  private async repetida(q: Q, id: string): Promise<boolean> {
    return Boolean((await q(`SELECT 1 FROM ventas WHERE id = $1`, [id]))[0]);
  }

  /** Guarda la factura con sus líneas. Los totales salen de las líneas: sumar los de las guías podría dar unos pesos de diferencia. */
  private async registrar(
    q: Q, s: Sesion,
    d: { id: string; condicion?: 'contado' | 'credito'; vencimiento?: string },
    f: { fecha: string; hoy: string; clienteId: string; sucursalId: string; pedidoIds: string[]; lineas: LineaFactura[] },
  ) {
    await validarCliente(q, 'factura', f.clienteId);
    const pedidos = await q<{ id: string; numero: string; vendedor_id: string; condicion: string }>(`SELECT id, numero, vendedor_id, condicion FROM pedidos WHERE id = ANY($1::uuid[]) ORDER BY numero`, [f.pedidoIds]);
    const alContado = pedidos.find((p) => p.condicion === 'contado');
    if (d.condicion === 'credito' && alContado) throw new ConflictException(`El pedido N° ${alContado.numero} se confirmó al contado: no se puede facturar a crédito`);
    const condicion = d.condicion ?? (alContado ? 'contado' : 'credito');
    if (d.vencimiento && condicion === 'contado') throw new BadRequestException('El vencimiento solo se indica a crédito');
    if (d.vencimiento && d.vencimiento < f.hoy) throw new BadRequestException('El vencimiento no puede ser anterior a hoy');
    const [c] = await q<{ dias_credito: string }>(`SELECT dias_credito FROM clientes WHERE id = $1`, [f.clienteId]);
    const porDias = sumarDias(f.fecha, Number(c.dias_credito));
    const vencimiento = condicion === 'contado' ? f.hoy : (d.vencimiento ?? (porDias > f.hoy ? porDias : f.hoy));

    if (f.lineas.length > MAX_LINEAS_DTE && (await this.facturacion.activa(q, s.tenantId))) {
      throw new BadRequestException(`Una factura electrónica lleva hasta ${MAX_LINEAS_DTE} líneas y aquí hay ${f.lineas.length}: factura menos de una vez`);
    }
    const impuestos = await impuestosDeVenta(q, f.clienteId, f.fecha, f.lineas.map((l) => l.producto_id));
    const impuestoDe = (l: LineaFactura) => (l.exento ? null : (impuestos[l.producto_id] ?? null));
    const totales = calcularTotales(
      f.lineas.map((l) => ({
        cantidad: l.cantidad, precioUnitario: l.precio_unitario, descuentoPorcentaje: l.descuento_porcentaje, exento: l.exento, impuesto: impuestoDe(l),
      })),
      'factura',
      await tasaIva(q, f.fecha),
    );
    if (!(totales.total > 0)) throw new BadRequestException('La factura no tiene monto');
    const numero = await siguiente(q, s.tenantId, 'venta');
    // La venta es de quien tomó el pedido; si son pedidos de varias personas, de quien factura. La auditoría dice quién la emitió.
    const vendedores = [...new Set(pedidos.map((p) => p.vendedor_id))];
    await q(
      `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, vendedor_id, tipo_documento, canal, pedido_id, cliente_id, descuento, neto, exento, iva, total, condicion, vencimiento, saldo,
                           estado_cobro, creada_en, impuesto_adicional, detalle_adicional)
       VALUES ($1,$2,$3,$4,$5,'factura','empresa',$6,$7,$8,$9,$10,$11,$12,'credito',$13,$12,'pendiente',$14,$15,$16)`,
      [
        d.id, s.tenantId, numero, f.sucursalId, vendedores.length === 1 ? vendedores[0] : s.usuarioId, pedidos.length === 1 ? pedidos[0].id : null, f.clienteId, totales.descuento,
        totales.neto, totales.exento, totales.iva, totales.total, vencimiento, f.fecha === f.hoy ? new Date() : instanteEnChile(f.fecha, 12),
        totales.impuestoAdicional, JSON.stringify(totales.adicionales),
      ],
    );
    await q(
      `INSERT INTO venta_lineas (tenant_id, venta_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento, precio_base,
                                 lista_precio_id, promocion_id, promocion_nombre, pedido_id, pedido_linea, despacho_id, despacho_linea, series,
                                 codigo_impuesto, tasa_impuesto, contrato_linea_id)
       SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio_unitario, x.descuento_porcentaje, x.descuento, x.total, x.exento, x.precio_base,
              x.lista_precio_id, x.promocion_id, x.promocion_nombre, x.pedido_id, x.pedido_linea, x.despacho_id, x.despacho_linea, ARRAY(SELECT jsonb_array_elements_text(x.series)),
              x.codigo_impuesto, x.tasa_impuesto, x.contrato_linea_id
         FROM jsonb_to_recordset($3::jsonb)
           AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio_unitario bigint, descuento_porcentaje numeric, descuento bigint, total bigint, exento boolean,
                precio_base bigint, lista_precio_id uuid, promocion_id uuid, promocion_nombre text, pedido_id uuid, pedido_linea int, despacho_id uuid, despacho_linea int, series jsonb,
                codigo_impuesto int, tasa_impuesto numeric, contrato_linea_id uuid)`,
      [s.tenantId, d.id, JSON.stringify(f.lineas.map((l, i) => ({
        ...l, linea: i + 1, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, codigo_impuesto: impuestoDe(l)?.codigo ?? null, tasa_impuesto: impuestoDe(l)?.tasa ?? null,
      })))],
    );
    return { numero, total: totales.total, tipoDte: tipoDte('factura', f.lineas) };
  }

  /**
   * Avanza los pedidos, contabiliza la factura (con el costo de sus guías o de su salida), la paga con el saldo a favor del
   * cliente si se pidió y deja su documento por emitir.
   */
  private async terminar(
    q: Q, s: Sesion, { id, aplicarSaldoAFavor }: { id: string; aplicarSaldoAFavor: boolean }, factura: { numero: number; total: number; tipoDte: number; clienteId: string },
    avances: { pedidoId: string; linea: number; despachada: number; facturada: number }[], cambios: Record<string, unknown>,
  ): Promise<string | null> {
    const pedidoIds = [...new Set(avances.map((a) => a.pedidoId))];
    for (const pedidoId of pedidoIds) await sumarAlPedido(q, pedidoId, avances.filter((a) => a.pedidoId === pedidoId));
    await cerrarCompletos(q, pedidoIds);
    // Lo reservado pasa a consumido y se revisa lo que cada pedido debe seguir reservando.
    await consumirVenta(q, s.tenantId, id);
    for (const pedidoId of [...pedidoIds].sort()) await ajustarPedido(q, s.tenantId, pedidoId);
    anotarEvento(q, 'venta.registrada', id);
    await contabilizar(q, s.tenantId, { tipo: 'venta', id }, s.usuarioId);
    // Con fecha de hoy aunque la factura lleve la del mes de entrega: el saldo se usa ahora.
    const conSaldoAFavor = aplicarSaldoAFavor
      ? await pagarConSaldoAFavor(q, s, this.auditoria, { clienteId: factura.clienteId, ventaId: id, monto: factura.total, fecha: hoyEnChile() })
      : 0;
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: id, accion: 'facturar',
      cambios: { numero: factura.numero, total: factura.total, ...(conSaldoAFavor ? { conSaldoAFavor } : {}), ...cambios }, ip: s.ip,
    });
    if (!(await this.facturacion.activa(q, s.tenantId))) return null;
    return this.facturacion.prepararDocumento(q, s.tenantId, { ventaId: id, tipoDte: factura.tipoDte, total: factura.total });
  }
}

/** Lo común a una línea de pedido y a una de guía (unida a la de su pedido). */
const aLinea = (l: Record<string, any>) => ({
  producto_id: l.producto_id as string, descripcion: l.descripcion as string, precio_unitario: Number(l.precio_unitario), descuento_porcentaje: Number(l.descuento_porcentaje),
  exento: l.exento as boolean, precio_base: l.precio_base === null ? null : Number(l.precio_base), lista_precio_id: l.lista_precio_id as string | null,
  contrato_linea_id: (l.contrato_linea_id ?? null) as string | null, promocion_id: l.promocion_id as string | null, promocion_nombre: l.promocion_nombre as string | null, pedido_id: l.pedido_id as string,
});
