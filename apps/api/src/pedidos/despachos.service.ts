import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AdicionalVenta, calcularTotales, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente, validarCliente } from '../caja/lineas';
import { rutCliente } from '../clientes/clientes';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import type { Transporte } from '../facturacion/mapeo';
import { anotarEvento } from '../integracion/anotar';
import { descontarVenta } from '../produccion/consumo-venta';
import { LoteMovimiento, redondear3, registrarMovimientos } from '../stock/movimientos';
import { entregarSeries, exigirSeriesDeLineas, recuperarEntregadas } from '../stock/series';
import { aDocumentoBreve, LineasParciales, MAX_LINEAS_DTE, Motivo, numeroONulo, SeriesDespues, textoOpcional } from './comun';
import { impedimentoDelMes, plazoFactura } from './plazos';
import { ajustarPreparaciones, bloquearPreparacion, despachadoDesde, exigirLista } from './preparacion-ajuste';
import { DestinoSchema, TransporteSchema } from './transporte';
import { rutProveedor } from '../compras/proveedores';
import { impuestosDeVenta } from '../impuestos/adicionales-venta';
import { ajustarPedido } from '../contratos/consumo';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';

/** `id` es un UUID generado por la pantalla: si el despacho se reenvía, no se duplica. */
export const DespachoSchema = z.object({
  id: z.string().uuid(),
  lineas: LineasParciales,
  seriesDespues: SeriesDespues,
  destino: DestinoSchema,
  /** Obligatorio con facturación electrónica. */
  transporte: TransporteSchema.optional(),
  nota: textoOpcional(300),
});
export const GuiaTrasladoSchema = z.object({
  id: z.string().uuid(),
  trasladoId: z.string().uuid(),
  transporte: TransporteSchema.optional(),
  nota: textoOpcional(300),
});
export const AnularDespachoSchema = z.object({ motivo: Motivo });
export const ListarDespachosSchema = z.object({
  estado: z.enum(['emitido', 'facturado', 'anulado']).optional(),
  tipo: z.enum(['venta', 'traslado', 'devolucion']).optional(),
  clienteId: z.string().uuid().optional(),
  trasladoId: z.string().uuid().optional(),
  /** Número interno, folio o cliente. */
  buscar: z.string().trim().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const LibroGuiasSchema = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM') });

/** Una guía que sale de una preparación: de dónde y de qué lotes se tomó cada línea del pedido. */
export interface Preparado {
  preparacionId: string;
  lineas: Map<number, { ubicaciones: string[]; lotes: LoteMovimiento[] }>;
}

type TipoDespacho = 'venta' | 'traslado' | 'devolucion';

const PEDIR_TRANSPORTE = 'Indica cómo viaja la mercadería: la guía de despacho electrónica lo exige';

/** Bloquea los pedidos y después sus guías, siempre en orden de id, y entrega las guías como quedaron. */
export async function bloquearGuias(q: Q, ids: string[]): Promise<Record<string, any>[]> {
  await q(`SELECT id FROM pedidos WHERE id IN (SELECT pedido_id FROM despachos WHERE id = ANY($1::uuid[])) ORDER BY id FOR UPDATE`, [ids]);
  return q(`SELECT *, fecha::text AS fecha FROM despachos WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
}

/** Guías de despacho (hito M3): la entrega de un pedido, que se factura después, un traslado entre sucursales o una devolución a un proveedor. */
@Injectable()
export class DespachosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
  ) {}

  /**
   * Entrega todo o parte de un pedido: saca la mercadería del stock, la deja por facturar al costo y prepara la guía
   * electrónica. Sin facturación electrónica queda como nota de entrega interna.
   */
  async despachar(s: Sesion, pedidoId: string, d: z.infer<typeof DespachoSchema>, preparado?: Preparado) {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [p] = await q<Record<string, any>>(`SELECT * FROM pedidos WHERE id = $1 FOR UPDATE`, [pedidoId]);
      if (!p) throw new NotFoundException('El pedido no existe');
      if (await this.repetida(q, d.id, 'pedido_id', pedidoId)) return null;
      if (p.estado !== 'confirmado') throw new ConflictException(`El pedido N° ${p.numero} no está confirmado: no se puede despachar`);
      const preparacion = await bloquearPreparacion(q, pedidoId);
      if (preparado) exigirLista(preparacion, preparado.preparacionId);
      await validarCliente(q, 'factura', p.cliente_id);
      const electronica = await this.facturacion.activa(q, s.tenantId);
      if (electronica && !d.transporte) throw new BadRequestException(PEDIR_TRANSPORTE);

      const lineas = await lineasPedidas(q, pedidoId, d.lineas);
      const conSeries = lineas.map((l, i) => ({ linea: i + 1, productoId: l.producto_id as string, descripcion: l.descripcion as string, cantidad: l.pedida, series: l.series }));
      if (!d.seriesDespues) await exigirSeriesDeLineas(q, conSeries);
      const impuestos = await impuestosDeVenta(q, p.cliente_id, hoyEnChile(), lineas.map((l) => l.producto_id));
      const totales = calcularTotales(
        lineas.map((l) => ({
          cantidad: l.pedida, precioUnitario: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje), exento: l.exento, impuesto: impuestos[l.producto_id],
        })),
        'factura',
        await tasaIva(q),
      );
      if (electronica) {
        exigirMaximo(lineas.length);
        const gratis = totales.lineas.findIndex((l) => !(l.neto > 0));
        if (gratis >= 0) throw new BadRequestException(`${lineas[gratis].descripcion} queda en $0: el SII exige un precio mayor que cero en una guía de venta`);
      }

      const numero = await this.insertar(q, s, {
        id: d.id, tipo: 'venta', sucursalId: p.sucursal_id, clienteId: p.cliente_id, pedidoId, trasladoId: null, destino: d.destino, transporte: d.transporte, nota: d.nota, totales,
        lineas: lineas.map((l, i) => ({
          producto_id: l.producto_id, descripcion: l.descripcion, cantidad: l.pedida, precio: Number(l.precio_unitario), pct: Number(l.descuento_porcentaje),
          descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.exento, pedido_linea: Number(l.linea), series: l.series,
        })),
      });
      await entregarSeries(
        q, { tenantId: s.tenantId, sucursalId: p.sucursal_id, despachoId: d.id, usuarioId: s.usuarioId, motivo: `Pedido N° ${p.numero}`, permitirMenos: d.seriesDespues }, conSeries,
      );
      await descontarVenta(
        q,
        { tenantId: s.tenantId, sucursalId: p.sucursal_id, origen: { tipo: 'despacho', id: d.id }, motivo: `Guía ${numero}`, usuarioId: s.usuarioId },
        lineas.map((l, i) => {
          const tomado = preparado?.lineas.get(Number(l.linea));
          return { linea: i + 1, productoId: l.producto_id, tipo: l.tipo, cantidad: l.pedida, modificadores: [], ubicaciones: tomado?.ubicaciones, lotes: tomado?.lotes.length ? tomado.lotes : undefined };
        }),
      );
      await sumarAlPedido(q, pedidoId, lineas.map((l) => ({ linea: Number(l.linea), despachada: l.pedida, facturada: 0 })));
      if (preparado) await despachadoDesde(q, preparado.preparacionId, pedidoId, d.id);
      else await ajustarPreparaciones(q, pedidoId);
      await contabilizar(q, s.tenantId, { tipo: 'despacho', id: d.id }, s.usuarioId);
      await this.auditar(q, s, d.id, 'emitir', { numero, pedido: Number(p.numero), total: totales.total });
      if (!electronica) return null;
      return this.facturacion.prepararDocumento(q, s.tenantId, { despachoId: d.id, tipoDte: 52, total: totales.total });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, d.id);
  }

  /** Guía de un traslado en camino entre sucursales (hito M2). El stock y el asiento ya los hizo el traslado. */
  async trasladar(s: Sesion, d: z.infer<typeof GuiaTrasladoSchema>) {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [t] = await q<Record<string, any>>(`SELECT * FROM traslados WHERE id = $1 FOR UPDATE`, [d.trasladoId]);
      if (!t) throw new NotFoundException('El traslado no existe');
      if (await this.repetida(q, d.id, 'traslado_id', d.trasladoId)) return null;
      if (t.estado !== 'en_transito') throw new ConflictException(`El traslado N° ${t.numero} no está en camino: la guía acompaña a la mercadería mientras viaja`);
      const [vigente] = await q<{ numero: string }>(`SELECT numero FROM despachos WHERE traslado_id = $1 AND estado <> 'anulado'`, [t.id]);
      if (vigente) throw new ConflictException(`El traslado N° ${t.numero} ya tiene la guía N° ${vigente.numero}`);
      const electronica = await this.facturacion.activa(q, s.tenantId);
      if (electronica && !d.transporte) throw new BadRequestException(PEDIR_TRANSPORTE);
      const [su] = await q<{ nombre: string; direccion: string | null; comuna: string | null }>(`SELECT nombre, direccion, comuna FROM sucursales WHERE id = $1`, [t.destino_id]);
      if (!su.direccion || !su.comuna) throw new BadRequestException(`La sucursal ${su.nombre} no tiene dirección y comuna: complétalas en Configuración › Sucursales`);
      const lineas = await q<Record<string, any>>(
        `SELECT l.producto_id, pr.nombre, l.cantidad, pr.exento,
                ARRAY(SELECT x.numero FROM traslado_series ts JOIN series x ON x.id = ts.serie_id WHERE ts.traslado_id = $1 AND x.producto_id = l.producto_id ORDER BY x.numero) AS series
           FROM traslado_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.traslado_id = $1 ORDER BY l.linea`,
        [t.id],
      );
      if (electronica) exigirMaximo(lineas.length);
      const numero = await this.insertar(q, s, {
        id: d.id, tipo: 'traslado', sucursalId: t.origen_id, clienteId: null, pedidoId: null, trasladoId: t.id, transporte: d.transporte, nota: d.nota,
        destino: { direccion: su.direccion.slice(0, 70), comuna: su.comuna.slice(0, 20), ciudad: null }, totales: { neto: 0, exento: 0, iva: 0, impuestoAdicional: 0, adicionales: [], total: 0 },
        lineas: lineas.map((l) => ({
          producto_id: l.producto_id, descripcion: l.nombre, cantidad: Number(l.cantidad), precio: 0, pct: 0, descuento: 0, total: 0, exento: l.exento, pedido_linea: null, series: l.series,
        })),
      });
      await this.auditar(q, s, d.id, 'emitir', { numero, traslado: Number(t.numero) });
      if (!electronica) return null;
      return this.facturacion.prepararDocumento(q, s.tenantId, { despachoId: d.id, tipoDte: 52, total: 0 });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, d.id);
  }

  /**
   * Guía que acompaña una devolución a proveedor, dentro de la transacción que saca la mercadería: el stock y el asiento son
   * de la devolución. Devuelve el documento por emitir, o null sin facturación electrónica (queda como guía interna).
   */
  async guiaDeDevolucion(
    q: Q, s: Sesion,
    d: {
      devolucionId: string; numero: number; proveedorId: string; sucursalId: string; destino?: z.infer<typeof DestinoSchema>; transporte?: Transporte; nota: string | null;
      lineas: { productoId: string; cantidad: number; series: string[] }[];
    },
  ): Promise<{ despachoId: string; numero: number; documentoId: string | null }> {
    const electronica = await this.facturacion.activa(q, s.tenantId);
    if (electronica && !d.transporte) throw new BadRequestException(PEDIR_TRANSPORTE);
    const [p] = await q<{ razon_social: string; rut: number | null; giro: string | null; direccion: string | null; comuna: string | null }>(
      `SELECT razon_social, rut, giro, direccion, comuna FROM proveedores WHERE id = $1`, [d.proveedorId],
    );
    if (electronica) {
      if (p.rut === null) throw new BadRequestException(`${p.razon_social} no tiene RUT chileno: no se le puede emitir una guía electrónica`);
      if (!(p.giro && p.direccion && p.comuna)) throw new BadRequestException(`Para emitir la guía, ${p.razon_social} necesita giro, dirección y comuna: complétalos en su ficha`);
      exigirMaximo(d.lineas.length);
    }
    const destino = d.destino ?? (p.direccion && p.comuna ? { direccion: p.direccion.slice(0, 70), comuna: p.comuna.slice(0, 20), ciudad: null } : null);
    if (!destino) throw new BadRequestException('Indica a qué dirección y comuna va la mercadería');
    const productos = new Map(
      (await q<{ id: string; nombre: string; exento: boolean }>(`SELECT id, nombre, exento FROM productos WHERE id = ANY($1::uuid[])`, [d.lineas.map((l) => l.productoId)])).map((x) => [x.id, x]),
    );
    const despachoId = randomUUID();
    const numero = await this.insertar(q, s, {
      id: despachoId, tipo: 'devolucion', sucursalId: d.sucursalId, clienteId: null, pedidoId: null, trasladoId: null, devolucionProveedorId: d.devolucionId, destino, transporte: d.transporte, nota: d.nota,
      totales: { neto: 0, exento: 0, iva: 0, impuestoAdicional: 0, adicionales: [], total: 0 },
      lineas: d.lineas.map((l) => ({
        producto_id: l.productoId, descripcion: productos.get(l.productoId)!.nombre, cantidad: l.cantidad, precio: 0, pct: 0, descuento: 0, total: 0, exento: productos.get(l.productoId)!.exento, pedido_linea: null, series: l.series,
      })),
    });
    await this.auditar(q, s, despachoId, 'emitir', { numero, devolucionProveedor: d.numero });
    return { despachoId, numero, documentoId: electronica ? await this.facturacion.prepararDocumento(q, s.tenantId, { despachoId, tipoDte: 52, total: 0 }) : null };
  }

  /** La guía de una devolución que se anula, con las mismas reglas que las demás: sin folio no se emite; con folio, queda anulada en el libro. */
  async anularGuiaDeDevolucion(q: Q, s: Sesion, devolucionId: string, motivo: string): Promise<void> {
    const [g] = await q<{ id: string }>(`SELECT id FROM despachos WHERE devolucion_proveedor_id = $1 AND estado <> 'anulado' FOR UPDATE`, [devolucionId]);
    if (g) await this.dejarAnulada(q, s, g.id, motivo);
  }

  private async dejarAnulada(q: Q, s: Sesion, id: string, motivo: string) {
    await q(`UPDATE despachos SET estado = 'anulado', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, motivo]);
    await q(`UPDATE documentos SET estado = 'anulado', ultimo_error = NULL, actualizado_en = now() WHERE despacho_id = $1 AND folio IS NULL`, [id]);
    anotarEvento(q, 'despacho.anulado', id);
    await this.auditar(q, s, id, 'anular', { motivo });
  }

  /**
   * Anula una guía sin facturar. La de venta devuelve la mercadería al stock con el costo con que salió y la deja otra vez
   * por entregar en su pedido. Si el documento aún no tenía folio, no se emite. Si ya lo tenía, al SII no se le informa: la
   * guía queda como anulada en el libro de guías (https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_2167.htm).
   */
  anular(s: Sesion, id: string, d: z.infer<typeof AnularDespachoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [g] = await bloquearGuias(q, [id]);
      if (!g) throw new NotFoundException('La guía de despacho no existe');
      if (g.estado === 'anulado') throw new ConflictException(`La guía N° ${g.numero} ya está anulada`);
      if (g.estado === 'facturado') throw new ConflictException(`La guía N° ${g.numero} ya está facturada: corrige con una nota de crédito de la factura`);
      if (g.tipo === 'devolucion') {
        throw new ConflictException({
          message: `La guía N° ${g.numero} es de una devolución a proveedor: anula la devolución y la guía se anula con ella`, codigo: 'de_devolucion', devolucionProveedorId: g.devolucion_proveedor_id,
        });
      }
      await this.dejarAnulada(q, s, id, d.motivo);
      if (g.tipo === 'venta') {
        const salidas = await q<Record<string, any>>(
          `SELECT producto_id, sucursal_id, producto_venta_id, venta_linea, cantidad, costo_unitario FROM movimientos_stock
            WHERE origen_tipo = 'despacho' AND origen_id = $1 AND tipo = 'venta' ORDER BY id`,
          [id],
        );
        const origen = { tipo: 'despacho' as const, id };
        await registrarMovimientos(q, salidas.map((m) => ({
          tenantId: s.tenantId, productoId: m.producto_id, sucursalId: m.sucursal_id, tipo: 'devolucion' as const, cantidad: -Number(m.cantidad), costoUnitario: Number(m.costo_unitario),
          motivo: `Anulación de la guía ${g.numero}`, usuarioId: s.usuarioId, origen, devuelveDe: origen, fraccionable: true,
          ...(m.producto_venta_id ? { productoVenta: { id: m.producto_venta_id, linea: Number(m.venta_linea) } } : {}),
        })));
        await recuperarEntregadas(q, { tenantId: s.tenantId, sucursalId: g.sucursal_id, despachoId: id, usuarioId: s.usuarioId, motivo: `Anulación de la guía N° ${g.numero}` });
        const lineas = await q<{ pedido_linea: number; cantidad: string }>(`SELECT pedido_linea, cantidad FROM despacho_lineas WHERE despacho_id = $1`, [id]);
        await sumarAlPedido(q, g.pedido_id, lineas.map((l) => ({ linea: Number(l.pedido_linea), despachada: -Number(l.cantidad), facturada: 0 })));
        await q(`UPDATE pedidos SET estado = 'confirmado', cerrado_en = NULL, cerrado_por = NULL, motivo_cierre = NULL WHERE id = $1 AND estado = 'cerrado'`, [g.pedido_id]);
        await ajustarPedido(q, s.tenantId, g.pedido_id);
        await anularContabilizacion(q, s.tenantId, { tipo: 'despacho', id }, { glosa: `Anulación de la guía de despacho N° ${g.numero}: ${d.motivo}`, usuarioId: s.usuarioId });
      }
      return this.obtenerEn(q, id);
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarDespachosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const desde = `
        FROM despachos d LEFT JOIN clientes c ON c.id = d.cliente_id LEFT JOIN documentos doc ON doc.despacho_id = d.id
        LEFT JOIN pedidos p ON p.id = d.pedido_id LEFT JOIN traslados t ON t.id = d.traslado_id LEFT JOIN sucursales sd ON sd.id = t.destino_id
        LEFT JOIN devoluciones_proveedor dp ON dp.id = d.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
       WHERE ($1::text IS NULL OR d.estado = $1) AND ($2::text IS NULL OR d.tipo = $2) AND ($3::uuid IS NULL OR d.cliente_id = $3) AND ($4::uuid IS NULL OR d.traslado_id = $4)
         AND ($5::text IS NULL OR d.numero::text = $5 OR doc.folio::text = $5 OR c.razon_social ILIKE '%' || $5 || '%' OR pv.razon_social ILIKE '%' || $5 || '%')`;
      const params = [f.estado ?? null, f.tipo ?? null, f.clienteId ?? null, f.trasladoId ?? null, f.buscar || null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${desde}`, params);
      const filas = await q<Record<string, any>>(`${COLUMNAS_RESUMEN} ${desde} ORDER BY d.fecha DESC, d.numero DESC LIMIT $6 OFFSET $7`, [...params, f.limite, f.desde]);
      return { datos: filas.map(aResumen), total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  /** Últimos choferes, patentes y transportistas usados, para no volver a escribirlos. */
  transportes(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ transporte: Partial<Transporte> }>(`SELECT transporte FROM despachos WHERE transporte <> '{}' ORDER BY creado_en DESC LIMIT 300`);
      const ultimos = <T>(valores: (T | undefined)[], clave: (v: T) => string) =>
        [...new Map(valores.filter((v): v is T => v !== undefined).reverse().map((v) => [clave(v), v])).values()].reverse().slice(0, 20);
      const usados = filas.map((f) => f.transporte);
      return {
        choferes: ultimos(usados.map((t) => (t.chofer?.rut && t.chofer.nombre ? { rut: t.chofer.rut, nombre: t.chofer.nombre } : undefined)), (c) => c.rut),
        patentes: ultimos(usados.map((t) => t.patente), (p) => p),
        transportistas: ultimos(usados.map((t) => (t.categoria === 'tercerizado' ? t.transportista?.rut : undefined)), (r) => r),
      };
    });
  }

  /** Guías de venta sin facturar, juntas por cliente, sucursal y mes de entrega: cada grupo cabe en una factura. Primero lo que vence antes. */
  porFacturar(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const { guiasDiaLimite } = await parametros(q);
      const hoy = hoyEnChile();
      const filas = await q<Record<string, any>>(
        `SELECT d.id, d.numero, d.fecha::text AS fecha, d.total, d.cliente_id, d.sucursal_id, d.pedido_id, c.rut, c.dv, c.razon_social, c.dias_credito, su.nombre AS sucursal,
                p.numero AS pedido_numero, p.orden_cliente, p.condicion, doc.id AS documento_id, doc.tipo_dte, doc.folio, doc.estado AS documento_estado, doc.ultimo_error
           FROM despachos d JOIN clientes c ON c.id = d.cliente_id JOIN sucursales su ON su.id = d.sucursal_id JOIN pedidos p ON p.id = d.pedido_id
           LEFT JOIN documentos doc ON doc.despacho_id = d.id
          WHERE d.tipo = 'venta' AND d.estado = 'emitido' ORDER BY date_trunc('month', d.fecha), lower(c.razon_social), su.nombre, d.fecha, d.numero`,
      );
      const grupos = new Map<string, Record<string, any>[]>();
      for (const f of filas) {
        const clave = `${f.fecha.slice(0, 7)}|${f.cliente_id}|${f.sucursal_id}`;
        grupos.set(clave, [...(grupos.get(clave) ?? []), f]);
      }
      const mesesEnPlazo = [...new Set(filas.map((f) => f.fecha.slice(0, 7) as string))].filter((m) => plazoFactura(m, hoy, guiasDiaLimite).estado === 'mes_anterior');
      const impedimentos = new Map<string, string | null>();
      for (const m of mesesEnPlazo) impedimentos.set(m, (await impedimentoDelMes(q, m))?.message ?? null);
      return {
        hoy,
        grupos: [...grupos.values()].map((guias) => {
          const [g] = guias;
          const mes = g.fecha.slice(0, 7) as string;
          return {
            mes,
            plazo: { ...plazoFactura(mes, hoy, guiasDiaLimite), /** Por qué no se puede usar la fecha del mes de entrega, aunque haya plazo. */ impedimento: impedimentos.get(mes) ?? null },
            cliente: { id: g.cliente_id as string, rut: rutCliente(g.rut, g.dv), razonSocial: g.razon_social as string, diasCredito: Number(g.dias_credito) },
            sucursal: { id: g.sucursal_id as string, nombre: g.sucursal as string },
            total: guias.reduce((t, x) => t + Number(x.total), 0),
            guias: guias.map((x) => ({
              id: x.id as string, numero: Number(x.numero), fecha: x.fecha as string, total: Number(x.total), documento: aDocumentoBreve(x),
              pedido: { id: x.pedido_id as string, numero: Number(x.pedido_numero) }, ordenCliente: x.orden_cliente as string | null, condicion: x.condicion as 'contado' | 'credito',
            })),
          };
        }),
      };
    });
  }

  /** Libro de guías de un mes. No incluye las anuladas antes de tener folio: nunca se emitieron. */
  libro(s: Sesion, { mes }: z.infer<typeof LibroGuiasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT d.id, d.numero, d.fecha::text AS fecha, d.tipo, d.estado, d.neto, d.exento, d.iva, d.impuesto_adicional, d.total, doc.folio, v.numero AS venta_numero, dv.folio AS factura_folio,
                COALESCE(c.rut, pv.rut, te.rut) AS rut, COALESCE(c.dv, pv.dv, te.dv) AS dv, COALESCE(c.razon_social, pv.razon_social, te.razon_social) AS razon_social
           FROM despachos d JOIN tenants te ON te.id = d.tenant_id LEFT JOIN clientes c ON c.id = d.cliente_id LEFT JOIN documentos doc ON doc.despacho_id = d.id
           LEFT JOIN devoluciones_proveedor dp ON dp.id = d.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
           LEFT JOIN ventas v ON v.id = d.venta_id LEFT JOIN documentos dv ON dv.venta_id = d.venta_id
          WHERE d.fecha >= ($1 || '-01')::date AND d.fecha < ($1 || '-01')::date + interval '1 month' AND NOT (d.estado = 'anulado' AND doc.folio IS NULL)
          ORDER BY doc.folio NULLS LAST, d.numero`,
        [mes],
      );
      const datos = filas.map((f) => ({
        id: f.id as string, folio: numeroONulo(f.folio), numero: Number(f.numero), fecha: f.fecha as string, rut: rutCliente(f.rut, f.dv), cliente: f.razon_social as string,
        tipo: f.tipo as TipoDespacho, neto: Number(f.neto), exento: Number(f.exento), iva: Number(f.iva), impuestoAdicional: Number(f.impuesto_adicional), total: Number(f.total),
        estado: (f.estado === 'anulado' ? 'anulada' : 'vigente') as 'vigente' | 'anulada',
        factura: f.venta_numero === null ? null : { numero: Number(f.venta_numero), folio: numeroONulo(f.factura_folio) },
      }));
      const vigentes = datos.filter((d) => d.estado === 'vigente');
      const suma = (campo: 'neto' | 'exento' | 'iva' | 'impuestoAdicional' | 'total') => vigentes.reduce((t, d) => t + d[campo], 0);
      return {
        mes, datos,
        totales: { vigentes: vigentes.length, anuladas: datos.length - vigentes.length, neto: suma('neto'), exento: suma('exento'), iva: suma('iva'), impuestoAdicional: suma('impuestoAdicional'), total: suma('total') },
      };
    });
  }

  async libroCsv(s: Sesion, f: z.infer<typeof LibroGuiasSchema>) {
    const { datos } = await this.libro(s, f);
    const celda = (v: string | number | null) => (v === null ? '' : /[;"\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const filas = [
      ['Folio', 'N° interno', 'Fecha', 'RUT', 'Cliente', 'Tipo', 'Neto', 'Exento', 'IVA', 'Impuesto adicional', 'Total', 'Estado', 'Factura'],
      ...datos.map((d) => [
        d.folio, d.numero, d.fecha, d.rut, d.cliente, { venta: 'Venta', traslado: 'Traslado interno', devolucion: 'Devolución a proveedor' }[d.tipo], d.neto, d.exento, d.iva, d.impuestoAdicional, d.total,
        d.estado === 'vigente' ? 'Vigente' : 'Anulada', d.factura && (d.factura.folio ?? `Interna ${d.factura.numero}`),
      ]),
    ];
    return { nombre: `libro-guias-${f.mes}.csv`, contenido: `\uFEFF${filas.map((x) => x.map(celda).join(';')).join('\r\n')}` };
  }

  /* ------------------------------------------------------------------------------------------------ interno */

  /** ¿Ya se registró esta misma guía? Se mira con el pedido o el traslado bloqueado, así un reenvío simultáneo también la encuentra. */
  private async repetida(q: Q, id: string, columna: 'pedido_id' | 'traslado_id', deId: string): Promise<boolean> {
    const [g] = await q<{ de: string | null }>(`SELECT ${columna} AS de FROM despachos WHERE id = $1`, [id]);
    if (g && g.de !== deId) throw new ConflictException('Ese identificador ya es de otra guía de despacho');
    return Boolean(g);
  }

  private async insertar(
    q: Q, s: Sesion,
    d: {
      id: string; tipo: TipoDespacho; sucursalId: string; clienteId: string | null; pedidoId: string | null; trasladoId: string | null; devolucionProveedorId?: string;
      destino: z.infer<typeof DestinoSchema>; transporte?: Transporte; nota: string | null; totales: { neto: number; exento: number; iva: number; impuestoAdicional: number; adicionales: AdicionalVenta[]; total: number };
      lineas: { producto_id: string; descripcion: string; cantidad: number; precio: number; pct: number; descuento: number; total: number; exento: boolean; pedido_linea: number | null; series: string[] }[];
    },
  ): Promise<number> {
    const numero = await siguiente(q, s.tenantId, 'despacho');
    await q(
      `INSERT INTO despachos (id, tenant_id, numero, tipo, sucursal_id, cliente_id, pedido_id, traslado_id, fecha, destino_direccion, destino_comuna, destino_ciudad, transporte, nota,
                              neto, exento, iva, total, creado_por, impuesto_adicional, detalle_adicional, devolucion_proveedor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        d.id, s.tenantId, numero, d.tipo, d.sucursalId, d.clienteId, d.pedidoId, d.trasladoId, hoyEnChile(), d.destino.direccion, d.destino.comuna, d.destino.ciudad,
        JSON.stringify(d.transporte ?? {}), d.nota, d.totales.neto, d.totales.exento, d.totales.iva, d.totales.total, s.usuarioId,
        d.totales.impuestoAdicional, JSON.stringify(d.totales.adicionales), d.devolucionProveedorId ?? null,
      ],
    );
    await q(
      `INSERT INTO despacho_lineas (tenant_id, despacho_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento, pedido_linea, series)
       SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.pct, x.descuento, x.total, x.exento, x.pedido_linea, ARRAY(SELECT jsonb_array_elements_text(x.series))
         FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, pct numeric, descuento bigint, total bigint,
                                                 exento boolean, pedido_linea int, series jsonb)`,
      [s.tenantId, d.id, JSON.stringify(d.lineas.map((l, i) => ({ ...l, linea: i + 1 })))],
    );
    anotarEvento(q, 'despacho.emitido', d.id);
    return numero;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'despacho', entidadId: id, accion, cambios, ip: s.ip });
  }

  private async obtenerEn(q: Q, id: string) {
    const [d] = await q<Record<string, any>>(
      `${COLUMNAS_RESUMEN}, d.destino_direccion, d.destino_comuna, d.destino_ciudad, d.transporte, d.nota, d.neto, d.exento, d.iva, d.impuesto_adicional, d.creado_en, d.anulado_en, d.motivo_anulacion,
              p.orden_cliente, su.nombre AS sucursal, su.direccion AS sucursal_direccion, su.comuna AS sucursal_comuna, v.numero AS venta_numero,
              dv.id AS factura_documento_id, dv.folio AS factura_folio,
              (SELECT nombre FROM usuarios WHERE id = d.creado_por) AS creado_por_nombre, (SELECT nombre FROM usuarios WHERE id = d.anulado_por) AS anulado_por_nombre
         FROM despachos d JOIN sucursales su ON su.id = d.sucursal_id LEFT JOIN clientes c ON c.id = d.cliente_id LEFT JOIN documentos doc ON doc.despacho_id = d.id
         LEFT JOIN pedidos p ON p.id = d.pedido_id LEFT JOIN traslados t ON t.id = d.traslado_id LEFT JOIN sucursales sd ON sd.id = t.destino_id
         LEFT JOIN devoluciones_proveedor dp ON dp.id = d.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
         LEFT JOIN ventas v ON v.id = d.venta_id LEFT JOIN documentos dv ON dv.venta_id = d.venta_id
        WHERE d.id = $1`,
      [id],
    );
    if (!d) throw new NotFoundException('La guía de despacho no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, pr.sku, pr.unidad FROM despacho_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.despacho_id = $1 ORDER BY l.linea`,
      [id],
    );
    return {
      ...aResumen(d),
      sucursal: { nombre: d.sucursal as string, direccion: d.sucursal_direccion as string | null, comuna: d.sucursal_comuna as string | null },
      ordenCliente: (d.orden_cliente ?? null) as string | null,
      destino: { direccion: d.destino_direccion as string, comuna: d.destino_comuna as string, ciudad: d.destino_ciudad as string | null },
      /** Vacío si se despachó sin facturación electrónica y no se indicó. */
      transporte: d.transporte as Partial<Transporte>,
      nota: d.nota as string | null,
      factura: d.venta_numero === null ? null : { numero: Number(d.venta_numero), folio: numeroONulo(d.factura_folio), documentoId: (d.factura_documento_id ?? null) as string | null },
      emision: { en: d.creado_en as Date, por: d.creado_por_nombre as string },
      anulacion: d.anulado_en ? { en: d.anulado_en as Date, por: d.anulado_por_nombre as string | null, motivo: d.motivo_anulacion as string } : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id as string, sku: l.sku as string, unidad: l.unidad as string, descripcion: l.descripcion as string, cantidad: Number(l.cantidad),
        precioUnitario: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje), total: Number(l.total), exento: l.exento as boolean, series: l.series as string[],
      })),
      totales: { neto: Number(d.neto), exento: Number(d.exento), iva: Number(d.iva), impuestoAdicional: Number(d.impuesto_adicional), total: Number(d.total) },
    };
  }
}

