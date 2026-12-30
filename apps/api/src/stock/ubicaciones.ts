import { BadRequestException } from '@nestjs/common';
import type { Q } from '../comun/db.service';
import { redondear3 } from '../produccion/calculo';
import type { ParteLote } from './lotes';
import type { TipoMovimiento } from './movimientos';

/**
 * Libro de las ubicaciones. Valen siempre tres reglas, las del libro de lotes: lo que hay de un producto (y lote) en una
 * ubicación es la suma de sus movimientos_ubicacion; nunca es negativo; y lo ubicado no suma más que el stock de la sucursal
 * (ni más que cada lote, ni lo sin lote más que la mercadería sin lote). La diferencia es «sin ubicar». Nunca se bloquea una
 * venta: cuando el stock baja, se descuentan las ubicaciones. Quien llama ya bloqueó el producto (bloquearProductos).
 */

export interface Fila {
  ubicacionId: string;
  loteId: string | null;
  cantidad: number;
  tipo: 'venta' | 'reserva' | 'recepcion' | 'danado';
  orden: number;
  codigo: string;
  vencimiento: string | null;
  habitual: boolean;
}

export interface Lugar {
  tenantId: string;
  productoId: string;
  sucursalId: string;
}

export interface Parte {
  ubicacionId: string;
  loteId: string | null;
  /** Con signo. */
  cantidad: number;
}

/** De dónde salen las cosas cuando no se indica otra: la habitual, las de venta, las de reserva, las de recepción y al final lo dañado. */
const RANGO = { venta: 1, reserva: 2, recepcion: 3, danado: 4 } as const;

export async function filasUbicadas(q: Q, l: Lugar): Promise<Fila[]> {
  const filas = await q<Record<string, any>>(
    `SELECT s.ubicacion_id, s.lote_id, s.cantidad, u.tipo, u.orden, u.codigo, lo.vencimiento::text AS vencimiento,
            COALESCE(pu.ubicacion_id = s.ubicacion_id, false) AS habitual
       FROM stock_ubicaciones s
       JOIN ubicaciones u ON u.tenant_id = s.tenant_id AND u.id = s.ubicacion_id
       LEFT JOIN lotes lo ON lo.tenant_id = s.tenant_id AND lo.id = s.lote_id
       LEFT JOIN producto_ubicaciones pu ON pu.tenant_id = s.tenant_id AND pu.producto_id = s.producto_id AND pu.sucursal_id = s.sucursal_id
      WHERE s.producto_id = $1 AND s.sucursal_id = $2 AND s.cantidad > 0`,
    [l.productoId, l.sucursalId],
  );
  return filas.map((f) => ({
    ubicacionId: f.ubicacion_id, loteId: f.lote_id, cantidad: Number(f.cantidad), tipo: f.tipo, orden: Number(f.orden), codigo: f.codigo,
    vencimiento: f.vencimiento, habitual: f.habitual,
  }));
}

/** El orden en que salen: lo indicado, el rango de la ubicación y, entre iguales, lo que vence antes. */
export function ordenDeSalida(indicadas: string[] = []) {
  const rango = (f: Fila) => {
    const i = indicadas.indexOf(f.ubicacionId);
    if (i >= 0) return i - indicadas.length;
    return f.habitual && f.tipo !== 'danado' ? 0 : RANGO[f.tipo];
  };
  return (a: Fila, b: Fila) =>
    rango(a) - rango(b) || (a.vencimiento ?? '9999-12-31').localeCompare(b.vencimiento ?? '9999-12-31') || a.orden - b.orden || a.codigo.localeCompare(b.codigo);
}

