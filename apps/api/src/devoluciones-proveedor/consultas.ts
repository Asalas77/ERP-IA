import { parsearRut } from '@erpia/dominio';
import type { Q } from '../comun/db.service';
import { diasEntre, hoyEnChile } from '../comun/fechas';
import { rutProveedor } from '../compras/proveedores';
import { ACREDITADO_SQL } from './automaticos-devolucion';

export type EstadoDevolucion = 'emitida' | 'acreditada' | 'cerrada' | 'anulada';

export interface DevolucionBreve {
  id: string;
  numero: number;
  fecha: string;
  estado: EstadoDevolucion;
  motivo: string;
  proveedor: { id: string; rut: string | null; razonSocial: string };
  sucursal: { id: string; nombre: string };
  compra: { id: string; tipo: string; folio: number | null } | null;
  costo: number;
  /** Costo que aún no cubre ninguna nota de crédito. */
  pendiente: number;
  /** Días desde que se emitió. */
  dias: number;
  guia: { despachoId: string; numero: number; folio: number | null; estado: string } | null;
}

export interface Devolucion extends DevolucionBreve {
  lineas: {
    linea: number;
    producto: { id: string; sku: string; nombre: string; unidad: string };
    cantidad: number;
    costoUnitario: number;
    costo: number;
    acreditada: number;
    lotes: { numero: string; cantidad: number }[];
    series: string[];
  }[];
  notasCredito: { id: string; folio: number | null; fecha: string; total: number; estado: string }[];
  nota: string | null;
  motivoCierre: string | null;
  asientoId: string | null;
  creadoPor: string;
  creadoEn: string;
}

const DESDE = `
  FROM devoluciones_proveedor dp JOIN proveedores pr ON pr.id = dp.proveedor_id JOIN sucursales su ON su.id = dp.sucursal_id LEFT JOIN compras c ON c.id = dp.compra_id
  LEFT JOIN despachos de ON de.devolucion_proveedor_id = dp.id LEFT JOIN documentos doc ON doc.despacho_id = de.id`;
const SELECT = `
  SELECT dp.*, dp.fecha::text AS fecha_texto, pr.rut, pr.dv, pr.razon_social, su.nombre AS sucursal, c.tipo AS compra_tipo, c.folio AS compra_folio,
         de.id AS despacho_id, de.numero AS despacho_numero, de.estado AS despacho_estado, doc.folio AS guia_folio, ${ACREDITADO_SQL('dp.id')} AS acreditado`;

const numeroONulo = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const aBreve = (d: Record<string, any>): DevolucionBreve => ({
  id: d.id,
  numero: Number(d.numero),
  fecha: d.fecha_texto,
  estado: d.estado,
  motivo: d.motivo,
  proveedor: { id: d.proveedor_id, rut: rutProveedor(d.rut, d.dv), razonSocial: d.razon_social },
  sucursal: { id: d.sucursal_id, nombre: d.sucursal },
  compra: d.compra_id ? { id: d.compra_id, tipo: d.compra_tipo, folio: numeroONulo(d.compra_folio) } : null,
  costo: Number(d.costo),
  pendiente: d.estado === 'emitida' ? Number(d.costo) - Number(d.acreditado) : 0,
  dias: Math.max(0, diasEntre(d.fecha_texto, hoyEnChile())),
  guia: d.despacho_id ? { despachoId: d.despacho_id, numero: Number(d.despacho_numero), folio: numeroONulo(d.guia_folio), estado: d.despacho_estado } : null,
});

export interface FiltroDevoluciones {
  estado?: EstadoDevolucion;
  proveedorId?: string;
  /** Número, folio de la guía o de la compra, proveedor o motivo. */
  buscar?: string;
  limite: number;
  desde: number;
}

