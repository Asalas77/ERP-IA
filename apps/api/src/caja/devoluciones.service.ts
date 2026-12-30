import { hoyEnChile } from '../comun/fechas';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularTotales, descuentoDevuelto, redondearEfectivo, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { exigirPermiso } from '../autorizaciones/exigir';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import { anotarEvento } from '../integracion/anotar';
import { devolverInsumos, productosDeDevolucion, salidaDeLinea } from '../produccion/consumo-venta';
import { tienePermiso } from '../permisos/catalogo';
import { bloquearProductos, registrarMovimiento } from '../stock/movimientos';
import { devolverSeries, SeriesSchema } from '../stock/series';
import { lineaGuardada } from './lineas-guardadas';
import { VentasService } from './ventas.service';
import { devolverVenta } from '../contratos/consumo';
import { tasaIva } from '../impuestos/parametros';

export const DevolucionSchema = z.object({
  /** UUID del POS: reintentar no duplica la devolución ni la nota de crédito. */
  id: z.string().uuid(),
  lineas: z.array(z.object({ linea: z.number().int().min(1), cantidad: z.number().positive().max(1_000_000), series: SeriesSchema.optional() })).min(1).max(300),
  motivo: z.string().trim().min(3).max(90),
  reingresaStock: z.boolean().default(true),
  medio: z.enum(['efectivo', 'debito', 'credito', 'transferencia']).default('efectivo'),
  /** Caja de donde sale el efectivo; debe tener un turno abierto. */
  cajaId: z.string().uuid().optional(),
  /** Cliente de la nota de crédito, si la venta no tenía uno (boletas). */
  clienteId: z.string().uuid().optional(),
});

/** Quien vende puede buscar la venta y armar la devolución; registrarla exige devoluciones.crear o la autorización de alguien que lo tenga. */
export function exigirAcceso(s: Sesion) {
  if (!tienePermiso(s, 'devoluciones.crear') && !tienePermiso(s, 'ventas.crear')) throw new ForbiddenException('No tienes permiso para esto (devoluciones.crear)');
}

/** Lo que esta persona devolvió hoy sin autorización. El candado evita que dos devoluciones a la vez usen el mismo monto libre. */
export async function devueltoHoy(q: Q, s: Sesion): Promise<number> {
  await q(`SELECT pg_advisory_xact_lock(hashtext('devoluciones:' || $1::text || ':' || $2::text))`, [s.tenantId, s.usuarioId]);
  const [r] = await q<{ total: string }>(
    `SELECT COALESCE(sum(total), 0) AS total
       FROM (SELECT total, usuario_id, autorizado_por, creada_en FROM devoluciones
             UNION ALL SELECT total, usuario_id, autorizado_por, creada_en FROM garantias_envases WHERE tipo = 'devolucion') x
      WHERE usuario_id = $1 AND autorizado_por IS NULL AND creada_en >= date_trunc('day', now() AT TIME ZONE 'America/Santiago') AT TIME ZONE 'America/Santiago'`,
    [s.usuarioId],
  );
  return Number(r.total);
}

/**
 * Devolución de productos de una venta. Con facturación electrónica genera una nota de crédito (61) que referencia la
 * boleta o factura: anula el documento (código 1) si se devuelve todo de una vez, o corrige montos (código 3).
 * El monto devuelto es el total de la nota de crédito, que usa precios netos como toda nota de crédito; por eso puede
 * diferir en un peso de lo que costaban esos productos en la boleta.
 */