/** Escribe los movimientos y deja al día lo que hay en cada ubicación. */
export async function anotarUbicaciones(
  q: Q,
  a: Lugar & { movimientoId?: string | null; operacionId?: string | null; tipo: 'stock' | 'mover' | 'conteo'; motivo?: string | null; usuarioId: string | null },
  partes: Parte[],
): Promise<void> {
  const sumas = new Map<string, Parte>();
  for (const p of partes) {
    const clave = `${p.ubicacionId}|${p.loteId ?? ''}`;
    sumas.set(clave, { ...p, cantidad: redondear3((sumas.get(clave)?.cantidad ?? 0) + p.cantidad) });
  }
  const netas = [...sumas.values()].filter((p) => p.cantidad !== 0);
  if (!netas.length) return;
  await q(
    `INSERT INTO movimientos_ubicacion (tenant_id, ubicacion_id, sucursal_id, producto_id, lote_id, cantidad, tipo, movimiento_id, operacion_id, motivo, usuario_id)
     SELECT $1, x."ubicacionId", $2, $3, x."loteId", x.cantidad, $4, $5, $6, $7, $8
       FROM jsonb_to_recordset($9::jsonb) AS x("ubicacionId" uuid, "loteId" uuid, cantidad numeric)`,
    [a.tenantId, a.sucursalId, a.productoId, a.tipo, a.movimientoId ?? null, a.operacionId ?? null, a.motivo ?? null, a.usuarioId, JSON.stringify(netas)],
  );
  const salen = netas.filter((p) => p.cantidad < 0);
  if (salen.length) {
    await q(
      `UPDATE stock_ubicaciones s SET cantidad = s.cantidad + x.cantidad, actualizado_en = now()
         FROM jsonb_to_recordset($2::jsonb) AS x("ubicacionId" uuid, "loteId" uuid, cantidad numeric)
        WHERE s.ubicacion_id = x."ubicacionId" AND s.producto_id = $1 AND s.lote_id IS NOT DISTINCT FROM x."loteId"`,
      [a.productoId, JSON.stringify(salen)],
    );
  }
  const entran = netas.filter((p) => p.cantidad > 0);
  if (entran.length) {
    await q(
      `INSERT INTO stock_ubicaciones (tenant_id, ubicacion_id, sucursal_id, producto_id, lote_id, cantidad)
       SELECT $1, x."ubicacionId", $2, $3, x."loteId", x.cantidad FROM jsonb_to_recordset($4::jsonb) AS x("ubicacionId" uuid, "loteId" uuid, cantidad numeric)
       ON CONFLICT (tenant_id, ubicacion_id, producto_id, (COALESCE(lote_id, '00000000-0000-0000-0000-000000000000'::uuid)))
       DO UPDATE SET cantidad = stock_ubicaciones.cantidad + EXCLUDED.cantidad, actualizado_en = now()`,
      [a.tenantId, a.sucursalId, a.productoId, JSON.stringify(entran)],
    );
  }
  await q(`DELETE FROM stock_ubicaciones WHERE producto_id = $1 AND sucursal_id = $2 AND cantidad = 0`, [a.productoId, a.sucursalId]);
}

/** Lo que hay del producto en la sucursal, por lote ('' es sin lote). Con el stock negativo no cabe nada. */
export async function existenciasPorLote(q: Q, l: Lugar): Promise<Map<string, number>> {
  const [st] = await q<{ cantidad: string }>(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [l.productoId, l.sucursalId]);
  const lotes = await q<{ lote_id: string; cantidad: string }>(
    `SELECT lote_id, cantidad FROM stock_lotes WHERE producto_id = $1 AND sucursal_id = $2 AND cantidad > 0`,
    [l.productoId, l.sucursalId],
  );
  const mapa = new Map(lotes.map((x) => [x.lote_id, Number(x.cantidad)]));
  const enLotes = [...mapa.values()].reduce((t, n) => redondear3(t + n), 0);
  mapa.set('', Math.max(redondear3(Number(st?.cantidad ?? 0) - enLotes), 0));
  return mapa;
}

/**
 * Deja lo ubicado dentro de las reglas. Lo que sobra de un lote (se le quitó o se asignó) pasa a otro con lugar, en la misma
 * ubicación; lo que ya no tiene dónde quedar sale de las ubicaciones, en el orden de siempre.
 */
export async function ajustarUbicaciones(
  q: Q,
  a: Lugar & { movimientoId?: string | null; usuarioId: string | null; motivo?: string },
): Promise<void> {
  const filas = (await filasUbicadas(q, a)).sort(ordenDeSalida());
  if (!filas.length) return;
  const caben = await existenciasPorLote(q, a);
  const ubicado = new Map<string, number>();
  for (const f of filas) ubicado.set(f.loteId ?? '', redondear3((ubicado.get(f.loteId ?? '') ?? 0) + f.cantidad));
  const libre = (lote: string) => redondear3((caben.get(lote) ?? 0) - (ubicado.get(lote) ?? 0));
  const partes: Parte[] = [];
  for (const [lote, total] of [...ubicado]) {
    let sobra = redondear3(total - (caben.get(lote) ?? 0));
    for (const f of filas) {
      if (sobra <= 0) break;
      if ((f.loteId ?? '') !== lote) continue;
      let n = Math.min(sobra, f.cantidad);
      sobra = redondear3(sobra - n);
      partes.push({ ubicacionId: f.ubicacionId, loteId: f.loteId, cantidad: -n });
      for (const destino of caben.keys()) {
        const pasa = Math.min(n, libre(destino));
        if (destino === lote || pasa <= 0) continue;
        partes.push({ ubicacionId: f.ubicacionId, loteId: destino || null, cantidad: pasa });
        ubicado.set(destino, redondear3((ubicado.get(destino) ?? 0) + pasa));
        n = redondear3(n - pasa);
      }
    }
  }
  await anotarUbicaciones(q, { ...a, tipo: 'stock' }, partes);
}

