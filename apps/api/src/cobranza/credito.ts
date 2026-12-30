import { Q } from '../comun/db.service';
import { pesos } from '../comun/pesos';
import { verTodo } from '../permisos/sucursales';

/** Lo aplicado por cobros vigentes a cada cheque protestado, para saber cuánto falta regularizar. */
export const PROTESTO_PENDIENTE_SQL = `
  ch.monto - COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                        WHERE a.cheque_id = ch.id AND co.estado = 'vigente'), 0)`;

/**
 * Lo que queda por usar del anticipo de un cobro `cx`: lo recibido de más menos sus usos vigentes. Si se pagó con un cheque
 * protestado y sin regularizar, nada: ese dinero no llegó.
 */
export const DISPONIBLE_COBRO_SQL = `
  CASE WHEN cx.anticipo = 0 OR cx.estado <> 'vigente' THEN 0
       WHEN EXISTS (SELECT 1 FROM cheques ch WHERE ch.cobro_id = cx.id AND ch.tipo = 'recibido' AND ch.estado = 'protestado' AND ${PROTESTO_PENDIENTE_SQL} > 0) THEN 0
       ELSE cx.anticipo - COALESCE((SELECT sum(ul.monto) FROM usos_anticipo_cliente_lineas ul JOIN usos_anticipo_cliente u ON u.id = ul.uso_id
                                     WHERE ul.cobro_id = cx.id AND u.estado = 'vigente'), 0) END`;

/** Saldo a favor de un cliente: lo que queda por usar de los anticipos de todos sus cobros. */
export const SALDO_A_FAVOR_SQL = (cliente: string) =>
  `COALESCE((SELECT sum(${DISPONIBLE_COBRO_SQL}) FROM cobros cx WHERE cx.cliente_id = ${cliente} AND cx.estado = 'vigente' AND cx.anticipo > 0), 0)`;

const DEUDA_SQL = `
  COALESCE((SELECT sum(v.saldo) FROM ventas v WHERE v.cliente_id = c.id AND v.condicion = 'credito' AND v.estado = 'pagada'
              AND v.estado_cobro = 'pendiente'), 0)
  + COALESCE((SELECT sum(${PROTESTO_PENDIENTE_SQL}) FROM cheques ch WHERE ch.cliente_id = c.id AND ch.estado = 'protestado'), 0)`;

/**
 * Deuda vigente de cada cliente: el saldo de sus ventas a crédito pendientes más los cheques protestados sin
 * regularizar.
 */
export async function deudaDe(q: Q, clienteIds: string[]): Promise<Map<string, number>> {
  // De toda la empresa, también para quien está limitado a algunas sucursales.
  return verTodo(q, async () => {
    if (!clienteIds.length) return new Map();
    const filas = await q<{ id: string; deuda: string }>(`SELECT c.id, ${DEUDA_SQL} AS deuda FROM clientes c WHERE c.id = ANY($1::uuid[])`, [clienteIds]);
    return new Map(filas.map((f) => [f.id, Number(f.deuda)]));
  });
}

export async function deudaCliente(q: Q, clienteId: string): Promise<number> {
  return (await deudaDe(q, [clienteId])).get(clienteId) ?? 0;
}

/** Saldo a favor de cada cliente. No está descontado de su deuda. */
export async function saldosAFavor(q: Q, clienteIds: string[]): Promise<Map<string, number>> {
  // De toda la empresa, también para quien está limitado a algunas sucursales.
  return verTodo(q, async () => {
    if (!clienteIds.length) return new Map();
    const filas = await q<{ id: string; saldo: string }>(`SELECT c.id, ${SALDO_A_FAVOR_SQL('c.id')} AS saldo FROM clientes c WHERE c.id = ANY($1::uuid[])`, [clienteIds]);
    return new Map(filas.map((f) => [f.id, Number(f.saldo)]));
  });
}

export async function saldoAFavorCliente(q: Q, clienteId: string): Promise<number> {
  return (await saldosAFavor(q, [clienteId])).get(clienteId) ?? 0;
}

