import { BadRequestException, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { Q } from '../comun/db.service';

export type TipoMovimiento = 'inicial' | 'ingreso' | 'ajuste' | 'merma' | 'venta' | 'devolucion';

export interface NuevoMovimiento {
  tenantId: string;
  productoId: string;
  sucursalId: string;
  tipo: TipoMovimiento;
  /** Con signo y en la unidad del producto indicado (si es un pack, en packs). */
  cantidad: number;
  /** Costo unitario sin IVA. Solo cambia el costo promedio en ingresos y stock inicial. */
  costoUnitario?: number;
  motivo?: string | null;
  usuarioId: string | null;
  origen?: { tipo: string; id: string };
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
 * Único punto por donde cambia el stock: actualiza la existencia de la sucursal y agrega la fila del kardex en la
 * misma transacción, así el stock siempre es la suma de sus movimientos. Lo usarán también las ventas (hito 2).
 *
 * - Un pack mueve su producto base: 2 six-packs son 12 unidades.
 * - El costo promedio ponderado se recalcula con cada ingreso que trae costo.
 * - El stock puede quedar negativo (se vendió algo que no estaba ingresado); las alertas lo muestran.
 */
export async function registrarMovimiento(q: Q, m: NuevoMovimiento): Promise<{ id: string; productoId: string; cantidad: number; saldo: number }> {
  const [producto] = await q<FilaProducto>(`SELECT * FROM productos WHERE id = $1 FOR UPDATE`, [m.productoId]);
  if (!producto) throw new NotFoundException('El producto no existe');
  if (producto.tipo === 'servicio') throw new BadRequestException(`${producto.nombre} es un servicio: no lleva stock`);

  let base = producto;
  let cantidad = m.cantidad;
  let costo = m.costoUnitario;
  if (producto.tipo === 'pack') {
    const factor = Number(producto.pack_cantidad);
    [base] = await q<FilaProducto>(`SELECT * FROM productos WHERE id = $1 FOR UPDATE`, [producto.pack_de]);
    cantidad = redondear3(cantidad * factor);
    if (costo !== undefined) costo = costo / factor;
  }
  if (cantidad === 0) throw new BadRequestException('La cantidad no puede ser cero');
  if (!unidadAdmiteDecimales(base.unidad) && !Number.isInteger(cantidad)) {
    throw new BadRequestException(`${base.nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
  }

  const [sucursal] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [m.sucursalId]);
  if (!sucursal) throw new NotFoundException('La sucursal no existe');
  if (!sucursal.activa) throw new BadRequestException('La sucursal está inactiva');

  let costoMovimiento = Number(base.costo_promedio);
  if (cantidad > 0 && costo !== undefined && (m.tipo === 'ingreso' || m.tipo === 'inicial')) {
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
    `INSERT INTO movimientos_stock (tenant_id, producto_id, sucursal_id, tipo, cantidad, saldo, costo_unitario, motivo, origen_tipo, origen_id, usuario_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [
      m.tenantId, base.id, m.sucursalId, m.tipo, cantidad, existencia.cantidad, redondear4(costoMovimiento),
      m.motivo ?? null, m.origen?.tipo ?? null, m.origen?.id ?? null, m.usuarioId,
    ],
  );
  return { id: String(movimiento.id), productoId: base.id, cantidad, saldo: Number(existencia.cantidad) };
}
