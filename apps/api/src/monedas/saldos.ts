import { Moneda } from '@erpia/dominio';
import { Q } from '../comun/db.service';

/**
 * Saldos en moneda de origen y valores registrados en pesos (hito C7.1).
 *
 * - **Cuentas contables** (las de tesorería en moneda extranjera): salen de `asiento_lineas`, por cuenta y auxiliar, en
 *   pesos y en origen. El saldo en pesos ya incluye los ajustes mensuales anteriores.
 * - **Documentos de proveedores y créditos**: el libro no distingue documento ni crédito (comparten la cuenta), así que
 *   su valor registrado en pesos es el del documento (o del desembolso), menos lo rebajado por pagos y cuotas, más los
 *   ajustes mensuales registrados (las partidas de `diferencias_cambio` con su asiento vigente).
 */

/** Suma de los ajustes mensuales registrados antes de `fecha` (exclusiva) para una partida. */
export const AJUSTES_SQL = (tipo: 'proveedor' | 'credito' | 'cliente', referencia: string, fecha: string) => `
  COALESCE((SELECT sum((x->>'ajuste')::bigint) FROM diferencias_cambio d JOIN asientos a ON a.id = d.asiento_id AND a.vigente
              CROSS JOIN LATERAL jsonb_array_elements(d.partidas) x
             WHERE d.fecha < ${fecha} AND x->>'tipo' = '${tipo}' AND x->>'referencia' = ${referencia}::text), 0)`;

export interface SaldoOrigen {
  cuentaId: string;
  auxiliarId: string | null;
  moneda: Moneda;
  /** Debe menos haber en origen (positivo deudor). */
  saldoOrigen: number;
}

/**
 * Saldos en moneda de origen por cuenta, auxiliar y moneda (debe positivo), hasta una fecha. `excluir`: un origen de
 * asiento cuyos asientos (originales y reversas) no se cuentan, como el del propio ajuste que se recalcula.
 */
export async function saldosOrigen(
  q: Q,
  o: { cuentaIds: string[]; hasta: string; libro?: 'ifrs' | 'tributario'; excluir?: { origen: string; origenId: string } },
): Promise<SaldoOrigen[]> {
  if (!o.cuentaIds.length) return [];
  const filas = await q<{ cuenta_id: string; auxiliar_id: string | null; moneda: Moneda; saldo: string }>(
    `SELECT l.cuenta_id, l.auxiliar_id, l.moneda, sum(CASE WHEN l.debe > 0 THEN l.monto_origen ELSE -l.monto_origen END) AS saldo
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = ANY($1::uuid[]) AND l.moneda IS NOT NULL AND a.fecha <= $2::date AND l.libro IN ('ambos', $3)
        AND NOT (a.origen IS NOT DISTINCT FROM $4::text AND a.origen_id IS NOT DISTINCT FROM $5::text AND $4::text IS NOT NULL)
      GROUP BY 1, 2, 3`,
    [o.cuentaIds, o.hasta, o.libro ?? 'ifrs', o.excluir?.origen ?? null, o.excluir?.origenId ?? null],
  );
  return filas.map((f) => ({ cuentaId: f.cuenta_id, auxiliarId: f.auxiliar_id, moneda: f.moneda, saldoOrigen: Number(f.saldo) }));
}

/** Saldo en pesos (debe − haber) de cada cuenta hasta una fecha, sin el origen excluido. */
export async function saldosPesos(
  q: Q,
  o: { cuentaIds: string[]; hasta: string; libro?: 'ifrs' | 'tributario'; excluir?: { origen: string; origenId: string } },
): Promise<Map<string, number>> {
  if (!o.cuentaIds.length) return new Map();
  const filas = await q<{ cuenta_id: string; saldo: string }>(
    `SELECT l.cuenta_id, sum(l.debe - l.haber) AS saldo
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = ANY($1::uuid[]) AND a.fecha <= $2::date AND l.libro IN ('ambos', $3)
        AND NOT (a.origen IS NOT DISTINCT FROM $4::text AND a.origen_id IS NOT DISTINCT FROM $5::text AND $4::text IS NOT NULL)
      GROUP BY 1`,
    [o.cuentaIds, o.hasta, o.libro ?? 'ifrs', o.excluir?.origen ?? null, o.excluir?.origenId ?? null],
  );
  return new Map(filas.map((f) => [f.cuenta_id, Number(f.saldo)]));
}

export interface ValorDocumento {
  compraId: string;
  moneda: Moneda;
  totalOrigen: number;
  /** Lo que falta pagar en origen. */
  saldoOrigen: number;
  /** Valor registrado en pesos de lo que falta pagar (al tipo del documento, más los ajustes registrados). */
  saldoPesos: number;
}

/**
 * Valor de documentos en moneda extranjera a una fecha: pagos vigentes con fecha hasta `fecha` (inclusive) y ajustes
 * mensuales registrados antes de `fecha` (exclusiva).
 */
