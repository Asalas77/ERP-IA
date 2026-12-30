import { BadRequestException, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { anotarStock } from '../integracion/anotar';
import { EN_TRANSITO } from '../inventario/en-transito';
import { exigirControl, moverLotes, ParteLote } from './lotes';
import { moverUbicaciones } from './ubicaciones';

export type TipoMovimiento =
  | 'inicial' | 'ingreso' | 'ajuste' | 'merma' | 'venta' | 'devolucion' | 'produccion_consumo' | 'produccion_ingreso' | 'traslado_salida' | 'traslado_entrada'
  /** Mercadería que vuelve al proveedor; con cantidad positiva, una devolución que se anula. */
  | 'devolucion_proveedor';

/** Un lote que entra o sale con un movimiento (hito M2). La cantidad es positiva, en la unidad del producto que lleva el stock. */
export interface LoteMovimiento {
  /** Lote existente; en una entrada se puede indicar en su lugar `codigo` (y se crea si no existe). */
  loteId?: string;
  codigo?: string;
  vencimiento?: string | null;
  cantidad: number;
}

/** Tipos cuyo costo indicado entra al costo promedio (con cantidad positiva). */
const RECALCULAN_PROMEDIO: TipoMovimiento[] = ['ingreso', 'inicial', 'produccion_ingreso', 'devolucion', 'devolucion_proveedor'];

export interface NuevoMovimiento {
  tenantId: string;
  productoId: string;
  sucursalId: string;
  tipo: TipoMovimiento;
  /** Con signo y en la unidad del producto indicado (si es un pack, en packs). */
  cantidad: number;
  /**
   * Costo unitario sin IVA. Solo cambia el costo promedio en ingresos, stock inicial, ingresos de producción,
   * devoluciones de insumos de una receta y devoluciones a proveedor anuladas (que vuelven al costo con que salieron). Lo que entra por un traslado queda en
   * el kardex con el costo con que salió, sin tocar el promedio, que ya contaba lo que iba en camino.
   */
  costoUnitario?: number;
  motivo?: string | null;
  usuarioId: string | null;
  origen?: { tipo: string; id: string };
  /** Hito C8.2: el plato vendido que originó el consumo de este insumo, y la línea de la venta. */
  productoVenta?: { id: string; linea: number };
  /** Permite cantidades con decimales aunque la unidad sea UN (consumos de recetas: medio limón). */
  fraccionable?: boolean;
  /** Lotes que entran o salen, si se conocen. Sin indicarlos, una salida toma primero lo que vence primero (hito M2). */
  lotes?: LoteMovimiento[];
  /** En una devolución, con qué salió la mercadería: vuelve a los mismos lotes (hito M2). */
  devuelveDe?: OrigenSalida;
  /** Ubicaciones indicadas, en orden de preferencia: de dónde sale o, la primera, dónde queda lo que entra. */
  ubicaciones?: string[];
}

/** Con qué documento salió la mercadería: la venta misma, en la venta a empresas su guía de despacho (hito M3), o la devolución al proveedor. */
export interface OrigenSalida {
  tipo: 'venta' | 'despacho' | 'devolucion_proveedor';
  id: string;
}

interface FilaProducto {
  id: string;
  nombre: string;
  tipo: string;
  unidad: string;
  costo_promedio: string;
  pack_de: string | null;
  pack_cantidad: string | null;
  control_lotes: boolean;
}

export const redondear3 = (n: number) => Math.round(n * 1000) / 1000;
const redondear4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Bloquea (FOR NO KEY UPDATE) los productos indicados y las bases de los que son packs, en orden de id y en una sola sentencia.
 * Toda operación que mueve el stock de varios productos (venta, devolución, producción, compras, recepciones...) la
 * llama antes de registrar sus movimientos: así dos transacciones simultáneas toman los bloqueos en el mismo orden y no
 * se produce un deadlock aunque sus líneas vengan en distinto orden. registrarMovimiento vuelve a bloquear cada producto,
 * lo que dentro de la misma transacción no espera.
 * No es FOR UPDATE porque ese choca con el bloqueo que toma la llave foránea al insertar las líneas de un documento: dos
 * traslados o guías que ya guardaron sus líneas se esperarían uno al otro.
 */
export async function bloquearProductos(q: Q, productoIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(productoIds)].sort();
  if (!ids.length) return;
  await q(
    `SELECT id FROM productos WHERE id = ANY($1::uuid[]) OR id IN (SELECT pack_de FROM productos WHERE id = ANY($1::uuid[]) AND pack_de IS NOT NULL)
      ORDER BY id FOR NO KEY UPDATE`,
    [ids],
  );
}

/** Registra varios movimientos en el orden dado, después de bloquear todos sus productos en orden de id. */
export async function registrarMovimientos(q: Q, movimientos: NuevoMovimiento[]): Promise<Awaited<ReturnType<typeof registrarMovimiento>>[]> {
  await bloquearProductos(q, movimientos.map((m) => m.productoId));
  const resultados = [];
  for (const m of movimientos) resultados.push(await registrarMovimiento(q, m));
  return resultados;
}

/**
 * Único punto por donde cambia el stock: actualiza la existencia de la sucursal y agrega la fila del kardex en la
 * misma transacción, así el stock siempre es la suma de sus movimientos. Lo usarán también las ventas (hito 2).
 *
 * - Un pack mueve su producto base: 2 six-packs son 12 unidades.
 * - El costo promedio ponderado se recalcula con cada ingreso que trae costo, sobre todo lo que es de la empresa: lo que
 *   hay en las sucursales y lo que va en camino entre ellas.
 * - El stock puede quedar negativo (se vendió algo que no estaba ingresado); las alertas lo muestran.
 * - Si el producto lleva control de lotes, el movimiento se reparte entre ellos (ver stock/lotes.ts); si no, no se
 *   consulta nada más.
 */
