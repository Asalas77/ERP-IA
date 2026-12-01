import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularCobro, calcularTotales, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { tienePermiso } from '../permisos/catalogo';
import { FacturacionService } from '../facturacion/facturacion.service';
import { tipoDte } from '../facturacion/mapeo';
import { registrarMovimiento } from '../stock/movimientos';

export const VentaSchema = z.object({
  /** UUID generado por el POS: si la venta se reenvía, no se duplica. */
  id: z.string().uuid(),
  cajaId: z.string().uuid(),
  tipoDocumento: z.enum(['boleta', 'factura']).default('boleta'),
  /** Obligatorio en factura; opcional en boleta. */
  clienteId: z.string().uuid().optional(),
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(),
        cantidad: z.number().positive().max(1_000_000),
        descuentoPorcentaje: z.number().min(0).max(100).default(0),
      }),
    )
    .min(1)
    .max(300),
  pagos: z
    .array(
      z.object({
        medio: z.enum(['efectivo', 'debito', 'credito', 'transferencia']),
        monto: z.number().int().positive().max(1_000_000_000),
        recibido: z.number().int().positive().max(1_000_000_000).optional(),
        referencia: z.string().trim().max(60).optional(),
      }),
    )
    .max(6),
});

interface FilaProductoVenta {
  id: string;
  nombre: string;
  tipo: string;
  unidad: string;
  precio: string;
  exento: boolean;
  activo: boolean;
}

const pesos = (n: number) => `$${n.toLocaleString('es-CL')}`;

@Injectable()
export class VentasService {
  constructor(
    private readonly db: DbService,
    private readonly facturacion: FacturacionService,
  ) {}

  /**
   * Registra una venta pagada: recalcula precios y totales desde la base (nunca confía en los del POS), valida los
   * pagos con el redondeo del efectivo, descuenta el stock en el kardex y la deja en el turno abierto de la caja.
   * Si la empresa tiene facturación electrónica, deja la boleta o factura por emitir en la misma transacción y,
   * ya confirmada la venta, intenta emitirla de inmediato para imprimirla con su folio.
   */
  async registrar(s: Sesion, d: z.infer<typeof VentaSchema>) {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      const [repetida] = await q(`SELECT 1 FROM ventas WHERE id = $1`, [d.id]);
      if (repetida) return null;

      const [turno] = await q<{ id: string; sucursal_id: string }>(
        `SELECT t.id, c.sucursal_id FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.caja_id = $1 AND t.estado = 'abierto'`,
        [d.cajaId],
      );
      if (!turno) throw new ConflictException('La caja no tiene un turno abierto');

      const [empresa] = await q<{ tope_descuento: string }>(`SELECT tope_descuento FROM tenants WHERE id = $1`, [s.tenantId]);
      const tope = Number(empresa.tope_descuento);
      const maximo = Math.max(...d.lineas.map((l) => l.descuentoPorcentaje));
      if (maximo > 0 && !tienePermiso(s, 'descuentos.aplicar')) throw new ForbiddenException('No tienes permiso para aplicar descuentos');
      if (maximo > tope && !tienePermiso(s, 'descuentos.sobre_tope')) {
        throw new ForbiddenException(`El descuento supera el tope de ${tope} %: debe aplicarlo un encargado`);
      }

      const ids = [...new Set(d.lineas.map((l) => l.productoId))];
      const productos = new Map(
        (await q<FilaProductoVenta>(`SELECT id, nombre, tipo, unidad, precio, exento, activo FROM productos WHERE id = ANY($1::uuid[])`, [ids])).map((p) => [p.id, p]),
      );
      const lineas = d.lineas.map((l) => {
        const p = productos.get(l.productoId);
        if (!p) throw new BadRequestException('Uno de los productos no existe');
        if (!p.activo) throw new BadRequestException(`${p.nombre} está inactivo`);
        if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) {
          throw new BadRequestException(`${p.nombre} se vende por unidades: la cantidad debe ser entera`);
        }
        return { ...l, producto: p };
      });

      if (d.tipoDocumento === 'factura' && !d.clienteId) throw new BadRequestException('Para emitir una factura, elige el cliente');
      if (d.clienteId) {
        const [cliente] = await q<{ giro: string | null; direccion: string | null; comuna: string | null }>(`SELECT giro, direccion, comuna FROM clientes WHERE id = $1`, [d.clienteId]);
        if (!cliente) throw new BadRequestException('El cliente no existe');
        if (d.tipoDocumento === 'factura' && !(cliente.giro && cliente.direccion && cliente.comuna)) {
          throw new BadRequestException('Para facturar, el cliente necesita giro, dirección y comuna');
        }
      }

