import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Q } from '../comun/db.service';
import { Determinacion } from '../contabilidad/motor';
import { asegurarPlan, ClaveDeterminacion } from '../contabilidad/plan';

export const TIPOS_CUENTA_TESORERIA = ['banco', 'caja_chica', 'transbank', 'inversion', 'credito'] as const;
export type TipoCuentaTesoreria = (typeof TIPOS_CUENTA_TESORERIA)[number];
export const BANCOS = ['bancoestado', 'chile', 'santander', 'bci', 'scotiabank', 'itau', 'otro'] as const;

/** Clave de determinación de la cuenta contable por defecto de cada tipo de cuenta de tesorería. */
export const CLAVE_POR_TIPO: Record<TipoCuentaTesoreria, ClaveDeterminacion> = {
  banco: 'banco',
  caja_chica: 'fondo_fijo',
  transbank: 'transbank.credito',
  inversion: 'inversiones',
  credito: 'creditos_bancarios',
};

/** Prefijo del grupo donde nacen las subcuentas propias de una cuenta de tesorería (banco o caja chica adicional). */
const GRUPO_POR_TIPO: Partial<Record<TipoCuentaTesoreria, string>> = { banco: '1.1.01', caja_chica: '1.1.01' };

export interface FilaCuentaTesoreria {
  id: string;
  tipo: TipoCuentaTesoreria;
  nombre: string;
  banco: string | null;
  numero: string | null;
  cuenta_id: string;
  sucursal_id: string | null;
  monto_fondo: string;
  activa: boolean;
  /** Hito C7.1. */
  moneda: 'CLP' | 'USD' | 'EUR';
}

/**
 * Toda empresa tiene al menos una cuenta de tesorería: nace «Banco principal» (tipo banco) con la cuenta contable del
 * banco de la determinación. Se llama al registrar la empresa y al entrar a tesorería.
 */
export async function asegurarCuentasTesoreria(q: Q, tenantId: string): Promise<void> {
  const [hay] = await q(`SELECT 1 FROM cuentas_tesoreria LIMIT 1`);
  if (hay) return;
  await asegurarPlan(q, tenantId);
  const cuentaId = await new Determinacion(q).cuenta('banco');
  await q(`INSERT INTO cuentas_tesoreria (tenant_id, tipo, nombre, banco, cuenta_id) VALUES ($1, 'banco', 'Banco principal', 'otro', $2)`, [tenantId, cuentaId]);
}

/**
 * El banco por defecto: el que usa la cuenta contable del banco de la determinación (o el primero). Lo usan los cobros,
 * pagos y cesiones que no indican cuenta.
 */
export async function bancoPorDefecto(q: Q, tenantId: string): Promise<FilaCuentaTesoreria> {
  await asegurarCuentasTesoreria(q, tenantId);
  const [c] = await q<FilaCuentaTesoreria>(
    `SELECT ct.* FROM cuentas_tesoreria ct
      WHERE ct.tipo = 'banco' AND ct.activa
      ORDER BY (ct.cuenta_id = (SELECT d.cuenta_id FROM determinacion_cuentas d WHERE d.clave = 'banco' AND d.referencia_id IS NULL)) DESC, ct.creada_en
      LIMIT 1`,
  );
  if (!c) throw new BadRequestException('No hay una cuenta bancaria activa: crea una en Tesorería');
  return c;
}

/** Cuenta de tesorería por id, con validación de tipo. */
export async function cuentaTesoreria(q: Q, id: string, tipos?: TipoCuentaTesoreria[]): Promise<FilaCuentaTesoreria> {
  const [c] = await q<FilaCuentaTesoreria>(`SELECT * FROM cuentas_tesoreria WHERE id = $1`, [id]);
  if (!c) throw new NotFoundException('La cuenta de tesorería no existe');
  if (!c.activa) throw new BadRequestException(`La cuenta ${c.nombre} está inactiva`);
  if (tipos && !tipos.includes(c.tipo)) {
    throw new BadRequestException(`La cuenta ${c.nombre} no sirve para esto: debe ser de tipo ${tipos.map((t) => t.replace('_', ' ')).join(' o ')}`);
  }
  return c;
}

/**
 * Descarta las conciliaciones propuestas que apuntan a algo que se anula (un pago o cobro), y sus movimientos vuelven
 * a quedar pendientes.
 */
export async function descartarPropuestas(q: Q, referenciaTipo: string, referenciaId: string): Promise<void> {
  const filas = await q<{ movimiento_id: string }>(
    `UPDATE conciliaciones SET estado = 'descartada' WHERE referencia_tipo = $1 AND referencia_id = $2 AND estado = 'propuesta' RETURNING movimiento_id`,
    [referenciaTipo, referenciaId],
  );
  if (filas.length) {
    await q(`UPDATE movimientos_banco SET estado = 'pendiente' WHERE id = ANY($1::uuid[]) AND estado = 'propuesto'`, [filas.map((f) => f.movimiento_id)]);
  }
}

/** La cuenta indicada o, si no se indica, el banco por defecto. */
export async function cuentaOBanco(q: Q, tenantId: string, id: string | null | undefined, tipos: TipoCuentaTesoreria[] = ['banco']) {
  return id ? cuentaTesoreria(q, id, tipos) : bancoPorDefecto(q, tenantId);
}

/**
 * Cuenta contable de una cuenta de tesorería nueva sin cuenta indicada: la de la clave del tipo si ninguna otra cuenta
 * de tesorería la usa; si ya está usada (un segundo banco o una segunda caja chica), una subcuenta propia nueva, para
 * que cada banco se concilie contra su propio mayor.
 */
export async function cuentaContablePara(q: Q, tenantId: string, tipo: TipoCuentaTesoreria, nombre: string, propia = false): Promise<string> {
  await asegurarPlan(q, tenantId);
  const porDefecto = await new Determinacion(q).cuenta(CLAVE_POR_TIPO[tipo]);
  const grupo = GRUPO_POR_TIPO[tipo];
  // `propia` (hito C7.1, cuentas en moneda extranjera): siempre una subcuenta nueva, aunque la de la clave esté libre.
  const [usada] = await q(`SELECT 1 FROM cuentas_tesoreria WHERE cuenta_id = $1`, [porDefecto]);
  if ((!usada && !propia) || !grupo) return porDefecto;
  const [padre] = await q<{ id: string }>(`SELECT id FROM cuentas WHERE codigo = $1`, [grupo]);
  const [{ n }] = await q<{ n: number }>(
    `SELECT GREATEST(COALESCE(max(substring(codigo FROM '^${grupo.replace(/\./g, '\\.')}\\.([0-9]+)$')::int), 0), 10) + 1 AS n
       FROM cuentas WHERE codigo LIKE $1`,
    [`${grupo}.%`],
  );
  const [c] = await q<{ id: string }>(
    `INSERT INTO cuentas (tenant_id, codigo, nombre, tipo, padre_id, nivel, imputable) VALUES ($1,$2,$3,'activo',$4,4,true) RETURNING id`,
    [tenantId, `${grupo}.${String(n).padStart(3, '0')}`, nombre.slice(0, 100), padre?.id ?? null],
  );
  return c.id;
}