interface Movimiento extends Lugar {
  movimientoId: string;
  usuarioId: string | null;
  tipo: TipoMovimiento;
  /** Con signo, ya en la unidad que lleva el stock. */
  cantidad: number;
  saldo: number;
  /** Si la sucursal tiene las ubicaciones activas. Sin ellas solo se descuenta lo que quedó ubicado. */
  usa: boolean;
  indicadas?: string[];
  lotes: ParteLote[];
}

/** Reparte un movimiento del kardex entre las ubicaciones. Lo llama solo registrarMovimiento. */
export async function moverUbicaciones(q: Q, m: Movimiento): Promise<void> {
  // Desactivadas, no se toca lo ubicado mientras quepa en el stock: ajustarUbicaciones solo recorta lo que sobra.
  if (m.cantidad < 0 && m.usa) await salida(q, m);
  else if (m.cantidad > 0 && m.usa) await entrada(q, m);
  await ajustarUbicaciones(q, m);
}

/** Lo indicado, la habitual, las de venta, las de reserva y al final lo sin ubicar. Lo dañado solo en mermas y devoluciones al proveedor. */
async function salida(q: Q, m: Movimiento): Promise<void> {
  const danado = m.tipo === 'merma' || m.tipo === 'devolucion_proveedor';
  const filas = (await filasUbicadas(q, m)).sort(ordenDeSalida(m.indicadas));
  const partes: Parte[] = [];
  const sacar = (cantidad: number, deLote: string | null) => {
    let resto = cantidad;
    for (const f of filas) {
      if (resto <= 0) break;
      if (f.loteId !== deLote || f.cantidad <= 0 || (f.tipo === 'danado' && !danado && !m.indicadas?.includes(f.ubicacionId))) continue;
      const n = Math.min(resto, f.cantidad);
      f.cantidad = redondear3(f.cantidad - n);
      resto = redondear3(resto - n);
      partes.push({ ubicacionId: f.ubicacionId, loteId: f.loteId, cantidad: -n });
    }
  };
  let sinLote = -m.cantidad;
  for (const p of m.lotes) {
    sacar(-p.cantidad, p.loteId);
    sinLote = redondear3(sinLote + p.cantidad);
  }
  sacar(sinLote, null);
  await anotarUbicaciones(q, { ...m, tipo: 'stock' }, partes);
}

/** A la ubicación indicada; si no, a la de recepción; si no, a la habitual; si no, queda sin ubicar. */
async function entrada(q: Q, m: Movimiento): Promise<void> {
  const indicada = m.indicadas?.[0];
  const [destino] = await q<{ id: string }>(
    `SELECT u.id FROM ubicaciones u
       LEFT JOIN producto_ubicaciones pu ON pu.tenant_id = u.tenant_id AND pu.ubicacion_id = u.id AND pu.producto_id = $2
      WHERE u.sucursal_id = $1 AND u.activa AND CASE WHEN $3::uuid IS NULL THEN u.tipo = 'recepcion' OR pu.ubicacion_id IS NOT NULL ELSE u.id = $3 END
      ORDER BY (u.tipo = 'recepcion') DESC, u.orden, u.codigo LIMIT 1`,
    [m.sucursalId, m.productoId, indicada ?? null],
  );
  if (!destino) {
    if (indicada) throw new BadRequestException('Esa ubicación no existe en la sucursal o está inactiva');
    return;
  }
  // Lo que solo cubrió un stock negativo ya no está: no se ubica.
  const [{ ubicado }] = await q<{ ubicado: string }>(
    `SELECT COALESCE(sum(cantidad), 0) AS ubicado FROM stock_ubicaciones WHERE producto_id = $1 AND sucursal_id = $2`,
    [m.productoId, m.sucursalId],
  );
  let cabe = Math.max(redondear3(Math.max(m.saldo, 0) - Number(ubicado)), 0);
  const conLote = m.lotes.reduce((t, p) => redondear3(t + p.cantidad), 0);
  const partes: Parte[] = [];
  for (const p of [...m.lotes, { loteId: null, cantidad: redondear3(m.cantidad - conLote) }]) {
    const n = Math.min(p.cantidad, cabe);
    if (n <= 0) continue;
    cabe = redondear3(cabe - n);
    partes.push({ ubicacionId: destino.id, loteId: p.loteId, cantidad: n });
  }
  await anotarUbicaciones(q, { ...m, tipo: 'stock' }, partes);
}
