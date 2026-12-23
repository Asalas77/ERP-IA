import { Q } from '../comun/db.service';

/** Lo aplicado por cobros vigentes a cada cheque protestado, para saber cuánto falta regularizar. */
export const PROTESTO_PENDIENTE_SQL = `
  ch.monto - COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                        WHERE a.cheque_id = ch.id AND co.estado = 'vigente'), 0)`;

const DEUDA_SQL = `
  COALESCE((SELECT sum(v.saldo) FROM ventas v WHERE v.cliente_id = c.id AND v.condicion = 'credito' AND v.estado = 'pagada'
              AND v.estado_cobro = 'pendiente'), 0)
  + COALESCE((SELECT sum(${PROTESTO_PENDIENTE_SQL}) FROM cheques ch WHERE ch.cliente_id = c.id AND ch.estado = 'protestado'), 0)`;

/**
 * Deuda vigente de cada cliente: el saldo de sus ventas a crédito pendientes más los cheques protestados sin
 * regularizar.
 */
export async function deudaDe(q: Q, clienteIds: string[]): Promise<Map<string, number>> {
  if (!clienteIds.length) return new Map();
  const filas = await q<{ id: string; deuda: string }>(`SELECT c.id, ${DEUDA_SQL} AS deuda FROM clientes c WHERE c.id = ANY($1::uuid[])`, [clienteIds]);
  return new Map(filas.map((f) => [f.id, Number(f.deuda)]));
}

export async function deudaCliente(q: Q, clienteId: string): Promise<number> {
  return (await deudaDe(q, [clienteId])).get(clienteId) ?? 0;
}

/** Todo lo que un cliente tiene de la empresa o ya se le comprometió: es lo que se compara con su límite de crédito. */
export interface Exposicion {
  deuda: number;
  /** Entregado con guía y aún sin factura. */
  guiasPorFacturar: number;
  /** Lo que falta entregar de sus pedidos a crédito confirmados. */
  pedidosPorEntregar: number;
}

/** Va en una sola sentencia: si justo se está facturando una guía, no la cuenta dos veces ni la pierde. */
export async function exposicionCliente(q: Q, clienteId: string): Promise<Exposicion> {
  const [f] = await q<{ deuda: string; guias: string; pedidos: string }>(
    `SELECT ${DEUDA_SQL} AS deuda,
            (SELECT COALESCE(sum(d.total), 0) FROM despachos d WHERE d.cliente_id = c.id AND d.tipo = 'venta' AND d.estado = 'emitido') AS guias,
            (SELECT COALESCE(sum(x.monto), 0)
               FROM (SELECT round(p.total * sum(l.total * (l.cantidad - l.despachada) / l.cantidad) / NULLIF(sum(l.total), 0)) AS monto
                       FROM pedidos p JOIN pedido_lineas l ON l.pedido_id = p.id
                      WHERE p.cliente_id = c.id AND p.estado = 'confirmado' AND p.condicion = 'credito' GROUP BY p.id, p.total) x) AS pedidos
       FROM clientes c WHERE c.id = $1`,
    [clienteId],
  );
  return { deuda: Number(f?.deuda ?? 0), guiasPorFacturar: Number(f?.guias ?? 0), pedidosPorEntregar: Number(f?.pedidos ?? 0) };
}

export const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;

/**
 * Por qué no se le puede dejar un monto a crédito a un cliente, con los números para decidir; null si alcanza. Quien
 * tiene credito.autorizar puede seguir igual, y queda auditado.
 */
export function problemaDeCredito(
  c: { razon_social: string; limite_credito: string | number; bloqueado: boolean; motivo_bloqueo: string | null },
  e: Exposicion,
  monto: number,
  que: 'venta' | 'pedido',
): string | null {
  const limite = Number(c.limite_credito);
  const usado = e.deuda + e.guiasPorFacturar + e.pedidosPorEntregar;
  const numeros = [
    `deuda ${pesos(e.deuda)}`,
    e.guiasPorFacturar && `guías por facturar ${pesos(e.guiasPorFacturar)}`,
    e.pedidosPorEntregar && `pedidos por entregar ${pesos(e.pedidosPorEntregar)}`,
    `disponible ${pesos(Math.max(0, limite - usado))}`,
  ].filter(Boolean).join(', ');
  if (c.bloqueado) return `El cliente ${c.razon_social} está bloqueado${c.motivo_bloqueo ? ` (${c.motivo_bloqueo})` : ''}: ${numeros}`;
  if (limite === 0) return `El cliente ${c.razon_social} no tiene crédito aprobado: ${numeros}`;
  if (usado + monto <= limite) return null;
  return que === 'venta'
    ? `La venta supera el límite de crédito de ${c.razon_social}: ${numeros}, esta venta deja ${pesos(monto)} por cobrar`
    : `El pedido supera el límite de crédito de ${c.razon_social}: ${numeros}, este pedido es de ${pesos(monto)}`;
}
