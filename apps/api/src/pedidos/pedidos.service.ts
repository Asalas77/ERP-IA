import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularTotales, ImpuestoLinea, parsearRut, TotalesVenta } from '@erpia/dominio';
import { z } from 'zod';
import { exigirPermiso } from '../autorizaciones/exigir';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { bloquearCotizacion, preciosCotizados } from '../caja/cotizaciones.service';
import { LineaSchema, prepararLineas, siguiente, totalesDe, validarCliente } from '../caja/lineas';
import { veCostos } from '../catalogo/productos.service';
import { pesos } from '../comun/pesos';
import { rutCliente } from '../clientes/clientes';
import { cobrosConAnticipo } from '../cobranza/anticipos';
import { exposicionCliente, problemaDeCredito, saldoAFavorCliente } from '../cobranza/credito';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { exigirVersion, resumenDe } from '../comun/version';
import { FacturacionService } from '../facturacion/facturacion.service';
import { anotarEvento } from '../integracion/anotar';
import { tienePermiso } from '../permisos/catalogo';
import { costosDeHoy } from '../precios/comun';
import { redondear3 } from '../stock/movimientos';
import { comprometidoDe } from './comprometido';
import { aDocumentoBreve, Cantidad, Fecha, Motivo, numeroONulo, textoOpcional } from './comun';
import { impuestosDeVenta } from '../impuestos/adicionales-venta';
import { ajustarPedido } from '../contratos/consumo';
import { ajustarPreparaciones } from './preparacion-ajuste';
import { contratosDeLineas } from '../contratos/vigentes';
import { tasaIva } from '../impuestos/parametros';
import { aprobacionDe, cancelarDe, conControl, enCursoDe, exigirSinAprobacionEnCurso, type Solicitud } from '../aprobaciones/control';