export async function registrarMovimiento(
  q: Q,
  m: NuevoMovimiento,
): Promise<{ id: string; productoId: string; cantidad: number; saldo: number; costoUnitario: number; lotes: ParteLote[] }> {
  // El producto y, si es un pack, su base, bloqueados en orden de id (ver bloquearProductos).
  const filas = await q<FilaProducto>(
    `SELECT * FROM productos WHERE id = $1 OR id = (SELECT pack_de FROM productos WHERE id = $1) ORDER BY id FOR NO KEY UPDATE`,
    [m.productoId],
  );
  const producto = filas.find((f) => f.id === m.productoId);
  if (!producto) throw new NotFoundException('El producto no existe');
  if (producto.tipo === 'servicio') throw new BadRequestException(`${producto.nombre} es un servicio: no lleva stock`);

  let base = producto;
  let cantidad = m.cantidad;
  let costo = m.costoUnitario;
  if (producto.tipo === 'pack') {
    const factor = Number(producto.pack_cantidad);
    base = filas.find((f) => f.id === producto.pack_de)!;
    cantidad = redondear3(cantidad * factor);
    if (costo !== undefined) costo = costo / factor;
  }
  if (cantidad === 0) throw new BadRequestException('La cantidad no puede ser cero');
  if (!m.fraccionable && !unidadAdmiteDecimales(base.unidad) && ![cantidad, ...(m.lotes ?? []).map((l) => l.cantidad)].every(Number.isInteger)) {
    throw new BadRequestException(`${base.nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
  }
  if (m.lotes?.length) exigirControl(base);

  // `ubicado`: aunque se hayan desactivado las ubicaciones, lo que quedó en ellas no puede superar el stock.
  const [sucursal] = await q<{ activa: boolean; usa_ubicaciones: boolean; ubicado: boolean }>(
    `SELECT activa, usa_ubicaciones,
            EXISTS (SELECT 1 FROM stock_ubicaciones u WHERE u.tenant_id = s.tenant_id AND u.sucursal_id = s.id AND u.producto_id = $2) AS ubicado
       FROM sucursales s WHERE id = $1`,
    [m.sucursalId, base.id],
  );
  if (!sucursal) throw new NotFoundException('La sucursal no existe');
  if (!sucursal.activa) throw new BadRequestException('La sucursal está inactiva');

  let costoMovimiento = Number(base.costo_promedio);
  if (m.tipo === 'traslado_entrada' && costo !== undefined) costoMovimiento = costo;
  if (cantidad > 0 && costo !== undefined && RECALCULAN_PROMEDIO.includes(m.tipo)) {
    const [{ total }] = await q<{ total: string }>(
      `SELECT COALESCE((SELECT sum(cantidad) FROM stock WHERE producto_id = $1), 0)
            + COALESCE((SELECT sum(cantidad) FROM ${EN_TRANSITO} t WHERE producto_id = $1), 0) AS total`,
      [base.id],
    );
    const existencias = Math.max(Number(total), 0);
    const promedio = (existencias * costoMovimiento + cantidad * costo) / (existencias + cantidad);
    await q(`UPDATE productos SET costo_promedio = $2, actualizado_en = now() WHERE id = $1`, [base.id, redondear4(promedio)]);
    costoMovimiento = costo;
  }

  const [existencia] = await q<{ cantidad: string }>(
    `INSERT INTO stock (tenant_id, producto_id, sucursal_id, cantidad) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, producto_id, sucursal_id)
     DO UPDATE SET cantidad = stock.cantidad + EXCLUDED.cantidad, actualizado_en = now()
     RETURNING cantidad`,
    [m.tenantId, base.id, m.sucursalId, cantidad],
  );
  const [movimiento] = await q<{ id: string; cantidad: string }>(
    `INSERT INTO movimientos_stock (tenant_id, producto_id, sucursal_id, tipo, cantidad, saldo, costo_unitario, motivo, origen_tipo, origen_id, usuario_id,
                                    producto_venta_id, venta_linea, devuelve_tipo, devuelve_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id, cantidad`,
    [
      m.tenantId, base.id, m.sucursalId, m.tipo, cantidad, existencia.cantidad, redondear4(costoMovimiento),
      m.motivo ?? null, m.origen?.tipo ?? null, m.origen?.id ?? null, m.usuarioId, m.productoVenta?.id ?? null, m.productoVenta?.linea ?? null,
      m.devuelveDe?.tipo ?? null, m.devuelveDe?.id ?? null,
    ],
  );
  anotarStock(q, m.sucursalId, [base.id], m.tipo);
  const id = String(movimiento.id);
  const saldo = Number(existencia.cantidad);
  // La cantidad se toma de la fila guardada: es la que quedó con sus tres decimales.
  const lotes = base.control_lotes
    ? await moverLotes(q, {
        tenantId: m.tenantId, productoId: base.id, producto: base.nombre, sucursalId: m.sucursalId, movimientoId: id, usuarioId: m.usuarioId,
        cantidad: Number(movimiento.cantidad), saldo, lotes: m.lotes, devuelveDe: m.devuelveDe,
      })
    : [];
  if (sucursal.usa_ubicaciones || sucursal.ubicado) {
    await moverUbicaciones(q, {
      tenantId: m.tenantId, productoId: base.id, sucursalId: m.sucursalId, movimientoId: id, usuarioId: m.usuarioId, tipo: m.tipo,
      cantidad: Number(movimiento.cantidad), saldo, usa: sucursal.usa_ubicaciones, indicadas: m.ubicaciones, lotes,
    });
  }
  return { id, productoId: base.id, cantidad, saldo, costoUnitario: redondear4(costoMovimiento), lotes };
}
