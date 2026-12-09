import { finDeMes } from '../activos/depreciacion';
import { calcularTipo, periodoTexto, TIPOS_AJUSTE, TipoAjuste, TITULO_AJUSTE } from '../ajustes/calculo';
import { fechaIso } from '../comun/fechas';
import type { Borrador, Contexto } from './automaticos';

/**
 * Ajuste IFRS de un mes (id = «tipo:AAAA-MM»), fechado el último día del mes. Recalcula el ajuste con los libros tal
 * como están: así impuestos diferidos, que se registra al final, ve las diferencias que crearon los otros. Va solo al
 * libro IFRS, salvo los ingresos diferidos (ver ajustes/calculo.ts).
 */
export async function deAjusteIfrs(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [tipo, periodo] = id.split(':') as [TipoAjuste, string];
  if (!TIPOS_AJUSTE.includes(tipo) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo ?? '')) return null;
  const a = await calcularTipo(ctx.q, ctx.tenantId, tipo, finDeMes(periodo));
  if (!a.conCambios) return null;
  const p = ctx.partida();
  for (const l of a.lineas) await p.debe(l.cuenta, l.monto, l.libro ? { libro: l.libro } : {});
  return { fecha: finDeMes(periodo), glosa: `Ajuste IFRS: ${TITULO_AJUSTE[tipo].toLowerCase()} de ${periodoTexto(periodo)}`, partida: p };
}

/**
 * Ingreso diferido (un cobro anticipado, que aún no es venta): Debe la cuenta que recibió el dinero / Haber ingresos
 * diferidos, en los dos libros. La emisión del documento tributario queda fuera de este hito.
 */
export async function deIngresoDiferido(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [i] = await ctx.q<{ descripcion: string; monto: string; fecha: Date | string; estado: string; cliente_id: string | null; cuenta_cobro_id: string; exige_auxiliar: string | null }>(
    `SELECT i.descripcion, i.monto, i.fecha, i.estado, i.cliente_id, i.cuenta_cobro_id, c.exige_auxiliar
       FROM ingresos_diferidos i JOIN cuentas c ON c.id = i.cuenta_cobro_id WHERE i.id = $1`,
    [id],
  );
  if (!i || i.estado === 'anulado') return null;
  const p = ctx.partida();
  const monto = Number(i.monto);
  const auxiliar = i.cliente_id && i.exige_auxiliar === 'cliente' ? { auxiliarTipo: 'cliente' as const, auxiliarId: i.cliente_id } : {};
  await p.debe({ cuentaId: i.cuenta_cobro_id }, monto, auxiliar);
  await p.haber('ingresos_diferidos', monto);
  return { fecha: fechaIso(i.fecha)!, glosa: `Ingreso diferido: ${i.descripcion}`.slice(0, 300), partida: p };
}