const DatosPedido = z.object({
  /** Sucursal de donde sale la mercadería. */
  sucursalId: z.string().uuid(),
  clienteId: z.string().uuid(),
  condicion: z.enum(['contado', 'credito']).default('credito'),
  /** Fecha de entrega acordada con el cliente. */
  fechaEntrega: Fecha.nullish(),
  /** N° de la orden de compra del cliente: va como referencia en la guía y en la factura. */
  ordenCliente: textoOpcional(18),
  /** Dónde se entrega, si no es en la dirección del cliente. */
  entrega: z.object({ direccion: textoOpcional(70), comuna: textoOpcional(20), ciudad: textoOpcional(20) }).prefault({}),
  nota: textoOpcional(500),
  lineas: z.array(LineaSchema.omit({ modificadores: true, nota: true, series: true }).extend({ cantidad: Cantidad })).min(1, 'Agrega al menos un producto').max(300),
});
export const ActualizarPedidoSchema = DatosPedido;
/** `id` es un UUID generado por la pantalla: si el pedido se reenvía, no se duplica. */
export const PedidoSchema = DatosPedido.extend({ id: z.string().uuid() });
export const CalcularPedidoSchema = DatosPedido.pick({ sucursalId: true, clienteId: true, lineas: true }).extend({
  /** El borrador que se está editando: si viene de una cotización, conserva los precios ofrecidos. */
  pedidoId: z.string().uuid().optional(),
});
export const DesdeCotizacionSchema = z.object({
  cotizacionId: z.string().uuid(),
  /** Obligatorio si la cotización no tiene cliente. */
  clienteId: z.string().uuid().optional(),
  /** Por defecto, la sucursal de la cotización. */
  sucursalId: z.string().uuid().optional(),
});
export const ConfirmarPedidoSchema = z.object({
  /** Con el permiso credito.autorizar: confirmar sobre el límite de crédito o a un cliente bloqueado. */
  autorizarSobreLimite: z.boolean().default(false),
});
export const CerrarPedidoSchema = z.object({ motivo: Motivo });
/** El motivo solo es obligatorio si el pedido ya estaba confirmado. */
export const AnularPedidoSchema = z.object({ motivo: Motivo.optional() });
export const ListarPedidosSchema = z.object({
  estado: z.enum(['borrador', 'confirmado', 'cerrado', 'anulado']).optional(),
  entrega: z.enum(['pendiente', 'parcial', 'entregado']).optional(),
  /** Confirmados que ya debieron entregarse. */
  atrasados: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  clienteId: z.string().uuid().optional(),
  /** Número, cliente (nombre o RUT) u orden de compra. */
  buscar: z.string().trim().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

/** Las líneas pueden traer el precio ya acordado: no llega desde la app, solo desde la API de integración. */
type Datos = Omit<z.infer<typeof DatosPedido>, 'lineas'> & { lineas: (z.infer<typeof DatosPedido>['lineas'][number] & { precioAcordado?: number })[] };
export type NuevoPedido = Datos & { id: string };

/** Una línea lista para guardar en `pedido_lineas`, con los nombres de sus columnas. */
interface LineaNueva {
  producto_id: string;
  descripcion: string;
  cantidad: number;
  precio_base: number | null;
  precio_unitario: number;
  descuento_porcentaje: number;
  exento: boolean;
  lista_precio_id: string | null;
  promocion_id: string | null;
  promocion_nombre: string | null;
  contrato_linea_id: string | null;
}

const ESTADO_TEXTO: Record<string, string> = { borrador: 'en borrador', confirmado: 'confirmado', cerrado: 'cerrado', anulado: 'anulado' };
/** Cuánto se ha avanzado en un pedido: lo entregado (`despachada`) o lo facturado (`facturada`). */
const AVANCE = (columna: 'despachada' | 'facturada', completo: string) =>
  `CASE WHEN bool_and(l.${columna} >= l.cantidad) THEN '${completo}' WHEN bool_or(l.${columna} > 0) THEN 'parcial' ELSE 'pendiente' END`;
const AVANCES = `SELECT ${AVANCE('despachada', 'entregado')} AS entrega, ${AVANCE('facturada', 'facturado')} AS facturacion FROM pedido_lineas l`;
const ATRASADO = `(p.estado = 'confirmado' AND av.entrega <> 'entregado' AND p.fecha_entrega < $HOY::date)`;

/** Pedidos de venta a empresas (hito M3): borrador, confirmado (compromete el stock), cerrado o anulado. */
@Injectable()
export class PedidosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
  ) {}

  /** Precios, totales y existencias de un pedido mientras se escribe, sin guardar nada. */
  calcular(s: Sesion, d: z.infer<typeof CalcularPedidoSchema>) {
    return this.db.tx(s.tenantId, (q) => this.calcularEn(q, s, d));
  }

  /** Lo mismo, y además qué impediría confirmarlo: datos del cliente que faltan y su crédito. No guarda nada. */
  simular(s: Sesion, d: Pick<Datos, 'sucursalId' | 'clienteId' | 'lineas' | 'condicion'>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.validarOrigen(q, d);
      const calculo = await this.calcularEn(q, s, d);
      const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1`, [d.clienteId]);
      const problemas: { codigo: 'cliente_inactivo' | 'faltan_datos' | 'credito'; mensaje: string }[] = [];
      if (!c.activo) problemas.push({ codigo: 'cliente_inactivo', mensaje: `El cliente ${c.razon_social} está inactivo` });
      if (!(c.giro && c.direccion && c.comuna)) problemas.push({ codigo: 'faltan_datos', mensaje: 'Para facturarle, el cliente necesita giro, dirección y comuna' });
      const { problema } = await this.revisarCredito(q, c, d.condicion, calculo.totales.total);
      if (problema) problemas.push({ codigo: 'credito', mensaje: problema });
      return { ...calculo, problemas };
    });
  }

  /** Lo que el cliente ya debe y por qué no alcanza para un pedido más; sin problema si es al contado y no está bloqueado. */
  private async revisarCredito(q: Q, c: Record<string, any>, condicion: string, total: number) {
    if (condicion !== 'credito' && !c.bloqueado) return { problema: null, exposicion: null };
    const exposicion = await exposicionCliente(q, c.id);
    return { problema: problemaDeCredito(c as never, exposicion, total, 'pedido'), exposicion };
  }

  private async calcularEn(q: Q, s: Sesion, d: Pick<Datos, 'sucursalId' | 'clienteId' | 'lineas'> & { pedidoId?: string }) {
    const [p] = d.pedidoId ? await q<{ cotizacion_id: string | null }>(`SELECT cotizacion_id FROM pedidos WHERE id = $1`, [d.pedidoId]) : [];
    const { lineas, totales } = await this.preciar(q, s, d, p?.cotizacion_id ?? null);
    const stock = await disponibilidad(q, d.sucursalId, lineas.map((l) => ({ productoId: l.productoId, pendiente: l.cantidad })), false);
    const listas = new Map(
      (await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM listas_precios WHERE id = ANY($1::uuid[])`, [lineas.flatMap((l) => l.listaId ?? [])])).map((l) => [l.id, l.nombre]),
    );
    const costos = veCostos(s) ? await costosDeHoy(q, [...new Set(d.lineas.map((l) => l.productoId))]) : null;
    return {
      lineas: lineas.map((l, i) => ({
        productoId: l.productoId, descripcion: l.descripcion, unidad: l.producto.unidad, cantidad: l.cantidad,
        precioBase: l.precioBase, precioUnitario: l.precio, lista: l.listaId ? { id: l.listaId, nombre: listas.get(l.listaId) ?? '' } : null, promocion: l.promocion,
        descuentoPorcentaje: l.descuentoPorcentaje, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.producto.exento, contrato: l.contrato,
        ...stock[i],
        /** Se vende a menos de lo que cuesta. Solo se informa a quien ve costos. */
        ...(costos ? { bajoCosto: totales.lineas[i].neto < Math.round(costos.get(l.productoId)! * l.cantidad) } : {}),
      })),
      totales: soloTotales(totales),
    };
  }

  crear(s: Sesion, d: NuevoPedido) {
    return this.db.tx(s.tenantId, async (q) => {
      const [repetido] = await q(`SELECT 1 FROM pedidos WHERE id = $1`, [d.id]);
      if (!repetido) {
        const { lineas, totales } = await this.preciar(q, s, d, null);
        await this.insertar(q, s, { ...d, cotizacionId: null }, lineas.map(aLineaNueva), totales);
      }
      return this.obtenerEn(q, s, d.id);
    });
  }

  /** Un pedido con lo mismo que se cotizó, a los mismos precios. La cotización queda tomada: no se puede volver a vender. */
  desdeCotizacion(s: Sesion, d: z.infer<typeof DesdeCotizacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await bloquearCotizacion(q, d.cotizacionId);
      const clienteId = (d.clienteId ?? c.cliente_id) as string | null;
      if (!clienteId) throw new BadRequestException('La cotización no tiene cliente: elige a quién se le vende');
      const filas = await q<Record<string, any>>(`SELECT * FROM cotizacion_lineas WHERE cotizacion_id = $1 ORDER BY linea`, [c.id]);
      const lineas = filas.map((l): LineaNueva => ({
        producto_id: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precio_base: numeroONulo(l.precio_base),
        precio_unitario: Number(l.precio_unitario), descuento_porcentaje: Number(l.descuento_porcentaje), exento: l.exento,
        lista_precio_id: l.lista_precio_id, promocion_id: l.promocion_id, promocion_nombre: l.promocion_nombre, contrato_linea_id: l.contrato_linea_id,
      }));
      const id = await this.insertar(
        q, s,
        { clienteId, sucursalId: d.sucursalId ?? c.sucursal_id, condicion: 'credito', ordenCliente: null, entrega: { direccion: null, comuna: null, ciudad: null }, nota: c.nota, cotizacionId: c.id },
        lineas, totalesDeLineas(lineas, await tasaIva(q), await impuestosDeVenta(q, clienteId, hoyEnChile(), lineas.map((l) => l.producto_id))),
      );
      await q(`UPDATE cotizaciones SET estado = 'pedida' WHERE id = $1`, [c.id]);
      return this.obtenerEn(q, s, id);
    });
  }

  /** Reemplaza un borrador completo. Uno confirmado ya no se edita: se anula o se cierra. */
  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarPedidoSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id);
      // Antes que su estado: si otra persona lo confirmó, quien lo editaba ve quién fue y cómo quedó.
      await exigirVersion(q, { leida: version, entidad: 'pedido', id, actual: () => this.obtenerEn(q, s, id) });
      if (p.estado !== 'borrador') throw new ConflictException(`El pedido N° ${p.numero} ya está ${ESTADO_TEXTO[p.estado]}: solo se edita un borrador`);
      await exigirSinAprobacionEnCurso(q, 'pedido', id, 'El pedido no se puede cambiar');
      await this.validarOrigen(q, d);
      const { lineas, totales } = await this.preciar(q, s, d, p.cotizacion_id);
      await q(
        `UPDATE pedidos SET sucursal_id = $2, cliente_id = $3, condicion = $4, fecha_entrega = $5, orden_cliente = $6, entrega_direccion = $7, entrega_comuna = $8,
                entrega_ciudad = $9, nota = $10, descuento = $11, neto = $12, exento = $13, iva = $14, total = $15, impuesto_adicional = $16 WHERE id = $1`,
        [
          id, d.sucursalId, d.clienteId, d.condicion, d.fechaEntrega ?? null, d.ordenCliente, d.entrega.direccion, d.entrega.comuna, d.entrega.ciudad, d.nota,
          totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, totales.impuestoAdicional,
        ],
      );
      await q(`DELETE FROM pedido_lineas WHERE pedido_id = $1`, [id]);
      await this.insertarLineas(q, s.tenantId, id, lineas.map(aLineaNueva), totales);
      await this.auditar(q, s, id, 'editar', { clienteId: d.clienteId, total: totales.total });
      return this.obtenerEn(q, s, id);
    });
  }

  /**
   * Confirma un borrador: desde aquí su mercadería queda comprometida (las otras ventas la ven, pero no se bloquean) y se
   * puede despachar y facturar. A crédito, lo que el cliente debe, lo entregado sin facturar, lo que falta entregar de sus
   * otros pedidos y este no pueden pasar de su límite, salvo con credito.autorizar (queda auditado).
   */
  confirmar(s: Sesion, id: string, d: z.infer<typeof ConfirmarPedidoSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      // Ya esperando aprobación (un segundo clic): se muestra como está.
      if (await enCursoDe(q, 'pedido', id)) return this.obtenerEn(q, s, id);
      let autorizadoPor: string | null = null;
      let total = 0;
      let problema = '';
      const r = await conControl(q, s, 'pedido', async () => {
        ({ autorizadoPor, total, problema } = await this.confirmarEn(q, s, id, d, version));
      }, () => this.solicitud(q, id, d));
      // La autorización prestada vence en minutos: se gasta ahora y queda anotada en la solicitud.
      if (r.porAprobar && autorizadoPor) {
        const quien = await exigirPermiso(q, s, 'credito.autorizar', { valor: total, referencia: id, mensaje: problema, estado: 409 });
        await q(`UPDATE aprobaciones SET payload = payload || jsonb_build_object('autorizadoPor', $2::text) WHERE id = $1`, [r.porAprobar.id, quien]);
      }
      return this.obtenerEn(q, s, id);
    });
  }

  private async solicitud(q: Q, id: string, d: z.infer<typeof ConfirmarPedidoSchema>): Promise<Solicitud> {
    const [p] = await q<Record<string, any>>(
      `SELECT p.numero, p.neto, p.exento, p.total, p.condicion, p.sucursal_id, c.razon_social, su.nombre AS sucursal
         FROM pedidos p JOIN clientes c ON c.id = p.cliente_id JOIN sucursales su ON su.id = p.sucursal_id WHERE p.id = $1`,
      [id],
    );
    const lineas = await q<Record<string, any>>(`SELECT descripcion, cantidad, precio_unitario, descuento FROM pedido_lineas WHERE pedido_id = $1 ORDER BY linea`, [id]);
    const descuento = Math.max(0, ...lineas.map((l) => (100 * Number(l.descuento)) / Math.max(1, Number(l.cantidad) * Number(l.precio_unitario))));
    return {
      titulo: `Pedido N° ${p.numero} · ${p.razon_social}`, monto: Number(p.neto) + Number(p.exento), sucursalIds: [p.sucursal_id], descuento: Math.round(descuento * 100) / 100,
      documento: { tipo: 'pedido', id }, payload: { id, ...d },
      detalle: [
        { etiqueta: 'Cliente', valor: p.razon_social }, { etiqueta: 'Sucursal', valor: p.sucursal }, { etiqueta: 'Condición', valor: p.condicion === 'credito' ? 'Crédito' : 'Contado' },
        { etiqueta: 'Total con impuestos', valor: pesos(Number(p.total)) }, { etiqueta: 'Mayor descuento', valor: `${(Math.round(descuento * 10) / 10).toLocaleString('es-CL')} %` },
        ...lineas.slice(0, 20).map((l, i) => ({ etiqueta: `Línea ${i + 1}`, valor: `${Number(l.cantidad).toLocaleString('es-CL')} × ${l.descripcion}` })),
        ...(d.autorizarSobreLimite ? [{ etiqueta: 'Crédito', valor: 'Pide confirmar sobre el límite' }] : []),
      ],
    };
  }

  /** La confirmación misma. `autorizadoAntes`: quien prestó el permiso de crédito cuando se pidió la aprobación. */
  async confirmarEn(q: Q, s: Sesion, id: string, d: z.infer<typeof ConfirmarPedidoSchema>, version?: string, autorizadoAntes?: string) {
      // Primero el cliente y después el pedido: es el orden en que los bloquean también las ventas a crédito.
      const [previo] = await q<{ cliente_id: string }>(`SELECT cliente_id FROM pedidos WHERE id = $1`, [id]);
      const [c] = previo ? await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1 FOR UPDATE`, [previo.cliente_id]) : [];
      const p = await this.bloquear(q, id);
      // Se confirma lo que la persona tiene a la vista, no lo que otra le cambió entre medio.
      await exigirVersion(q, { leida: version, entidad: 'pedido', id, actual: () => this.obtenerEn(q, s, id) });
      if (p.estado !== 'borrador') throw new ConflictException(`El pedido N° ${p.numero} ya está ${ESTADO_TEXTO[p.estado]}`);
      if (p.cliente_id !== c.id) throw new ConflictException('El pedido cambió mientras lo confirmabas: ábrelo de nuevo');
      if (!c.activo) throw new BadRequestException(`El cliente ${c.razon_social} está inactivo`);
      await validarCliente(q, 'factura', c.id);
      const lineas = await q<{ nombre: string; activo: boolean; total: string }>(
        `SELECT pr.nombre, pr.activo, l.total FROM pedido_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.pedido_id = $1 ORDER BY l.linea`,
        [id],
      );
      const inactivo = lineas.find((l) => !l.activo);
      if (inactivo) throw new BadRequestException(`${inactivo.nombre} está inactivo: quítalo del pedido`);
      const total = Number(p.total);
      if (!(total > 0)) throw new BadRequestException('El pedido no tiene monto');
      const gratis = lineas.find((l) => !(Number(l.total) > 0));
      if (gratis && (await this.facturacion.activa(q, s.tenantId))) {
        throw new BadRequestException(`${gratis.nombre} queda en $0: el SII exige un precio mayor que cero para despachar con guía`);
      }

      let autorizacion: Record<string, unknown> = {};
      let autorizadoPor: string | null = null;
      const { problema, exposicion: e } = await this.revisarCredito(q, c, p.condicion, total);
      if (problema) {
        if (!d.autorizarSobreLimite) {
          throw new ConflictException({ message: problema, codigo: 'sobre_limite', limite: Number(c.limite_credito), ...e, pedido: total });
        }
        autorizadoPor = autorizadoAntes ?? await exigirPermiso(q, s, 'credito.autorizar', { valor: total, referencia: id, mensaje: problema, estado: 409 });
        autorizacion = { creditoAutorizado: { ...e, ...(autorizadoPor ? { autorizadoPor } : {}), limite: Number(c.limite_credito), bloqueado: c.bloqueado, motivo: problema } };
      }
      await q(`UPDATE pedidos SET estado = 'confirmado', confirmado_por = $2, confirmado_en = now() WHERE id = $1`, [id, s.usuarioId]);
      await ajustarPedido(q, s.tenantId, id, true);
      anotarEvento(q, 'pedido.confirmado', id);
      await this.auditar(q, s, id, 'confirmar', { total, ...autorizacion });
      return { autorizadoPor, total, problema: problema ?? '' };
  }

  /** Cierra a mano un pedido del que ya no se entregará el resto. Lo entregado con guía todavía se puede facturar. */
  cerrar(s: Sesion, id: string, d: z.infer<typeof CerrarPedidoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id);
      if (p.estado !== 'confirmado') throw new ConflictException(`El pedido N° ${p.numero} está ${ESTADO_TEXTO[p.estado]}: solo se cierra uno confirmado`);
      if (!(await this.conEntregas(q, id))) throw new ConflictException('Del pedido no se ha entregado nada: anúlalo en vez de cerrarlo');
      await q(`UPDATE pedidos SET estado = 'cerrado', cerrado_en = now(), cerrado_por = $2, motivo_cierre = $3 WHERE id = $1`, [id, s.usuarioId, d.motivo]);
      await ajustarPreparaciones(q, id);
      await ajustarPedido(q, s.tenantId, id);
      anotarEvento(q, 'pedido.cerrado', id);
      await this.auditar(q, s, id, 'cerrar', { motivo: d.motivo });
      return this.obtenerEn(q, s, id);
    });
  }

  /** Anula un pedido del que no se ha entregado ni facturado nada. Si venía de una cotización, vuelve a quedar vigente. */
  anular(s: Sesion, id: string, d: z.infer<typeof AnularPedidoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id);
      if (p.estado !== 'borrador' && p.estado !== 'confirmado') throw new ConflictException(`El pedido N° ${p.numero} ya está ${ESTADO_TEXTO[p.estado]}`);
      if (p.estado === 'confirmado' && !d.motivo) throw new BadRequestException('Indica por qué se anula el pedido');
      if (await this.conEntregas(q, id)) throw new ConflictException('Del pedido ya se entregó o facturó mercadería: anula las guías o ciérralo');
      await q(`UPDATE pedidos SET estado = 'anulado', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, d.motivo ?? null]);
      if (p.cotizacion_id) await q(`UPDATE cotizaciones SET estado = 'vigente' WHERE id = $1 AND estado = 'pedida'`, [p.cotizacion_id]);
      await ajustarPreparaciones(q, id);
      await ajustarPedido(q, s.tenantId, id);
      anotarEvento(q, 'pedido.anulado', id);
      await cancelarDe(q, s, 'pedido', id);
      await this.auditar(q, s, id, 'anular', { estadoAnterior: p.estado, motivo: d.motivo ?? null });
      return this.obtenerEn(q, s, id);
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarPedidosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const texto = f.buscar || null;
      const atrasado = ATRASADO.replace('$HOY', '$1');
      const desde = `
        FROM pedidos p JOIN clientes c ON c.id = p.cliente_id CROSS JOIN LATERAL (${AVANCES} WHERE l.pedido_id = p.id) av
       WHERE ($2::text IS NULL OR p.estado = $2)
         AND ($3::text IS NULL OR (av.entrega = $3 AND p.estado IN ('confirmado', 'cerrado')))
         AND (NOT $4::boolean OR ${atrasado})
         AND ($5::uuid IS NULL OR p.cliente_id = $5)
         AND ($6::text IS NULL OR p.numero::text = $6 OR c.razon_social ILIKE '%' || $6 || '%' OR p.orden_cliente ILIKE '%' || $6 || '%' OR c.rut = $7)`;
      const params = [hoyEnChile(), f.estado ?? null, f.entrega ?? null, f.atrasados ?? false, f.clienteId ?? null, texto, texto ? (parsearRut(texto)?.cuerpo ?? null) : null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${desde} AND $1::date IS NOT NULL`, params);
      const filas = await q<Record<string, any>>(
        `SELECT p.id, p.numero, p.estado, p.condicion, p.orden_cliente, p.total, p.creado_en, p.fecha_entrega::text AS fecha_entrega, ${atrasado} AS atrasado,
                p.cliente_id, c.razon_social, c.rut, c.dv, av.entrega, av.facturacion,
                (SELECT su.nombre FROM sucursales su WHERE su.id = p.sucursal_id) AS sucursal, (SELECT u.nombre FROM usuarios u WHERE u.id = p.vendedor_id) AS vendedor
           ${desde} ORDER BY p.creado_en DESC, p.numero DESC LIMIT $8 OFFSET $9`,
        [...params, f.limite, f.desde],
      );
      return { datos: filas.map(aResumen), total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, s, id));
  }

  /* ------------------------------------------------------------------------------------------------ interno */

  private async preciar(q: Q, s: Sesion, d: Pick<Datos, 'sucursalId' | 'clienteId' | 'lineas'>, cotizacionId: string | null) {
    const lineas = await prepararLineas(q, s, d.lineas.map((l) => ({ ...l, modificadores: [] })), {
      sucursalId: d.sucursalId, clienteId: d.clienteId, cotizados: cotizacionId ? await preciosCotizados(q, cotizacionId) : undefined, modo: 'unitario',
    });
    return { lineas, totales: totalesDe(lineas, 'factura', await tasaIva(q)) };
  }

  private async validarOrigen(q: Q, d: Pick<Datos, 'sucursalId' | 'clienteId'>) {
    const [su] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [d.sucursalId]);
    if (!su?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
    const [c] = await q<{ extranjero: boolean }>(`SELECT extranjero FROM clientes WHERE id = $1`, [d.clienteId]);
    if (!c) throw new BadRequestException('El cliente no existe');
    if (c.extranjero) throw new BadRequestException('Un cliente extranjero no recibe facturas chilenas: emite una factura de exportación');
  }

  private async insertar(
    q: Q, s: Sesion,
    d: Omit<Datos, 'lineas'> & { id?: string; cotizacionId: string | null },
    lineas: LineaNueva[], totales: TotalesVenta,
  ): Promise<string> {
    await this.validarOrigen(q, d);
    const numero = await siguiente(q, s.tenantId, 'pedido');
    const [p] = await q<{ id: string }>(
      `INSERT INTO pedidos (id, tenant_id, numero, sucursal_id, cliente_id, vendedor_id, cotizacion_id, condicion, fecha_entrega, orden_cliente, entrega_direccion,
                            entrega_comuna, entrega_ciudad, nota, descuento, neto, exento, iva, total, impuesto_adicional)
       VALUES (COALESCE($1::uuid, gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
      [
        d.id ?? null, s.tenantId, numero, d.sucursalId, d.clienteId, s.usuarioId, d.cotizacionId, d.condicion, d.fechaEntrega ?? null, d.ordenCliente,
        d.entrega.direccion, d.entrega.comuna, d.entrega.ciudad, d.nota, totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, totales.impuestoAdicional,
      ],
    );
    await this.insertarLineas(q, s.tenantId, p.id, lineas, totales);
    anotarEvento(q, 'pedido.creado', p.id);
    await this.auditar(q, s, p.id, 'crear', { numero, total: totales.total, ...(d.cotizacionId ? { cotizacionId: d.cotizacionId } : {}) });
    return p.id;
  }

  private async insertarLineas(q: Q, tenantId: string, pedidoId: string, lineas: LineaNueva[], totales: TotalesVenta) {
    await q(
      `INSERT INTO pedido_lineas (tenant_id, pedido_id, linea, producto_id, descripcion, cantidad, precio_base, precio_unitario, descuento_porcentaje, descuento, total,
                                  exento, lista_precio_id, promocion_id, promocion_nombre, contrato_linea_id)
       SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio_base, x.precio_unitario, x.descuento_porcentaje, x.descuento, x.total,
              x.exento, x.lista_precio_id, x.promocion_id, x.promocion_nombre, x.contrato_linea_id
         FROM jsonb_to_recordset($3::jsonb)
           AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio_base bigint, precio_unitario bigint, descuento_porcentaje numeric, descuento bigint,
                total bigint, exento boolean, lista_precio_id uuid, promocion_id uuid, promocion_nombre text, contrato_linea_id uuid)`,
      [tenantId, pedidoId, JSON.stringify(lineas.map((l, i) => ({ ...l, linea: i + 1, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total })))],
    );
  }

  private async bloquear(q: Q, id: string): Promise<Record<string, any>> {
    const [p] = await q<Record<string, any>>(`SELECT * FROM pedidos WHERE id = $1 FOR UPDATE`, [id]);
    if (!p) throw new NotFoundException('El pedido no existe');
    return p;
  }

  private async conEntregas(q: Q, id: string): Promise<boolean> {
    const [l] = await q(`SELECT 1 FROM pedido_lineas WHERE pedido_id = $1 AND (despachada > 0 OR facturada > 0) LIMIT 1`, [id]);
    return Boolean(l);
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pedido', entidadId: id, accion, cambios, ip: s.ip });
  }

  /** El pedido con todo lo que le ha pasado: lo entregado y facturado de cada línea, sus guías y sus facturas. */
  async obtenerEn(q: Q, s: Sesion, id: string) {
    const [p] = await q<Record<string, any>>(
      `SELECT p.*, p.fecha_entrega::text AS fecha_entrega, ${ATRASADO.replace('$HOY', '$2')} AS atrasado, av.entrega, av.facturacion,
              c.rut, c.dv, c.razon_social, c.giro, c.direccion, c.comuna, c.ciudad, su.nombre AS sucursal, u.nombre AS vendedor, co.numero AS cotizacion_numero,
              (SELECT nombre FROM usuarios WHERE id = p.confirmado_por) AS confirmado_por_nombre, (SELECT nombre FROM usuarios WHERE id = p.cerrado_por) AS cerrado_por_nombre,
              (SELECT nombre FROM usuarios WHERE id = p.anulado_por) AS anulado_por_nombre
         FROM pedidos p JOIN clientes c ON c.id = p.cliente_id JOIN sucursales su ON su.id = p.sucursal_id JOIN usuarios u ON u.id = p.vendedor_id
         LEFT JOIN cotizaciones co ON co.id = p.cotizacion_id CROSS JOIN LATERAL (${AVANCES} WHERE l.pedido_id = p.id) av
        WHERE p.id = $1`,
      [id, hoyEnChile()],
    );
    if (!p) throw new NotFoundException('El pedido no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, pr.sku, pr.unidad, lp.nombre AS lista,
              (SELECT COALESCE(pr.pack_cantidad, 1) FROM productos b WHERE b.id = COALESCE(pr.pack_de, pr.id) AND b.control_series) AS series_por_unidad
         FROM pedido_lineas l JOIN productos pr ON pr.id = l.producto_id LEFT JOIN listas_precios lp ON lp.id = l.lista_precio_id
        WHERE l.pedido_id = $1 ORDER BY l.linea`,
      [id],
    );
    const contratos = await contratosDeLineas(q, lineas.map((l) => l.contrato_linea_id));
    const pendientes = lineas.map((l) => ({ productoId: l.producto_id as string, pendiente: redondear3(Number(l.cantidad) - Number(l.despachada)) }));
    const abierto = p.estado === 'borrador' || p.estado === 'confirmado';
    const stock = abierto ? await disponibilidad(q, p.sucursal_id, pendientes, p.estado === 'confirmado') : null;
    const guias = await q<Record<string, any>>(
      `SELECT d.id, d.numero, d.fecha::text AS fecha, d.estado, d.total, d.venta_id, doc.id AS documento_id, doc.tipo_dte, doc.folio, doc.estado AS documento_estado, doc.ultimo_error
         FROM despachos d LEFT JOIN documentos doc ON doc.despacho_id = d.id WHERE d.pedido_id = $1 ORDER BY d.numero`,
      [id],
    );
    const facturas = await q<Record<string, any>>(
      `SELECT v.id, v.numero, (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, v.total, v.saldo, v.vencimiento::text AS vencimiento, v.estado_cobro,
              doc.id AS documento_id, doc.tipo_dte, doc.folio, doc.estado AS documento_estado, doc.ultimo_error
         FROM ventas v LEFT JOIN documentos doc ON doc.venta_id = v.id
        WHERE v.pedido_id = $1 OR v.id IN (SELECT venta_id FROM despachos WHERE pedido_id = $1) ORDER BY v.creada_en, v.numero`,
      [id],
    );
    // Los anticipos son de cobranza: sin ese permiso no se muestran.
    const veCobranza = tienePermiso(s, 'cobranza.ver');
    const anticipos = veCobranza ? await cobrosConAnticipo(q, { pedidoId: id }) : [];
    const de = (campo: 'confirmado' | 'cerrado' | 'anulado') =>
      p[`${campo}_en`] ? { en: p[`${campo}_en`] as Date, por: (p[`${campo}_por_nombre`] ?? null) as string | null } : null;
    return {
      ...aResumen(p),
      aprobacion: await aprobacionDe(q, s, 'pedido', id),
      cliente: {
        ...aResumen(p).cliente, giro: p.giro as string | null, direccion: p.direccion as string | null, comuna: p.comuna as string | null, ciudad: p.ciudad as string | null,
        facturable: Boolean(p.giro && p.direccion && p.comuna),
      },
      sucursalId: p.sucursal_id as string,
      cotizacion: p.cotizacion_id ? { id: p.cotizacion_id as string, numero: Number(p.cotizacion_numero) } : null,
      entrega: { direccion: p.entrega_direccion as string | null, comuna: p.entrega_comuna as string | null, ciudad: p.entrega_ciudad as string | null },
      nota: p.nota as string | null,
      confirmacion: de('confirmado'),
      /** `por` nulo: se cerró solo, al completarse. */
      cierre: p.estado === 'cerrado' ? { ...de('cerrado')!, motivo: p.motivo_cierre as string | null } : null,
      anulacion: p.estado === 'anulado' ? { ...de('anulado')!, motivo: p.motivo_anulacion as string | null } : null,
      /** Con facturación electrónica, despachar exige los datos del transporte. */
      electronica: await this.facturacion.activa(q, p.tenant_id),
      lineas: lineas.map((l, i) => ({
        linea: Number(l.linea), productoId: l.producto_id as string, sku: l.sku as string, unidad: l.unidad as string, descripcion: l.descripcion as string,
        cantidad: Number(l.cantidad), despachada: Number(l.despachada), facturada: Number(l.facturada), pendiente: pendientes[i].pendiente,
        /** Números de serie que se entregan por cada unidad; 0 si no los lleva. */
        seriesPorUnidad: Number(l.series_por_unidad ?? 0),
        precioBase: numeroONulo(l.precio_base), precioUnitario: Number(l.precio_unitario),
        lista: l.lista_precio_id ? { id: l.lista_precio_id as string, nombre: l.lista as string } : null,
        promocion: l.promocion_id ? { id: l.promocion_id as string, nombre: (l.promocion_nombre ?? '') as string } : null,
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento as boolean,
        contrato: contratos.get(l.contrato_linea_id) ?? null,
        ...(stock ? stock[i] : { stock: null, comprometido: null, disponible: null, falta: 0 }),
      })),
      totales: { descuento: Number(p.descuento), neto: Number(p.neto), exento: Number(p.exento), iva: Number(p.iva), impuestoAdicional: Number(p.impuesto_adicional), total: Number(p.total) },
      guias: guias.map((g) => ({
        id: g.id as string, numero: Number(g.numero), fecha: g.fecha as string, estado: g.estado as 'emitido' | 'facturado' | 'anulado', total: Number(g.total),
        documento: aDocumentoBreve(g),
      })),
      facturas: facturas.map((v) => ({
        id: v.id as string, numero: Number(v.numero), fecha: v.fecha as string, total: Number(v.total), saldo: Number(v.saldo), vencimiento: v.vencimiento as string | null,
        estadoCobro: v.estado_cobro as string | null, documento: aDocumentoBreve(v),
      })),
      /** Lo que el cliente pagó por adelantado por este pedido. */
      anticipos: anticipos.map((c) => ({ cobroId: c.id, numero: c.numero, fecha: c.fecha, anticipo: c.anticipo, disponible: c.disponible })),
      /** Todo lo que el cliente tiene a favor, también por otros pedidos. Nulo si la persona no ve la cobranza. */
      saldoAFavor: veCobranza ? await saldoAFavorCliente(q, p.cliente_id) : null,
      /** De lo que se edita en el borrador y su estado; lo que se entrega o se factura después no cuenta. */
      version: resumenDe([
        p.estado, p.sucursal_id, p.cliente_id, p.condicion, p.fecha_entrega, p.orden_cliente, p.entrega_direccion, p.entrega_comuna, p.entrega_ciudad, p.nota,
        lineas.map((l) => [l.producto_id, Number(l.cantidad), Number(l.precio_unitario), Number(l.descuento_porcentaje)]),
      ]),
    };
  }
}

const soloTotales = ({ descuento, neto, exento, iva, impuestoAdicional, total }: TotalesVenta) => ({ descuento, neto, exento, iva, impuestoAdicional, total });

const totalesDeLineas = (lineas: LineaNueva[], iva: number, impuestos: Record<string, ImpuestoLinea>) =>
  calcularTotales(lineas.map((l) => ({
    impuesto: impuestos[l.producto_id], cantidad: l.cantidad, precioUnitario: l.precio_unitario, descuentoPorcentaje: l.descuento_porcentaje, exento: l.exento })), 'factura', iva);

const aLineaNueva = (l: Awaited<ReturnType<typeof prepararLineas>>[number]): LineaNueva => ({
  producto_id: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio_base: l.precioBase, precio_unitario: l.precio, descuento_porcentaje: l.descuentoPorcentaje,
  exento: l.producto.exento, lista_precio_id: l.listaId, promocion_id: l.promocion?.id ?? null, promocion_nombre: l.promocion?.nombre.slice(0, 80) ?? null,
  contrato_linea_id: l.contratoLineaId,
});

const aResumen = (p: Record<string, any>) => ({
  id: p.id as string,
  numero: Number(p.numero),
  estado: p.estado as 'borrador' | 'confirmado' | 'cerrado' | 'anulado',
  estadoEntrega: p.entrega as 'pendiente' | 'parcial' | 'entregado',
  estadoFacturacion: p.facturacion as 'pendiente' | 'parcial' | 'facturado',
  cliente: { id: p.cliente_id as string, rut: rutCliente(p.rut, p.dv), razonSocial: p.razon_social as string },
  sucursal: p.sucursal as string,
  vendedor: p.vendedor as string,
  condicion: p.condicion as 'contado' | 'credito',
  fechaEntrega: p.fecha_entrega as string | null,
  atrasado: p.atrasado as boolean,
  ordenCliente: p.orden_cliente as string | null,
  total: Number(p.total),
  creadoEn: p.creado_en as Date,
});

/**
 * Existencias para cada línea, en la unidad del producto (un pack, en packs completos). `comprometido` es lo de los otros
 * pedidos: si este ya está confirmado (`propio`), lo suyo no le resta. `falta` reparte lo disponible entre las líneas en
 * orden, por si se repite un producto. Un servicio o un plato con receta no lleva stock: va en nulo.
 */
async function disponibilidad(q: Q, sucursalId: string, lineas: { productoId: string; pendiente: number }[], propio: boolean) {
  const productos = new Map(
    (
      await q<{ id: string; tipo: string; base: string; factor: string; stock: string; sin_stock: boolean }>(
        `SELECT p.id, p.tipo, COALESCE(p.pack_de, p.id) AS base, COALESCE(p.pack_cantidad, 1) AS factor, COALESCE(st.cantidad, 0) AS stock,
                p.tipo = 'servicio' OR EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente AND r.modo = 'venta') AS sin_stock
           FROM productos p LEFT JOIN stock st ON st.producto_id = COALESCE(p.pack_de, p.id) AND st.sucursal_id = $2 WHERE p.id = ANY($1::uuid[])`,
        [[...new Set(lineas.map((l) => l.productoId))], sucursalId],
      )
    ).map((p) => [p.id, { base: p.base, factor: Number(p.factor), stock: Number(p.stock), sinStock: p.sin_stock, pack: p.tipo === 'pack' }]),
  );
  const comprometido = new Map<string, number>();
  for (const c of await comprometidoDe(q, [...new Set([...productos.values()].map((p) => p.base))])) if (c.sucursalId === sucursalId) comprometido.set(c.productoId, c.cantidad);
  if (propio) {
    for (const l of lineas) {
      const p = productos.get(l.productoId)!;
      comprometido.set(p.base, redondear3((comprometido.get(p.base) ?? 0) - l.pendiente * p.factor));
    }
  }
  const usado = new Map<string, number>();
  return lineas.map((l) => {
    const p = productos.get(l.productoId)!;
    if (p.sinStock) return { stock: null, comprometido: null, disponible: null, falta: 0 };
    const enSuUnidad = (n: number, redondear = Math.floor) => (p.pack ? redondear(n / p.factor) : redondear3(n));
    const otros = comprometido.get(p.base) ?? 0;
    const antes = usado.get(p.base) ?? 0;
    usado.set(p.base, antes + l.pendiente * p.factor);
    return {
      stock: enSuUnidad(p.stock), comprometido: enSuUnidad(otros, Math.ceil), disponible: enSuUnidad(p.stock - otros),
      falta: Math.max(0, redondear3(l.pendiente - Math.max(0, enSuUnidad(p.stock - otros - antes)))),
    };
  });
}