      const totales = calcularTotales(
        lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: Number(l.producto.precio), descuentoPorcentaje: l.descuentoPorcentaje, exento: l.producto.exento })),
        d.tipoDocumento,
      );

      const efectivo = d.pagos.filter((p) => p.medio === 'efectivo');
      if (efectivo.length > 1) throw new BadRequestException('Indica el efectivo en un solo pago');
      d.pagos.forEach((p) => {
        if (p.medio !== 'efectivo' && p.recibido !== undefined) throw new BadRequestException('Solo el efectivo lleva monto recibido');
      });
      const sinEfectivo = d.pagos.filter((p) => p.medio !== 'efectivo').reduce((t, p) => t + p.monto, 0);
      if (sinEfectivo > totales.total) throw new BadRequestException(`Los pagos con tarjeta o transferencia superan el total de ${pesos(totales.total)}`);
      const cobro = calcularCobro(totales.total, sinEfectivo);
      if (cobro.efectivoACobrar > 0) {
        if (!efectivo.length) throw new BadRequestException(`Falta pagar ${pesos(cobro.efectivoExacto)}`);
        if (efectivo[0].monto !== cobro.efectivoACobrar) {
          throw new BadRequestException(`El pago en efectivo debe ser de ${pesos(cobro.efectivoACobrar)} (redondeado a $10)`);
        }
        if ((efectivo[0].recibido ?? efectivo[0].monto) < efectivo[0].monto) throw new BadRequestException('El efectivo recibido no alcanza');
      } else if (efectivo.length) {
        throw new BadRequestException('La venta ya está pagada con los otros medios: quita el efectivo');
      }
      // Cuando el redondeo a $10 deja el efectivo en cero, la diferencia (de 1 a 5 pesos) se descuenta en la caja.
      const redondeo = cobro.redondeo;

      const [{ valor: numero }] = await q<{ valor: string }>(
        `INSERT INTO correlativos (tenant_id, nombre, valor) VALUES ($1, 'venta', 1)
         ON CONFLICT (tenant_id, nombre) DO UPDATE SET valor = correlativos.valor + 1 RETURNING valor`,
        [s.tenantId],
      );
      await q(
        `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, caja_id, turno_id, vendedor_id, tipo_documento, descuento, neto, exento, iva, total, redondeo, cliente_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [d.id, s.tenantId, numero, turno.sucursal_id, d.cajaId, turno.id, s.usuarioId, d.tipoDocumento, totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, redondeo, d.clienteId ?? null],
      );
      await q(
        `INSERT INTO venta_lineas (tenant_id, venta_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento)
         SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.pct, x.descuento, x.total, x.exento
           FROM jsonb_to_recordset($3::jsonb)
             AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, pct numeric, descuento bigint, total bigint, exento boolean)`,
        [
          s.tenantId,
          d.id,
          JSON.stringify(
            lineas.map((l, i) => ({
              linea: i + 1, producto_id: l.productoId, descripcion: l.producto.nombre, cantidad: l.cantidad, precio: Number(l.producto.precio),
              pct: l.descuentoPorcentaje, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.producto.exento,
            })),
          ),
        ],
      );
      for (const p of d.pagos) {
        const recibido = p.medio === 'efectivo' ? (p.recibido ?? p.monto) : null;
        await q(`INSERT INTO pagos (tenant_id, venta_id, medio, monto, recibido, vuelto, referencia) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          s.tenantId, d.id, p.medio, p.monto, recibido, recibido === null ? null : recibido - p.monto, p.referencia ?? null,
        ]);
      }
      for (const l of lineas) {
        if (l.producto.tipo === 'servicio') continue;
        await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: turno.sucursal_id, tipo: 'venta', cantidad: -l.cantidad,
          motivo: `Venta ${numero}`, usuarioId: s.usuarioId, origen: { tipo: 'venta', id: d.id },
        });
      }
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

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  private async obtenerEn(q: Q, id: string) {
    const [v] = await q<Record<string, any>>(
      `SELECT v.*, u.nombre AS vendedor, c.nombre AS caja, su.nombre AS sucursal
         FROM ventas v JOIN usuarios u ON u.id = v.vendedor_id JOIN cajas c ON c.id = v.caja_id JOIN sucursales su ON su.id = v.sucursal_id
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
    const [cliente] = v.cliente_id ? await q<Record<string, any>>(`SELECT id, rut, dv, razon_social FROM clientes WHERE id = $1`, [v.cliente_id]) : [];
    return {
      id: v.id,
      numero: Number(v.numero),
      tipoDocumento: v.tipo_documento,
      estado: v.estado,
      creadaEn: v.creada_en,
      caja: v.caja,
      sucursal: v.sucursal,
      vendedor: v.vendedor,
      turnoId: v.turno_id,
      cliente: cliente ? { id: cliente.id, rut: `${cliente.rut}-${cliente.dv}`, razonSocial: cliente.razon_social } : null,
      documento: documento
        ? { id: documento.id, tipoDte: Number(documento.tipo_dte), folio: documento.folio === null ? null : Number(documento.folio), estado: documento.estado, error: documento.ultimo_error }
        : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea),
        devuelta: Number(devueltas.find((x) => Number(x.linea) === Number(l.linea))?.cantidad ?? 0),
        productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento,
      })),
      totales: { descuento: Number(v.descuento), neto: Number(v.neto), exento: Number(v.exento), iva: Number(v.iva), total: Number(v.total) },
      redondeo: Number(v.redondeo),
      totalCobrado: Number(v.total) + Number(v.redondeo),
      pagos: pagos.map((p) => ({
        medio: p.medio, monto: Number(p.monto), recibido: p.recibido === null ? null : Number(p.recibido), vuelto: p.vuelto === null ? null : Number(p.vuelto), referencia: p.referencia,
      })),
    };
  }
}
