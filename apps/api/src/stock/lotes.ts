import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import type { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';
import { redondear3 } from '../produccion/calculo';
import type { LoteMovimiento, OrigenSalida } from './movimientos';

/**
 * Libro de los lotes (hito M2). Valen siempre tres reglas: lo que hay de un lote en una sucursal es la suma de sus filas en
 * movimientos_lote; nunca es negativo; y los lotes de un producto en una sucursal no suman más que su stock. La diferencia
 * es mercadería sin lote. Quien llama ya bloqueó el producto (bloquearProductos): nada cambia entre leer y escribir.
 */

export const VencimientoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => {
    const d = new Date(`${f}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(f);
  }, 'La fecha no es válida');

export const CodigoLoteSchema = z.string().trim().min(1, 'Escribe el código del lote').max(40).toUpperCase();

/** Un lote de mercadería que entra: si el código no existe en el producto, se crea. La cantidad va en unidades del producto. */
export const LoteEntradaSchema = z.object({
  codigo: CodigoLoteSchema,
  vencimiento: VencimientoSchema.nullish(),
  cantidad: z.number().min(0.001, 'Debe ser mayor que cero').max(1e9),
});
export const LotesEntradaSchema = z.array(LoteEntradaSchema).max(50);

/** Lotes de un movimiento a mano: los que ya existen, por su id, o uno que entra, por su código. */
export const LotesMovimientoSchema = z
  .array(LoteEntradaSchema.extend({ codigo: CodigoLoteSchema.optional(), loteId: z.string().uuid().optional() }).refine((l) => l.loteId || l.codigo, { message: 'Indica el lote', path: ['codigo'] }))
  .max(50);

interface LoteConocido {
  id: string;
  codigo: string;
  vencimiento: string | null;
}
export interface Lote extends LoteConocido {
  cantidad: number;
}

/** Lo que entra (+) o sale (−) de un lote. */
export interface ParteLote {
  loteId: string;
  cantidad: number;
}

/** Producto que lleva el stock (nunca un pack) y sucursal cuyos lotes se mueven. */
interface Lugar {
  tenantId: string;
  productoId: string;
  /** Nombre del producto, para los mensajes. */
  producto: string;
  sucursalId: string;
}

const sumar = (lotes: { cantidad: number }[]) => redondear3(lotes.reduce((t, l) => t + l.cantidad, 0));
export const cifra = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 3 });
const diaMesAnio = (f: string) => f.split('-').reverse().join('-');

/**
 * Lotes con existencia de un producto, en una sucursal o en todas, en el orden en que salen: los vigentes por vencimiento,
 * los que no vencen y al final los vencidos.
 */
export async function lotesEnStock(q: Q, l: { productoId: string; sucursalId?: string }): Promise<(Lote & { sucursalId: string })[]> {
  const filas = await q<Lote & { sucursalId: string }>(
    `SELECT l.id, l.codigo, l.vencimiento::text AS vencimiento, s.cantidad, s.sucursal_id AS "sucursalId"
       FROM stock_lotes s JOIN lotes l ON l.tenant_id = s.tenant_id AND l.id = s.lote_id
      WHERE s.producto_id = $1 AND ($2::uuid IS NULL OR s.sucursal_id = $2) AND s.cantidad > 0
      ORDER BY CASE WHEN l.vencimiento IS NULL THEN 1 WHEN l.vencimiento < $3::date THEN 2 ELSE 0 END, l.vencimiento, l.creado_en, l.id`,
    [l.productoId, l.sucursalId ?? null, hoyEnChile()],
  );
  return filas.map((f) => ({ ...f, cantidad: Number(f.cantidad) }));
}

/** Lo que hay en una sucursal que no es de ningún lote. */
export const cantidadSinLote = (stock: number, lotes: { cantidad: number }[]) => Math.max(redondear3(stock - sumar(lotes)), 0);

export const exigirControl = (p: { nombre: string; control_lotes: boolean }) => {
  if (!p.control_lotes) throw new BadRequestException(`${p.nombre} no lleva control de lotes: actívalo en la ficha del producto`);
};

const exigirQueQuepan = (producto: string, lotes: { cantidad: number }[], total: number) => {
  if (sumar(lotes) > total) throw new BadRequestException(`Los lotes de ${producto} suman ${cifra(sumar(lotes))}, más que los ${cifra(total)} que se mueven`);
};

/** El lote conocido que corresponde a lo pedido. Un código que ya existe con otro vencimiento es un error de digitación o de rótulo: no se mezclan. */
function buscarLote<T extends LoteConocido>(conocidos: T[], p: LoteMovimiento, producto: string): T | undefined {
  const lote = conocidos.find((c) => (p.loteId ? c.id === p.loteId : c.codigo === p.codigo));
  if (lote && p.vencimiento && p.vencimiento !== lote.vencimiento) {
    throw new ConflictException({
      message: `El lote ${lote.codigo} de ${producto} ya existe ${lote.vencimiento ? `con vencimiento ${diaMesAnio(lote.vencimiento)}` : 'sin vencimiento'}. Usa ese lote o corrige su fecha en la página del lote.`,
      codigo: 'lote_otro_vencimiento', loteId: lote.id, lote: lote.codigo, vencimiento: lote.vencimiento,
    });
  }
  return lote;
}

/** Los lotes indicados por id o por código, con los repetidos sumados y del que vence antes al que vence después. */
export async function resolverLotes(q: Q, l: Lugar, pedidos: LoteMovimiento[], crear: boolean): Promise<Lote[]> {
  if (!pedidos.length) return [];
  const conocidos = await q<LoteConocido>(
    `SELECT id, codigo, vencimiento::text AS vencimiento FROM lotes WHERE producto_id = $1 AND (id = ANY($2::uuid[]) OR codigo = ANY($3::text[]))`,
    [l.productoId, pedidos.flatMap((p) => p.loteId ?? []), pedidos.flatMap((p) => (p.loteId ? [] : (p.codigo ?? [])))],
  );
  const lotes = new Map<string, Lote>();
  for (const p of pedidos) {
    let lote = buscarLote(conocidos, p, l.producto);
    if (!lote) {
      if (p.loteId || !crear) throw new NotFoundException(`${l.producto} no tiene ese lote${p.codigo ? `: ${p.codigo}` : ''}`);
      [lote] = await q<LoteConocido>(
        `INSERT INTO lotes (tenant_id, producto_id, codigo, vencimiento) VALUES ($1, $2, $3, $4) RETURNING id, codigo, vencimiento::text AS vencimiento`,
        [l.tenantId, l.productoId, p.codigo, p.vencimiento ?? null],
      );
      conocidos.push(lote);
    }
    lotes.set(lote.id, { ...lote, cantidad: redondear3((lotes.get(lote.id)?.cantidad ?? 0) + p.cantidad) });
  }
  return [...lotes.values()].sort((a, b) => (a.vencimiento ?? '9999-12-31').localeCompare(b.vencimiento ?? '9999-12-31'));
}

/**
 * Revisa los lotes de líneas cuya mercadería entra más adelante (una compra por aceptar, una importación por costear), para
 * que un error se vea al guardarlas y no al recibir. `unidades` va en la unidad del producto de la línea.
 */
export async function validarLotesDeLineas(q: Q, lineas: { productoId?: string | null; unidades: number; lotes?: LoteMovimiento[] }[]): Promise<void> {
  const conLotes = lineas.flatMap((l) => (l.lotes?.length ? [{ ...l, lotes: l.lotes }] : []));
  if (!conLotes.length) return;
  const productos = await q<{ id: string; base_id: string; nombre: string; unidad: string; control_lotes: boolean; por_pack: string }>(
    `SELECT p.id, b.id AS base_id, b.nombre, b.unidad, b.control_lotes, COALESCE(p.pack_cantidad, 1) AS por_pack
       FROM productos p JOIN productos b ON b.id = COALESCE(p.pack_de, p.id) WHERE p.id = ANY($1::uuid[])`,
    [conLotes.map((l) => l.productoId ?? null)],
  );
  const conocidos = await q<LoteConocido & { producto_id: string }>(
    `SELECT id, producto_id, codigo, vencimiento::text AS vencimiento FROM lotes WHERE producto_id = ANY($1::uuid[]) AND codigo = ANY($2::text[])`,
    [productos.map((p) => p.base_id), conLotes.flatMap((l) => l.lotes.map((x) => x.codigo ?? null))],
  );
  for (const l of conLotes) {
    const p = productos.find((x) => x.id === l.productoId);
    if (!p) throw new BadRequestException('Solo una línea de mercadería lleva lotes');
    exigirControl(p);
    exigirQueQuepan(p.nombre, l.lotes, redondear3(l.unidades * Number(p.por_pack)));
    if (!unidadAdmiteDecimales(p.unidad) && !l.lotes.every((x) => Number.isInteger(x.cantidad))) {
      throw new BadRequestException(`${p.nombre} se cuenta por unidades: la cantidad de cada lote debe ser un número entero`);
    }
    for (const x of l.lotes) {
      const propio = buscarLote(conocidos.filter((c) => c.producto_id === p.base_id), x, p.nombre);
      if (!propio) conocidos.push({ id: '', producto_id: p.base_id, codigo: x.codigo!, vencimiento: x.vencimiento ?? null });
    }
  }
}

/** De lo que una fila del kardex dejó en lotes, lo que aún queda en su sucursal: para revertirla se saca de ahí primero. */
export async function lotesPorRevertir(q: Q, movimientoId: string): Promise<LoteMovimiento[]> {
  const filas = await q<{ lote_id: string; cantidad: string }>(
    `SELECT ml.lote_id, LEAST(ml.cantidad, s.cantidad) AS cantidad
       FROM movimientos_lote ml JOIN stock_lotes s ON s.tenant_id = ml.tenant_id AND s.lote_id = ml.lote_id AND s.sucursal_id = ml.sucursal_id
      WHERE ml.movimiento_id = $1::bigint AND ml.cantidad > 0 AND s.cantidad > 0`,
    [movimientoId],
  );
  return filas.map((f) => ({ loteId: f.lote_id, cantidad: Number(f.cantidad) }));
}

/** Escribe en el libro lo que entra o sale de cada lote (todo del mismo signo) y deja al día su existencia en la sucursal. */
export async function anotarLotes(
  q: Q,
  a: Lugar & { movimientoId: string | null; motivo?: string; usuarioId: string | null },
  partes: ParteLote[],
): Promise<void> {
  if (!partes.length) return;
  const filas = JSON.stringify(partes);
  await q(
    `INSERT INTO movimientos_lote (tenant_id, lote_id, sucursal_id, movimiento_id, cantidad, motivo, usuario_id)
     SELECT $1, x."loteId", $2, $3, x.cantidad, $4, $5 FROM jsonb_to_recordset($6::jsonb) AS x("loteId" uuid, cantidad numeric)`,
    [a.tenantId, a.sucursalId, a.movimientoId, a.motivo ?? null, a.usuarioId, filas],
  );
  if (partes[0].cantidad > 0) {
    await q(
      `INSERT INTO stock_lotes (tenant_id, lote_id, sucursal_id, producto_id, cantidad)
       SELECT $1, x."loteId", $2, $3, x.cantidad FROM jsonb_to_recordset($4::jsonb) AS x("loteId" uuid, cantidad numeric)
       ON CONFLICT (tenant_id, lote_id, sucursal_id) DO UPDATE SET cantidad = stock_lotes.cantidad + EXCLUDED.cantidad, actualizado_en = now()`,
      [a.tenantId, a.sucursalId, a.productoId, filas],
    );
  } else {
    await q(
      `UPDATE stock_lotes s SET cantidad = s.cantidad + x.cantidad, actualizado_en = now()
         FROM jsonb_to_recordset($2::jsonb) AS x("loteId" uuid, cantidad numeric) WHERE s.lote_id = x."loteId" AND s.sucursal_id = $1`,
      [a.sucursalId, filas],
    );
  }
}

/** Una fila del kardex ya escrita, con su signo y el saldo en que quedó la sucursal. */
interface MovimientoConLotes extends Lugar {
  movimientoId: string;
  usuarioId: string | null;
  cantidad: number;
  saldo: number;
  lotes?: LoteMovimiento[];
  devuelveDe?: OrigenSalida;
}

/** Reparte un movimiento del kardex entre los lotes de su producto. Lo llama solo registrarMovimiento. */
export async function moverLotes(q: Q, m: MovimientoConLotes): Promise<ParteLote[]> {
  const indicados = m.lotes?.length ? await resolverLotes(q, m, m.lotes, m.cantidad > 0) : [];
  exigirQueQuepan(m.producto, indicados, Math.abs(m.cantidad));
  const partes = m.cantidad < 0
    ? await repartirSalida(q, m, indicados)
    : repartirEntrada(m, m.devuelveDe && !indicados.length ? await porDevolver(q, m, m.devuelveDe) : indicados);
  await anotarLotes(q, m, partes);
  return partes;
}

/**
 * Salen los lotes indicados y, para el resto, primero lo que está sin lote y después los lotes en su orden. Si no alcanza,
 * no se frena nada: el stock queda negativo y todos los lotes en cero.
 */
async function repartirSalida(q: Q, m: MovimientoConLotes, indicados: Lote[]): Promise<ParteLote[]> {
  const enStock = await lotesEnStock(q, m);
  const sinLote = cantidadSinLote(m.saldo - m.cantidad, enStock);
  const sale = new Map<string, number>();
  let resto = -m.cantidad;
  const sacar = (lote: Lote, n: number) => {
    lote.cantidad = redondear3(lote.cantidad - n);
    resto = redondear3(resto - n);
    sale.set(lote.id, redondear3((sale.get(lote.id) ?? 0) + n));
  };
  for (const { id, codigo, cantidad } of indicados) {
    const lote = enStock.find((l) => l.id === id);
    if (!lote || lote.cantidad < cantidad) {
      throw new ConflictException({
        message: `Del lote ${codigo} de ${m.producto} ${lote ? `solo quedan ${cifra(lote.cantidad)}` : 'no queda nada'} en esta sucursal`,
        codigo: 'lote_sin_stock', lote: codigo, disponible: lote?.cantidad ?? 0,
      });
    }
    sacar(lote, cantidad);
  }
  resto = redondear3(resto - Math.min(resto, sinLote));
  for (const lote of enStock) if (resto > 0 && lote.cantidad > 0) sacar(lote, Math.min(resto, lote.cantidad));
  return [...sale].map(([loteId, n]) => ({ loteId, cantidad: -n }));
}

/** Si el stock estaba negativo, lo que cubre ese negativo ya se vendió y no queda en ningún lote: se resta de los que vencen antes. */
function repartirEntrada(m: MovimientoConLotes, lotes: Lote[]): ParteLote[] {
  let vendido = Math.max(redondear3(sumar(lotes) - Math.max(m.saldo, 0)), 0);
  return lotes.flatMap((l) => {
    const cubre = Math.min(l.cantidad, vendido);
    vendido = redondear3(vendido - cubre);
    const cantidad = redondear3(l.cantidad - cubre);
    return cantidad > 0 ? [{ loteId: l.id, cantidad }] : [];
  });
}

/** Lotes con que salió el producto en ese documento, menos lo que ya volvió, hasta completar lo que se devuelve ahora. */
async function porDevolver(q: Q, m: MovimientoConLotes, de: OrigenSalida): Promise<Lote[]> {
  const pendientes = await q<Lote>(
    `SELECT l.id, l.codigo, l.vencimiento::text AS vencimiento, -sum(ml.cantidad) AS cantidad
       FROM movimientos_stock ms
       JOIN movimientos_lote ml ON ml.tenant_id = ms.tenant_id AND ml.movimiento_id = ms.id
       JOIN lotes l ON l.tenant_id = ml.tenant_id AND l.id = ml.lote_id
      WHERE ms.producto_id = $1
        AND ((ms.origen_tipo = $2 AND ms.origen_id = $3 AND ms.cantidad < 0) OR (ms.devuelve_tipo = $2 AND ms.devuelve_id = $3))
      GROUP BY l.id HAVING sum(ml.cantidad) < 0
      ORDER BY l.vencimiento NULLS LAST, l.creado_en, l.id`,
    [m.productoId, de.tipo, de.id],
  );
  let resto = m.cantidad;
  return pendientes.flatMap((l) => {
    const cantidad = Math.min(resto, Number(l.cantidad));
    resto = redondear3(resto - cantidad);
    return cantidad > 0 ? [{ ...l, cantidad }] : [];
  });
}
