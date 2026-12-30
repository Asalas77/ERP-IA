import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { contabilizar } from '../contabilidad/automaticos';
import { EN_TRANSITO } from '../inventario/en-transito';
import { LotesMovimientoSchema } from './lotes';
import { bloquearProductos, redondear3, registrarMovimiento } from './movimientos';
import { claveDe, conControl, type Solicitud } from '../aprobaciones/control';
import { pesos } from '../comun/pesos';
import { anotarHistoria, aplicarConteo, compararConteo, type ConteoSeries, exigirSeries, productosConSeries, seriesQueSalen, SeriesSchema } from './series';

export const MovimientoSchema = z
  .object({
    productoId: z.string().uuid(),
    sucursalId: z.string().uuid(),
    /** conteo: la cantidad es lo contado y se registra la diferencia como ajuste. */
    tipo: z.enum(['ingreso', 'ajuste', 'merma', 'conteo']),
    cantidad: z.number().finite().gt(-1e9).lt(1e9),
    costoUnitario: z.number().min(0).max(1e9).optional(),
    motivo: z.string().trim().max(200).optional(),
    /** Lotes que entran o salen, en unidades del producto (hito M2). Lo que no se indique entra sin lote o sale en el orden de siempre. */
    lotes: LotesMovimientoSchema.optional(),
    /**
     * Números de serie. En una merma o un ajuste que resta, los que salen y quedan de baja. En un conteo, todos los que se
     * encontraron: los demás de la sucursal quedan de baja. Un conteo sin este dato no toca los números.
     */
    series: SeriesSchema.optional(),
    /** En un conteo: acepta dar de baja los números que no se encontraron y traer los que figuraban en otra sucursal. */
    confirmarSeries: z.boolean().optional(),
    /** Dónde queda lo que entra o de dónde sale, si la sucursal usa ubicaciones. */
    ubicacionId: z.string().uuid().optional(),
  })
  .superRefine((d, ctx) => {
    const error = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if ((d.tipo === 'ingreso' || d.tipo === 'merma') && d.cantidad <= 0) error('cantidad', 'Debe ser mayor que cero');
    if (d.tipo === 'ajuste' && d.cantidad === 0) error('cantidad', 'No puede ser cero');
    if (d.tipo === 'conteo' && d.cantidad < 0) error('cantidad', 'Lo contado no puede ser negativo');
    if ((d.tipo === 'ajuste' || d.tipo === 'merma') && !d.motivo) error('motivo', 'Indica el motivo');
    if (d.costoUnitario !== undefined && d.tipo !== 'ingreso') error('costoUnitario', 'El costo solo se indica en un ingreso');
    if (d.series?.length && d.tipo !== 'conteo' && d.tipo !== 'merma' && !(d.tipo === 'ajuste' && d.cantidad < 0)) error('series', 'Los números de serie solo se indican en un conteo, una merma o un ajuste que resta');
    if (d.lotes?.length && d.tipo === 'conteo') error('lotes', 'El conteo no lleva lotes: se cuenta el total del producto');
  });