export async function valoresDocumentos(q: Q, compraIds: string[], fecha: string): Promise<Map<string, ValorDocumento>> {
  if (!compraIds.length) return new Map();
  const filas = await q<{ id: string; moneda: Moneda; total_origen: string; total: string; pagado_origen: string; pagado: string; ajustes: string }>(
    `SELECT c.id, c.moneda, c.total_origen, c.total,
            COALESCE((SELECT sum(a.monto_origen) FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
                       WHERE a.compra_id = c.id AND p.estado = 'vigente' AND p.fecha <= $2::date), 0) AS pagado_origen,
            COALESCE((SELECT sum(a.monto) FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
                       WHERE a.compra_id = c.id AND p.estado = 'vigente' AND p.fecha <= $2::date), 0) AS pagado,
            ${AJUSTES_SQL('proveedor', 'c.id', '$2::date')} AS ajustes
       FROM compras c WHERE c.id = ANY($1::uuid[]) AND c.moneda <> 'CLP'`,
    [compraIds, fecha],
  );
  return new Map(
    filas.map((f) => [
      f.id,
      {
        compraId: f.id,
        moneda: f.moneda,
        totalOrigen: Number(f.total_origen),
        saldoOrigen: Math.round((Number(f.total_origen) - Number(f.pagado_origen)) * 10_000) / 10_000,
        saldoPesos: Number(f.total) - Number(f.pagado) + Number(f.ajustes),
      },
    ]),
  );
}

export interface ValorVenta {
  ventaId: string;
  moneda: Moneda;
  totalOrigen: number;
  /** Lo que falta cobrar en origen. */
  saldoOrigen: number;
  /** Valor registrado en pesos de lo que falta cobrar (al tipo del documento, más los ajustes registrados). */
  saldoPesos: number;
}

/**
 * Hito C7.2: valor de ventas en moneda extranjera (facturas de exportación) a una fecha, como valoresDocumentos: cobros
 * vigentes con fecha hasta `fecha` (inclusive) y ajustes mensuales registrados antes de `fecha` (exclusiva).
 */
export async function valoresVentas(q: Q, ventaIds: string[], fecha: string): Promise<Map<string, ValorVenta>> {
  if (!ventaIds.length) return new Map();
  const filas = await q<{ id: string; moneda: Moneda; total_origen: string; total: string; cobrado_origen: string; cobrado: string; ajustes: string }>(
    `SELECT v.id, v.moneda, v.total_origen, v.total,
            COALESCE((SELECT sum(a.monto_origen) FROM cobro_aplicaciones a JOIN cobros c ON c.id = a.cobro_id
                       WHERE a.venta_id = v.id AND c.estado = 'vigente' AND c.fecha <= $2::date), 0) AS cobrado_origen,
            COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros c ON c.id = a.cobro_id
                       WHERE a.venta_id = v.id AND c.estado = 'vigente' AND c.fecha <= $2::date), 0) AS cobrado,
            ${AJUSTES_SQL('cliente', 'v.id', '$2::date')} AS ajustes
       FROM ventas v WHERE v.id = ANY($1::uuid[]) AND v.moneda <> 'CLP'`,
    [ventaIds, fecha],
  );
  return new Map(
    filas.map((f) => [
      f.id,
      {
        ventaId: f.id,
        moneda: f.moneda,
        totalOrigen: Number(f.total_origen),
        saldoOrigen: Math.round((Number(f.total_origen) - Number(f.cobrado_origen)) * 10_000) / 10_000,
        saldoPesos: Number(f.total) - Number(f.cobrado) + Number(f.ajustes),
      },
    ]),
  );
}

export interface ValorCredito {
  creditoId: string;
  moneda: Moneda;
  saldoOrigen: number;
  saldoPesos: number;
}

/** Valor registrado del capital de créditos en moneda extranjera o UF: cuotas pagadas hasta `fecha` y ajustes antes de ella. */
export async function valoresCreditos(q: Q, creditoIds: string[], fecha: string): Promise<Map<string, ValorCredito>> {
  if (!creditoIds.length) return new Map();
  const filas = await q<{ id: string; moneda: Moneda; capital_origen: string; capital: string; pagado_origen: string; pagado: string; ajustes: string }>(
    `SELECT cb.id, cb.moneda, cb.capital_origen, cb.capital,
            COALESCE((SELECT sum(cc.capital_origen) FROM credito_cuotas cc WHERE cc.credito_id = cb.id AND cc.pagada_en <= $2::date), 0) AS pagado_origen,
            COALESCE((SELECT sum(cc.capital) FROM credito_cuotas cc WHERE cc.credito_id = cb.id AND cc.pagada_en <= $2::date), 0) AS pagado,
            ${AJUSTES_SQL('credito', 'cb.id', '$2::date')} AS ajustes
       FROM creditos_bancarios cb WHERE cb.id = ANY($1::uuid[]) AND cb.moneda <> 'CLP'`,
    [creditoIds, fecha],
  );
  return new Map(
    filas.map((f) => [
      f.id,
      {
        creditoId: f.id,
        moneda: f.moneda,
        saldoOrigen: Math.round((Number(f.capital_origen) - Number(f.pagado_origen)) * 10_000) / 10_000,
        saldoPesos: Number(f.capital) - Number(f.pagado) + Number(f.ajustes),
      },
    ]),
  );
}

/**
 * Parte en pesos de un valor registrado que corresponde a `montoOrigen` de `saldoOrigen`: proporcional, y todo el
 * saldo en pesos si se paga todo lo que queda (así no quedan pesos sueltos por redondeo).
 */
export function partePesos(saldoPesos: number, saldoOrigen: number, montoOrigen: number): number {
  if (saldoOrigen <= 0) return 0;
  if (Math.abs(montoOrigen - saldoOrigen) < 0.00005) return saldoPesos;
  return Math.round((saldoPesos * montoOrigen) / saldoOrigen);
}