export async function listarDevoluciones(q: Q, f: FiltroDevoluciones): Promise<{ datos: DevolucionBreve[]; total: number }> {
  const donde = `${DESDE}
   WHERE ($1::text IS NULL OR dp.estado = $1) AND ($2::uuid IS NULL OR dp.proveedor_id = $2)
     AND ($3::text IS NULL OR dp.numero::text = $3 OR doc.folio::text = $3 OR c.folio::text = $3 OR pr.razon_social ILIKE '%' || $3 || '%' OR dp.motivo ILIKE '%' || $3 || '%' OR pr.rut = $4)`;
  const params = [f.estado ?? null, f.proveedorId ?? null, f.buscar || null, f.buscar ? (parsearRut(f.buscar)?.cuerpo ?? null) : null];
  const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${donde}`, params);
  const filas = await q<Record<string, any>>(`${SELECT} ${donde} ORDER BY dp.fecha DESC, dp.numero DESC LIMIT $5 OFFSET $6`, [...params, f.limite, f.desde]);
  return { datos: filas.map(aBreve), total };
}

/** La devolución completa, o null si no existe. */
export async function devolucionCompleta(q: Q, id: string): Promise<Devolucion | null> {
  const [d] = await q<Record<string, any>>(
    `${SELECT}, us.nombre AS creado_por_nombre,
            (SELECT a.id FROM asientos a WHERE a.origen = 'devolucion_proveedor' AND a.origen_id = dp.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
       ${DESDE} JOIN usuarios us ON us.id = dp.creado_por WHERE dp.id = $1`,
    [id],
  );
  if (!d) return null;
  const lineas = await q<Record<string, any>>(
    `SELECT l.*, p.sku, p.nombre, p.unidad,
            COALESCE((SELECT sum(cr.cantidad) FROM devolucion_proveedor_creditos cr JOIN compras nc ON nc.id = cr.compra_id
                       WHERE cr.devolucion_id = l.devolucion_id AND cr.linea = l.linea AND nc.estado = 'aceptada'), 0) AS acreditada,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('numero', lo.codigo, 'cantidad', -ml.cantidad) ORDER BY lo.vencimiento NULLS LAST, lo.codigo)
                        FROM movimientos_stock m JOIN movimientos_lote ml ON ml.tenant_id = m.tenant_id AND ml.movimiento_id = m.id JOIN lotes lo ON lo.id = ml.lote_id
                       WHERE m.origen_tipo = 'devolucion_proveedor' AND m.origen_id = l.devolucion_id AND m.producto_id = l.producto_id AND m.cantidad < 0), '[]'::jsonb) AS lotes
       FROM devolucion_proveedor_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.devolucion_id = $1 ORDER BY l.linea`,
    [id],
  );
  const notas = await q<Record<string, any>>(`SELECT id, folio, fecha_emision::text AS fecha, total, estado FROM compras WHERE devolucion_proveedor_id = $1 ORDER BY fecha_emision, creada_en`, [id]);
  return {
    ...aBreve(d),
    lineas: lineas.map((l) => ({
      linea: Number(l.linea), producto: { id: l.producto_id, sku: l.sku, nombre: l.nombre, unidad: l.unidad }, cantidad: Number(l.cantidad), costoUnitario: Number(l.costo_unitario),
      costo: Number(l.costo), acreditada: Number(l.acreditada), lotes: l.lotes.map((x: { numero: string; cantidad: number }) => ({ numero: x.numero, cantidad: Number(x.cantidad) })), series: l.series,
    })),
    notasCredito: notas.map((n) => ({ id: n.id, folio: numeroONulo(n.folio), fecha: n.fecha, total: Number(n.total), estado: n.estado })),
    nota: d.nota,
    motivoCierre: d.motivo_cierre,
    asientoId: d.asiento_id ?? null,
    creadoPor: d.creado_por_nombre,
    creadoEn: d.creado_en,
  };
}

export interface LineaDevolvible {
  producto: { id: string; sku: string; nombre: string; unidad: string; controlLotes: boolean; controlSeries: boolean };
  comprada: number;
  devuelta: number;
  /** Lo comprado que no se ha devuelto. Además, nunca se devuelve más que el stock. */
  disponible: number;
  stock: number;
}

/** Mercadería de una compra en la unidad base de cada producto, con lo ya devuelto y el stock de una sucursal. */
export async function devolvibleDe(q: Q, compraId: string, sucursalId: string): Promise<LineaDevolvible[]> {
  const filas = await q<Record<string, any>>(
    `SELECT b.id, b.sku, b.nombre, b.unidad, b.control_lotes, b.control_series, round(x.comprada, 3) AS comprada, COALESCE(st.cantidad, 0) AS stock,
            COALESCE((SELECT sum(l.cantidad) FROM devolucion_proveedor_lineas l JOIN devoluciones_proveedor d ON d.id = l.devolucion_id
                       WHERE d.compra_id = $1 AND d.estado <> 'anulada' AND l.producto_id = b.id), 0) AS devuelta
       FROM (SELECT COALESCE(p.pack_de, p.id) AS base_id, sum(cl.cantidad * cl.factor * COALESCE(p.pack_cantidad, 1)) AS comprada, min(cl.linea) AS orden
               FROM compra_lineas cl JOIN productos p ON p.id = cl.producto_id WHERE cl.compra_id = $1 GROUP BY 1) x
       JOIN productos b ON b.id = x.base_id LEFT JOIN stock st ON st.producto_id = b.id AND st.sucursal_id = $2 ORDER BY x.orden`,
    [compraId, sucursalId],
  );
  return filas.map((f) => {
    const comprada = Number(f.comprada), devuelta = Number(f.devuelta);
    return {
      producto: { id: f.id, sku: f.sku, nombre: f.nombre, unidad: f.unidad, controlLotes: f.control_lotes, controlSeries: f.control_series },
      comprada, devuelta, disponible: Math.max(0, Math.round((comprada - devuelta) * 1000) / 1000), stock: Number(f.stock),
    };
  });
}
