import { Q } from '../comun/db.service';
import { NuevoMovimiento, redondear3, registrarMovimiento, registrarMovimientos } from '../stock/movimientos';
import { consumoPorUnidad } from './calculo';
import { recetasVigentes } from './datos';

/** Una línea vendida que mueve stock. */
export interface LineaStock {
  /** Número de la línea en la venta (1, 2...). */
  linea: number;
  productoId: string;
  tipo: string;
  cantidad: number;
  /** Ids de las opciones de modificadores elegidas. */
  modificadores: string[];
}

interface Contexto {
  tenantId: string;
  sucursalId: string;
  ventaId: string;
  motivo: string;
  usuarioId: string;
}

/**
 * Descuenta el stock de lo vendido (hito C8.2). Un producto sin receta de venta vigente descuenta su propio stock, como
 * siempre. Uno con receta de venta (un plato) no mueve su stock: descuenta cada insumo por la cantidad vendida × su
 * consumo por unidad (más o menos lo que agregan o quitan los modificadores elegidos), al costo del kardex del insumo y
 * con el plato en `producto_venta_id`. Un insumo elaborado se descuenta de su propio stock (no se explota en sus
 * insumos); si no alcanza, queda negativo como cualquier venta.
 */
export async function descontarVenta(q: Q, c: Contexto, lineas: LineaStock[]): Promise<void> {
  const conStock = lineas.filter((l) => l.tipo !== 'servicio');
  if (!conStock.length) return;
  const recetas = await recetasVigentes(q, [...new Set(conStock.map((l) => l.productoId))]);
  const elegidos = [...new Set(conStock.flatMap((l) => (recetas.get(l.productoId)?.modo === 'venta' ? l.modificadores : [])))];
  const extras = elegidos.length
    ? await q<{ modificador_id: string; producto_id: string; cantidad: string }>(
        `SELECT modificador_id, producto_id, cantidad FROM modificador_insumos WHERE modificador_id = ANY($1::uuid[]) ORDER BY producto_id`,
        [elegidos],
      )
    : [];
  // Primero se arma la lista de movimientos y después se registran con sus productos bloqueados en orden de id, para que
  // dos ventas simultáneas con los mismos productos en distinto orden no se bloqueen entre sí (deadlock).
  const movimientos: NuevoMovimiento[] = [];
  for (const l of conStock) {
    const receta = recetas.get(l.productoId);
    if (receta?.modo !== 'venta') {
      movimientos.push({
        tenantId: c.tenantId, productoId: l.productoId, sucursalId: c.sucursalId, tipo: 'venta', cantidad: -l.cantidad,
        motivo: c.motivo, usuarioId: c.usuarioId, origen: { tipo: 'venta', id: c.ventaId },
      });
      continue;
    }
    // Consumo por unidad de cada insumo, con los modificadores de la línea.
    const porUnidad = new Map<string, number>();
    for (const i of receta.insumos) porUnidad.set(i.productoId, (porUnidad.get(i.productoId) ?? 0) + consumoPorUnidad(i.cantidad, i.mermaPct, receta.rendimiento));
    for (const e of extras.filter((x) => l.modificadores.includes(x.modificador_id))) {
      porUnidad.set(e.producto_id, (porUnidad.get(e.producto_id) ?? 0) + Number(e.cantidad));
    }
    for (const [insumoId, consumo] of porUnidad) {
      const cantidad = redondear3(l.cantidad * consumo);
      if (cantidad <= 0) continue;
      movimientos.push({
        tenantId: c.tenantId, productoId: insumoId, sucursalId: c.sucursalId, tipo: 'venta', cantidad: -cantidad, motivo: c.motivo,
        usuarioId: c.usuarioId, origen: { tipo: 'venta', id: c.ventaId }, productoVenta: { id: l.productoId, linea: l.linea }, fraccionable: true,
      });
    }
  }
  await registrarMovimientos(q, movimientos);
}

/**
 * Productos cuyo stock puede mover la devolución de estas líneas de una venta: los vendidos y los insumos que descontaron
 * sus recetas. La devolución los bloquea juntos (bloquearProductos) antes de reingresar nada.
 */
export async function productosDeDevolucion(q: Q, ventaId: string, lineas: { linea: number; productoId: string }[]): Promise<string[]> {
  if (!lineas.length) return [];
  const insumos = await q<{ producto_id: string }>(
    `SELECT DISTINCT producto_id FROM movimientos_stock
      WHERE origen_tipo = 'venta' AND origen_id = $1 AND venta_linea = ANY($2::int[]) AND producto_venta_id IS NOT NULL AND tipo = 'venta'`,
    [ventaId, lineas.map((l) => l.linea)],
  );
  return [...new Set([...lineas.map((l) => l.productoId), ...insumos.map((i) => i.producto_id)])];
}

/**
 * Devolución de una línea de un plato vendido con receta: reingresa los mismos insumos que salieron con esa línea, en
 * proporción a lo devuelto y con el mismo costo de la venta. Devuelve false si la línea no descontó insumos (se vendió
 * sin receta): entonces se reingresa el producto, como siempre.
 */
export async function devolverInsumos(
  q: Q,
  c: { tenantId: string; sucursalId: string; ventaId: string; devolucionId: string; motivo: string; usuarioId: string },
  linea: { linea: number; cantidadVendida: number; cantidadDevuelta: number },
): Promise<boolean> {
  const salidas = await q<{ producto_id: string; producto_venta_id: string; cantidad: string; costo_unitario: string }>(
    `SELECT producto_id, producto_venta_id, cantidad, costo_unitario FROM movimientos_stock
      WHERE origen_tipo = 'venta' AND origen_id = $1 AND venta_linea = $2 AND producto_venta_id IS NOT NULL AND tipo = 'venta' ORDER BY id`,
    [c.ventaId, linea.linea],
  );
  if (!salidas.length) return false;
  const proporcion = linea.cantidadDevuelta / linea.cantidadVendida;
  for (const m of salidas) {
    const cantidad = redondear3(-Number(m.cantidad) * proporcion);
    if (cantidad <= 0) continue;
    await registrarMovimiento(q, {
      tenantId: c.tenantId, productoId: m.producto_id, sucursalId: c.sucursalId, tipo: 'devolucion', cantidad, costoUnitario: Number(m.costo_unitario),
      motivo: c.motivo, usuarioId: c.usuarioId, origen: { tipo: 'devolucion', id: c.devolucionId }, productoVenta: { id: m.producto_venta_id, linea: linea.linea },
      fraccionable: true,
    });
  }
  return true;
}
