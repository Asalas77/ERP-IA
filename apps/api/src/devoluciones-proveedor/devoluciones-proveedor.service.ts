import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { anularDevolucionProveedor, devolverAProveedor } from '../contratos/consumo';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import { Cantidad, Motivo, textoOpcional } from '../pedidos/comun';
import { DespachosService } from '../pedidos/despachos.service';
import { DestinoSchema, TransporteSchema } from '../pedidos/transporte';
import { rutProveedor } from '../compras/proveedores';
import { cifra, LotesMovimientoSchema } from '../stock/lotes';
import { bloquearProductos, redondear3, registrarMovimiento, registrarMovimientos } from '../stock/movimientos';
import { anotarHistoria, exigirSeries, productosConSeries, type SeriesPorIndicar, seriesQueSalen, SeriesSchema } from '../stock/series';
import { type Devolucion, devolucionCompleta, devolvibleDe, listarDevoluciones } from './consultas';
import { soltarNotasPorRevisar } from './creditos';

export const DevolucionProveedorSchema = z.object({
  /** Lo genera la pantalla: reenviar no duplica. */
  id: z.string().uuid(),
  proveedorId: z.string().uuid(),
  /** De donde sale la mercadería. */
  sucursalId: z.string().uuid(),
  /** La compra de donde viene: no se devuelve más de lo que trajo. */
  compraId: z.string().uuid().optional(),
  motivo: Motivo,
  lineas: z
    .array(z.object({
      /** El producto que lleva el stock, no un pack. */
      productoId: z.string().uuid(),
      cantidad: Cantidad,
      /** Lotes que salen. Lo que no se indique sale en el orden de siempre: primero lo que vence primero. */
      lotes: LotesMovimientoSchema.optional(),
      series: SeriesSchema.optional(),
    }))
    .min(1, 'Indica al menos un producto')
    .max(300)
    .refine((ls) => new Set(ls.map((l) => l.productoId)).size === ls.length, 'Hay un producto repetido: junta sus cantidades'),
  /** Acompaña la mercadería con una guía de despacho. */
  emitirGuia: z.boolean().default(false),
  /** A dónde va, si se emite guía. Sin él, la dirección del proveedor. */
  destino: DestinoSchema.optional(),
  /** Obligatorio con una guía electrónica. */
  transporte: TransporteSchema.optional(),
  nota: textoOpcional(300),
});
export const ListarDevolucionesProveedorSchema = z.object({
  estado: z.enum(['emitida', 'acreditada', 'cerrada', 'anulada']).optional(),
  proveedorId: z.string().uuid().optional(),
  buscar: z.string().trim().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const MotivoDevolucionSchema = z.object({ motivo: Motivo });

type Datos = z.infer<typeof DevolucionProveedorSchema>;
interface Producto {
  id: string;
  nombre: string;
  tipo: string;
  base: string | null;
  stock: number;
}

const SIN_MERCADERIA = ['nota_credito', 'nota_debito', 'boleta_honorarios'];

/** Mercadería que vuelve al proveedor: sale del stock y queda por acreditar hasta que llega su nota de crédito. */
@Injectable()
export class DevolucionesProveedorService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly despachos: DespachosService,
    private readonly facturacion: FacturacionService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarDevolucionesProveedorSchema>) {
    return this.db.tx(s.tenantId, (q) => listarDevoluciones(q, f));
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  /** Lo que se puede devolver de una compra. */
  devolvible(s: Sesion, compraId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.compra(q, compraId);
      const [p] = await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM proveedores WHERE id = $1`, [c.proveedor_id]);
      return {
        compra: { id: c.id, tipo: c.tipo, folio: c.folio === null ? null : Number(c.folio), sucursalId: c.sucursal_id },
        proveedor: { id: p.id, rut: rutProveedor(p.rut, p.dv), razonSocial: p.razon_social },
        lineas: await devolvibleDe(q, c.id, c.sucursal_id),
      };
    });
  }

  /** Saca la mercadería del stock al costo promedio de este momento y la deja por acreditar. Con `emitirGuia`, prepara la guía. */
  async emitir(s: Sesion, d: Datos): Promise<Devolucion> {
    const documentoId = await this.db.tx(s.tenantId, async (q): Promise<string | null> => {
      // Un reenvío simultáneo espera aquí y después encuentra la devolución ya hecha.
      await q(`SELECT pg_advisory_xact_lock(hashtext('devolucion_proveedor:' || $1::text))`, [d.id]);
      const [repetida] = await q<{ proveedor_id: string }>(`SELECT proveedor_id FROM devoluciones_proveedor WHERE id = $1`, [d.id]);
      if (repetida) {
        if (repetida.proveedor_id !== d.proveedorId) throw new ConflictException('Ese identificador ya es de otra devolución');
        return null;
      }
      const [proveedor] = await q<{ id: string }>(`SELECT id FROM proveedores WHERE id = $1`, [d.proveedorId]);
      if (!proveedor) throw new NotFoundException('El proveedor no existe');
      // Primero la compra y después los productos, como al aceptarla: dos devoluciones de la misma compra no se pasan de ella.
      if (d.compraId) {
        const c = await this.compra(q, d.compraId, true);
        if (c.proveedor_id !== d.proveedorId) throw new BadRequestException('La compra es de otro proveedor');
      }
      await bloquearProductos(q, d.lineas.map((l) => l.productoId));
      const productos = await this.revisarLineas(q, d);
      const series = await this.seriesQueVuelven(q, d, productos);

      const numero = await siguiente(q, s.tenantId, 'devolucion_proveedor');
      const lineas = [];
      for (const [i, l] of d.lineas.entries()) {
        const m = await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: d.sucursalId, tipo: 'devolucion_proveedor', cantidad: -l.cantidad, lotes: l.lotes,
          motivo: `Devolución N° ${numero}: ${d.motivo}`.slice(0, 200), usuarioId: s.usuarioId, origen: { tipo: 'devolucion_proveedor', id: d.id },
          // Una receta puede dejar media unidad en un lote: al devolver ese lote se acepta la fracción, como en una merma.
          fraccionable: !!l.lotes?.length,
        });
        lineas.push({ linea: i + 1, producto_id: l.productoId, cantidad: l.cantidad, costo_unitario: m.costoUnitario, costo: Math.round(l.cantidad * m.costoUnitario), series: l.series ?? [] });
      }
      await devolverAProveedor(q, s.tenantId, d.id, d.proveedorId, d.compraId ?? null, d.lineas);
      const costo = lineas.reduce((t, l) => t + l.costo, 0);
      await q(
        `INSERT INTO devoluciones_proveedor (id, tenant_id, numero, fecha, proveedor_id, sucursal_id, compra_id, motivo, nota, costo, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [d.id, s.tenantId, numero, hoyEnChile(), d.proveedorId, d.sucursalId, d.compraId ?? null, d.motivo, d.nota, costo, s.usuarioId],
      );
      await q(
        `INSERT INTO devolucion_proveedor_lineas (tenant_id, devolucion_id, linea, producto_id, cantidad, costo_unitario, costo, series)
         SELECT $1, $2, x.linea, x.producto_id, x.cantidad, x.costo_unitario, x.costo, ARRAY(SELECT jsonb_array_elements_text(x.series))
           FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, cantidad numeric, costo_unitario numeric, costo bigint, series jsonb)`,
        [s.tenantId, d.id, JSON.stringify(lineas)],
      );
      const guia = d.emitirGuia
        ? await this.despachos.guiaDeDevolucion(q, s, {
            devolucionId: d.id, numero, proveedorId: d.proveedorId, sucursalId: d.sucursalId, destino: d.destino, transporte: d.transporte, nota: d.nota,
            lineas: d.lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, series: l.series ?? [] })),
          })
        : null;
      if (series.length) {
        await q(`UPDATE series SET estado = 'baja' WHERE id = ANY($1::uuid[])`, [series]);
        await anotarHistoria(q, s.tenantId, series, { tipo: 'devolucion_proveedor', sucursalId: d.sucursalId, usuarioId: s.usuarioId, despachoId: guia?.despachoId, motivo: `Devolución N° ${numero}: ${d.motivo}`.slice(0, 200) });
      }
      await contabilizar(q, s.tenantId, { tipo: 'devolucion_proveedor', id: d.id }, s.usuarioId);
      await this.auditar(q, s, d.id, 'emitir', { numero, proveedorId: d.proveedorId, compraId: d.compraId ?? null, costo, productos: lineas.length, motivo: d.motivo, ...(guia ? { guia: guia.numero } : {}) });
      return guia?.documentoId ?? null;
    });
    if (documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, documentoId);
    return this.obtener(s, d.id);
  }

  /** El proveedor no va a emitir la nota de crédito: lo que falta acreditar pasa a mermas. */
  cerrar(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const d = await this.bloquear(q, id, 'cerrar');
      await q(`UPDATE devoluciones_proveedor SET estado = 'cerrada', cerrada_por = $2, cerrada_en = now(), motivo_cierre = $3 WHERE id = $1`, [id, s.usuarioId, motivo]);
      await soltarNotasPorRevisar(q, id);
      await contabilizar(q, s.tenantId, { tipo: 'cierre_devolucion_proveedor', id }, s.usuarioId);
      await this.auditar(q, s, id, 'cerrar', { numero: Number(d.numero), motivo });
      return this.obtenerEn(q, id);
    });
  }

  /** La mercadería no se devolvió: vuelve al stock, con sus lotes y series y al costo con que salió. */
  anular(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const d = await this.bloquear(q, id, 'anular');
      const [nota] = await q<{ folio: string | null }>(
        `SELECT n.folio FROM devolucion_proveedor_creditos cr JOIN compras n ON n.id = cr.compra_id WHERE cr.devolucion_id = $1 AND n.estado = 'aceptada' LIMIT 1`, [id],
      );
      if (nota) throw new ConflictException(`La devolución N° ${d.numero} ya tiene una nota de crédito${nota.folio ? ` (N° ${nota.folio})` : ''}: no se puede anular`);
      await this.despachos.anularGuiaDeDevolucion(q, s, id, motivo);
      await anularDevolucionProveedor(q, s.tenantId, id);
      const salidas = await q<{ producto_id: string; sucursal_id: string; cantidad: string; costo_unitario: string }>(
        `SELECT producto_id, sucursal_id, cantidad, costo_unitario FROM movimientos_stock WHERE origen_tipo = 'devolucion_proveedor' AND origen_id = $1 AND cantidad < 0 ORDER BY id`, [id],
      );
      const origen = { tipo: 'devolucion_proveedor' as const, id };
      await registrarMovimientos(q, salidas.map((m) => ({
        tenantId: s.tenantId, productoId: m.producto_id, sucursalId: m.sucursal_id, tipo: 'devolucion_proveedor' as const, cantidad: -Number(m.cantidad), costoUnitario: Number(m.costo_unitario),
        motivo: `Anulación de la devolución N° ${d.numero}`, usuarioId: s.usuarioId, origen, devuelveDe: origen, fraccionable: true,
      })));
      // Solo los que siguen de baja: si un conteo ya encontró alguno, está donde se encontró.
      const series = await q<{ id: string }>(
        `UPDATE series x SET estado = 'disponible', sucursal_id = $2 FROM devolucion_proveedor_lineas l
          WHERE l.devolucion_id = $1 AND x.producto_id = l.producto_id AND x.numero = ANY(l.series) AND x.estado = 'baja' RETURNING x.id`,
        [id, d.sucursal_id],
      );
      if (series.length) {
        await anotarHistoria(q, s.tenantId, series.map((x) => x.id), { tipo: 'alta', sucursalId: d.sucursal_id, usuarioId: s.usuarioId, motivo: `Anulación de la devolución a proveedor N° ${d.numero}` });
      }
      await q(`UPDATE devoluciones_proveedor SET estado = 'anulada', anulada_por = $2, anulada_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, motivo]);
      await soltarNotasPorRevisar(q, id);
      await anularContabilizacion(q, s.tenantId, { tipo: 'devolucion_proveedor', id }, { glosa: `Anulación de la devolución a proveedor N° ${d.numero}: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditar(q, s, id, 'anular', { numero: Number(d.numero), motivo });
      return this.obtenerEn(q, id);
    });
  }

  /* ------------------------------------------------------------------------------------------------ interno */

  private async obtenerEn(q: Q, id: string): Promise<Devolucion> {
    const d = await devolucionCompleta(q, id);
    if (!d) throw new NotFoundException('La devolución no existe');
    return d;
  }

  private async bloquear(q: Q, id: string, accion: 'cerrar' | 'anular'): Promise<{ numero: string; sucursal_id: string }> {
    const [d] = await q<{ numero: string; estado: string; sucursal_id: string }>(`SELECT numero, estado, sucursal_id FROM devoluciones_proveedor WHERE id = $1 FOR UPDATE`, [id]);
    if (!d) throw new NotFoundException('La devolución no existe');
    if (d.estado !== 'emitida') throw new ConflictException(`La devolución N° ${d.numero} está ${d.estado}: no se puede ${accion}`);
    return d;
  }

  private async compra(q: Q, id: string, bloquear = false): Promise<Record<string, any>> {
    const [c] = await q<Record<string, any>>(`SELECT id, tipo, folio, estado, proveedor_id, sucursal_id FROM compras WHERE id = $1${bloquear ? ' FOR UPDATE' : ''}`, [id]);
    if (!c) throw new NotFoundException('La compra no existe');
    if (SIN_MERCADERIA.includes(c.tipo)) throw new BadRequestException('Ese documento no trae mercadería que devolver');
    if (c.estado !== 'aceptada') throw new ConflictException(c.estado === 'por_revisar' ? 'La compra aún no está aceptada: su mercadería no ha entrado al stock' : `La compra está ${c.estado}`);
    return c;
  }

  /** Los productos existen, llevan stock propio, alcanzan en la sucursal y, con compra de origen, vinieron en ella. */
  private async revisarLineas(q: Q, d: Datos): Promise<Map<string, Producto>> {
    const filas = await q<Omit<Producto, 'stock'> & { stock: string }>(
      `SELECT p.id, p.nombre, p.tipo, b.nombre AS base, COALESCE(st.cantidad, 0) AS stock
         FROM productos p LEFT JOIN productos b ON b.id = p.pack_de LEFT JOIN stock st ON st.producto_id = p.id AND st.sucursal_id = $2 WHERE p.id = ANY($1::uuid[])`,
      [d.lineas.map((l) => l.productoId), d.sucursalId],
    );
    const productos = new Map(filas.map((p) => [p.id, { ...p, stock: Number(p.stock) }]));
    const comprados = d.compraId ? new Map((await devolvibleDe(q, d.compraId, d.sucursalId)).map((x) => [x.producto.id, x])) : null;
    const faltantes = [];
    for (const l of d.lineas) {
      const p = productos.get(l.productoId);
      if (!p) throw new BadRequestException('Uno de los productos no existe');
      if (p.tipo === 'pack') throw new BadRequestException(`${p.nombre} es un pack y no lleva stock propio: devuelve ${p.base}`);
      if (p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} es un servicio: no lleva stock`);
      if (comprados) {
        const c = comprados.get(l.productoId);
        if (!c) throw new BadRequestException(`${p.nombre} no viene en esa compra`);
        if (l.cantidad > c.disponible) {
          throw new ConflictException({
            message: `De ${p.nombre} se compraron ${cifra(c.comprada)}${c.devuelta ? ` y ya se devolvieron ${cifra(c.devuelta)}` : ''}: no se pueden devolver ${cifra(l.cantidad)}`,
            codigo: 'supera_compra', productoId: p.id, disponible: c.disponible,
          });
        }
      }
      if (redondear3(l.cantidad) > p.stock) faltantes.push({ productoId: p.id, nombre: p.nombre, pedida: l.cantidad, stock: p.stock });
    }
    if (faltantes.length) {
      const [f] = faltantes;
      throw new ConflictException({
        message: faltantes.length === 1 ? `En esa sucursal hay ${cifra(f.stock)} de ${f.nombre} y se quieren devolver ${cifra(f.pedida)}` : `En esa sucursal no alcanza el stock de ${faltantes.length} productos`,
        codigo: 'sin_stock', faltantes,
      });
    }
    return productos;
  }

  /** Los números de serie que salen, con las mismas reglas que una merma. Va antes de descontar el stock. */
  private async seriesQueVuelven(q: Q, d: Datos, productos: Map<string, Producto>): Promise<string[]> {
    const conSeries = await productosConSeries(q, d.lineas.map((l) => l.productoId));
    const ids: string[] = [];
    const faltan: SeriesPorIndicar[] = [];
    // En el mismo orden en que una venta bloquea los números, para no trabarse con ella.
    for (const l of [...d.lineas].sort((a, b) => a.productoId.localeCompare(b.productoId))) {
      const { nombre } = productos.get(l.productoId)!;
      if (!conSeries.has(l.productoId)) {
        if (l.series?.length) throw new BadRequestException(`${nombre} no lleva números de serie`);
        continue;
      }
      const r = await seriesQueSalen(q, { productoId: l.productoId, nombre, sucursalId: d.sucursalId, cantidad: l.cantidad, numeros: l.series ?? [] });
      ids.push(...r.ids);
      if (r.falta) faltan.push(r.falta);
    }
    exigirSeries(faltan);
    return ids;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'devolucion_proveedor', entidadId: id, accion, cambios, ip: s.ip });
  }
}