const COLUMNAS_RESUMEN = `
  SELECT d.id, d.numero, d.tipo, d.estado, d.fecha::text AS fecha, d.total, d.cliente_id, c.razon_social, c.rut, c.dv, d.pedido_id, p.numero AS pedido_numero,
         d.traslado_id, t.numero AS traslado_numero, sd.nombre AS traslado_destino,
         d.devolucion_proveedor_id, dp.numero AS devolucion_numero, dp.proveedor_id, pv.razon_social AS proveedor, pv.rut AS proveedor_rut, pv.dv AS proveedor_dv,
         doc.id AS documento_id, doc.tipo_dte, doc.folio, doc.estado AS documento_estado, doc.ultimo_error`;

const aResumen = (d: Record<string, any>) => ({
  id: d.id as string,
  numero: Number(d.numero),
  tipo: d.tipo as TipoDespacho,
  estado: d.estado as 'emitido' | 'facturado' | 'anulado',
  fecha: d.fecha as string,
  cliente: d.cliente_id ? { id: d.cliente_id as string, rut: rutCliente(d.rut, d.dv), razonSocial: d.razon_social as string } : null,
  pedido: d.pedido_id ? { id: d.pedido_id as string, numero: Number(d.pedido_numero) } : null,
  traslado: d.traslado_id ? { id: d.traslado_id as string, numero: Number(d.traslado_numero), destino: d.traslado_destino as string } : null,
  /** La devolución que acompaña y el proveedor que la recibe. */
  devolucionProveedor: d.devolucion_proveedor_id
    ? {
        id: d.devolucion_proveedor_id as string, numero: Number(d.devolucion_numero),
        proveedor: { id: d.proveedor_id as string, rut: rutProveedor(d.proveedor_rut, d.proveedor_dv), razonSocial: d.proveedor as string },
      }
    : null,
  total: Number(d.total),
  documento: aDocumentoBreve(d),
});

