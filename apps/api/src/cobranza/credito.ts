import { Q } from '../comun/db.service';

/** Lo aplicado por cobros vigentes a cada cheque protestado, para saber cuánto falta regularizar. */
export const PROTESTO_PENDIENTE_SQL = `
  ch.monto - COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                        WHERE a.cheque_id = ch.id AND co.estado = 'vigente'), 0)`;

/**
 * Deuda vigente de cada cliente: el saldo de sus ventas a crédito pendientes más los cheques protestados sin
 * regularizar.
 */
export async function deudaDe(q: Q, clienteIds: string[]): Promise<Map<string, number>> {
  if (!clienteIds.length) return new Map();
  const filas = await q<{ id: string; deuda: string }>(
    `SELECT c.id,
            COALESCE((SELECT sum(v.saldo) FROM ventas v WHERE v.cliente_id = c.id AND v.condicion = 'credito' AND v.estado = 'pagada'
                        AND v.estado_cobro = 'pendiente'), 0)
          + COALESCE((SELECT sum(${PROTESTO_PENDIENTE_SQL}) FROM cheques ch WHERE ch.cliente_id = c.id AND ch.estado = 'protestado'), 0) AS deuda
       FROM clientes c WHERE c.id = ANY($1::uuid[])`,
    [clienteIds],
  );
  return new Map(filas.map((f) => [f.id, Number(f.deuda)]));
}

export async function deudaCliente(q: Q, clienteId: string): Promise<number> {
  return (await deudaDe(q, [clienteId])).get(clienteId) ?? 0;
}

export const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