/** Todo lo que un cliente tiene de la empresa o ya se le comprometió: es lo que se compara con su límite de crédito. */
export interface Exposicion {
  deuda: number;
  /** Entregado con guía y aún sin factura. */
  guiasPorFacturar: number;
  /** Lo que falta entregar de sus pedidos a crédito confirmados. */
  pedidosPorEntregar: number;
  /** Anticipos recibidos y sin usar: responden por lo que se le venda. */
  saldoAFavor: number;
}

/** Va en una sola sentencia: si justo se está facturando una guía, no la cuenta dos veces ni la pierde. */
export async function exposicionCliente(q: Q, clienteId: string): Promise<Exposicion> {
  // De toda la empresa, también para quien está limitado a algunas sucursales.
  return verTodo(q, async () => {
    const [f] = await q<{ deuda: string; guias: string; pedidos: string; favor: string }>(
      `SELECT ${DEUDA_SQL} AS deuda,
              (SELECT COALESCE(sum(d.total), 0) FROM despachos d WHERE d.cliente_id = c.id AND d.tipo = 'venta' AND d.estado = 'emitido') AS guias,
              (SELECT COALESCE(sum(x.monto), 0)
                 FROM (SELECT round(p.total * sum(l.total * (l.cantidad - l.despachada) / l.cantidad) / NULLIF(sum(l.total), 0)) AS monto
                         FROM pedidos p JOIN pedido_lineas l ON l.pedido_id = p.id
                        WHERE p.cliente_id = c.id AND p.estado = 'confirmado' AND p.condicion = 'credito' GROUP BY p.id, p.total) x) AS pedidos,
              ${SALDO_A_FAVOR_SQL('c.id')} AS favor
         FROM clientes c WHERE c.id = $1`,
      [clienteId],
    );
    return { deuda: Number(f?.deuda ?? 0), guiasPorFacturar: Number(f?.guias ?? 0), pedidosPorEntregar: Number(f?.pedidos ?? 0), saldoAFavor: Number(f?.favor ?? 0) };
  });
}

/**
 * Por qué no se le puede dejar un monto a crédito a un cliente, con los números para decidir; null si alcanza. Su saldo a
 * favor cuenta aunque no tenga crédito aprobado. Quien tiene credito.autorizar puede seguir igual, y queda auditado.
 */
export function problemaDeCredito(
  c: { razon_social: string; limite_credito: string | number; bloqueado: boolean; motivo_bloqueo: string | null },
  e: Exposicion,
  monto: number,
  que: 'venta' | 'pedido',
): string | null {
  const limite = Number(c.limite_credito);
  const usado = e.deuda + e.guiasPorFacturar + e.pedidosPorEntregar - e.saldoAFavor;
  const numeros = [
    `deuda ${pesos(e.deuda)}`,
    e.guiasPorFacturar && `guías por facturar ${pesos(e.guiasPorFacturar)}`,
    e.pedidosPorEntregar && `pedidos por entregar ${pesos(e.pedidosPorEntregar)}`,
    e.saldoAFavor && `saldo a favor ${pesos(e.saldoAFavor)}`,
    `disponible ${pesos(Math.max(0, limite - usado))}`,
  ].filter(Boolean).join(', ');
  if (c.bloqueado) return `El cliente ${c.razon_social} está bloqueado${c.motivo_bloqueo ? ` (${c.motivo_bloqueo})` : ''}: ${numeros}`;
  if (usado + monto <= limite) return null;
  if (limite === 0) return `El cliente ${c.razon_social} no tiene crédito aprobado: ${numeros}`;
  return que === 'venta'
    ? `La venta supera el límite de crédito de ${c.razon_social}: ${numeros}, esta venta deja ${pesos(monto)} por cobrar`
    : `El pedido supera el límite de crédito de ${c.razon_social}: ${numeros}, este pedido es de ${pesos(monto)}`;
}
