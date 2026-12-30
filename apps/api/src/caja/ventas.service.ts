import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { seriesPorLinea } from '@erpia/dominio';
import { z } from 'zod';
import { exigirPermiso } from '../autorizaciones/exigir';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { exposicionCliente, problemaDeCredito } from '../cobranza/credito';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { bloquearCuenta, cerrarCobro, compararConPedido } from '../mesas/comun';
import { crearComandas } from '../restaurante/comandas';
import { contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import { tipoDte } from '../facturacion/mapeo';
import { anotarEvento } from '../integracion/anotar';
import { descontarVenta } from '../produccion/consumo-venta';
import { productosConSeries, seriesDeVenta, venderSeries } from '../stock/series';
import { bloquearCotizacion, preciosCotizados } from './cotizaciones.service';
import { cobrarGarantias, garantiasDeVenta, separarGarantias, totalGarantias } from './envases';
import { guardarLineas, guardarPagos } from './guardar-venta';
import { LineaSchema, prepararLineas, siguiente, totalesDe, validarCliente } from './lineas';
import { PagoSchema, redondeoAlContado, revisarPagos } from './pagos';
import { consumirVenta } from '../contratos/consumo';
import { contratosDeLineas } from '../contratos/vigentes';
import { tasaIva } from '../impuestos/parametros';
import { pesos } from '../comun/pesos';

export const VentaSchema = z.object({
  /** UUID generado por el POS: si la venta se reenvía, no se duplica. */
  id: z.string().uuid(),
  cajaId: z.string().uuid(),
  tipoDocumento: z.enum(['boleta', 'factura']).default('boleta'),
  /** Obligatorio en factura; opcional en boleta. */
  clienteId: z.string().uuid().optional(),
  /** Venta de una cotización vigente: se respetan sus precios y descuentos. */
  cotizacionId: z.string().uuid().optional(),
  /** Cuenta de una mesa y los pedidos que la caja tiene a la vista: se cobran juntos. */
  mesa: z.object({ cuentaId: z.string().uuid(), pedidoIds: z.array(z.string().uuid()).min(1).max(300) }).optional(),
  /** Propina (restaurante): se cobra junto con la venta, pero no va en la boleta. */
  propina: z.number().int().min(0).max(10_000_000).default(0),
  lineas: z.array(LineaSchema).min(1).max(300),
  pagos: z.array(PagoSchema).max(6),
  /** A crédito: solo factura con cliente; los pagos son el abono inicial (pueden faltar). */
  condicion: z.enum(['contado', 'credito']).default('contado'),
  /** Con el permiso credito.autorizar: vender a crédito sobre el límite o a un cliente bloqueado. */
  autorizarSobreLimite: z.boolean().default(false),
  /**
   * Total que vio quien vende, con las garantías de envases y sin propina. Si al registrar da otro (cambió un precio o empezó o terminó una promoción),
   * la venta se rechaza con 409 y `codigo: 'total_cambio'` para que el POS muestre el nuevo antes de cobrar.
   */
  totalMostrado: z.number().int().min(0).optional(),
});

@Injectable()
export class VentasService {
  constructor(
    private readonly db: DbService,
    private readonly facturacion: FacturacionService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Registra una venta pagada: recalcula precios y totales desde la base (nunca confía en los del POS), valida los
   * pagos con el redondeo del efectivo, descuenta el stock en el kardex y la deja en el turno abierto de la caja.
   * En una caja de restaurante le da número de pedido y genera las comandas de cada estación.
   * Si la empresa tiene facturación electrónica, deja la boleta o factura por emitir en la misma transacción y,
   * ya confirmada la venta, intenta emitirla de inmediato para imprimirla con su folio.
   */
  async registrar(s: Sesion, d: z.infer<typeof VentaSchema>) {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [repetida] = await q(`SELECT 1 FROM ventas WHERE id = $1`, [d.id]);
      if (repetida) return null;

      // FOR SHARE: si el turno se está cerrando (FOR UPDATE en turnos.service), la venta espera el cierre y después no
      // lo encuentra abierto; y mientras la venta no termine, el cierre espera, así no queda fuera del cuadre.
      const [turno] = await q<{ id: string; sucursal_id: string; modo_pos: string }>(
        `SELECT t.id, c.sucursal_id, c.modo_pos FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.caja_id = $1 AND t.estado = 'abierto' FOR SHARE OF t`,
        [d.cajaId],
      );
      if (!turno) throw new ConflictException('La caja no tiene un turno abierto');

      const mesa = d.mesa ? await bloquearCuenta(q, { ...d.mesa, sucursalId: turno.sucursal_id }) : null;
      if (d.cotizacionId) await bloquearCotizacion(q, d.cotizacionId);
      const cotizados = d.cotizacionId ? await preciosCotizados(q, d.cotizacionId) : undefined;
      const { productos, garantias } = await separarGarantias(q, s.tenantId, d.lineas);
      if (!productos.length) throw new BadRequestException('Agrega también lo que se vende: la garantía de un envase se cobra con su producto');
      if (garantias.length && d.condicion === 'credito') throw new BadRequestException('La garantía de los envases no se vende a crédito: cóbrala en una venta al contado');
      const garantia = totalGarantias(garantias);
      const lineas = await prepararLineas(q, s, productos, { sucursalId: turno.sucursal_id, clienteId: d.clienteId, cotizados, referencia: d.id });
      await validarCliente(q, d.tipoDocumento, d.clienteId);
      const totales = totalesDe(lineas, d.tipoDocumento, await tasaIva(q));
      if (d.totalMostrado !== undefined && d.totalMostrado !== totales.total + garantia) {
        throw new ConflictException({
          message: `Los precios cambiaron mientras armabas la venta: ahora el total es ${pesos(totales.total + garantia)} (antes ${pesos(d.totalMostrado)})`,
          codigo: 'total_cambio', total: totales.total + garantia,
        });
      }
      if (d.propina > totales.total) throw new BadRequestException('La propina no puede superar el total de la venta');

      // Los pagos cubren el total más la propina y las garantías de envases; el redondeo del efectivo se aplica sobre esa suma.
      const aCobrar = totales.total + d.propina + garantia;
      revisarPagos(d.pagos);
      let redondeo = 0;
      let credito: { saldo: number; vencimiento: string; estadoCobro: 'pendiente' | 'pagada' } | null = null;
      if (d.condicion === 'credito') {
        // A crédito los pagos son un abono: pueden faltar o cubrir solo una parte, pero nunca más que el total.
        const pagado = d.pagos.reduce((t, p) => t + p.monto, 0);
        if (pagado > aCobrar) throw new BadRequestException(`Los pagos superan el total de ${pesos(aCobrar)}`);
        if (d.pagos.some((p) => (p.recibido ?? p.monto) < p.monto)) throw new BadRequestException('El efectivo recibido no alcanza');
        credito = await this.validarCredito(q, s, d, aCobrar - pagado);
      } else {
        redondeo = redondeoAlContado(d.pagos, aCobrar);
      }

      const numero = await siguiente(q, s.tenantId, 'venta');
      // De una mesa solo falta mandar a la cocina lo que no se mandó al aprobarlo, y lo que se agregó en la caja.
      const comparada = mesa && compararConPedido(lineas, mesa);
      const aCocina = comparada ? comparada.porEnviar : lineas;
      const pedido = (mesa ? aCocina.some((l) => l.producto.estacion) : turno.modo_pos === 'restaurante') ? await siguiente(q, s.tenantId, `pedido:${turno.sucursal_id}:${hoyEnChile()}`) : null;
      await q(
        `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, caja_id, turno_id, vendedor_id, tipo_documento, descuento, neto, exento, iva, total, redondeo,
                             cliente_id, propina, pedido, cotizacion_id, condicion, vencimiento, saldo, estado_cobro,
                             impuesto_adicional, detalle_adicional, garantias, mozo_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
        [
          d.id, s.tenantId, numero, turno.sucursal_id, d.cajaId, turno.id, s.usuarioId, d.tipoDocumento, totales.descuento, totales.neto, totales.exento,
          totales.iva, totales.total, redondeo, d.clienteId ?? null, d.propina, pedido, d.cotizacionId ?? null, d.condicion, credito?.vencimiento ?? null,
          credito?.saldo ?? 0, credito?.estadoCobro ?? null, totales.impuestoAdicional, JSON.stringify(totales.adicionales), garantia, mesa?.mozoId ?? null,
        ],
      );
      await guardarLineas(
        q, s.tenantId, d.id,
        lineas.map((l, i) => ({
          productoId: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio, descuentoPorcentaje: l.descuentoPorcentaje,
          descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.producto.exento, modificadores: l.opciones, nota: l.nota ?? null,
          precioBase: l.precioBase, listaId: l.listaId, promocion: l.promocion, descuentoPromocion: l.descuentoPromocion, series: l.series ?? [],
          impuesto: d.tipoDocumento === 'factura' && !l.producto.exento ? l.impuesto : null,
          contratoLineaId: l.contratoLineaId,
        })),
      );
      await guardarPagos(q, s.tenantId, d.id, d.pagos);
      await venderSeries(
        q, { tenantId: s.tenantId, sucursalId: turno.sucursal_id, ventaId: d.id, usuarioId: s.usuarioId, fecha: hoyEnChile(), estricto: true },
        lineas.map((l, i) => ({ linea: i + 1, productoId: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, series: l.series ?? [] })),
      );
      // Hito C8.2: un plato con receta de venta descuenta sus insumos; lo demás, su propio stock como siempre.
      await descontarVenta(
        q,
        { tenantId: s.tenantId, sucursalId: turno.sucursal_id, origen: { tipo: 'venta', id: d.id }, motivo: `Venta ${numero}`, usuarioId: s.usuarioId },
        lineas.map((l, i) => ({ linea: i + 1, productoId: l.productoId, tipo: l.producto.tipo, cantidad: l.cantidad, modificadores: l.opciones.map((o) => o.id) })),
      );
      // Después del stock, como en las compras: el mismo orden de bloqueos en todos los caminos.
      await consumirVenta(q, s.tenantId, d.id);
      await cobrarGarantias(q, { tenantId: s.tenantId, sucursalId: turno.sucursal_id, ventaId: d.id, turnoId: turno.id, usuarioId: s.usuarioId, numero }, garantias);
      if (pedido !== null) {
        await crearComandas(
          q, { tenantId: s.tenantId, ventaId: d.id, sucursalId: turno.sucursal_id, pedido, mesa: mesa?.mesa },
          aCocina.map((l) => ({ estacion: l.producto.estacion, descripcion: l.producto.nombre, cantidad: l.cantidad, modificadores: l.opciones.map((o) => o.nombre), nota: l.nota ?? null })),
        );
      }
      if (mesa && comparada) {
        await cerrarCobro(q, { cuentaId: d.mesa!.cuentaId, ventaId: d.id, cobro: mesa });
        // Quitar de la cuenta algo que se pidió queda a la vista.
        if (comparada.quitadas.length) {
          await this.auditoria.registrar(q, {
            tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'mesa', entidadId: d.mesa!.cuentaId, accion: 'cobrar_mesa_sin', cambios: { mesa: mesa.mesa, venta: numero, quitadas: comparada.quitadas }, ip: s.ip,
          });
        }
      }
      if (d.cotizacionId) await q(`UPDATE cotizaciones SET estado = 'vendida', venta_id = $2 WHERE id = $1`, [d.cotizacionId, d.id]);
      anotarEvento(q, 'venta.registrada', d.id);
      // La factura tiene su propio asiento; las boletas se contabilizan resumidas al cerrar el turno.
      if (d.tipoDocumento === 'factura') await contabilizar(q, s.tenantId, { tipo: 'venta', id: d.id }, s.usuarioId);

      if (!(await this.facturacion.activa(q, s.tenantId))) return null;
      return this.facturacion.prepararDocumento(q, s.tenantId, {
        ventaId: d.id,
        tipoDte: tipoDte(d.tipoDocumento, lineas.map((l) => ({ exento: l.producto.exento }))),
        total: totales.total,
      });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, d.id);
  }

  /**
   * Venta a crédito: solo factura con cliente. Si el cliente está bloqueado o lo que debe (con lo ya entregado con guía
   * por facturar) más este saldo supera su límite, se rechaza con 409; quien tiene credito.autorizar puede pasar con
   * autorizarSobreLimite, y queda auditado.
   */
  private async validarCredito(q: Q, s: Sesion, d: z.infer<typeof VentaSchema>, saldo: number) {
    if (d.tipoDocumento !== 'factura' || !d.clienteId) throw new BadRequestException('Solo se vende a crédito con factura y cliente');
    const [c] = await q<{ razon_social: string; limite_credito: string; dias_credito: number; bloqueado: boolean; motivo_bloqueo: string | null; activo: boolean }>(
      `SELECT razon_social, limite_credito, dias_credito, bloqueado, motivo_bloqueo, activo FROM clientes WHERE id = $1 FOR UPDATE`,
      [d.clienteId],
    );
    if (!c.activo) throw new BadRequestException(`El cliente ${c.razon_social} está inactivo`);
    const vencimiento = sumarDias(hoyEnChile(), Number(c.dias_credito));
    if (saldo <= 0) return { saldo: 0, vencimiento, estadoCobro: 'pagada' as const };
    const { deuda, guiasPorFacturar, saldoAFavor } = await exposicionCliente(q, d.clienteId);
    const problema = problemaDeCredito(c, { deuda, guiasPorFacturar, pedidosPorEntregar: 0, saldoAFavor }, saldo, 'venta');
    if (problema) {
      if (!d.autorizarSobreLimite) throw new ConflictException(problema);
      const autorizadoPor = await exigirPermiso(q, s, 'credito.autorizar', { valor: saldo, referencia: d.id, mensaje: problema, estado: 409 });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: d.id, accion: 'autorizar_credito',
        cambios: { clienteId: d.clienteId, deuda, guiasPorFacturar, saldoAFavor, limite: Number(c.limite_credito), saldo, bloqueado: c.bloqueado, motivo: problema, ...(autorizadoPor ? { autorizadoPor } : {}) }, ip: s.ip,
      });
    }
    return { saldo, vencimiento, estadoCobro: 'pendiente' as const };
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  private async obtenerEn(q: Q, id: string) {
    const [v] = await q<Record<string, any>>(
      `SELECT v.*, u.nombre AS vendedor, c.nombre AS caja, su.nombre AS sucursal
         FROM ventas v JOIN usuarios u ON u.id = v.vendedor_id LEFT JOIN cajas c ON c.id = v.caja_id JOIN sucursales su ON su.id = v.sucursal_id
        WHERE v.id = $1`,
      [id],
    );
    if (!v) throw new NotFoundException('La venta no existe');
    const lineas = await q<Record<string, any>>(`SELECT * FROM venta_lineas WHERE venta_id = $1 ORDER BY linea`, [id]);
    const pagos = await q<Record<string, any>>(`SELECT * FROM pagos WHERE venta_id = $1 ORDER BY id`, [id]);
    const [documento] = await q<Record<string, any>>(`SELECT id, tipo_dte, folio, estado, ultimo_error FROM documentos WHERE venta_id = $1`, [id]);
    const devueltas = await q<{ linea: number; cantidad: string }>(
      `SELECT dl.linea, sum(dl.cantidad) AS cantidad FROM devolucion_lineas dl JOIN devoluciones d ON d.id = dl.devolucion_id
        WHERE d.venta_id = $1 GROUP BY dl.linea`,
      [id],
    );
    const comandas = await q<{ estacion: string; lineas: unknown }>(`SELECT estacion, lineas FROM comandas WHERE venta_id = $1 ORDER BY estacion`, [id]);
    const conSeries = await productosConSeries(q, lineas.map((l) => l.producto_id));
    const vendidas = conSeries.size ? await seriesDeVenta(q, id) : new Map<number, { numero: string }[]>();
    const contratos = await contratosDeLineas(q, lineas.map((l) => l.contrato_linea_id));
    const devueltaDe = (linea: unknown) => Number(devueltas.find((x) => Number(x.linea) === Number(linea))?.cantidad ?? 0);
    const [cliente] = v.cliente_id ? await q<Record<string, any>>(`SELECT id, rut, dv, razon_social FROM clientes WHERE id = $1`, [v.cliente_id]) : [];
    return {
      id: v.id,
      numero: Number(v.numero),
      /** 'empresa': factura de un pedido o de sus guías, sin caja (hito M3). */
      canal: v.canal as 'pos' | 'empresa',
      tipoDocumento: v.tipo_documento,
      estado: v.estado,
      creadaEn: v.creada_en,
      caja: v.caja,
      sucursal: v.sucursal,
      vendedor: v.vendedor,
      turnoId: v.turno_id,
      cliente: cliente ? { id: cliente.id, rut: cliente.rut === null ? null : `${cliente.rut}-${cliente.dv}`, razonSocial: cliente.razon_social } : null,
      documento: documento
        ? { id: documento.id, tipoDte: Number(documento.tipo_dte), folio: documento.folio === null ? null : Number(documento.folio), estado: documento.estado, error: documento.ultimo_error }
        : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea),
        devuelta: devueltaDe(l.linea),
        productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento,
        precioBase: l.precio_base === null ? null : Number(l.precio_base),
        promocion: l.promocion_id ? { id: l.promocion_id as string, nombre: (l.promocion_nombre ?? '') as string } : null,
        descuentoPromocion: Number(l.descuento_promocion),
        contrato: contratos.get(l.contrato_linea_id) ?? null,
        modificadores: l.modificadores, nota: l.nota,
        /** Números de serie entregados, los que siguen en manos del cliente y cuántos faltan por anotar. */
        series: l.series as string[],
        seriesVendidas: (vendidas.get(Number(l.linea)) ?? []).map((x) => x.numero),
        seriesPorAnotar: conSeries.has(l.producto_id)
          ? Math.max(0, seriesPorLinea(Number(l.cantidad) - devueltaDe(l.linea), conSeries.get(l.producto_id)!.packCantidad) - (vendidas.get(Number(l.linea))?.length ?? 0))
          : 0,
      })),
      totales: { descuento: Number(v.descuento), neto: Number(v.neto), exento: Number(v.exento), iva: Number(v.iva), impuestoAdicional: Number(v.impuesto_adicional), total: Number(v.total) },
      redondeo: Number(v.redondeo),
      propina: Number(v.propina),
      /** Garantías de envases: cobradas con la venta, fuera de su documento. */
      garantias: Number(v.garantias) ? await garantiasDeVenta(q, id) : [],
      pedido: v.pedido === null ? null : Number(v.pedido),
      /** La letra de la caja, si el pedido se tomó sin conexión: va delante del número. */
      pedidoSerie: v.pedido_serie as string | null,
      cotizacionId: v.cotizacion_id,
      comandas: comandas.map((c) => ({ estacion: c.estacion, lineas: c.lineas })),
      totalCobrado: Number(v.total) + Number(v.propina) + Number(v.garantias) + Number(v.redondeo),
      condicion: v.condicion as 'contado' | 'credito',
      vencimiento: fechaIso(v.vencimiento),
      saldo: Number(v.saldo),
      estadoCobro: (v.estado_cobro ?? null) as string | null,
      pagos: pagos.map((p) => ({
        medio: p.medio, monto: Number(p.monto), recibido: p.recibido === null ? null : Number(p.recibido), vuelto: p.vuelto === null ? null : Number(p.vuelto), referencia: p.referencia,
      })),
    };
  }
}
