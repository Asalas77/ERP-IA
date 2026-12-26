import { Q } from '../comun/db.service';

export interface LineaComanda {
  estacion: 'cocina' | 'bar' | null;
  descripcion: string;
  cantidad: number;
  modificadores: string[];
  nota: string | null;
}

/**
 * Una comanda por estación con lo que se prepara allí (según la categoría de cada producto). `hecha`: ya salió impresa de una
 * caja sin conexión a esa hora, así que no se le vuelve a pedir a la cocina.
 */
export async function crearComandas(
  q: Q,
  c: { tenantId: string; ventaId?: string; /** Pedido de una mesa que va a la cocina antes de cobrarse. */ mesaPedidoId?: string; mesa?: string; sucursalId: string; pedido: number; creadaEn?: Date; hecha?: boolean },
  lineas: LineaComanda[],
) {
  for (const estacion of ['cocina', 'bar'] as const) {
    const deEstacion = lineas.filter((l) => l.estacion === estacion);
    if (!deEstacion.length) continue;
    await q(
      `INSERT INTO comandas (tenant_id, venta_id, sucursal_id, estacion, pedido, lineas, creada_en, estado, lista_en, mesa_pedido_id, mesa)
       VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7, now()), $8, CASE WHEN $8 = 'lista' THEN COALESCE($7, now()) END, $9, $10)`,
      [
        c.tenantId, c.ventaId ?? null, c.sucursalId, estacion, c.pedido, JSON.stringify(deEstacion.map(({ estacion: _e, ...l }) => l)), c.creadaEn ?? null, c.hecha ? 'lista' : 'pendiente', c.mesaPedidoId ?? null, c.mesa ?? null,
      ],
    );
  }
}
