import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile } from '../comun/fechas';
import { anotarLotes, cantidadSinLote, cifra, CodigoLoteSchema, exigirControl, lotesEnStock, resolverLotes, VencimientoSchema } from '../stock/lotes';
import { ajustarUbicaciones } from '../stock/ubicaciones';
import { bloquearProductos } from '../stock/movimientos';
import { loteEnTransito } from './en-transito';
import { LoteConVencimiento, lotesConVencimiento, lotesPorSucursal } from './vencimientos';

const Cantidad = z.number().min(0.001, 'Debe ser mayor que cero').max(1e9);
const Motivo = z.string().trim().min(3, 'Indica el motivo').max(200);

export const LotesProductoSchema = z.object({ productoId: z.string().uuid() });
export const AsignarLoteSchema = z.object({
  productoId: z.string().uuid(), sucursalId: z.string().uuid(), codigo: CodigoLoteSchema, vencimiento: VencimientoSchema.nullish(), cantidad: Cantidad, motivo: Motivo,
});
export const QuitarLoteSchema = z.object({ loteId: z.string().uuid(), sucursalId: z.string().uuid(), cantidad: Cantidad, motivo: Motivo });
export const CorregirLoteSchema = z.object({ vencimiento: VencimientoSchema.nullable() });
export const VencimientosSchema = z.object({
  estado: z.enum(['vencidos', 'por_vencer', 'todos']).default('todos'),
  /** Por vencer dentro de tantos días. Sin indicarlo, los días de aviso de cada producto. */
  dias: z.coerce.number().int().min(0).max(3650).optional(),
  sucursalId: z.string().uuid().optional(),
  categoriaId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
  desde: z.coerce.number().int().min(0).default(0),
});
export const RastroSchema = z.object({
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

/** El libro de un lote, con el documento de cada fila y con quién fue: el proveedor de lo que entró o el cliente de lo que salió. */
const RASTRO = `
  FROM movimientos_lote ml
  JOIN sucursales su ON su.id = ml.sucursal_id
  LEFT JOIN movimientos_stock m ON m.tenant_id = ml.tenant_id AND m.id = ml.movimiento_id
  LEFT JOIN usuarios u ON u.id = ml.usuario_id
  LEFT JOIN productos plato ON plato.id = m.producto_venta_id
  LEFT JOIN compras c ON m.origen_tipo = 'compra' AND c.id = m.origen_id
  LEFT JOIN recepciones r ON m.origen_tipo = 'recepcion' AND r.id = m.origen_id
  LEFT JOIN importaciones i ON m.origen_tipo = 'importacion' AND i.id = m.origen_id
  LEFT JOIN devoluciones_proveedor dp ON m.origen_tipo = 'devolucion_proveedor' AND dp.id = m.origen_id
  LEFT JOIN proveedores p ON p.id = COALESCE(c.proveedor_id, r.proveedor_id, i.proveedor_id, dp.proveedor_id)
  LEFT JOIN devoluciones dv ON m.origen_tipo = 'devolucion' AND dv.id = m.origen_id
  LEFT JOIN despachos de ON m.origen_tipo = 'despacho' AND de.id = m.origen_id
  LEFT JOIN despachos dg ON dg.devolucion_proveedor_id = dp.id
  LEFT JOIN ventas v ON v.id = CASE WHEN m.origen_tipo IN ('venta', 'anulacion_venta') THEN m.origen_id ELSE dv.venta_id END
  LEFT JOIN clientes cl ON cl.id = COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id)
 WHERE ml.lote_id = $1`;

const MOVIMIENTO: Record<string, string> = {
  inicial: 'Stock inicial', ingreso: 'Ingreso', ajuste: 'Ajuste', merma: 'Merma', venta: 'Venta', devolucion: 'Devolución', produccion_consumo: 'Consumo en producción',
  produccion_ingreso: 'Producción', traslado_salida: 'Sale en traslado', traslado_entrada: 'Entra por traslado', asignacion: 'Asignado a mano',
  devolucion_proveedor: 'Devolución a proveedor',
};
const DOCUMENTO: Record<number, string> = {
  33: 'Factura', 34: 'Factura exenta', 39: 'Boleta', 41: 'Boleta exenta', 52: 'Guía de despacho', 61: 'Nota de crédito', 110: 'Factura de exportación', 112: 'Nota de crédito de exportación',
};

interface Persona {
  id: string;
  nombre: string;
  rut: string | null;
}

@Injectable()
export class LotesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Lotes de un producto en cada sucursal. Un pack responde por su producto base, que es el que lleva el stock. */
  porProducto(s: Sesion, productoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ id: string; unidad: string; control_lotes: boolean }>(
        `SELECT b.id, b.unidad, b.control_lotes FROM productos p JOIN productos b ON b.id = COALESCE(p.pack_de, p.id) WHERE p.id = $1`,
        [productoId],
      );
      if (!p) throw new NotFoundException('El producto no existe');
      return { productoId: p.id, unidad: p.unidad, controlLotes: p.control_lotes, sucursales: p.control_lotes ? await lotesPorSucursal(q, p.id) : [] };
    });
  }

  /** Pone en un lote mercadería que estaba sin lote: la que había al activar el control, o la que se recibió sin saberlo. */
  asignar(s: Sesion, d: z.infer<typeof AsignarLoteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await bloquearProductos(q, [d.productoId]);
      const [p] = await q<{ nombre: string; unidad: string; control_lotes: boolean; stock: string }>(
        `SELECT p.nombre, p.unidad, p.control_lotes, COALESCE(st.cantidad, 0) AS stock
           FROM productos p LEFT JOIN stock st ON st.producto_id = p.id AND st.sucursal_id = $2 WHERE p.id = $1`,
        [d.productoId, d.sucursalId],
      );
      if (!p) throw new NotFoundException('El producto no existe');
      exigirControl(p);
      const sinLote = cantidadSinLote(Number(p.stock), await lotesEnStock(q, d));
      if (d.cantidad > sinLote) {
        throw new ConflictException({ message: `En esa sucursal quedan ${cifra(sinLote)} de ${p.nombre} sin lote`, codigo: 'sin_lote_insuficiente', disponible: sinLote });
      }
      // Una receta puede haber dejado media unidad sin lote: solo se acepta la fracción al asignarlo todo.
      if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(d.cantidad) && d.cantidad !== sinLote) {
        throw new BadRequestException(`${p.nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
      }
      const lugar = { tenantId: s.tenantId, productoId: d.productoId, producto: p.nombre, sucursalId: d.sucursalId };
      const [lote] = await resolverLotes(q, lugar, [d], true);
      await anotarLotes(q, { ...lugar, movimientoId: null, motivo: d.motivo, usuarioId: s.usuarioId }, [{ loteId: lote.id, cantidad: d.cantidad }]);
      await ajustarUbicaciones(q, { ...lugar, usuarioId: s.usuarioId, motivo: d.motivo });
      await this.auditar(q, s, lote.id, 'asignar', { producto: p.nombre, codigo: lote.codigo, sucursalId: d.sucursalId, cantidad: d.cantidad, motivo: d.motivo });
      return { lote: { id: lote.id, codigo: lote.codigo, vencimiento: lote.vencimiento }, sucursales: await lotesPorSucursal(q, d.productoId) };
    });
  }

  /** Deja sin lote una cantidad que estaba en uno: se asignó al lote equivocado. */
  quitar(s: Sesion, d: z.infer<typeof QuitarLoteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const lote = await this.leer(q, d.loteId);
      await bloquearProductos(q, [lote.producto_id]);
      const [{ disponible }] = await q<{ disponible: string }>(
        `SELECT COALESCE((SELECT cantidad FROM stock_lotes WHERE lote_id = $1 AND sucursal_id = $2), 0) AS disponible`,
        [d.loteId, d.sucursalId],
      );
      if (d.cantidad > Number(disponible)) {
        throw new ConflictException({ message: `En esa sucursal quedan ${cifra(Number(disponible))} del lote ${lote.codigo}`, codigo: 'lote_sin_stock', lote: lote.codigo, disponible: Number(disponible) });
      }
      // Como al asignar: la fracción que dejó una receta solo se mueve completa.
      if (!unidadAdmiteDecimales(lote.unidad) && !Number.isInteger(d.cantidad) && d.cantidad !== Number(disponible)) {
        throw new BadRequestException(`${lote.producto} se cuenta por unidades: la cantidad debe ser un número entero`);
      }
      await anotarLotes(
        q,
        { tenantId: s.tenantId, productoId: lote.producto_id, producto: lote.producto, sucursalId: d.sucursalId, movimientoId: null, motivo: d.motivo, usuarioId: s.usuarioId },
        [{ loteId: d.loteId, cantidad: -d.cantidad }],
      );
      await ajustarUbicaciones(q, { tenantId: s.tenantId, productoId: lote.producto_id, sucursalId: d.sucursalId, usuarioId: s.usuarioId, motivo: d.motivo });
      await this.auditar(q, s, d.loteId, 'quitar', { producto: lote.producto, codigo: lote.codigo, sucursalId: d.sucursalId, cantidad: d.cantidad, motivo: d.motivo });
      return { lote: { id: d.loteId, codigo: lote.codigo, vencimiento: lote.vencimiento }, sucursales: await lotesPorSucursal(q, lote.producto_id) };
    });
  }

  /** Corrige un vencimiento mal escrito. Cambia el orden en que sale el lote desde ahora, no lo que ya salió. */
  corregir(s: Sesion, id: string, d: z.infer<typeof CorregirLoteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const lote = await this.leer(q, id);
      if (d.vencimiento !== lote.vencimiento) {
        await q(`UPDATE lotes SET vencimiento = $2 WHERE id = $1`, [id, d.vencimiento]);
        await this.auditar(q, s, id, 'editar', { producto: lote.producto, codigo: lote.codigo, vencimiento: { antes: lote.vencimiento, despues: d.vencimiento } });
      }
      return { id, codigo: lote.codigo, vencimiento: d.vencimiento };
    });
  }

  /** Lotes vencidos y por vencer, con lo que valen y lo que no se alcanzará a vender. */
  vencimientos(s: Sesion, f: z.infer<typeof VencimientosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const costos = veCostos(s);
      const todos = await lotesConVencimiento(q, hoyEnChile(), f);
      const grupos = {
        vencidos: todos.filter((l) => l.dias < 0),
        por_vencer: todos.filter((l) => l.dias >= 0 && l.dias <= (f.dias ?? l.diasAviso)),
        todos,
      };
      const totales = (lotes: LoteConVencimiento[]) => ({
        lotes: lotes.length,
        valor: costos ? lotes.reduce((n, l) => n + Math.round(l.cantidad * l.costo), 0) : null,
        valorSobrante: costos ? lotes.reduce((n, l) => n + Math.round(l.sobrante * l.costo), 0) : null,
      });
      return {
        total: grupos[f.estado].length,
        totales: { vencidos: totales(grupos.vencidos), porVencer: totales(grupos.por_vencer) },
        datos: grupos[f.estado].slice(f.desde, f.desde + f.limite).map(({ costo, salidaDiaria, ...l }) => ({
          ...l, salidaDiaria: Math.round(salidaDiaria * 1000) / 1000, valor: costos ? Math.round(l.cantidad * costo) : null, valorSobrante: costos ? Math.round(l.sobrante * costo) : null,
        })),
      };
    });
  }

  /** De dónde vino un lote, por dónde pasó y a quién se vendió: lo que se necesita para retirarlo del mercado. */
  rastrear(s: Sesion, id: string, f: z.infer<typeof RastroSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const lote = await this.leer(q, id);
      const existencias = await q<{ id: string; nombre: string; cantidad: string }>(
        `SELECT su.id, su.nombre, sl.cantidad FROM stock_lotes sl JOIN sucursales su ON su.id = sl.sucursal_id WHERE sl.lote_id = $1 AND sl.cantidad > 0 ORDER BY su.nombre`,
        [id],
      );
      const [r] = await q<{ total: number; clientes: number; vendido: string; sin_cliente: string }>(
        `SELECT count(*)::int AS total, count(DISTINCT cl.id)::int AS clientes, COALESCE(-sum(ml.cantidad) FILTER (WHERE m.tipo IN ('venta', 'devolucion')), 0) AS vendido,
                COALESCE(-sum(ml.cantidad) FILTER (WHERE m.tipo IN ('venta', 'devolucion') AND cl.id IS NULL), 0) AS sin_cliente ${RASTRO}`,
        [id],
      );
      return {
        id, codigo: lote.codigo, vencimiento: lote.vencimiento, dias: lote.vencimiento === null ? null : diasEntre(hoyEnChile(), lote.vencimiento),
        producto: { id: lote.producto_id, sku: lote.sku, nombre: lote.producto, unidad: lote.unidad },
        existencias: existencias.map((e) => ({ sucursal: { id: e.id, nombre: e.nombre }, cantidad: Number(e.cantidad) })),
        enCamino: await loteEnTransito(q, id),
        /** Lo vendido descuenta lo devuelto. Sin cliente: ventas en que no se le pidieron sus datos. */
        vendido: Number(r.vendido), vendidoSinCliente: Number(r.sin_cliente), clientes: r.clientes,
        total: r.total, movimientos: await this.movimientos(q, id, f.limite, f.desde),
      };
    });
  }

  /** La trazabilidad completa en un CSV (separado por punto y coma, con BOM). */
  rastroCsv(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const lote = await this.leer(q, id);
      const fechaHora = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' });
      const filas: (string | number | null)[][] = [
        [`Lote ${lote.codigo} de ${lote.producto} (${lote.sku})`, lote.vencimiento ? `Vence el ${lote.vencimiento}` : 'Sin vencimiento'],
        ['Fecha', 'Movimiento', 'Detalle', 'Documento', 'Sucursal', 'Cantidad', 'Cliente', 'RUT del cliente', 'Teléfono', 'Correo', 'Proveedor', 'RUT del proveedor', 'Lotes de la producción', 'Registrado por'],
      ];
      for (const m of await this.movimientos(q, id)) {
        filas.push([
          fechaHora.format(new Date(m.fecha)), MOVIMIENTO[m.tipo] ?? m.tipo, [m.motivo, m.plato].filter(Boolean).join(', '),
          m.documento && `${DOCUMENTO[m.documento.tipoDte] ?? `Documento ${m.documento.tipoDte}`} ${m.documento.folio ? `N° ${m.documento.folio}` : 'sin folio'}`,
          m.sucursal.nombre, m.cantidad, m.cliente?.nombre ?? null, m.cliente?.rut ?? null, m.cliente?.telefono ?? null, m.cliente?.email ?? null,
          m.proveedor?.nombre ?? null, m.proveedor?.rut ?? null, m.lotesProduccion.map((l) => `${l.codigo} (${l.producto})`).join(', '), m.usuario,
        ]);
      }
      return { contenido: `\uFEFF${filas.map((f) => f.map(celda).join(';')).join('\r\n')}\r\n`, nombre: `lote-${lote.codigo.replace(/[^A-Z0-9.]+/g, '-')}-${hoyEnChile()}.csv` };
    });
  }

  /** Las filas del libro del lote, de la más reciente a la más antigua. Sin límite, todas. */
  private async movimientos(q: Q, id: string, limite?: number, desde = 0) {
    const filas = await q<Record<string, any>>(
      `SELECT ml.id, ml.cantidad, ml.creado_en, COALESCE(m.motivo, ml.motivo) AS motivo, COALESCE(m.tipo, 'asignacion') AS tipo, su.id AS sucursal_id, su.nombre AS sucursal,
              u.nombre AS usuario, plato.nombre AS plato, m.origen_tipo, CASE WHEN m.origen_tipo = 'recepcion' THEN r.orden_compra_id ELSE m.origen_id END AS origen_id,
              p.id AS proveedor_id, p.razon_social AS proveedor, p.rut AS proveedor_rut, p.dv AS proveedor_dv,
              cl.id AS cliente_id, cl.razon_social AS cliente, cl.rut AS cliente_rut, cl.dv AS cliente_dv, cl.telefono, cl.email,
              CASE WHEN dv.id IS NOT NULL THEN (SELECT to_jsonb(d) FROM (SELECT id, tipo_dte, folio FROM documentos WHERE devolucion_id = dv.id ORDER BY creado_en DESC LIMIT 1) d)
                   WHEN COALESCE(de.id, dg.id) IS NOT NULL THEN (SELECT to_jsonb(d) FROM (SELECT id, tipo_dte, folio FROM documentos WHERE despacho_id = COALESCE(de.id, dg.id)) d)
                   WHEN v.id IS NOT NULL THEN (SELECT to_jsonb(d) FROM (SELECT id, tipo_dte, folio FROM documentos WHERE venta_id = v.id) d) END AS documento,
              CASE WHEN m.origen_tipo = 'orden_produccion' THEN
                (SELECT jsonb_agg(DISTINCT jsonb_build_object('id', ol.id, 'codigo', ol.codigo, 'producto', op.nombre))
                   FROM movimientos_stock om JOIN movimientos_lote oml ON oml.tenant_id = om.tenant_id AND oml.movimiento_id = om.id
                        JOIN lotes ol ON ol.id = oml.lote_id JOIN productos op ON op.id = ol.producto_id
                  WHERE om.origen_tipo = 'orden_produccion' AND om.origen_id = m.origen_id AND om.tipo <> m.tipo) END AS lotes_produccion
       ${RASTRO} ORDER BY ml.id DESC LIMIT $2 OFFSET $3`,
      [id, limite ?? null, desde],
    );
    const persona = (f: Record<string, any>, k: 'cliente' | 'proveedor'): Persona | null =>
      f[`${k}_id`] ? { id: f[`${k}_id`], nombre: f[k], rut: f[`${k}_rut`] === null ? null : normalizarRut({ cuerpo: Number(f[`${k}_rut`]), dv: f[`${k}_dv`] }) } : null;
    return filas.map((f) => {
      const cliente = persona(f, 'cliente');
      return {
        id: String(f.id), fecha: new Date(f.creado_en).toISOString(), tipo: f.tipo as string, cantidad: Number(f.cantidad), motivo: f.motivo as string | null,
        sucursal: { id: f.sucursal_id as string, nombre: f.sucursal as string }, usuario: f.usuario as string | null,
        /** El plato vendido que consumió este insumo. */
        plato: f.plato as string | null,
        origen: f.origen_id ? { tipo: f.origen_tipo as string, id: f.origen_id as string } : null,
        documento: f.documento ? { id: f.documento.id as string, tipoDte: Number(f.documento.tipo_dte), folio: f.documento.folio === null ? null : Number(f.documento.folio) } : null,
        cliente: cliente && { ...cliente, telefono: f.telefono as string | null, email: f.email as string | null }, proveedor: persona(f, 'proveedor'),
        /** En una orden de producción: los lotes que salieron de ella, si este fue insumo, o los que se usaron, si este es el elaborado. */
        lotesProduccion: (f.lotes_produccion ?? []) as { id: string; codigo: string; producto: string }[],
      };
    });
  }

  private async leer(q: Q, id: string) {
    const [lote] = await q<{ codigo: string; vencimiento: string | null; producto_id: string; producto: string; sku: string; unidad: string }>(
      `SELECT l.codigo, l.vencimiento::text AS vencimiento, p.id AS producto_id, p.nombre AS producto, p.sku, p.unidad FROM lotes l JOIN productos p ON p.id = l.producto_id WHERE l.id = $1`,
      [id],
    );
    if (!lote) throw new NotFoundException('El lote no existe');
    return lote;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'lote', entidadId: id, accion, cambios, ip: s.ip });
  }
}

/** Celda de un CSV. Un texto que Excel tomaría por fórmula lleva un apóstrofo: los nombres los escribe cualquiera. */
function celda(v: string | number | null): string {
  if (v === null) return '';
  if (typeof v === 'number') return String(v).replace('.', ',');
  const t = /^[=+\-@\t\r]/.test(v) && !/^[+-][\d\s]+$/.test(v) ? `'${v}` : v;
  return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