export const KardexSchema = z.object({
  sucursalId: z.string().uuid().optional(),
  antesDe: z.string().regex(/^\d{1,18}$/).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

@Injectable()
export class StockService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Una merma, un ajuste o un conteo a mano puede quedar esperando aprobación; un ingreso no. */
  mover(s: Sesion, d: z.infer<typeof MovimientoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.tipo === 'ingreso') return (await this.moverEn(q, s, d)).respuesta;
      const r = await conControl(q, s, 'movimiento_stock', () => this.moverEn(q, s, d), (m) => this.solicitud(q, s, d, m));
      return r.porAprobar ? { porAprobar: r.porAprobar } : r.hecho.respuesta;
    });
  }

  private async solicitud(q: Q, s: Sesion, d: z.infer<typeof MovimientoSchema>, m: { cantidad: number; valor: number | null; saldo: number }): Promise<Solicitud | null> {
    if (m.valor === null) return null;
    const [p] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE id = $1`, [d.productoId]);
    const [su] = await q<{ nombre: string }>(`SELECT nombre FROM sucursales WHERE id = $1`, [d.sucursalId]);
    const nombre = { merma: 'Merma', ajuste: 'Ajuste', conteo: 'Toma de inventario', ingreso: 'Ingreso' }[d.tipo];
    return {
      titulo: `${nombre} de ${p.nombre}`, monto: m.valor, sucursalIds: [d.sucursalId], documento: { tipo: 'producto', id: d.productoId }, clave: claveDe(q, s, 'movimiento_stock', d),
      // El stock de cuando se contó: si cambia antes de aprobar, la diferencia ya no vale.
      payload: { movimiento: d, ...(d.tipo === 'conteo' ? { stockAlPedir: redondear3(m.saldo - m.cantidad) } : {}) },
      detalle: [
        { etiqueta: 'Producto', valor: p.nombre }, { etiqueta: 'Sucursal', valor: su.nombre },
        { etiqueta: d.tipo === 'conteo' ? 'Diferencia' : 'Cantidad', valor: m.cantidad.toLocaleString('es-CL') }, { etiqueta: 'Valor al costo', valor: pesos(m.valor) },
        ...(d.motivo ? [{ etiqueta: 'Motivo', valor: d.motivo }] : []),
      ],
    };
  }

  /** El movimiento, en una transacción abierta. `valor`: al costo, o null si no movió nada. */
  async moverEn(q: Q, s: Sesion, d: z.infer<typeof MovimientoSchema>) {
      let tipo = d.tipo as 'ingreso' | 'ajuste' | 'merma';
      let cantidad = d.tipo === 'merma' ? -d.cantidad : d.cantidad;
      let motivo = d.motivo ?? null;
      let contadas: ConteoSeries | null = null;
      if (d.tipo === 'conteo') {
        const [p] = await q<{ tipo: string }>(`SELECT tipo FROM productos WHERE id = $1`, [d.productoId]);
        if (p?.tipo === 'pack') throw new BadRequestException('Cuenta el producto base del pack, no el pack');
        // Con el producto bloqueado: una venta entre la lectura y el ajuste dejaría mal la diferencia.
        await bloquearProductos(q, [d.productoId]);
        if (d.series) contadas = await this.compararSeries(q, d.productoId, d.sucursalId, d.cantidad, d.series, !!d.confirmarSeries);
        const [actual] = await q<{ cantidad: string }>(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [d.productoId, d.sucursalId]);
        cantidad = redondear3(d.cantidad - Number(actual?.cantidad ?? 0));
        tipo = 'ajuste';
        motivo = motivo ?? 'Toma de inventario';
        if (cantidad === 0) {
          const series = contadas ? await this.aplicarSeries(q, s, d.productoId, d.sucursalId, motivo, contadas) : null;
          if (!series || !Object.values(series).some(Boolean)) return { respuesta: { sinCambios: true, saldo: d.cantidad }, cantidad: 0, saldo: d.cantidad, valor: null };
          await this.auditoria.registrar(q, {
            tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'stock', entidadId: d.productoId, accion: 'conteo',
            cambios: { sucursalId: d.sucursalId, cantidad: 0, saldo: d.cantidad, motivo, series }, ip: s.ip,
          });
          return { respuesta: { sinCambios: false, saldo: d.cantidad, series }, cantidad: 0, saldo: d.cantidad, valor: 0 };
        }
      }
      // Un conteo sin números solo dice cuántos hay: qué falta se ve después en la ficha del producto.
      const bajas = cantidad < 0 && d.tipo !== 'conteo' ? await this.seriesDeBaja(q, d.productoId, d.sucursalId, -cantidad, d.series ?? []) : [];
      const { id: movimientoId, costoUnitario, ...r } = await registrarMovimiento(q, {
        tenantId: s.tenantId, productoId: d.productoId, sucursalId: d.sucursalId, tipo, cantidad,
        costoUnitario: d.costoUnitario, motivo, usuarioId: s.usuarioId, lotes: d.lotes, ubicaciones: d.ubicacionId ? [d.ubicacionId] : undefined,
        // Una receta puede dejar media unidad en un lote: al dar de baja ese lote se acepta la fracción.
        fraccionable: d.tipo === 'merma' && !!d.lotes?.length,
      });
      if (bajas.length) {
        await q(`UPDATE series SET estado = 'baja' WHERE id = ANY($1::uuid[])`, [bajas]);
        await anotarHistoria(q, s.tenantId, bajas, { tipo: 'baja', sucursalId: d.sucursalId, usuarioId: s.usuarioId, motivo: motivo ?? undefined });
      }
      const series = contadas ? await this.aplicarSeries(q, s, d.productoId, d.sucursalId, motivo ?? '', contadas) : undefined;
      // Merma, ajuste, conteo o ingreso sin compra: su asiento contra mermas o ajustes de inventario.
      await contabilizar(q, s.tenantId, { tipo: 'movimiento_stock', id: movimientoId }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'stock', entidadId: r.productoId, accion: d.tipo,
        cambios: { sucursalId: d.sucursalId, cantidad: r.cantidad, saldo: r.saldo, motivo, ...(r.lotes.length ? { lotes: r.lotes } : {}), ...(series ? { series } : bajas.length ? { series: d.series } : {}) }, ip: s.ip,
      });
      return { respuesta: { sinCambios: false, ...r, ...(series ? { series } : {}) }, cantidad: r.cantidad, saldo: r.saldo, valor: Math.round(Math.abs(r.cantidad) * Number(costoUnitario)) };
  }

  private async compararSeries(q: Q, productoId: string, sucursalId: string, contadas: number, numeros: string[], confirmado: boolean) {
    if (!(await productosConSeries(q, [productoId])).has(productoId)) {
      if (numeros.length) throw new BadRequestException('El producto no lleva números de serie');
      return null;
    }
    const [{ nombre }] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE id = $1`, [productoId]);
    return compararConteo(q, { productoId, nombre, sucursalId, contadas, numeros, confirmado });
  }

  private aplicarSeries(q: Q, s: Sesion, productoId: string, sucursalId: string, motivo: string, r: ConteoSeries) {
    return aplicarConteo(q, { tenantId: s.tenantId, productoId, sucursalId, usuarioId: s.usuarioId, motivo }, r);
  }

  private async seriesDeBaja(q: Q, productoId: string, sucursalId: string, cantidad: number, numeros: string[]): Promise<string[]> {
    const p = (await productosConSeries(q, [productoId])).get(productoId);
    if (!p) {
      if (numeros.length) throw new BadRequestException('El producto no lleva números de serie');
      return [];
    }
    await bloquearProductos(q, [p.baseId]);
    const [{ nombre }] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE id = $1`, [p.baseId]);
    const { ids, falta } = await seriesQueSalen(q, { productoId: p.baseId, nombre, sucursalId, cantidad: cantidad * (p.packCantidad ?? 1), numeros });
    if (falta) exigirSeries([falta]);
    return ids;
  }

  async kardex(s: Sesion, productoId: string, filtro: z.infer<typeof KardexSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{
        id: string; tipo: string; cantidad: string; saldo: string; costo_unitario: string; motivo: string | null;
        creado_en: Date; sucursal_id: string; sucursal: string; usuario: string | null; producto_venta_id: string | null; producto_venta: string | null;
        lotes: { id: string; codigo: string; vencimiento: string | null; cantidad: number }[] | null;
      }>(
        `SELECT m.id, m.tipo, m.cantidad, m.saldo, m.costo_unitario, m.motivo, m.creado_en, m.sucursal_id,
                su.nombre AS sucursal, u.nombre AS usuario, m.producto_venta_id, pv.nombre AS producto_venta,
                (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'codigo', l.codigo, 'vencimiento', l.vencimiento, 'cantidad', ml.cantidad) ORDER BY ml.id)
                   FROM movimientos_lote ml JOIN lotes l ON l.id = ml.lote_id WHERE ml.tenant_id = m.tenant_id AND ml.movimiento_id = m.id) AS lotes
           FROM movimientos_stock m
           JOIN sucursales su ON su.id = m.sucursal_id
           LEFT JOIN usuarios u ON u.id = m.usuario_id
           LEFT JOIN productos pv ON pv.id = m.producto_venta_id
          WHERE m.producto_id = $1
            AND ($2::uuid IS NULL OR m.sucursal_id = $2::uuid)
            AND ($3::bigint IS NULL OR m.id < $3::bigint)
          ORDER BY m.id DESC
          LIMIT $4`,
        [productoId, filtro.sucursalId ?? null, filtro.antesDe ?? null, filtro.limite + 1],
      ),
    );
    const datos = filas.slice(0, filtro.limite).map((f) => ({
      id: String(f.id), tipo: f.tipo, cantidad: Number(f.cantidad), saldo: Number(f.saldo), costoUnitario: Number(f.costo_unitario),
      motivo: f.motivo, creadoEn: f.creado_en, sucursal: { id: f.sucursal_id, nombre: f.sucursal }, usuario: f.usuario,
      productoVenta: f.producto_venta_id ? { id: f.producto_venta_id, nombre: f.producto_venta! } : null, lotes: f.lotes ?? [],
    }));
    return { datos, siguiente: filas.length > filtro.limite ? datos[datos.length - 1].id : null };
  }

  /** Productos con stock total bajo su mínimo, contando lo que va en camino entre sucursales, los más críticos primero. */
  async alertas(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ id: string; sku: string; nombre: string; unidad: string; stock_minimo: string; stock: string; en_camino: string }>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, p.stock_minimo, COALESCE(s.cantidad, 0) AS stock, COALESCE(t.cantidad, 0) AS en_camino
           FROM productos p
           LEFT JOIN (SELECT producto_id, sum(cantidad) AS cantidad FROM stock GROUP BY producto_id) s ON s.producto_id = p.id
           LEFT JOIN (SELECT producto_id, sum(cantidad) AS cantidad FROM ${EN_TRANSITO} x GROUP BY producto_id) t ON t.producto_id = p.id
          WHERE p.activo AND p.tipo IN ('simple', 'pesable') AND p.stock_minimo > 0
            AND COALESCE(s.cantidad, 0) + COALESCE(t.cantidad, 0) < p.stock_minimo
            -- Hito C8.2: un plato con receta de venta no lleva stock propio.
            AND NOT EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente AND r.modo = 'venta')
          ORDER BY (COALESCE(s.cantidad, 0) + COALESCE(t.cantidad, 0)) / p.stock_minimo, p.nombre
          LIMIT 50`,
      ),
    );
    return filas.map((f) => ({
      id: f.id, sku: f.sku, nombre: f.nombre, unidad: f.unidad, stockMinimo: Number(f.stock_minimo), stock: Number(f.stock), enCamino: Number(f.en_camino),
    }));
  }
}
