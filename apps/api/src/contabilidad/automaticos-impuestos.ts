import type { Borrador, Contexto } from './automaticos';
import { periodoCerrado } from './motor';

interface LineaGuardada {
  codigo: number | null;
  monto: number;
}

/**
 * Pago del F29: Debe IVA débito por el total de débitos (538) / Haber IVA crédito por los créditos usados (538 − 89) y
 * el IVA anticipado que se imputó (598);
 * Debe retención de honorarios (151), IVA retenido (39), PPM por recuperar (62), ILA por pagar (506) e impuesto único de los
 * trabajadores (48); Haber el banco de la cuenta de
 * tesorería por lo pagado. Si lo pagado difiere del total del formulario (91), la diferencia (multas, intereses o
 * reajustes) va a multas e intereses fiscales.
 */
export async function dePagoF29(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [d] = await ctx.q<{ periodo: string; lineas: LineaGuardada[]; fecha: string | null; monto_pagado: string | null; cuenta_id: string | null; folio: string | null; rectifica_id: string | null }>(
    `SELECT d.periodo, d.lineas, d.pagada_en::text AS fecha, d.monto_pagado, ct.cuenta_id, d.folio, d.rectifica_id
       FROM declaraciones d LEFT JOIN cuentas_tesoreria ct ON ct.id = d.cuenta_tesoreria_id
      WHERE d.id = $1 AND d.formulario = 'F29'`,
    [id],
  );
  if (!d || !d.fecha || d.monto_pagado === null) return null;
  // Una rectificatoria solo contabiliza la diferencia con la declaración que corrige, si esa ya se pagó.
  const [original] = d.rectifica_id
    ? await ctx.q<{ lineas: LineaGuardada[] }>(`SELECT lineas FROM declaraciones WHERE id = $1 AND estado IN ('pagada', 'rectificada') AND pagada_en IS NOT NULL`, [d.rectifica_id])
    : [];
  const de = (lineas: LineaGuardada[] | undefined, codigo: number) => Number(lineas?.find((l) => l.codigo === codigo)?.monto ?? 0);
  const m = (codigo: number) => de(d.lineas, codigo) - de(original?.lineas, codigo);
  const p = ctx.partida();
  await p.debe('iva.debito', m(538));
  await p.haber('iva.credito', m(538) - m(89));
  await p.haber('iva.anticipado', m(598));
  await p.debe('retencion_honorarios', m(151));
  await p.debe('iva.retenido', m(39));
  await p.debe('ppm', m(62));
  await p.debe('ila', m(506));
  await p.debe('impuesto_unico', m(48));
  await p.haber(d.cuenta_id ? { cuentaId: d.cuenta_id } : 'banco', Number(d.monto_pagado));
  // Lo que falta para cuadrar es la diferencia entre lo pagado y el código 91: multas, intereses o reajustes.
  await p.debe('multas_intereses_fiscales', -p.diferencia());
  const mes = `${d.periodo.slice(5, 7)}-${d.periodo.slice(0, 4)}`;
  return { fecha: d.fecha, glosa: `Pago del F29${original ? ' rectificatorio' : ''} de ${mes}${d.folio ? ` (folio ${d.folio})` : ''}`, partida: p };
}

/**
 * Reembolso de una devolución de IVA anticipado (código 558): Debe el banco por lo recibido / Haber IVA anticipado, y el
 * reajuste a resultado por unidades de reajuste.
 */
export async function deReembolsoAnticipo(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [r] = await ctx.q<{ periodo: string; fecha: string; monto: string; reajuste: string; cuenta_id: string }>(
    `SELECT r.periodo, r.fecha::text AS fecha, r.monto, r.reajuste, ct.cuenta_id FROM reembolsos_anticipo r JOIN cuentas_tesoreria ct ON ct.id = r.cuenta_tesoreria_id
      WHERE r.id = $1 AND r.estado = 'vigente'`,
    [id],
  );
  if (!r) return null;
  const p = ctx.partida();
  await p.debe({ cuentaId: r.cuenta_id }, Number(r.monto));
  await p.haber('iva.anticipado', Number(r.monto) - Number(r.reajuste));
  await p.haber('resultado_unidades_reajuste', Number(r.reajuste));
  return { fecha: r.fecha, glosa: `Reembolso del IVA anticipado pedido en el F29 de ${r.periodo.slice(5, 7)}-${r.periodo.slice(0, 4)}`, partida: p };
}

/** Monto de una línea informativa del F29 presentado y la fecha de su asiento: el último día del período o, si ese mes ya está cerrado, la de presentación. */
async function lineaPresentada(ctx: Contexto, id: string, clave: string): Promise<{ mes: string; fecha: string; monto: number } | null> {
  const [d] = await ctx.q<{ periodo: string; fin: string; presentada: string; monto: string | null }>(
    `SELECT d.periodo, ((d.periodo || '-01')::date + interval '1 month' - interval '1 day')::date::text AS fin, d.presentada_en::text AS presentada,
            (SELECT l->>'monto' FROM jsonb_array_elements(d.lineas) l WHERE l->>'clave' = $2) AS monto
       FROM declaraciones d WHERE d.id = $1 AND d.formulario = 'F29' AND d.estado IN ('presentada', 'pagada')`,
    [id, clave],
  );
  if (!d || !Number(d.monto ?? 0)) return null;
  const fecha = d.presentada < d.fin || (await periodoCerrado(ctx.q, d.fin)) ? d.presentada : d.fin;
  return { mes: `${d.periodo.slice(5, 7)}-${d.periodo.slice(0, 4)}`, fecha, monto: Number(d.monto) };
}

/**
 * Crédito del impuesto a las bebidas (ILA) del F29 presentado: Debe ILA por pagar / Haber costo de ventas, porque el impuesto
 * de las compras entró al costo de la mercadería.
 */
export async function deIlaCredito(ctx: Contexto, id: string): Promise<Borrador | null> {
  const d = await lineaPresentada(ctx, id, 'ila_credito');
  if (!d) return null;
  const p = ctx.partida();
  await p.debe('ila', d.monto);
  await p.haber('costo_ventas', d.monto);
  return { fecha: d.fecha, glosa: `Crédito de ILA de las compras en el F29 de ${d.mes}`, partida: p };
}

/**
 * IVA de uso común sin derecho a crédito del F29 presentado: Debe IVA no recuperable / Haber IVA crédito.
 */
export async function deIvaProporcional(ctx: Contexto, id: string): Promise<Borrador | null> {
  const d = await lineaPresentada(ctx, id, 'uso_comun_sin_credito');
  if (!d) return null;
  const p = ctx.partida();
  await p.debe('iva.no_recuperable', d.monto);
  await p.haber('iva.credito', d.monto);
  return { fecha: d.fecha, glosa: `IVA de uso común sin derecho a crédito del F29 de ${d.mes}`, partida: p };
}
