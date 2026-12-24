import { ConflictException } from '@nestjs/common';
import { finDeMes } from '../activos/depreciacion';
import type { Q } from '../comun/db.service';
import { diasEntre, sumarDias } from '../comun/fechas';
import { periodoCerrado } from '../contabilidad/motor';

export interface PlazoFactura {
  /** 'este_mes': la entrega es de este mes. 'mes_anterior': todavía se factura con la fecha de su mes. 'vencido': solo con la de hoy. */
  estado: 'este_mes' | 'mes_anterior' | 'vencido';
  /** Último día del mes de la entrega: la fecha de una factura emitida al mes siguiente. */
  finDeMes: string;
  limite: string;
  /** Días que quedan (negativo: vencido hace tantos). */
  dias: number;
}

/**
 * Plazo del SII para facturar lo entregado con guía en un mes (AAAA-MM): hasta el día `diaLimite` del mes siguiente (el 10,
 * parámetro `guiasDiaLimite`), con fecha del mes de la entrega.
 * https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_6609.htm
 */
export function plazoFactura(mes: string, hoy: string, diaLimite: number): PlazoFactura {
  const fin = finDeMes(mes);
  const limite = sumarDias(fin, diaLimite);
  return { estado: hoy <= fin ? 'este_mes' : hoy <= limite ? 'mes_anterior' : 'vencido', finDeMes: fin, limite, dias: diasEntre(hoy, limite) };
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** "2026-12" → "diciembre"; "2026-12-10" → "10 de diciembre". */
export const mesEnPalabras = (mes: string) => MESES[Number(mes.slice(5, 7)) - 1];
export const diaEnPalabras = (fecha: string) => `${Number(fecha.slice(8, 10))} de ${mesEnPalabras(fecha)}`;

/**
 * Fecha de la factura de unas guías entregadas en un mes. Las de este mes, hoy. Las del mes pasado, hasta el día límite, el
 * último día de su mes (o la de hoy si se pide). Después, solo la de hoy y confirmando que va fuera de plazo.
 */
export function fechaDeFactura(mes: string, hoy: string, diaLimite: number, d: { fecha?: 'hoy' | 'mes_entrega'; fueraDePlazo?: boolean }): string {
  const plazo = plazoFactura(mes, hoy, diaLimite);
  if (plazo.estado === 'este_mes') return hoy;
  if (plazo.estado === 'mes_anterior') return d.fecha === 'hoy' ? hoy : plazo.finDeMes;
  if (d.fecha === 'mes_entrega' || !d.fueraDePlazo) {
    throw new ConflictException({
      message: `El plazo para facturar con fecha de ${mesEnPalabras(mes)} venció el ${diaEnPalabras(plazo.limite)}: confirma que la factura saldrá fuera de plazo y con fecha de hoy`,
      codigo: 'fuera_de_plazo', limite: plazo.limite,
    });
  }
  return hoy;
}

/** Por qué ya no se puede facturar con fecha de un mes terminado, aunque quede plazo ante el SII; null si se puede. */
export async function impedimentoDelMes(q: Q, mes: string): Promise<{ message: string; codigo: 'periodo_cerrado' | 'f29_presentado' } | null> {
  const salida = 'Puedes facturar con fecha de hoy.';
  if (await periodoCerrado(q, `${mes}-01`)) {
    return { message: `La contabilidad de ${mesEnPalabras(mes)} ya está cerrada y no admite una factura con esa fecha. ${salida}`, codigo: 'periodo_cerrado' };
  }
  const [f29] = await q(`SELECT 1 FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado IN ('presentada', 'pagada')`, [mes]);
  if (f29) return { message: `El F29 de ${mesEnPalabras(mes)} ya se presentó y no incluye esta factura. ${salida}`, codigo: 'f29_presentado' };
  return null;
}
