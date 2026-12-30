import type { Borrador, Contexto } from '../contabilidad/automaticos';

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;

/**
 * Sueldos del mes: Debe remuneraciones por los haberes y el aporte de la empresa / Haber el líquido por pagar, el impuesto único
 * retenido y las imposiciones (lo demás que se descontó, más el aporte).
 */
export async function deSueldos(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [s] = await ctx.q<{ periodo: string; fecha: string; detalle: string | null; haberes: string; liquido: string; impuesto_unico: string; aportes: string }>(
    `SELECT periodo, fecha::text AS fecha, detalle, haberes, liquido, impuesto_unico, aportes FROM sueldos WHERE id = $1 AND estado = 'vigente'`,
    [id],
  );
  if (!s) return null;
  const [haberes, liquido, impuesto, aportes] = [s.haberes, s.liquido, s.impuesto_unico, s.aportes].map(Number);
  const p = ctx.partida();
  await p.debe('remuneraciones', haberes + aportes);
  await p.haber('remuneraciones_por_pagar', liquido);
  await p.haber('impuesto_unico', impuesto);
  await p.haber('imposiciones_por_pagar', haberes - liquido - impuesto + aportes);
  return { fecha: s.fecha, glosa: `Sueldos de ${mesTexto(s.periodo)}${s.detalle ? `: ${s.detalle}` : ''}`, partida: p };
}

/** Pago de sueldos o de imposiciones: Debe lo que se debía / Haber el banco. */
export async function dePagoSueldos(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [x] = await ctx.q<{ tipo: string; a_quien: string | null; fecha: string; monto: string; cuenta_id: string; periodo: string }>(
    `SELECT x.tipo, x.a_quien, x.fecha::text AS fecha, x.monto, ct.cuenta_id, s.periodo
       FROM sueldos_pagos x JOIN sueldos s ON s.id = x.sueldo_id JOIN cuentas_tesoreria ct ON ct.id = x.cuenta_tesoreria_id
      WHERE x.id = $1 AND x.estado = 'vigente'`,
    [id],
  );
  if (!x) return null;
  const p = ctx.partida();
  await p.debe(x.tipo === 'imposiciones' ? 'imposiciones_por_pagar' : 'remuneraciones_por_pagar', Number(x.monto));
  await p.haber({ cuentaId: x.cuenta_id }, Number(x.monto));
  const que = x.tipo === 'imposiciones' ? 'imposiciones' : 'sueldos';
  return { fecha: x.fecha, glosa: `Pago de ${que} de ${mesTexto(x.periodo)}${x.a_quien ? ` a ${x.a_quien}` : ''}`, partida: p };
}
