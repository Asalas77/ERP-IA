import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { LineaPreparada, LineaSchema, prepararLineas, PreciosCotizados, siguiente, totalesDe, validarCliente } from './lineas';
import { contratosDeLineas } from '../contratos/vigentes';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';

export const CotizacionSchema = z.object({
  /** La sucursal sale de la caja donde se cotiza. */
  cajaId: z.string().uuid(),
  tipoDocumento: z.enum(['boleta', 'factura']).default('boleta'),
  clienteId: z.string().uuid().optional(),
  /** Días de vigencia de los precios; sin él, los de la configuración de la empresa. */
  validaDias: z.number().int().min(1).max(90).optional(),
  nota: z.string().trim().max(500).optional(),
  lineas: z.array(LineaSchema.omit({ modificadores: true, nota: true, series: true })).min(1).max(300),
});

export const ListarCotizacionesSchema = z.object({
  numero: z.coerce.number().int().positive().optional(),
  buscar: z.string().trim().max(80).optional(),
  estado: z.enum(['vigente', 'pedida', 'vendida', 'anulada']).optional(),
  limite: z.coerce.number().int().min(1).max(100).default(30),
});

const yaEsta = (estado: string) => `ya está ${estado === 'pedida' ? 'en un pedido' : estado}`;

/** Bloquea la cotización que se va a vender o a tomar en un pedido. Falla si ya se usó, se anuló o venció. */
export async function bloquearCotizacion(q: Q, id: string) {
  const [c] = await q<Record<string, any>>(
    `SELECT *, valida_hasta < (now() AT TIME ZONE 'America/Santiago')::date AS vencida FROM cotizaciones WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!c) throw new BadRequestException('La cotización no existe');
  if (c.estado !== 'vigente') throw new ConflictException(`La cotización N° ${c.numero} ${yaEsta(c.estado)}`);
  if (c.vencida) throw new ConflictException(`La cotización N° ${c.numero} está vencida: hazla de nuevo con los precios de hoy`);
  return c;
}

/** Los precios ofrecidos en una cotización, por producto. */
export async function preciosCotizados(q: Q, id: string): Promise<PreciosCotizados> {
  const lineas = await q<{ producto_id: string; cantidad: string; precio_unitario: string; descuento_porcentaje: string; lista_precio_id: string | null; promocion_id: string | null; promocion_nombre: string | null; contrato_linea_id: string | null }>(
    `SELECT producto_id, cantidad, precio_unitario, descuento_porcentaje, lista_precio_id, promocion_id, promocion_nombre, contrato_linea_id FROM cotizacion_lineas WHERE cotizacion_id = $1 ORDER BY linea`,
    [id],
  );
  const precios: PreciosCotizados = new Map();
  for (const l of lineas) {
    const previo = precios.get(l.producto_id);
    if (l.contrato_linea_id) {
      // Un producto partido por el contrato tiene dos líneas: la de contrato y la de precio normal.
      const antes = previo?.contrato?.cantidad ?? 0;
      precios.set(l.producto_id, {
        ...previo, descuentoPorcentaje: previo?.descuentoPorcentaje ?? Number(l.descuento_porcentaje),
        contrato: { lineaId: l.contrato_linea_id, precio: Number(l.precio_unitario), cantidad: antes + Number(l.cantidad), descuentoPorcentaje: Number(l.descuento_porcentaje) },
      });
    } else {
      precios.set(l.producto_id, {
        contrato: previo?.contrato, precio: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje), listaId: l.lista_precio_id,
        promocion: l.promocion_id ? { id: l.promocion_id, nombre: l.promocion_nombre ?? '' } : null,
      });
    }
  }
  return precios;
}

/** Guarda una cotización con sus líneas ya preparadas. La usan el mesón y el servicio técnico. */
export async function crearCotizacion(
  q: Q, s: Sesion, d: { sucursalId: string; clienteId?: string | null; tipoDocumento: 'boleta' | 'factura'; validaDias: number; nota?: string; lineas: LineaPreparada[] },
): Promise<{ id: string; numero: number; total: number }> {
  const { lineas } = d;
  const totales = totalesDe(lineas, d.tipoDocumento, await tasaIva(q));
  const numero = await siguiente(q, s.tenantId, 'cotizacion');
  const [c] = await q<{ id: string }>(
    `INSERT INTO cotizaciones (tenant_id, numero, sucursal_id, vendedor_id, cliente_id, tipo_documento, valida_hasta, descuento, neto, exento, iva, total, nota, impuesto_adicional)
     VALUES ($1,$2,$3,$4,$5,$6,(now() AT TIME ZONE 'America/Santiago')::date + $7::int,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [
      s.tenantId, numero, d.sucursalId, s.usuarioId, d.clienteId ?? null, d.tipoDocumento, d.validaDias,
      totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, d.nota ?? null, totales.impuestoAdicional,
    ],
  );
  await q(
    `INSERT INTO cotizacion_lineas (tenant_id, cotizacion_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento,
                                    precio_base, lista_precio_id, promocion_id, promocion_nombre, contrato_linea_id)
     SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.pct, x.descuento, x.total, x.exento,
            x.precio_base, x.lista_id, x.promocion_id, x.promocion_nombre, x.contrato_linea_id
       FROM jsonb_to_recordset($3::jsonb)
         AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, pct numeric, descuento bigint, total bigint, exento boolean,
              precio_base bigint, lista_id uuid, promocion_id uuid, promocion_nombre text, contrato_linea_id uuid)`,
    [
      s.tenantId,
      c.id,
      JSON.stringify(
        lineas.map((l, i) => ({
          linea: i + 1, producto_id: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio,
          pct: l.descuentoPorcentaje, descuento: totales.lineas[i].descuento, total: totales.lineas[i].total, exento: l.producto.exento,
          precio_base: l.precioBase, lista_id: l.listaId, promocion_id: l.promocion?.id ?? null, promocion_nombre: l.promocion?.nombre ?? null, contrato_linea_id: l.contratoLineaId,
        })),
      ),
    ],
  );
  return { id: c.id, numero, total: totales.total };
}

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
      // Precio por unidad: al vender la cotización pueden llevar solo una parte (y las de "lleva N, paga M" no se cotizan).
      const lineas = await prepararLineas(q, s, d.lineas.map((l) => ({ ...l, modificadores: [] })), {
        sucursalId: caja.sucursal_id, clienteId: d.clienteId, modo: 'unitario',
      });
      await validarCliente(q, d.tipoDocumento, d.clienteId);
      const c = await crearCotizacion(q, s, { ...d, validaDias: d.validaDias ?? (await parametros(q)).cotizacionDias, sucursalId: caja.sucursal_id, lineas });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cotizacion', entidadId: c.id, accion: 'crear', cambios: { numero: c.numero, total: c.total }, ip: s.ip,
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
      if (c.estado !== 'vigente') throw new ConflictException(`La cotización ${yaEsta(c.estado)}`);
      await q(`UPDATE cotizaciones SET estado = 'anulada' WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cotizacion', entidadId: id, accion: 'anular', cambios: {}, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  async obtenerEn(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(
      `SELECT co.*, co.valida_hasta::text AS valida_hasta, co.valida_hasta < (now() AT TIME ZONE 'America/Santiago')::date AS vencida, u.nombre AS vendedor, su.nombre AS sucursal,
              su.direccion AS sucursal_direccion, v.numero AS venta_numero, p.id AS pedido_id, p.numero AS pedido_numero
         FROM cotizaciones co JOIN usuarios u ON u.id = co.vendedor_id JOIN sucursales su ON su.id = co.sucursal_id
         LEFT JOIN ventas v ON v.id = co.venta_id
         LEFT JOIN pedidos p ON p.cotizacion_id = co.id AND p.estado <> 'anulado'
        WHERE co.id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('La cotización no existe');
    const lineas = await q<Record<string, any>>(`SELECT * FROM cotizacion_lineas WHERE cotizacion_id = $1 ORDER BY linea`, [id]);
    const contratos = await contratosDeLineas(q, lineas.map((l) => l.contrato_linea_id));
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
      pedido: c.pedido_id ? { id: c.pedido_id as string, numero: Number(c.pedido_numero) } : null,
      cliente: cliente
        ? {
            id: cliente.id, rut: cliente.rut === null ? null : `${cliente.rut}-${cliente.dv}`, razonSocial: cliente.razon_social, giro: cliente.giro, direccion: cliente.direccion,
            comuna: cliente.comuna, ciudad: cliente.ciudad, email: cliente.email, telefono: cliente.telefono,
          }
        : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento,
        precioBase: l.precio_base === null ? null : Number(l.precio_base),
        promocion: l.promocion_id ? { id: l.promocion_id as string, nombre: (l.promocion_nombre ?? '') as string } : null,
        contrato: contratos.get(l.contrato_linea_id) ?? null,
      })),
      totales: { descuento: Number(c.descuento), neto: Number(c.neto), exento: Number(c.exento), iva: Number(c.iva), impuestoAdicional: Number(c.impuesto_adicional), total: Number(c.total) },
    };
  }
}
