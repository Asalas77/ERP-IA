import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { type AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { notaDeUso, repartirAnticipos } from '../comun/anticipos';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { contabilizar } from '../contabilidad/automaticos';
import { DISPONIBLE_COBRO_SQL } from './credito';

/**
 * Saldo a favor de los clientes: lo que pagaron de más (`cobros.anticipo`). Un «uso» lo gasta, aplicándolo a ventas a
 * crédito o devolviendo el dinero, y dice de qué cobros salió: primero los más antiguos.
 */

export interface UsoAnticipoCliente {
  id: string;
  numero: number;
  tipo: 'aplicacion' | 'devolucion';
  fecha: string;
  monto: number;
  estado: 'vigente' | 'anulado';
  medio: 'transferencia' | 'efectivo' | null;
  cuentaTesoreria: { id: string; nombre: string } | null;
  nota: string | null;
  lineas: { cobroId: string; cobroNumero: number; ventaId: string | null; ventaNumero: number | null; folio: number | null; monto: number }[];
  asientoId: string | null;
  creadoEn: string;
}

/** Usos completos, en el orden de los ids. */
export async function usosClientePorId(q: Q, ids: string[]): Promise<UsoAnticipoCliente[]> {
  if (!ids.length) return [];
  const filas = await q<Record<string, any>>(
    `SELECT u.*, u.fecha::text AS fecha_texto, ct.nombre AS cuenta_nombre,
            (SELECT a.id FROM asientos a WHERE a.origen = 'uso_anticipo_cliente' AND a.origen_id = u.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
       FROM usos_anticipo_cliente u LEFT JOIN cuentas_tesoreria ct ON ct.id = u.cuenta_tesoreria_id WHERE u.id = ANY($1::uuid[])`,
    [ids],
  );
  const lineas = await q<Record<string, any>>(
    `SELECT l.uso_id, l.cobro_id, l.venta_id, l.monto, c.numero AS cobro_numero, v.numero AS venta_numero, d.folio
       FROM usos_anticipo_cliente_lineas l JOIN cobros c ON c.id = l.cobro_id LEFT JOIN ventas v ON v.id = l.venta_id LEFT JOIN documentos d ON d.venta_id = l.venta_id
      WHERE l.uso_id = ANY($1::uuid[]) ORDER BY l.linea`,
    [ids],
  );
  const porId = new Map(filas.map((u) => [u.id as string, u]));
  return ids.flatMap((id) => porId.get(id) ?? []).map((u) => ({
    id: u.id,
    numero: Number(u.numero),
    tipo: u.tipo,
    fecha: u.fecha_texto,
    monto: Number(u.monto),
    estado: u.estado,
    medio: u.medio ?? null,
    cuentaTesoreria: u.cuenta_tesoreria_id ? { id: u.cuenta_tesoreria_id, nombre: u.cuenta_nombre } : null,
    nota: notaDeUso(u as never),
    lineas: lineas.filter((l) => l.uso_id === u.id).map((l) => ({
      cobroId: l.cobro_id, cobroNumero: Number(l.cobro_numero), ventaId: l.venta_id ?? null, ventaNumero: l.venta_numero === null ? null : Number(l.venta_numero),
      folio: l.folio === null ? null : Number(l.folio), monto: Number(l.monto),
    })),
    asientoId: u.asiento_id ?? null,
    creadoEn: u.creado_en,
  }));
}

/** Los usos que salieron de cada cobro, del más antiguo al más nuevo. Uno puede salir de varios cobros. */
export async function usosDeCobros(q: Q, cobroIds: string[]): Promise<Map<string, UsoAnticipoCliente[]>> {
  if (!cobroIds.length) return new Map();
  const pares = await q<{ cobro_id: string; uso_id: string }>(
    `SELECT DISTINCT l.cobro_id, l.uso_id, u.numero FROM usos_anticipo_cliente_lineas l JOIN usos_anticipo_cliente u ON u.id = l.uso_id
      WHERE l.cobro_id = ANY($1::uuid[]) ORDER BY u.numero`,
    [cobroIds],
  );
  const usos = new Map((await usosClientePorId(q, [...new Set(pares.map((p) => p.uso_id))])).map((u) => [u.id, u]));
  const mapa = new Map<string, UsoAnticipoCliente[]>();
  for (const p of pares) mapa.set(p.cobro_id, [...(mapa.get(p.cobro_id) ?? []), usos.get(p.uso_id)!]);
  return mapa;
}

export interface CobroConAnticipo {
  id: string;
  numero: number;
  fecha: string;
  medio: string;
  clienteId: string;
  anticipo: number;
  disponible: number;
  pedido: { id: string; numero: number } | null;
}

/** Cobros vigentes con anticipo, del más antiguo al más nuevo, con lo que queda de cada uno. */
export async function cobrosConAnticipo(q: Q, f: { clienteId?: string; pedidoId?: string }): Promise<CobroConAnticipo[]> {
  const filas = await q<Record<string, any>>(
    `SELECT cx.id, cx.numero, cx.fecha::text AS fecha, cx.medio, cx.cliente_id, cx.anticipo, cx.pedido_id, p.numero AS pedido_numero, ${DISPONIBLE_COBRO_SQL} AS disponible
       FROM cobros cx LEFT JOIN pedidos p ON p.id = cx.pedido_id
      WHERE cx.estado = 'vigente' AND cx.anticipo > 0 AND ($1::uuid IS NULL OR cx.cliente_id = $1) AND ($2::uuid IS NULL OR cx.pedido_id = $2)
      ORDER BY cx.fecha, cx.numero`,
    [f.clienteId ?? null, f.pedidoId ?? null],
  );
  return filas.map((c) => ({
    id: c.id, numero: Number(c.numero), fecha: c.fecha, medio: c.medio, clienteId: c.cliente_id, anticipo: Number(c.anticipo), disponible: Number(c.disponible),
    pedido: c.pedido_id ? { id: c.pedido_id, numero: Number(c.pedido_numero) } : null,
  }));
}

/**
 * Lo que un cliente tiene a favor, bloqueado hasta el fin de la transacción: dos usos a la vez no gastan el mismo dinero, y
 * una venta a crédito que se está revisando espera. Siempre en el mismo orden: el cliente y después sus cobros.
 */
export async function bloquearSaldoAFavor(q: Q, clienteId: string): Promise<{ razonSocial: string; cobros: CobroConAnticipo[] }> {
  const [c] = await q<{ razon_social: string }>(`SELECT razon_social FROM clientes WHERE id = $1 FOR NO KEY UPDATE`, [clienteId]);
  if (!c) throw new NotFoundException('El cliente no existe');
  await q(`SELECT id FROM cobros WHERE cliente_id = $1 AND estado = 'vigente' AND anticipo > 0 ORDER BY fecha, numero FOR UPDATE`, [clienteId]);
  // En otra sentencia: así ve los usos que se confirmaron mientras esperaba el bloqueo.
  return { razonSocial: c.razon_social, cobros: (await cobrosConAnticipo(q, { clienteId })).filter((x) => x.disponible > 0) };
}

/** Los cobros que pueden pagar `monto` en esa fecha; si no alcanzan, dice por qué. */
export function exigirSaldoAFavor(s: { razonSocial: string; cobros: CobroConAnticipo[] }, monto: number, fecha: string): CobroConAnticipo[] {
  const total = (xs: CobroConAnticipo[]) => xs.reduce((t, x) => t + x.disponible, 0);
  const deEsaFecha = s.cobros.filter((x) => x.fecha <= fecha);
  if (total(deEsaFecha) >= monto) return deEsaFecha;
  if (total(s.cobros) >= monto) throw new BadRequestException(`A esa fecha el saldo a favor de ${s.razonSocial} era ${pesos(total(deEsaFecha))}: usa una fecha igual o posterior a la de sus cobros`);
  throw new ConflictException({
    message: `El saldo a favor de ${s.razonSocial} es ${pesos(total(s.cobros))} y se piden ${pesos(monto)}`, codigo: 'saldo_a_favor_insuficiente', disponible: total(s.cobros),
  });
}

/** Guarda un uso ya validado, rebaja las ventas que paga y lo contabiliza. Devuelve su id. */
export async function registrarUsoCliente(
  q: Q, s: Sesion, auditoria: AuditoriaService,
  u: {
    clienteId: string; fecha: string; cobros: CobroConAnticipo[];
    aplicaciones: { ventaId: string; monto: number }[] | null;
    dinero?: { monto: number; medio: 'transferencia' | 'efectivo'; cuentaTesoreriaId: string | null; nota?: string };
  },
): Promise<string> {
  const pedidos = u.aplicaciones ? u.aplicaciones.map((a) => ({ a: a.ventaId as string | null, monto: a.monto })) : [{ a: null, monto: u.dinero!.monto }];
  const partes = repartirAnticipos(u.cobros, pedidos);
  const monto = pedidos.reduce((t, p) => t + p.monto, 0);
  const tipo = u.aplicaciones ? 'aplicacion' : 'devolucion';
  const numero = await siguiente(q, s.tenantId, 'uso_anticipo_cliente');
  const [uso] = await q<{ id: string }>(
    `INSERT INTO usos_anticipo_cliente (tenant_id, numero, cliente_id, tipo, fecha, monto, medio, cuenta_tesoreria_id, nota, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [s.tenantId, numero, u.clienteId, tipo, u.fecha, monto, u.dinero?.medio ?? null, u.dinero?.cuentaTesoreriaId ?? null, u.dinero?.nota || null, s.usuarioId],
  );
  await q(
    `INSERT INTO usos_anticipo_cliente_lineas (tenant_id, uso_id, linea, cobro_id, venta_id, monto)
     SELECT $1, $2, x.linea, x.de, x.a, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(linea int, de uuid, a uuid, monto bigint)`,
    [s.tenantId, uso.id, JSON.stringify(partes.map((p, i) => ({ ...p, linea: i + 1 })))],
  );
  for (const a of u.aplicaciones ?? []) {
    await q(`UPDATE ventas SET saldo = saldo - $2, estado_cobro = CASE WHEN saldo - $2 = 0 THEN 'pagada' ELSE estado_cobro END WHERE id = $1`, [a.ventaId, a.monto]);
  }
  await contabilizar(q, s.tenantId, { tipo: 'uso_anticipo_cliente', id: uso.id }, s.usuarioId);
  await auditoria.registrar(q, {
    tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'uso_anticipo_cliente', entidadId: uso.id, accion: u.aplicaciones ? 'aplicar' : 'devolver',
    cambios: { numero, monto, clienteId: u.clienteId, ...(u.aplicaciones ? { ventas: u.aplicaciones.length } : { medio: u.dinero!.medio }) }, ip: s.ip,
  });
  return uso.id;
}

/** Paga una venta recién hecha con lo que el cliente tiene a favor, hasta donde alcance. Devuelve cuánto pagó. */
export async function pagarConSaldoAFavor(q: Q, s: Sesion, auditoria: AuditoriaService, v: { clienteId: string; ventaId: string; monto: number; fecha: string }): Promise<number> {
  const { cobros } = await bloquearSaldoAFavor(q, v.clienteId);
  const deEsaFecha = cobros.filter((x) => x.fecha <= v.fecha);
  const monto = Math.min(v.monto, deEsaFecha.reduce((t, x) => t + x.disponible, 0));
  if (monto <= 0) return 0;
  await registrarUsoCliente(q, s, auditoria, { clienteId: v.clienteId, fecha: v.fecha, cobros: deEsaFecha, aplicaciones: [{ ventaId: v.ventaId, monto }] });
  return monto;
}