function exigirMaximo(lineas: number) {
  if (lineas > MAX_LINEAS_DTE) throw new BadRequestException(`Una guía electrónica lleva hasta ${MAX_LINEAS_DTE} productos distintos: repártelos en más de una`);
}

/** Las líneas de un pedido que se van a entregar, revisando que no pasen de lo que falta. `pedida` es la cantidad de ahora. */
export async function lineasPedidas(q: Q, pedidoId: string, pedidas: z.infer<typeof LineasParciales>): Promise<(Record<string, any> & { pedida: number; series: string[] })[]> {
  const filas = new Map(
    (
      await q<Record<string, any>>(`SELECT l.*, pr.tipo, pr.unidad FROM pedido_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.pedido_id = $1`, [pedidoId])
    ).map((l) => [Number(l.linea), l]),
  );
  return pedidas.map(({ linea, cantidad, series }) => {
    const l = filas.get(linea);
    if (!l) throw new BadRequestException(`El pedido no tiene una línea ${linea}`);
    if (!unidadAdmiteDecimales(l.unidad) && !Number.isInteger(cantidad)) throw new BadRequestException(`${l.descripcion} se entrega por unidades: la cantidad debe ser entera`);
    const pendiente = redondear3(Number(l.cantidad) - Number(l.despachada));
    if (cantidad > pendiente) throw new ConflictException(`De ${l.descripcion} ${pendiente > 0 ? `solo faltan ${pendiente} por entregar` : 'ya se entregó todo'}`);
    return { ...l, pedida: cantidad, series };
  });
}

/** Avanza (o retrocede, con cantidades negativas) lo entregado y lo facturado de las líneas de un pedido. */
export async function sumarAlPedido(q: Q, pedidoId: string, lineas: { linea: number; despachada: number; facturada: number }[]): Promise<void> {
  await q(
    `UPDATE pedido_lineas l SET despachada = l.despachada + x.despachada, facturada = l.facturada + x.facturada
       FROM (SELECT y.linea, sum(y.despachada) AS despachada, sum(y.facturada) AS facturada
               FROM jsonb_to_recordset($2::jsonb) AS y(linea int, despachada numeric, facturada numeric) GROUP BY y.linea) x
      WHERE l.pedido_id = $1 AND l.linea = x.linea`,
    [pedidoId, JSON.stringify(lineas)],
  );
}
