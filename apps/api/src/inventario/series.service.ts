import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { seriesPorLinea } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { tienePermiso } from '../permisos/catalogo';
import { verTodo } from '../permisos/sucursales';
import { bloquearProductos } from '../stock/movimientos';
import { anotarHistoria, NumeroSerieSchema, productosConSeries, seriesDeVenta, venderSeries } from '../stock/series';

export const ListarSeriesSchema = z.object({
  /** Parte del número, desde su comienzo. */
  buscar: z.string().trim().max(60).optional(),
  productoId: z.string().uuid().optional(),
  sucursalId: z.string().uuid().optional(),
  estado: z.enum(['disponible', 'vendida', 'baja', 'en_camino', 'entregada']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const ResumenSeriesSchema = z.object({ productoId: z.string().uuid() });
export const IngresarSeriesSchema = z.object({
  productoId: z.string().uuid(),
  sucursalId: z.string().uuid(),
  numeros: z.array(NumeroSerieSchema).min(1, 'Indica al menos un número').max(1000, 'Hasta 1.000 números por vez'),
  /** De dónde vienen: el proveedor, la factura o la guía. */
  nota: z.string().trim().max(200).optional(),
});
export const CambiarSerieSchema = z
  .object({
    estado: z.enum(['disponible', 'baja']).optional(),
    sucursalId: z.string().uuid().optional(),
    motivo: z.string().trim().min(3, 'Indica el motivo').max(200),
  })
  .refine((d) => (d.estado === undefined) !== (d.sucursalId === undefined), { message: 'Indica un solo cambio: el estado o la sucursal' });
export const AnotarSeriesVentaSchema = z.object({ linea: z.number().int().min(1), series: z.array(NumeroSerieSchema).min(1, 'Indica al menos un número').max(1000) });

/** Quien vende o repara responde por una garantía en el mostrador; quien maneja el stock, por los números en bodega. */
const exigirAcceso = (s: Sesion) => {
  if (!(['ventas.crear', 'stock.ajustar', 'servicio.gestionar'] as const).some((p) => tienePermiso(s, p))) {
    throw new ForbiddenException('No tienes permiso para esto (ventas.crear, stock.ajustar o servicio.gestionar)');
  }
};

@Injectable()
export class SeriesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarSeriesSchema>) {
    exigirAcceso(s);
    const params = [f.buscar ? `${f.buscar.toUpperCase().replace(/[\\%_]/g, '\\$&')}%` : null, f.productoId ?? null, f.sucursalId ?? null, f.estado ?? null];
    const donde = `($1::text IS NULL OR x.numero LIKE $1) AND ($2::uuid IS NULL OR x.producto_id = $2) AND ($3::uuid IS NULL OR x.sucursal_id = $3) AND ($4::text IS NULL OR x.estado = $4)`;
    const leer = async (q: Q) => {
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM series x WHERE ${donde}`, params);
      const filas = await q<Record<string, any>>(`${SERIE_SQL} WHERE ${donde} ORDER BY x.numero, x.id LIMIT $5 OFFSET $6`, [...params, f.limite, f.desde]);
      return { total, datos: filas.map(aRespuesta) };
    };
    // Quien busca un número está atendiendo una garantía: puede haberse vendido en cualquier sucursal.
    return this.db.tx(s.tenantId, (q) => (params[0] === null ? leer(q) : verTodo(q, () => leer(q))));
  }

  /** Por sucursal: cuánto hay en stock, cuántos números disponibles, y cuántas unidades no tienen número (negativo: sobran números). */
  resumen(s: Sesion, productoId: string) {
    exigirAcceso(s);
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string; nombre: string; stock: string; disponibles: number }>(
        `SELECT su.id, su.nombre, COALESCE(st.cantidad, 0) AS stock,
                (SELECT count(*)::int FROM series x WHERE x.producto_id = $1 AND x.sucursal_id = su.id AND x.estado = 'disponible') AS disponibles
           FROM sucursales su LEFT JOIN stock st ON st.sucursal_id = su.id AND st.producto_id = $1
          WHERE $2::uuid[] IS NULL OR su.id = ANY($2::uuid[]) ORDER BY su.activa DESC, su.creado_en`,
        [productoId, s.sucursales ?? null],
      );
      return filas.map((x) => ({ sucursal: { id: x.id, nombre: x.nombre }, stock: Number(x.stock), disponibles: x.disponibles, sinNumero: Math.max(Number(x.stock), 0) - x.disponibles }));
    });
  }

  obtener(s: Sesion, id: string) {
    exigirAcceso(s);
    // La ficha de una garantía se ve completa aunque sea de otra sucursal.
    return this.db.tx(s.tenantId, (q) => verTodo(q, async () => {
      const [fila] = await q<Record<string, any>>(`${SERIE_SQL} WHERE x.id = $1`, [id]);
      if (!fila) throw new NotFoundException('El número de serie no existe');
      const historia = await q<Record<string, any>>(
        `SELECT m.id, m.tipo, m.motivo, m.creado_en, su.nombre AS sucursal, u.nombre AS usuario, v.numero AS venta, d.numero AS despacho
           FROM movimientos_serie m JOIN sucursales su ON su.id = m.sucursal_id LEFT JOIN usuarios u ON u.id = m.usuario_id LEFT JOIN ventas v ON v.id = m.venta_id LEFT JOIN despachos d ON d.id = m.despacho_id
          WHERE m.serie_id = $1 ORDER BY m.id DESC`,
        [id],
      );
      return {
        ...aRespuesta(fila),
        historia: historia.map((m) => ({
          id: String(m.id), tipo: m.tipo as string, motivo: m.motivo as string | null, fecha: m.creado_en as Date, sucursal: m.sucursal as string, usuario: m.usuario as string | null,
          ventaNumero: m.venta === null ? null : Number(m.venta), guiaNumero: m.despacho === null ? null : Number(m.despacho),
        })),
      };
    }));
  }

  /** Anota los números de mercadería que ya está en stock. No cambia el stock. */
  ingresar(s: Sesion, d: z.infer<typeof IngresarSeriesSchema>) {
    const numeros = [...new Set(d.numeros)].sort();
    if (numeros.length !== d.numeros.length) throw new BadRequestException('Hay números repetidos en la lista');
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ nombre: string; control_series: boolean }>(`SELECT nombre, control_series FROM productos WHERE id = $1`, [d.productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      if (!p.control_series) throw new BadRequestException(`${p.nombre} no lleva números de serie: actívalos en su ficha`);
      await this.exigirSucursal(q, d.sucursalId);
      await bloquearProductos(q, [d.productoId]);
      const [{ stock, disponibles }] = await q<{ stock: string; disponibles: number }>(
        `SELECT COALESCE((SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2), 0) AS stock,
                (SELECT count(*)::int FROM series WHERE producto_id = $1 AND sucursal_id = $2 AND estado = 'disponible') AS disponibles`,
        [d.productoId, d.sucursalId],
      );
      const libres = Math.max(0, Number(stock) - disponibles);
      if (numeros.length > libres) {
        throw new BadRequestException(libres ? `En esa sucursal hay ${libres} sin número y se indicaron ${numeros.length}` : 'En esa sucursal no queda mercadería sin número: ingresa primero el stock');
      }
      const nuevas = await q<{ id: string; numero: string }>(
        `INSERT INTO series (tenant_id, producto_id, numero, sucursal_id) SELECT $1, $2, n, $3 FROM unnest($4::text[]) AS n ON CONFLICT (tenant_id, producto_id, numero) DO NOTHING RETURNING id, numero`,
        [s.tenantId, d.productoId, d.sucursalId, numeros],
      );
      if (nuevas.length !== numeros.length) {
        const hechas = new Set(nuevas.map((x) => x.numero));
        const ya = numeros.filter((n) => !hechas.has(n));
        throw new ConflictException(`Ya ${ya.length === 1 ? 'existe la serie' : 'existen las series'} ${ya.slice(0, 5).join(', ')}${ya.length > 5 ? ` y ${ya.length - 5} más` : ''}: no se guardó ninguna`);
      }
      await anotarHistoria(q, s.tenantId, nuevas.map((x) => x.id), { tipo: 'ingreso', sucursalId: d.sucursalId, usuarioId: s.usuarioId, motivo: d.nota || undefined });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: d.productoId, accion: 'ingresar_series', cambios: { sucursalId: d.sucursalId, cantidad: numeros.length }, ip: s.ip,
      });
      return { ingresadas: nuevas.length };
    });
  }

  /** Da de baja o recupera un número, o lo cambia de sucursal. No mueve stock: eso se hace con una merma o un traslado. */
  cambiar(s: Sesion, id: string, d: z.infer<typeof CambiarSerieSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [x] = await q<{ estado: string; sucursal_id: string; numero: string }>(`SELECT estado, sucursal_id, numero FROM series WHERE id = $1 FOR UPDATE`, [id]);
      if (!x) throw new NotFoundException('El número de serie no existe');
      if (x.estado === 'vendida') throw new ConflictException('Ese número está vendido: vuelve al registrar su devolución');
      if (x.estado === 'en_camino') throw new ConflictException('Ese número va en camino: recibe o anula su traslado');
      if (x.estado === 'entregada') throw new ConflictException('Ese número se entregó con una guía por facturar: anula la guía si volvió');
      if (d.sucursalId && x.estado === 'baja') throw new ConflictException('Ese número está dado de baja: recupéralo antes de moverlo');
      if ((d.estado ?? x.estado) === x.estado && (d.sucursalId ?? x.sucursal_id) === x.sucursal_id) return { ok: true };
      if (d.sucursalId) await this.exigirSucursal(q, d.sucursalId);
      const sucursalId = d.sucursalId ?? x.sucursal_id;
      await q(`UPDATE series SET estado = $2, sucursal_id = $3 WHERE id = $1`, [id, d.estado ?? x.estado, sucursalId]);
      await anotarHistoria(q, s.tenantId, [id], { tipo: d.sucursalId ? 'traslado' : d.estado === 'baja' ? 'baja' : 'alta', sucursalId, usuarioId: s.usuarioId, motivo: d.motivo });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'serie', entidadId: id, accion: 'editar',
        cambios: { numero: x.numero, motivo: d.motivo, ...(d.estado ? { estado: { antes: x.estado, despues: d.estado } } : { sucursalId: { antes: x.sucursal_id, despues: d.sucursalId } }) }, ip: s.ip,
      });
      return { ok: true };
    });
  }

  /**
   * Anota los números que faltan en una venta ya hecha: la factura de un pedido, o una venta sin conexión que no calzó. Se
   * suman a los que tenía. La garantía corre desde la fecha de la venta.
   */
  anotarEnVenta(s: Sesion, ventaId: string, d: z.infer<typeof AnotarSeriesVentaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [v] = await q<{ sucursal_id: string; estado: string; fecha: unknown }>(
        `SELECT sucursal_id, estado, (creada_en AT TIME ZONE 'America/Santiago')::date AS fecha FROM ventas WHERE id = $1 FOR UPDATE`, [ventaId],
      );
      if (!v) throw new NotFoundException('La venta no existe');
      if (v.estado !== 'pagada') throw new ConflictException('La venta está anulada');
      const [l] = await q<{ producto_id: string; descripcion: string; cantidad: string; devuelta: string }>(
        `SELECT l.producto_id, l.descripcion, l.cantidad,
                COALESCE((SELECT sum(dl.cantidad) FROM devolucion_lineas dl JOIN devoluciones dv ON dv.id = dl.devolucion_id WHERE dv.venta_id = l.venta_id AND dl.linea = l.linea), 0) AS devuelta
           FROM venta_lineas l WHERE l.venta_id = $1 AND l.linea = $2`,
        [ventaId, d.linea],
      );
      if (!l) throw new BadRequestException(`La venta no tiene la línea ${d.linea}`);
      const p = (await productosConSeries(q, [l.producto_id])).get(l.producto_id);
      if (!p) throw new BadRequestException(`${l.descripcion} no lleva números de serie`);
      const faltan = seriesPorLinea(Number(l.cantidad) - Number(l.devuelta), p.packCantidad) - ((await seriesDeVenta(q, ventaId)).get(d.linea)?.length ?? 0);
      if (d.series.length > faltan) throw new BadRequestException(faltan > 0 ? `En esa línea ${faltan === 1 ? 'falta 1 número' : `faltan ${faltan} números`}` : 'Esa línea ya tiene todos sus números');
      await venderSeries(
        q, { tenantId: s.tenantId, sucursalId: v.sucursal_id, ventaId, usuarioId: s.usuarioId, fecha: fechaIso(v.fecha as Date)!, estricto: true, permitirMenos: true },
        [{ linea: d.linea, productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), series: d.series }],
      );
      // Un número anotado sin conexión que no calzó ya estaba en la línea: no se repite.
      await q(`UPDATE venta_lineas SET series = series || ARRAY(SELECT n FROM unnest($3::text[]) AS n WHERE NOT n = ANY (series)) WHERE venta_id = $1 AND linea = $2`, [ventaId, d.linea, d.series]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'anotar_series', cambios: { linea: d.linea, series: d.series }, ip: s.ip,
      });
      return { ok: true };
    });
  }

  private async exigirSucursal(q: Q, id: string) {
    const [su] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [id]);
    if (!su) throw new BadRequestException('La sucursal no existe');
  }
}

const SERIE_SQL = `
  SELECT x.*, p.nombre AS producto, p.sku, su.nombre AS sucursal, v.numero AS venta, d.numero AS despacho, d.fecha AS despacho_fecha, c.id AS cliente_id, c.razon_social AS cliente
    FROM series x JOIN productos p ON p.id = x.producto_id JOIN sucursales su ON su.id = x.sucursal_id
         LEFT JOIN ventas v ON v.id = x.venta_id LEFT JOIN despachos d ON d.id = x.despacho_id
         LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, d.cliente_id)`;

function aRespuesta(x: Record<string, any>) {
  const hasta = fechaIso(x.garantia_hasta);
  const cliente = x.cliente_id ? { id: x.cliente_id as string, razonSocial: x.cliente as string } : null;
  return {
    id: x.id as string,
    numero: x.numero as string,
    estado: x.estado as 'disponible' | 'vendida' | 'baja' | 'en_camino' | 'entregada',
    producto: { id: x.producto_id as string, nombre: x.producto as string, sku: x.sku as string },
    sucursal: { id: x.sucursal_id as string, nombre: x.sucursal as string },
    venta: x.venta_id
      ? { id: x.venta_id as string, numero: Number(x.venta), fecha: fechaIso(x.vendida_el), cliente }
      : null,
    /** La guía con que se entregó, mientras no se factura. */
    guia: x.despacho_id ? { id: x.despacho_id as string, numero: Number(x.despacho), fecha: fechaIso(x.despacho_fecha), cliente } : null,
    garantia: hasta ? { hasta, vigente: hasta >= hoyEnChile() } : null,
  };
}
