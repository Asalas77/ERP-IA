import { BadRequestException, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { Q } from '../comun/db.service';

export type TipoMovimiento = 'inicial' | 'ingreso' | 'ajuste' | 'merma' | 'venta' | 'devolucion' | 'produccion_consumo' | 'produccion_ingreso';

/** Tipos cuyo costo indicado entra al costo promedio (con cantidad positiva). */
const RECALCULAN_PROMEDIO: TipoMovimiento[] = ['ingreso', 'inicial', 'produccion_ingreso', 'devolucion'];

export interface NuevoMovimiento {
  tenantId: string;
  productoId: string;
  sucursalId: string;
  tipo: TipoMovimiento;
  /** Con signo y en la unidad del producto indicado (si es un pack, en packs). */
  cantidad: number;
  /**
   * Costo unitario sin IVA. Solo cambia el costo promedio en ingresos, stock inicial, ingresos de producción y
   * devoluciones de insumos de una receta (que vuelven al costo con que salieron).
   */
  costoUnitario?: number;
  motivo?: string | null;
  usuarioId: string | null;
  origen?: { tipo: string; id: string };
  /** Hito C8.2: el plato vendido que originó el consumo de este insumo, y la línea de la venta. */
  productoVenta?: { id: string; linea: number };
  /** Permite cantidades con decimales aunque la unidad sea UN (consumos de recetas: medio limón). */
  fraccionable?: boolean;
}

interface FilaProducto {
  id: string;
  nombre: string;
  tipo: string;
  unidad: string;
  costo_promedio: string;
  pack_de: string | null;
  pack_cantidad: string | null;
}

export const redondear3 = (n: number) => Math.round(n * 1000) / 1000;
const redondear4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Bloquea (FOR UPDATE) los productos indicados y las bases de los que son packs, en orden de id y en una sola sentencia.
 * Toda operación que mueve el stock de varios productos (venta, devolución, producción, compras, recepciones...) la
 * llama antes de registrar sus movimientos: así dos transacciones simultáneas toman los bloqueos en el mismo orden y no
 * se produce un deadlock aunque sus líneas vengan en distinto orden. registrarMovimiento vuelve a bloquear cada producto,
 * lo que dentro de la misma transacción no espera.
 */
export async function bloquearProductos(q: Q, productoIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(productoIds)].sort();
  if (!ids.length) return;
  await q(
    `SELECT id FROM productos WHERE id = ANY($1::uuid[]) OR id IN (SELECT pack_de FROM productos WHERE id = ANY($1::uuid[]) AND pack_de IS NOT NULL)
      ORDER BY id FOR UPDATE`,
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
 * - El costo promedio ponderado se recalcula con cada ingreso que trae costo.
 * - El stock puede quedar negativo (se vendió algo que no estaba ingresado); las alertas lo muestran.
 */
export async function registrarMovimiento(
  q: Q,
  m: NuevoMovimiento,
): Promise<{ id: string; productoId: string; cantidad: number; saldo: number; costoUnitario: number }> {
  // El producto y, si es un pack, su base, bloqueados en orden de id (ver bloquearProductos).
  const filas = await q<FilaProducto>(
    `SELECT * FROM productos WHERE id = $1 OR id = (SELECT pack_de FROM productos WHERE id = $1) ORDER BY id FOR UPDATE`,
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
  if (!m.fraccionable && !unidadAdmiteDecimales(base.unidad) && !Number.isInteger(cantidad)) {
    throw new BadRequestException(`${base.nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
  }

  const [sucursal] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [m.sucursalId]);
  if (!sucursal) throw new NotFoundException('La sucursal no existe');
  if (!sucursal.activa) throw new BadRequestException('La sucursal está inactiva');

  let costoMovimiento = Number(base.costo_promedio);
  if (cantidad > 0 && costo !== undefined && RECALCULAN_PROMEDIO.includes(m.tipo)) {
    const [{ total }] = await q<{ total: string }>(`SELECT COALESCE(sum(cantidad), 0) AS total FROM stock WHERE producto_id = $1`, [base.id]);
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
  const [movimiento] = await q<{ id: string }>(
    `INSERT INTO movimientos_stock (tenant_id, producto_id, sucursal_id, tipo, cantidad, saldo, costo_unitario, motivo, origen_tipo, origen_id, usuario_id,
                                    producto_venta_id, venta_linea)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [
      m.tenantId, base.id, m.sucursalId, m.tipo, cantidad, existencia.cantidad, redondear4(costoMovimiento),
      m.motivo ?? null, m.origen?.tipo ?? null, m.origen?.id ?? null, m.usuarioId, m.productoVenta?.id ?? null, m.productoVenta?.linea ?? null,
    ],
  );
  return { id: String(movimiento.id), productoId: base.id, cantidad, saldo: Number(existencia.cantidad), costoUnitario: redondear4(costoMovimiento) };
}