@Injectable()
export class DevolucionesService {
  constructor(
    private readonly db: DbService,
    private readonly facturacion: FacturacionService,
    private readonly ventas: VentasService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async registrar(s: Sesion, ventaId: string, d: z.infer<typeof DevolucionSchema>) {
    exigirAcceso(s);
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [repetida] = await q(`SELECT 1 FROM devoluciones WHERE id = $1`, [d.id]);
      if (repetida) return null;

      const [venta] = await q<Record<string, any>>(`SELECT * FROM ventas WHERE id = $1 FOR UPDATE`, [ventaId]);
      if (!venta) throw new NotFoundException('La venta no existe');
      if (venta.estado !== 'pagada') throw new ConflictException('La venta está anulada');

      const vendidas = await q<Record<string, any>>(
        `SELECT l.*, p.tipo, p.unidad FROM venta_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.venta_id = $1 ORDER BY l.linea`,
        [ventaId],
      );
      const previas = await q<{ linea: number; cantidad: string }>(
        `SELECT dl.linea, sum(dl.cantidad) AS cantidad FROM devolucion_lineas dl JOIN devoluciones dv ON dv.id = dl.devolucion_id
          WHERE dv.venta_id = $1 GROUP BY dl.linea`,
        [ventaId],
      );
      const yaDevuelto = (linea: number) => Number(previas.find((p) => Number(p.linea) === linea)?.cantidad ?? 0);
      const lineas = d.lineas.map((l) => {
        const v = vendidas.find((x) => Number(x.linea) === l.linea);
        if (!v) throw new BadRequestException(`La venta no tiene la línea ${l.linea}`);
        const disponible = Number(v.cantidad) - yaDevuelto(l.linea);
        if (l.cantidad > disponible + 1e-9) throw new BadRequestException(`De ${v.descripcion} se pueden devolver como máximo ${disponible}`);
        if (!unidadAdmiteDecimales(v.unidad) && !Number.isInteger(l.cantidad)) throw new BadRequestException(`${v.descripcion} se devuelve por unidades`);
        // De una promoción se devuelve lo que de verdad se pagó: la parte del descuento que toca a estas unidades.
        return { ...l, venta: v, salida: salidaDeLinea(v as Parameters<typeof salidaDeLinea>[0]), descuentoPromocion: descuentoDevuelto(Number(v.descuento_promocion), Number(v.cantidad), yaDevuelto(l.linea), l.cantidad) };
      });
      if (new Set(lineas.map((l) => l.linea)).size !== lineas.length) throw new BadRequestException('Hay líneas repetidas');

      const [original] = await q<Record<string, any>>(`SELECT * FROM documentos WHERE venta_id = $1`, [ventaId]);
      if (original && !original.folio) {
        throw new ConflictException('El documento de la venta todavía no tiene folio: espera que se emita para hacer la nota de crédito');
      }
      const clienteId = venta.cliente_id ?? d.clienteId ?? null;
      if (original && !clienteId) {
        throw new BadRequestException('Para la nota de crédito de una boleta, indica el RUT y el nombre del cliente');
      }

      const modo = original ? 'factura' : venta.tipo_documento;
      const totales = calcularTotales(
        lineas.map((l) => lineaGuardada({
          cantidad: l.cantidad, precio_unitario: l.venta.precio_unitario, descuento_porcentaje: l.venta.descuento_porcentaje, descuento_promocion: l.descuentoPromocion, exento: l.venta.exento,
          codigo_impuesto: l.venta.codigo_impuesto, tasa_impuesto: l.venta.tasa_impuesto,
        })),
        modo,
        // La de la venta: devolver después de un cambio de tasa revierte el IVA que se cobró.
        await tasaIva(q, hoyEnChile(venta.creada_en)),
      );
      const todoDeUnaVez = !previas.length && vendidas.every((v) => lineas.some((l) => l.linea === Number(v.linea) && Math.abs(l.cantidad - Number(v.cantidad)) < 1e-9));
      const codigoReferencia = todoDeUnaVez ? 1 : 3;

      // Venta a crédito: la nota de crédito rebaja primero el saldo pendiente; solo el exceso sobre lo ya cobrado se
      // devuelve en dinero.
      let aplicadoSaldo = 0;
      if (venta.condicion === 'credito' && venta.estado_cobro === 'pendiente') {
        aplicadoSaldo = Math.min(Number(venta.saldo), totales.total);
        const saldo = Number(venta.saldo) - aplicadoSaldo;
        await q(`UPDATE ventas SET saldo = $2::bigint, estado_cobro = CASE WHEN $2::bigint = 0 THEN 'pagada' ELSE estado_cobro END WHERE id = $1`, [ventaId, saldo]);
      }
      const [regla] = await q<{ limite: string }>(`SELECT devolucion_sin_autorizacion AS limite FROM tenants WHERE id = $1`, [s.tenantId]);
      const autorizadoPor = await exigirPermiso(q, s, 'devoluciones.crear', {
        valor: totales.total, referencia: d.id, mensaje: 'Este monto a devolver debe autorizarlo un encargado',
        libre: { limite: Number(regla.limite), por: 'en el día', usado: () => devueltoHoy(q, s) },
      });
      const devuelto = totales.total - aplicadoSaldo;

      let turnoId: string | null = null;
      if (d.medio === 'efectivo' && devuelto > 0) {
        if (!d.cajaId) throw new BadRequestException('Indica la caja de donde sale el efectivo');
        // FOR SHARE: espera a un cierre de turno en curso y no deja cerrarlo hasta que la devolución termine.
        const [turno] = await q<{ id: string }>(`SELECT id FROM turnos_caja WHERE caja_id = $1 AND estado = 'abierto' FOR SHARE`, [d.cajaId]);
        if (!turno) throw new ConflictException('La caja no tiene un turno abierto para devolver el efectivo');
        turnoId = turno.id;
      }

      await q(
        `INSERT INTO devoluciones (id, tenant_id, venta_id, cliente_id, codigo_referencia, motivo, total, reingresa_stock, medio, turno_id, usuario_id, aplicado_saldo, autorizado_por,
                                   impuesto_adicional, detalle_adicional)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [d.id, s.tenantId, ventaId, clienteId, codigoReferencia, d.motivo, totales.total, d.reingresaStock, d.medio, turnoId, s.usuarioId, aplicadoSaldo, autorizadoPor, totales.impuestoAdicional, JSON.stringify(totales.adicionales)],
      );
      if (d.reingresaStock) {
        // Todos los productos que reingresan (y los insumos de sus recetas), bloqueados juntos en orden de id.
        const conStock = lineas.filter((l) => l.venta.tipo !== 'servicio').map((l) => ({ salida: l.salida, productoId: l.venta.producto_id as string }));
        await bloquearProductos(q, await productosDeDevolucion(q, conStock));
      }
      for (const [i, l] of lineas.entries()) {
        await q(`INSERT INTO devolucion_lineas (tenant_id, devolucion_id, linea, cantidad, total, descuento_promocion) VALUES ($1,$2,$3,$4,$5,$6)`, [
          s.tenantId, d.id, l.linea, l.cantidad, modo === 'factura' ? totales.lineas[i].neto : totales.lineas[i].total, l.descuentoPromocion,
        ]);
        if (d.reingresaStock && l.venta.tipo !== 'servicio') {
          // Hito C8.2: un plato con receta reingresa los insumos que descontó, con el costo de la venta.
          const conReceta = await devolverInsumos(
            q,
            { tenantId: s.tenantId, sucursalId: venta.sucursal_id, devolucionId: d.id, motivo: `Devolución venta ${venta.numero}`, usuarioId: s.usuarioId },
            { linea: l.linea, salida: l.salida, cantidadVendida: Number(l.venta.cantidad), cantidadDevuelta: l.cantidad },
          );
          if (!conReceta) {
            await registrarMovimiento(q, {
              tenantId: s.tenantId, productoId: l.venta.producto_id, sucursalId: venta.sucursal_id, tipo: 'devolucion', cantidad: l.cantidad,
              motivo: `Devolución venta ${venta.numero}`, usuarioId: s.usuarioId, origen: { tipo: 'devolucion', id: d.id }, devuelveDe: l.salida.origen,
            });
          }
        }
      }
      await devolverVenta(q, s.tenantId, ventaId, d.id, lineas.map((l) => ({ lineaId: l.venta.contrato_linea_id as string | null, cantidad: l.cantidad })));
      await devolverSeries(
        q, { tenantId: s.tenantId, sucursalId: venta.sucursal_id, ventaId, devolucionId: d.id, usuarioId: s.usuarioId, reingresa: d.reingresaStock, motivo: d.motivo },
        lineas.map((l) => ({
          linea: l.linea, productoId: l.venta.producto_id, descripcion: l.venta.descripcion, cantidad: l.cantidad, quedaban: Number(l.venta.cantidad) - yaDevuelto(l.linea), series: l.series,
        })),
      );
      if (turnoId) {
        // El efectivo devuelto sale de la caja, redondeado a $10 como todo pago en efectivo.
        await q(`INSERT INTO movimientos_caja (tenant_id, turno_id, tipo, monto, motivo, usuario_id, devolucion_id) VALUES ($1,$2,'retiro',$3,$4,$5,$6)`, [
          s.tenantId, turnoId, redondearEfectivo(devuelto), `Devolución venta ${venta.numero}`, s.usuarioId, d.id,
        ]);
      }
      if (vendidas.every((v) => yaDevuelto(Number(v.linea)) + (lineas.find((l) => l.linea === Number(v.linea))?.cantidad ?? 0) >= Number(v.cantidad) - 1e-9)) anotarEvento(q, 'venta.anulada', ventaId);
      // Reverso de la venta por lo devuelto y del costo de lo que reingresa al stock.
      await contabilizar(q, s.tenantId, { tipo: 'devolucion', id: d.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'devolver',
        cambios: { devolucionId: d.id, total: totales.total, codigoReferencia, motivo: d.motivo, ...(autorizadoPor ? { autorizadoPor } : {}) }, ip: s.ip,
      });
      if (!original) return null;
      return this.facturacion.prepararDocumento(q, s.tenantId, { devolucionId: d.id, tipoDte: 61, total: totales.total, referenciaId: original.id });
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, d.id);
  }

  async obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [d] = await q<Record<string, any>>(`SELECT * FROM devoluciones WHERE id = $1`, [id]);
      if (!d) throw new NotFoundException('La devolución no existe');
      const [doc] = await q<Record<string, any>>(`SELECT id, tipo_dte, folio, estado, ultimo_error FROM documentos WHERE devolucion_id = $1`, [id]);
      return {
        id: d.id,
        ventaId: d.venta_id,
        total: Number(d.total),
        efectivoDevuelto: d.medio === 'efectivo' ? redondearEfectivo(Number(d.total) - Number(d.aplicado_saldo)) : null,
        aplicadoSaldo: Number(d.aplicado_saldo),
        medio: d.medio,
        codigoReferencia: d.codigo_referencia,
        documento: doc ? { id: doc.id, tipoDte: Number(doc.tipo_dte), folio: doc.folio === null ? null : Number(doc.folio), estado: doc.estado, error: doc.ultimo_error } : null,
      };
    });
  }

  /** Venta por número (o por la referencia SC-… de un comprobante sin conexión), con lo ya devuelto por línea, para armar la devolución. */
  async ventaPorNumero(s: Sesion, numero: number | string) {
    exigirAcceso(s);
    const [v] = await this.db.tx(s.tenantId, (q) => 
      typeof numero === 'number'
        ? q<{ id: string }>(`SELECT id FROM ventas WHERE numero = $1`, [numero])
        : q<{ id: string }>(`SELECT venta_id AS id FROM ventas_sin_conexion WHERE venta_id::text LIKE $1 ORDER BY recibida_en DESC LIMIT 1`, [`${numero.slice(3).toLowerCase()}-%`]),
    );
    if (!v) throw new NotFoundException(typeof numero === 'number' ? `No existe la venta N° ${numero}` : `No existe la venta ${numero}: puede que su caja todavía no la suba`);
    return this.ventas.obtener(s, v.id);
  }
}
