import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Q } from '../comun/db.service';
import { registrarMovimientos } from '../stock/movimientos';

export interface Garantia {
  productoId: string;
  descripcion: string;
  cantidad: number;
  precio: number;
}

export const totalGarantias = (garantias: Garantia[]) => garantias.reduce((t, g) => t + g.cantidad * g.precio, 0);

export async function garantiasActivas(q: Q, tenantId: string): Promise<boolean> {
  const [t] = await q<{ activa: boolean }>(`SELECT garantia_envases AS activa FROM tenants WHERE id = $1`, [tenantId]);
  return Boolean(t?.activa);
}

/**
 * Separa de las líneas de una venta los envases que se cobran como garantía. Van al precio del producto, sin listas,
 * promociones ni descuentos: es lo que se devuelve cuando el envase vuelve. Con la opción apagada no separa nada.
 */
export async function separarGarantias<L extends { productoId: string; cantidad: number; descuentoPorcentaje: number }>(q: Q, tenantId: string, lineas: L[]): Promise<{ productos: L[]; garantias: Garantia[] }> {
  if (!(await garantiasActivas(q, tenantId))) return { productos: lineas, garantias: [] };
  const envases = new Map((await buscarEnvases(q, lineas.map((l) => l.productoId))).map((e) => [e.id, e]));
  const garantias = lineas.flatMap((l): Garantia[] => {
    const e = envases.get(l.productoId);
    if (!e) return [];
    if (!e.activo) throw new BadRequestException(`${e.nombre} está inactivo`);
    if (!Number.isInteger(l.cantidad)) throw new BadRequestException(`${e.nombre} se cuenta por unidades: la cantidad debe ser entera`);
    if (l.descuentoPorcentaje > 0) throw new BadRequestException(`${e.nombre} es una garantía: no lleva descuento`);
    return [{ productoId: e.id, descripcion: e.nombre, cantidad: l.cantidad, precio: Number(e.precio) }];
  });
  return { productos: lineas.filter((l) => !envases.has(l.productoId)), garantias };
}

export const buscarEnvases = (q: Q, ids: string[]) =>
  q<{ id: string; nombre: string; precio: string; activo: boolean }>(`SELECT id, nombre, precio, activo FROM productos WHERE id = ANY($1::uuid[]) AND es_envase`, [[...new Set(ids)]]);

export async function guardarGarantias(
  q: Q,
  g: { id: string; tenantId: string; tipo: 'cobro' | 'devolucion'; sucursalId: string; ventaId: string | null; turnoId: string; usuarioId: string; autorizadoPor?: string | null; motivo: string; fecha?: Date },
  lineas: Garantia[],
) {
  await q(
    `INSERT INTO garantias_envases (id, tenant_id, tipo, sucursal_id, venta_id, turno_id, total, usuario_id, autorizado_por, creada_en) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz, now()))`,
    [g.id, g.tenantId, g.tipo, g.sucursalId, g.ventaId, g.turnoId, totalGarantias(lineas), g.usuarioId, g.autorizadoPor ?? null, g.fecha ?? null],
  );
  await q(
    `INSERT INTO garantia_envase_lineas (tenant_id, garantia_id, linea, producto_id, descripcion, cantidad, precio, total)
     SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.cantidad * x.precio
       FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, descripcion text, cantidad int, precio bigint)`,
    [g.tenantId, g.id, JSON.stringify(lineas.map((l, i) => ({ linea: i + 1, producto_id: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio })))],
  );
  await registrarMovimientos(
    q,
    lineas.map((l) => ({
      tenantId: g.tenantId, productoId: l.productoId, sucursalId: g.sucursalId, tipo: g.tipo === 'cobro' ? ('venta' as const) : ('devolucion' as const),
      cantidad: g.tipo === 'cobro' ? -l.cantidad : l.cantidad, motivo: g.motivo, usuarioId: g.usuarioId, origen: { tipo: 'garantia', id: g.id },
    })),
  );
}

/** Guarda las garantías cobradas con una venta y descuenta los envases que se fueron. */
export async function cobrarGarantias(q: Q, v: { tenantId: string; sucursalId: string; ventaId: string; turnoId: string; usuarioId: string; numero: number; fecha?: Date }, garantias: Garantia[]) {
  if (!garantias.length) return;
  await guardarGarantias(q, { ...v, id: randomUUID(), tipo: 'cobro', motivo: `Garantía, venta ${v.numero}` }, garantias);
}

export async function garantiasDeVenta(q: Q, ventaId: string): Promise<(Garantia & { total: number })[]> {
  const filas = await q<{ producto_id: string; descripcion: string; cantidad: number; precio: string; total: string }>(
    `SELECT l.producto_id, l.descripcion, l.cantidad, l.precio, l.total FROM garantia_envase_lineas l JOIN garantias_envases g ON g.id = l.garantia_id WHERE g.venta_id = $1 ORDER BY l.linea`,
    [ventaId],
  );
  return filas.map((l) => ({ productoId: l.producto_id, descripcion: l.descripcion, cantidad: Number(l.cantidad), precio: Number(l.precio), total: Number(l.total) }));
}

/** Si la caja recibe envases de vuelta: con la opción activa, o si quedaron garantías de cuando lo estuvo. */
export async function recibeEnvases(q: Q, tenantId: string): Promise<boolean> {
  if (await garantiasActivas(q, tenantId)) return true;
  const [g] = await q(`SELECT 1 FROM garantias_envases LIMIT 1`);
  return Boolean(g);
}
