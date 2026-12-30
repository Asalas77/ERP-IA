import { Q } from '../comun/db.service';
import { PROTESTO_PENDIENTE_SQL } from './credito';

/**
 * Antigüedad de las cuentas por cobrar, compartida por la cobranza (hito C3) y el deterioro de deudores IFRS (C5.2).
 * Una partida es el saldo de una venta a crédito (desde su vencimiento) o de un cheque protestado sin regularizar
 * (desde la fecha del protesto).
 */

export const TRAMOS = ['al_dia', '1_30', '31_60', '61_90', 'mas_90'] as const;
export type Tramo = (typeof TRAMOS)[number];
export const tramoDe = (dias: number): Tramo => (dias <= 0 ? 'al_dia' : dias <= 30 ? '1_30' : dias <= 60 ? '31_60' : dias <= 90 ? '61_90' : 'mas_90');

export interface PartidaPorCobrar {
  clienteId: string;
  saldo: number;
  /** Desde cuándo corre el atraso: el vencimiento de la venta o la fecha del protesto. */
  desde: string;
}

/**
 * Partidas por cobrar con saldo. Sin `al`, el saldo de hoy (el de la cobranza). Con `al`, el saldo a esa fecha: las
 * ventas y protestos hasta esa fecha, con lo cobrado, castigado, cedido o rebajado por notas de crédito después de
 * ella devuelto al saldo. Las ventas anuladas no cuentan. El saldo a favor sin usar no se descuenta en ningún caso.
 */
export async function partidasPorCobrar(q: Q, al: string | null = null): Promise<PartidaPorCobrar[]> {
  const filas = al
    ? await q<{ cliente_id: string; saldo: string; desde: string }>(
        `SELECT v.cliente_id, v.vencimiento::text AS desde,
                v.saldo
                + COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                             WHERE a.venta_id = v.id AND co.estado = 'vigente' AND co.fecha > $1::date), 0)
                + COALESCE((SELECT sum(ul.monto) FROM usos_anticipo_cliente_lineas ul JOIN usos_anticipo_cliente u ON u.id = ul.uso_id
                             WHERE ul.venta_id = v.id AND u.estado = 'vigente' AND u.fecha > $1::date), 0)
                + COALESCE((SELECT sum(k.monto) FROM castigos k WHERE k.venta_id = v.id AND k.fecha > $1::date), 0)
                + COALESCE((SELECT sum(ce.monto_cedido) FROM cesiones ce
                             WHERE ce.venta_id = v.id AND ((NOT ce.con_responsabilidad AND ce.fecha > $1::date)
                                                           OR (ce.estado = 'pagada_por_deudor' AND ce.fecha_pago_deudor > $1::date))), 0)
                + COALESCE((SELECT sum(d.aplicado_saldo) FROM devoluciones d
                             WHERE d.venta_id = v.id AND (d.creada_en AT TIME ZONE 'America/Santiago')::date > $1::date), 0) AS saldo
           FROM ventas v
          WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND (v.creada_en AT TIME ZONE 'America/Santiago')::date <= $1::date
         UNION ALL
         SELECT ch.cliente_id, ch.fecha_protesto::text,
                ch.monto - COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                                      WHERE a.cheque_id = ch.id AND co.estado = 'vigente' AND co.fecha <= $1::date), 0)
           FROM cheques ch
          WHERE ch.tipo = 'recibido' AND ch.estado = 'protestado' AND ch.cliente_id IS NOT NULL AND ch.fecha_protesto <= $1::date`,
        [al],
      )
    : await q<{ cliente_id: string; saldo: string; desde: string }>(
        `SELECT v.cliente_id, v.saldo, v.vencimiento::text AS desde FROM ventas v
          WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND v.estado_cobro = 'pendiente' AND v.saldo > 0
         UNION ALL
         SELECT ch.cliente_id, ${PROTESTO_PENDIENTE_SQL}, ch.fecha_protesto::text FROM cheques ch
          WHERE ch.tipo = 'recibido' AND ch.estado = 'protestado' AND ch.cliente_id IS NOT NULL`,
      );
  return filas.map((f) => ({ clienteId: f.cliente_id, saldo: Number(f.saldo), desde: f.desde })).filter((p) => p.saldo > 0);
}
