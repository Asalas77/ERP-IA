import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { LineaSchema, prepararLineas, siguiente, totalesDe, validarCliente } from './lineas';

export const CotizacionSchema = z.object({
  /** La sucursal sale de la caja donde se cotiza. */
  cajaId: z.string().uuid(),
  tipoDocumento: z.enum(['boleta', 'factura']).default('boleta'),
  clienteId: z.string().uuid().optional(),
  /** Días de vigencia de los precios. */
  validaDias: z.number().int().min(1).max(90).default(15),
  nota: z.string().trim().max(500).optional(),
  lineas: z.array(LineaSchema.omit({ modificadores: true, nota: true })).min(1).max(300),
});

export const ListarCotizacionesSchema = z.object({
  numero: z.coerce.number().int().positive().optional(),
  buscar: z.string().trim().max(80).optional(),
  estado: z.enum(['vigente', 'vendida', 'anulada']).optional(),
  limite: z.coerce.number().int().min(1).max(100).default(30),
});

@Injectable()
export class CotizacionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Guarda una cotización con los precios de hoy, que se respetan al venderla mientras esté vigente. */
  crear(s: Sesion, d: z.infer<typeof CotizacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [caja] = await q<{ sucursal_id: string }>(`SELECT sucursal_id FROM cajas WHERE id = $1 AND activa`, [d.cajaId]);
      if (!caja) throw new BadRequestException('La caja no existe o está inactiva');
      const lineas = await prepararLineas(q, s, d.lineas.map((l) => ({ ...l, modificadores: [] })));
      await validarCliente(q, d.tipoDocumento, d.clienteId);
      const totales = totalesDe(lineas, d.tipoDocumento);
      const numero = await siguiente(q, s.tenantId, 'cotizacion');
      const [c] = await q<{ id: string }>(
        `INSERT INTO cotizaciones (tenant_id, numero, sucursal_id, vendedor_id, cliente_id, tipo_documento, valida_hasta, descuento, neto, exento, iva, total, nota)
         VALUES ($1,$2,$3,$4,$5,$6,(now() AT TIME ZONE 'America/Santiago')::date + $7::int,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          s.tenantId, numero, caja.sucursal_id, s.usuarioId, d.clienteId ?? null, d.tipoDocumento, d.validaDias,
          totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, d.nota ?? null,
        ],
      );
      await q(
        `INSERT INTO cotizacion_lineas (tenant_id, cotizacion_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento)
         SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.pct, x.descuento, x.total, x.exento
           FROM jsonb_to_recordset($3::jsonb)
             AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, pct numeric, descuento bigint, total bigint, exento boolean)`,
        [
          s.tenantId,
          c.id,
          JSON.stringify(
            lineas.map((l, i) => ({
              linea: i + 1, producto_id: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio,
              pct: l.descuentoPorcentaje, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.producto.exento,
            })),
          ),
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cotizacion', entidadId: c.id, accion: 'crear', cambios: { numero, total: totales.total }, ip: s.ip,
      });
      return this.obtenerEn(q, c.id);
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarCotizacionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT co.id, co.numero, co.estado, co.total, co.valida_hasta::text AS valida_hasta, co.creada_en, co.tipo_documento,
                co.valida_hasta < (now() AT TIME ZONE 'America/Santiago')::date AS vencida,
                cl.razon_social, u.nombre AS vendedor
           FROM cotizaciones co LEFT JOIN clientes cl ON cl.id = co.cliente_id JOIN usuarios u ON u.id = co.vendedor_id
          WHERE ($1::bigint IS NULL OR co.numero = $1)
            AND ($2::text IS NULL OR cl.razon_social ILIKE '%' || $2 || '%')
            AND ($3::text IS NULL OR co.estado = $3)
          ORDER BY co.creada_en DESC LIMIT $4`,
        [f.numero ?? null, f.buscar || null, f.estado ?? null, f.limite],
      );
      return filas.map((c) => ({
        id: c.id, numero: Number(c.numero), estado: c.estado, vencida: c.vencida, total: Number(c.total), validaHasta: c.valida_hasta,
        creadaEn: c.creada_en, tipoDocumento: c.tipo_documento, cliente: c.razon_social, vendedor: c.vendedor,
      }));
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  anular(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ estado: string }>(`SELECT estado FROM cotizaciones WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('La cotización no existe');
      if (c.estado !== 'vigente') throw new ConflictException(`La cotización ya está ${c.estado}`);
      await q(`UPDATE cotizaciones SET estado = 'anulada' WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cotizacion', entidadId: id, accion: 'anular', cambios: {}, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  private async obtenerEn(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(
      `SELECT co.*, co.valida_hasta::text AS valida_hasta, co.valida_hasta < (now() AT TIME ZONE 'America/Santiago')::date AS vencida, u.nombre AS vendedor, su.nombre AS sucursal,
              su.direccion AS sucursal_direccion, v.numero AS venta_numero
         FROM cotizaciones co JOIN usuarios u ON u.id = co.vendedor_id JOIN sucursales su ON su.id = co.sucursal_id
         LEFT JOIN ventas v ON v.id = co.venta_id
        WHERE co.id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('La cotización no existe');
    const lineas = await q<Record<string, any>>(`SELECT * FROM cotizacion_lineas WHERE cotizacion_id = $1 ORDER BY linea`, [id]);
    const [cliente] = c.cliente_id
      ? await q<Record<string, any>>(`SELECT id, rut, dv, razon_social, giro, direccion, comuna, ciudad, email, telefono FROM clientes WHERE id = $1`, [c.cliente_id])
      : [];
    return {
      id: c.id,
      numero: Number(c.numero),
      estado: c.estado,
      vencida: c.vencida,
      tipoDocumento: c.tipo_documento,
      validaHasta: c.valida_hasta,
      creadaEn: c.creada_en,
      vendedor: c.vendedor,
      sucursal: { nombre: c.sucursal, direccion: c.sucursal_direccion },
      nota: c.nota,
      venta: c.venta_id ? { id: c.venta_id, numero: Number(c.venta_numero) } : null,
      cliente: cliente
        ? {
            id: cliente.id, rut: cliente.rut === null ? null : `${cliente.rut}-${cliente.dv}`, razonSocial: cliente.razon_social, giro: cliente.giro, direccion: cliente.direccion,
            comuna: cliente.comuna, ciudad: cliente.ciudad, email: cliente.email, telefono: cliente.telefono,
          }
        : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento,
      })),
      totales: { descuento: Number(c.descuento), neto: Number(c.neto), exento: Number(c.exento), iva: Number(c.iva), total: Number(c.total) },
    };
  }
}
