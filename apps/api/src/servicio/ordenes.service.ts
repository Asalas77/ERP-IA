import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularTotales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { crearCotizacion } from '../caja/cotizaciones.service';
import { LineaEntrada, prepararLineas, PreciosCotizados, siguiente, validarCliente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { parcial } from '../comun/parcial';
import { contabilizar } from '../contabilidad/automaticos';
import { registrarMovimientos } from '../stock/movimientos';
import { productosConSeries } from '../stock/series';

const ABIERTOS = ['recibida', 'por_aprobar', 'en_reparacion', 'lista'] as const;
const ESTADOS = [...ABIERTOS, 'entregada', 'anulada'] as const;
/** Días que se respetan los precios de una orden enviada a la caja. */
const VIGENCIA_COBRO = 30;

const texto = (max: number) => z.string().trim().max(max);
const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida').refine((f) => !Number.isNaN(Date.parse(f)) && new Date(f).toISOString().startsWith(f), 'Fecha inválida');

const DatosSchema = z.object({
  clienteId: z.string().uuid().nullable(),
  contacto: texto(120).min(2, 'Indica quién deja el equipo'),
  telefono: texto(30).nullable(),
  equipo: texto(200).min(2, 'Indica qué equipo es'),
  numeroSerie: texto(60).toUpperCase().nullable(),
  /** El número de serie vendido aquí, para conocer su garantía. */
  serieId: z.string().uuid().nullable(),
  accesorios: texto(300).nullable(),
  problema: texto(1000).min(3, 'Describe el problema'),
  enGarantia: z.boolean(),
  tecnicoId: z.string().uuid().nullable(),
  comprometidaPara: Fecha.nullable(),
});
export const OrdenServicioSchema = parcial(DatosSchema).extend({ sucursalId: z.string().uuid(), contacto: DatosSchema.shape.contacto, equipo: DatosSchema.shape.equipo, problema: DatosSchema.shape.problema });
export const EditarOrdenServicioSchema = parcial(DatosSchema.extend({ diagnostico: texto(2000).nullable() }));
export const LineasServicioSchema = z.object({
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(),
        cantidad: z.number().positive().max(1_000_000),
        /** Quién lo paga: el cliente, o la empresa por la garantía. */
        cubre: z.enum(['cliente', 'garantia']).default('cliente'),
        /** Precio con IVA. Solo para servicios (mano de obra): un repuesto usa su precio de venta. */
        precio: z.number().int().min(0).max(1_000_000_000).optional(),
      }),
    )
    .max(100),
});
export const EstadoServicioSchema = z.object({ estado: z.enum(ABIERTOS), nota: texto(500).optional() });
export const CobrarServicioSchema = z.object({ tipoDocumento: z.enum(['boleta', 'factura']).default('boleta') });
export const EntregarServicioSchema = z.object({
  resultado: z.enum(['reparado', 'sin_reparar']),
  /** Quién lo retira. Si no se indica, quien lo dejó. */
  entregadaA: texto(120).optional(),
  nota: texto(500).optional(),
});
export const AnularServicioSchema = z.object({ motivo: texto(500).min(3, 'Indica el motivo') });
export const ListarServicioSchema = z.object({
  /** N° de orden, contacto, cliente, teléfono, equipo o número de serie. */
  buscar: texto(80).optional(),
  /** `abiertas` son todas las que no se han entregado ni anulado. */
  estado: z.enum(['abiertas', ...ESTADOS]).optional(),
  tecnicoId: z.string().uuid().optional(),
  serieId: z.string().uuid().optional(),
  atrasadas: z.enum(['true', 'false']).optional(),
  limite: z.coerce.number().int().min(1).max(100).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

type Datos = z.infer<typeof EditarOrdenServicioSchema>;
const COLUMNAS: Record<keyof Datos, string> = {
  clienteId: 'cliente_id', contacto: 'contacto', telefono: 'telefono', equipo: 'equipo', numeroSerie: 'numero_serie', serieId: 'serie_id', accesorios: 'accesorios',
  problema: 'problema', enGarantia: 'en_garantia', tecnicoId: 'tecnico_id', comprometidaPara: 'comprometida_para', diagnostico: 'diagnostico',
};

const VENCIDA = `co.valida_hasta < (now() AT TIME ZONE 'America/Santiago')::date`;
const ORDEN_SQL = `
  SELECT o.*, su.nombre AS sucursal, su.direccion AS sucursal_direccion, cl.razon_social, t.nombre AS tecnico, u.nombre AS recibida_por,
         x.numero AS serie, x.garantia_hasta, x.producto_id AS serie_producto_id, v0.numero AS serie_venta,
         co.numero AS cotizacion_numero, co.estado AS cotizacion_estado, ${VENCIDA} AS cotizacion_vencida, co.venta_id, v.numero AS venta_numero
    FROM ordenes_servicio o
    JOIN sucursales su ON su.id = o.sucursal_id
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN usuarios t ON t.id = o.tecnico_id
    LEFT JOIN usuarios u ON u.id = o.creada_por
    LEFT JOIN series x ON x.id = o.serie_id
    LEFT JOIN ventas v0 ON v0.id = x.venta_id
    LEFT JOIN cotizaciones co ON co.id = o.cotizacion_id
    LEFT JOIN ventas v ON v.id = co.venta_id`;

/** En qué va el cobro. Una cotización anulada o vencida ya no cuenta: hay que enviarla de nuevo. */
type Cobro = 'sin_cobro' | 'por_enviar' | 'en_caja' | 'cobrada';
const cobroDe = (o: Record<string, any>, total: number): Cobro =>
  o.cotizacion_estado === 'vendida' || o.cotizacion_estado === 'pedida' ? 'cobrada'
    : o.cotizacion_estado === 'vigente' && !o.cotizacion_vencida ? 'en_caja'
      : total > 0 ? 'por_enviar' : 'sin_cobro';

const numeroDe = (o: Record<string, any>) => `orden de servicio N° ${o.numero}`;

@Injectable()
export class ServicioTecnicoService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  crear(s: Sesion, { sucursalId, ...d }: z.infer<typeof OrdenServicioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [sucursal] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [sucursalId]);
      if (!sucursal?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
      const datos = await this.validarDatos(q, d);
      const numero = await siguiente(q, s.tenantId, 'orden_servicio');
      const claves = Object.keys(datos) as (keyof Datos)[];
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO ordenes_servicio (tenant_id, numero, sucursal_id, creada_por, ${claves.map((c) => COLUMNAS[c]).join(', ')})
         VALUES ($1, $2, $3, $4, ${claves.map((_, i) => `$${i + 5}`).join(', ')}) RETURNING id`,
        [s.tenantId, numero, sucursalId, s.usuarioId, ...claves.map((c) => datos[c])],
      );
      await this.anotar(q, s, id, 'recibida');
      await this.auditar(q, s, id, 'crear', { numero, equipo: datos.equipo });
      return this.leer(q, id);
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarServicioSchema>) {
    const patron = f.buscar ? `%${f.buscar.toLowerCase().replace(/[\\%_]/g, '\\$&')}%` : null;
    const numero = f.buscar && /^\d{1,12}$/.test(f.buscar) ? Number(f.buscar) : null;
    const params = [
      patron, numero, !f.estado ? null : f.estado === 'abiertas' ? [...ABIERTOS] : [f.estado], f.tecnicoId ?? null, f.serieId ?? null, f.atrasadas === 'true', hoyEnChile(),
    ];
    const donde = `($1::text IS NULL OR o.numero = $2::bigint OR lower(o.contacto) LIKE $1 OR lower(o.equipo) LIKE $1 OR o.telefono LIKE $1 OR lower(o.numero_serie) LIKE $1
                    OR lower(cl.razon_social) LIKE $1)
               AND ($3::text[] IS NULL OR o.estado = ANY($3)) AND ($4::uuid IS NULL OR o.tecnico_id = $4) AND ($5::uuid IS NULL OR o.serie_id = $5)
               AND (NOT $6::boolean OR (o.comprometida_para < $7::date AND o.estado IN ('recibida', 'por_aprobar', 'en_reparacion')))`;
    return this.db.tx(s.tenantId, async (q) => {
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM ordenes_servicio o LEFT JOIN clientes cl ON cl.id = o.cliente_id WHERE ${donde}`, params);
      const filas = await q<Record<string, any>>(`${ORDEN_SQL} WHERE ${donde} ORDER BY o.creada_en DESC, o.id LIMIT $8 OFFSET $9`, [...params, f.limite, f.desde]);
      const totales = await this.totalesDe(q, filas.map((o) => o.id));
      return { total, datos: filas.map((o) => resumen(o, totales.get(o.id) ?? 0)) };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.leer(q, id));
  }

  /** A quién se le puede asignar una orden: las personas activas de la empresa. */
  tecnicos(s: Sesion) {
    return this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string }>(
        `SELECT u.id, u.nombre FROM membresias m JOIN usuarios u ON u.id = m.usuario_id WHERE m.tenant_id = $1 AND m.activa AND u.activo ORDER BY u.nombre, u.id`,
        [s.tenantId],
      ),
    );
  }

  editar(s: Sesion, id: string, d: Datos) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      const datos = await this.validarDatos(q, d, o);
      const claves = Object.keys(datos) as (keyof Datos)[];
      // El cobro ya enviado va a nombre del cliente que tenía la orden.
      if (datos.clienteId !== undefined && datos.clienteId !== o.cliente_id) await this.exigirSinCobro(q, o, 'cambiar el cliente');
      if (claves.length) {
        await q(`UPDATE ordenes_servicio SET ${claves.map((c, i) => `${COLUMNAS[c]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...claves.map((c) => datos[c])]);
        await this.auditar(q, s, id, 'editar', { numero: Number(o.numero), campos: claves });
      }
      return this.leer(q, id);
    });
  }

  /** Reemplaza los repuestos y la mano de obra. Un repuesto usa su precio de venta; un servicio, el que se indique. */
  guardarLineas(s: Sesion, id: string, { lineas }: z.infer<typeof LineasServicioSchema>) {
    if (new Set(lineas.map((l) => `${l.cubre} ${l.productoId}`)).size !== lineas.length) throw new BadRequestException('Hay un producto repetido: suma sus cantidades en una sola línea');
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      await this.exigirSinCobro(q, o, 'cambiar los repuestos');
      const conSerie = await productosConSeries(q, lineas.filter((l) => l.cubre === 'garantia').map((l) => l.productoId));
      if (conSerie.size) {
        throw new BadRequestException('Un equipo con número de serie no sale como repuesto en garantía: para cambiarlo por otro, registra la devolución del vendido y vende el nuevo');
      }
      const preparadas = await this.preparar(q, s, o, lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, descuentoPorcentaje: 0, modificadores: [] })));
      const filas = lineas.map((l, i) => {
        const p = preparadas[i];
        const servicio = p.producto.tipo === 'servicio';
        if (l.precio !== undefined && !servicio && l.cubre === 'cliente' && l.precio !== p.precio) {
          throw new BadRequestException(`${p.producto.nombre} se cobra a su precio de venta: solo la mano de obra lleva un precio propio`);
        }
        // Vendido en cero no pasaría por la caja, y nadie lo sacaría del stock.
        if (!servicio && l.cubre === 'cliente' && p.precio === 0) throw new BadRequestException(`${p.producto.nombre} no tiene precio: ponle uno en su ficha, o márcalo como cubierto por la garantía`);
        const propio = servicio && l.precio !== undefined;
        return {
          linea: i + 1, producto_id: l.productoId, descripcion: p.descripcion, cantidad: l.cantidad, cubre: l.cubre,
          precio: l.cubre === 'garantia' ? 0 : propio ? l.precio : p.precio, pct: l.cubre === 'garantia' || propio ? 0 : p.descuentoPorcentaje,
        };
      });
      await q(`DELETE FROM orden_servicio_lineas WHERE orden_id = $1`, [id]);
      await q(
        `INSERT INTO orden_servicio_lineas (tenant_id, orden_id, linea, producto_id, descripcion, cantidad, cubre, precio_unitario, descuento_porcentaje)
         SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.cubre, x.precio, x.pct
           FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, cubre text, precio bigint, pct numeric)`,
        [s.tenantId, id, JSON.stringify(filas)],
      );
      await this.auditar(q, s, id, 'editar_lineas', { numero: Number(o.numero), lineas: filas.map(({ descripcion, cantidad, cubre, precio }) => ({ descripcion, cantidad, cubre, precio })) });
      return this.leer(q, id);
    });
  }

  cambiarEstado(s: Sesion, id: string, d: z.infer<typeof EstadoServicioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      if (o.estado === d.estado && !d.nota) return this.leer(q, id);
      if (o.estado !== d.estado) await q(`UPDATE ordenes_servicio SET estado = $2 WHERE id = $1`, [id, d.estado]);
      await this.anotar(q, s, id, d.estado, d.nota);
      await this.auditar(q, s, id, 'cambiar_estado', { numero: Number(o.numero), estado: { antes: o.estado, despues: d.estado } });
      return this.leer(q, id);
    });
  }

  /** Deja lo que paga el cliente como una cotización, para venderla en la caja con su boleta o factura. */
  enviarACaja(s: Sesion, id: string, d: z.infer<typeof CobrarServicioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      await this.exigirSinCobro(q, o, 'enviarla de nuevo');
      const lineas = await q<Record<string, any>>(`SELECT * FROM orden_servicio_lineas WHERE orden_id = $1 AND cubre = 'cliente' AND precio_unitario > 0 ORDER BY linea`, [id]);
      if (!lineas.length) throw new BadRequestException('La orden no tiene nada que cobrarle al cliente');
      await validarCliente(q, d.tipoDocumento, o.cliente_id);
      // Los precios que se le ofrecieron al cliente se respetan, aunque hoy sean otros.
      const ofrecidos: PreciosCotizados = new Map(lineas.map((l) => [l.producto_id, { precio: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje) }]));
      const preparadas = await this.preparar(
        q, s, o, lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad), descuentoPorcentaje: Number(l.descuento_porcentaje), modificadores: [] })), ofrecidos,
      );
      // Una enviada antes que venció queda anulada: no se puede vender dos veces la misma orden.
      if (o.cotizacion_id) await q(`UPDATE cotizaciones SET estado = 'anulada' WHERE id = $1 AND estado = 'vigente'`, [o.cotizacion_id]);
      const c = await crearCotizacion(q, s, {
        sucursalId: o.sucursal_id, clienteId: o.cliente_id, tipoDocumento: d.tipoDocumento, validaDias: VIGENCIA_COBRO,
        nota: `Orden de servicio N° ${o.numero}: ${o.equipo}`.slice(0, 500), lineas: preparadas,
      });
      await q(`UPDATE ordenes_servicio SET cotizacion_id = $2 WHERE id = $1`, [id, c.id]);
      await this.anotar(q, s, id, o.estado, `Enviada a la caja: cotización N° ${c.numero}`);
      await this.auditar(q, s, id, 'enviar_a_caja', { numero: Number(o.numero), cotizacion: c.numero, total: c.total });
      return this.leer(q, id);
    });
  }

  /** Retira de la caja un cobro que todavía no se vende, para corregir la orden. */
  retirarDeCaja(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      const [c] = o.cotizacion_id ? await q<{ numero: string; estado: string }>(`SELECT numero, estado FROM cotizaciones WHERE id = $1 FOR UPDATE`, [o.cotizacion_id]) : [];
      if (c?.estado === 'vendida' || c?.estado === 'pedida') throw new ConflictException('La orden ya se cobró');
      if (c?.estado !== 'vigente') throw new ConflictException('La orden no está en la caja');
      await q(`UPDATE cotizaciones SET estado = 'anulada' WHERE id = $1`, [o.cotizacion_id]);
      await this.anotar(q, s, id, o.estado, `Retirada de la caja: cotización N° ${c.numero}`);
      await this.auditar(q, s, id, 'retirar_de_caja', { numero: Number(o.numero), cotizacion: Number(c.numero) });
      return this.leer(q, id);
    });
  }

  /** Entrega el equipo: exige que lo del cliente esté cobrado y saca del stock los repuestos que cubrió la garantía. */
  entregar(s: Sesion, id: string, d: z.infer<typeof EntregarServicioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      const total = (await this.totalesDe(q, [id])).get(id) ?? 0;
      const cobro = cobroDe(await this.cobroActual(q, o), total);
      if (cobro === 'en_caja') throw new ConflictException('Falta cobrar la orden en la caja antes de entregar el equipo');
      if (cobro === 'por_enviar') throw new ConflictException('Falta cobrar la orden: envíala a la caja, o quita lo que no se cobrará');
      const cubiertas = await q<{ linea: number; producto_id: string; cantidad: string }>(
        `SELECT l.linea, l.producto_id, l.cantidad FROM orden_servicio_lineas l JOIN productos p ON p.id = l.producto_id
          WHERE l.orden_id = $1 AND l.cubre = 'garantia' AND p.tipo <> 'servicio' ORDER BY l.linea`,
        [id],
      );
      // Es una salida sin venta: va al kardex y a la contabilidad como merma, con la orden como motivo.
      const movimientos = await registrarMovimientos(q, cubiertas.map((l) => ({
        tenantId: s.tenantId, productoId: l.producto_id, sucursalId: o.sucursal_id, tipo: 'merma' as const, cantidad: -Number(l.cantidad),
        motivo: `Garantía, ${numeroDe(o)}`, usuarioId: s.usuarioId,
      })));
      for (const [i, m] of movimientos.entries()) {
        await contabilizar(q, s.tenantId, { tipo: 'movimiento_stock', id: m.id }, s.usuarioId);
        await q(`UPDATE orden_servicio_lineas SET costo = $3 WHERE orden_id = $1 AND linea = $2`, [id, cubiertas[i].linea, Math.round(Math.abs(m.cantidad) * m.costoUnitario)]);
      }
      await q(`UPDATE ordenes_servicio SET estado = 'entregada', resultado = $2, entregada_a = $3, entregada_en = now() WHERE id = $1`, [id, d.resultado, d.entregadaA || o.contacto]);
      await this.anotar(q, s, id, 'entregada', d.nota);
      await this.auditar(q, s, id, 'entregar', { numero: Number(o.numero), resultado: d.resultado, repuestosEnGarantia: cubiertas.length });
      return this.leer(q, id);
    });
  }

  anular(s: Sesion, id: string, { motivo }: z.infer<typeof AnularServicioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const o = await this.bloquear(q, id);
      const c = await this.cobroActual(q, o);
      if (c.cotizacion_estado === 'vendida' || c.cotizacion_estado === 'pedida') throw new ConflictException('La orden ya se cobró: entrégala, y si corresponde devolver el dinero, registra la devolución de la venta');
      if (o.cotizacion_id) await q(`UPDATE cotizaciones SET estado = 'anulada' WHERE id = $1 AND estado = 'vigente'`, [o.cotizacion_id]);
      await q(`UPDATE ordenes_servicio SET estado = 'anulada' WHERE id = $1`, [id]);
      await this.anotar(q, s, id, 'anulada', motivo);
      await this.auditar(q, s, id, 'anular', { numero: Number(o.numero), motivo });
      return this.leer(q, id);
    });
  }

  /* ------------------------------------------------------------------------------------------------ apoyo */

  private async bloquear(q: Q, id: string) {
    const [o] = await q<Record<string, any>>(`SELECT * FROM ordenes_servicio WHERE id = $1 FOR UPDATE`, [id]);
    if (!o) throw new NotFoundException('La orden de servicio no existe');
    if (o.estado === 'entregada' || o.estado === 'anulada') throw new ConflictException(`La ${numeroDe(o)} ya está ${o.estado}`);
    return o;
  }

  /** Bloquea la cotización: mientras se decide, la caja no la puede vender. */
  private async cobroActual(q: Q, o: Record<string, any>): Promise<Record<string, any>> {
    if (!o.cotizacion_id) return {};
    const [c] = await q<Record<string, any>>(`SELECT co.estado AS cotizacion_estado, ${VENCIDA} AS cotizacion_vencida FROM cotizaciones co WHERE co.id = $1 FOR UPDATE`, [o.cotizacion_id]);
    return c;
  }

  private async exigirSinCobro(q: Q, o: Record<string, any>, para: string) {
    const cobro = cobroDe(await this.cobroActual(q, o), 0);
    if (cobro === 'cobrada') throw new ConflictException(`La orden ya se cobró: no se puede ${para}`);
    if (cobro === 'en_caja') throw new ConflictException(`La orden está en la caja: retírala para ${para}`);
  }

  private preparar(q: Q, s: Sesion, o: Record<string, any>, lineas: LineaEntrada[], cotizados?: PreciosCotizados) {
    return prepararLineas(q, s, lineas, { sucursalId: o.sucursal_id, clienteId: o.cliente_id, modo: 'unitario', cotizados });
  }

  /** Revisa lo que apunta a otras fichas y deja como nulo lo que quedó vacío. */
  private async validarDatos(q: Q, d: Datos, actual?: Record<string, any>): Promise<Datos> {
    const datos = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === '' ? null : v])) as Datos;
    if (datos.clienteId) {
      const [c] = await q(`SELECT 1 FROM clientes WHERE id = $1`, [datos.clienteId]);
      if (!c) throw new BadRequestException('El cliente no existe');
    }
    if (datos.tecnicoId && datos.tecnicoId !== actual?.tecnico_id) {
      const [m] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1 AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND activa`, [datos.tecnicoId]);
      if (!m) throw new BadRequestException('Esa persona no trabaja en la empresa');
    }
    if (datos.serieId) {
      const [x] = await q<{ numero: string }>(`SELECT numero FROM series WHERE id = $1`, [datos.serieId]);
      if (!x) throw new BadRequestException('El número de serie no existe');
      datos.numeroSerie = x.numero;
    } else if (datos.numeroSerie !== undefined && datos.serieId === undefined && datos.numeroSerie !== actual?.numero_serie) {
      // Otro número escrito a mano ya no es el que se había encontrado.
      datos.serieId = null;
    }
    return datos;
  }

  private anotar(q: Q, s: Sesion, id: string, estado: string, nota?: string) {
    return q(`INSERT INTO orden_servicio_eventos (tenant_id, orden_id, estado, nota, usuario_id) VALUES ($1, $2, $3, $4, $5)`, [s.tenantId, id, estado, nota || null, s.usuarioId]);
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_servicio', entidadId: id, accion, cambios, ip: s.ip });
  }

  /** Lo que paga el cliente en cada orden, con IVA. */
  private async totalesDe(q: Q, ids: string[]) {
    const lineas = ids.length
      ? await q<{ orden_id: string; cantidad: string; precio_unitario: string; descuento_porcentaje: string; exento: boolean }>(
          `SELECT l.orden_id, l.cantidad, l.precio_unitario, l.descuento_porcentaje, p.exento FROM orden_servicio_lineas l JOIN productos p ON p.id = l.producto_id
            WHERE l.orden_id = ANY($1::uuid[]) AND l.cubre = 'cliente'`,
          [ids],
        )
      : [];
    return new Map(ids.map((id) => [id, totalCliente(lineas.filter((l) => l.orden_id === id))]));
  }

  private async leer(q: Q, id: string) {
    const [o] = await q<Record<string, any>>(`${ORDEN_SQL} WHERE o.id = $1`, [id]);
    if (!o) throw new NotFoundException('La orden de servicio no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, p.exento, p.tipo, p.unidad, p.sku FROM orden_servicio_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.orden_id = $1 ORDER BY l.linea`,
      [id],
    );
    const eventos = await q<Record<string, any>>(
      `SELECT e.id, e.estado, e.nota, e.creado_en, u.nombre AS usuario FROM orden_servicio_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.orden_id = $1 ORDER BY e.id DESC`,
      [id],
    );
    const garantiaHasta = o.garantia_hasta ? fechaIso(o.garantia_hasta) : null;
    return {
      ...resumen(o, totalCliente(lineas.filter((l) => l.cubre === 'cliente'))),
      sucursal: { id: o.sucursal_id as string, nombre: o.sucursal as string, direccion: o.sucursal_direccion as string | null },
      accesorios: o.accesorios as string | null,
      problema: o.problema as string,
      diagnostico: o.diagnostico as string | null,
      recibidaPor: o.recibida_por as string | null,
      // La garantía se mira a la fecha en que se recibió el equipo, no a la de hoy.
      serie: o.serie_id
        ? { id: o.serie_id as string, numero: o.serie as string, ventaNumero: o.serie_venta === null ? null : Number(o.serie_venta), garantiaHasta, vigenteAlRecibir: !!garantiaHasta && garantiaHasta >= hoyEnChile(o.creada_en) }
        : null,
      cotizacion: o.cotizacion_estado && o.cotizacion_estado !== 'anulada' ? { id: o.cotizacion_id as string, numero: Number(o.cotizacion_numero) } : null,
      venta: o.venta_id ? { id: o.venta_id as string, numero: Number(o.venta_numero) } : null,
      resultado: o.resultado as 'reparado' | 'sin_reparar' | null,
      entregadaA: o.entregada_a as string | null,
      entregadaEn: o.entregada_en as Date | null,
      lineas: lineas.map((l) => ({
        productoId: l.producto_id as string, sku: l.sku as string, descripcion: l.descripcion as string, tipo: l.tipo as string, unidad: l.unidad as string, cantidad: Number(l.cantidad),
        cubre: l.cubre as 'cliente' | 'garantia', precioUnitario: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje),
        total: l.cubre === 'cliente' ? totalCliente([l]) : 0, costo: l.costo === null ? null : Number(l.costo),
      })),
      eventos: eventos.map((e) => ({ id: String(e.id), estado: e.estado as string, nota: e.nota as string | null, fecha: e.creado_en as Date, usuario: e.usuario as string | null })),
    };
  }
}

const totalCliente = (lineas: Record<string, any>[]) =>
  lineas.length
    ? calcularTotales(lineas.map((l) => ({ cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje), exento: l.exento })), 'boleta').total
    : 0;

function resumen(o: Record<string, any>, total: number) {
  const comprometidaPara = o.comprometida_para ? fechaIso(o.comprometida_para) : null;
  return {
    id: o.id as string,
    numero: Number(o.numero),
    estado: o.estado as (typeof ESTADOS)[number],
    cliente: o.cliente_id ? { id: o.cliente_id as string, razonSocial: o.razon_social as string } : null,
    contacto: o.contacto as string,
    telefono: o.telefono as string | null,
    equipo: o.equipo as string,
    numeroSerie: o.numero_serie as string | null,
    enGarantia: o.en_garantia as boolean,
    tecnico: o.tecnico_id ? { id: o.tecnico_id as string, nombre: o.tecnico as string } : null,
    comprometidaPara,
    atrasada: !!comprometidaPara && comprometidaPara < hoyEnChile() && ['recibida', 'por_aprobar', 'en_reparacion'].includes(o.estado),
    creadaEn: o.creada_en as Date,
    total,
    cobro: cobroDe(o, total),
  };
}
