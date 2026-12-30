import { type Moneda, redondearTipoCambio } from '@erpia/dominio';
import { fechaIso } from '../comun/fechas';
import type { Borrador, Contexto } from './automaticos';
import { Partida } from './motor';
import { pesos } from '../comun/pesos';

/** Fecha en Chile de una columna timestamptz, como AAAA-MM-DD. */
const FECHA_CL = (columna: string) => `(${columna} AT TIME ZONE 'America/Santiago')::date::text`;

const CLIENTE = (id: string) => ({ auxiliarTipo: 'cliente' as const, auxiliarId: id });

/** Cuenta contable de una cuenta de tesorería; sin ella, la del banco por defecto. */
async function cuentaTesoreria(ctx: Contexto, id: string | null): Promise<{ cuentaId: string } | 'banco'> {
  if (!id) return 'banco';
  const [c] = await ctx.q<{ cuenta_id: string }>(`SELECT cuenta_id FROM cuentas_tesoreria WHERE id = $1`, [id]);
  return c ? { cuentaId: c.cuenta_id } : 'banco';
}

type Origen = { moneda: Moneda; monto: number; tipoCambio: number } | null;

/** Origen de una línea de tesorería en moneda extranjera (null en pesos o sin datos). */
const origenDe = (moneda: string | null | undefined, monto: string | number | null | undefined, tipoCambio: string | number | null | undefined): Origen =>
  moneda && moneda !== 'CLP' && monto !== null && monto !== undefined && tipoCambio !== null && tipoCambio !== undefined
    ? { moneda: moneda as Moneda, monto: Math.abs(Number(monto)), tipoCambio: Number(tipoCambio) }
    : null;

/** Nota de débito por intereses por mora: Debe Clientes / Haber intereses ganados (neto) e IVA débito. */
export async function deNotaDebito(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [v] = await ctx.q<{ numero: string; tipo_documento: string; estado: string; cliente_id: string; neto: string; iva: string; total: string; fecha: string; razon_social: string }>(
    `SELECT v.numero, v.tipo_documento, v.estado, v.cliente_id, v.neto, v.iva, v.total, ${FECHA_CL('v.creada_en')} AS fecha, c.razon_social
       FROM ventas v JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
    [id],
  );
  if (!v || v.tipo_documento !== 'nota_debito' || v.estado !== 'pagada') return null;
  const p = ctx.partida();
  await p.debe('clientes', Number(v.total), CLIENTE(v.cliente_id));
  await p.haber('intereses_ganados', Number(v.neto));
  await p.haber('iva.debito', Number(v.iva));
  return { fecha: v.fecha, glosa: `Nota de débito por intereses por mora a ${v.razon_social} (venta N° ${v.numero})`, partida: p };
}

/**
 * Cobro a cliente: Debe según el medio (banco de su cuenta de tesorería, caja, cheques en cartera, Transbank o
 * proveedores por compensación); Haber Clientes por las ventas, cheques protestados por los cheques regularizados y
 * anticipos de clientes por lo que sobra y queda a su favor.
 */
export async function deCobro(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [c] = await ctx.q<{
    numero: string; cliente_id: string; fecha: Date | string; medio: string; estado: string; monto: string; anticipo: string; cuenta_tesoreria_id: string | null; razon_social: string;
    proveedor_id: string | null; moneda: Moneda | null; monto_origen: string | null; tipo_cambio: string | null; moneda_cuenta: string | null;
  }>(
    `SELECT c.numero, c.cliente_id, c.fecha, c.medio, c.estado, c.monto, c.anticipo, c.cuenta_tesoreria_id, cl.razon_social,
            (SELECT p.id FROM proveedores p WHERE p.rut = cl.rut) AS proveedor_id, c.moneda, c.monto_origen, c.tipo_cambio, ct.moneda AS moneda_cuenta
       FROM cobros c JOIN clientes cl ON cl.id = c.cliente_id LEFT JOIN cuentas_tesoreria ct ON ct.id = c.cuenta_tesoreria_id WHERE c.id = $1`,
    [id],
  );
  if (!c || c.estado !== 'vigente') return null;
  const aplicaciones = await ctx.q<{ cheque: boolean; monto: string; monto_origen: string | null }>(
    `SELECT cheque_id IS NOT NULL AS cheque, sum(monto) AS monto, sum(monto_origen) AS monto_origen FROM cobro_aplicaciones WHERE cobro_id = $1 GROUP BY 1 ORDER BY 1`,
    [id],
  );
  const p = ctx.partida();
  const monto = Number(c.monto);
  if (c.moneda && c.moneda !== 'CLP') {
    // Hito C7.2: cobro en moneda extranjera, como el pago de C7.1. Debe la tesorería por lo recibido al tipo del cobro
    // (en origen si la cuenta es de esa moneda); Haber clientes por lo rebajado a su valor registrado, en origen. La
    // diferencia es la diferencia de cambio realizada.
    const enOrigen = c.moneda_cuenta === c.moneda;
    await p.debe(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), monto, { origen: enOrigen ? origenDe(c.moneda, c.monto_origen, c.tipo_cambio) : null });
    let rebajado = 0;
    for (const a of aplicaciones) {
      const pesosA = Number(a.monto);
      rebajado += pesosA;
      const origen = a.monto_origen === null ? null : { moneda: c.moneda, monto: Number(a.monto_origen), tipoCambio: redondearTipoCambio(pesosA / Number(a.monto_origen)) };
      await p.haber('clientes', pesosA, { ...CLIENTE(c.cliente_id), origen });
    }
    if (monto > rebajado) await p.haber('diferencia_cambio_ganancia', monto - rebajado);
    if (monto < rebajado) await p.debe('diferencia_cambio_perdida', rebajado - monto);
    return { fecha: fechaIso(c.fecha)!, glosa: `Cobro N° ${c.numero} a ${c.razon_social} (${c.medio}, ${c.moneda})`, partida: p };
  }
  if (c.medio === 'efectivo') await p.debe('caja', monto);
  else if (c.medio === 'cheque') await p.debe('cheques_cartera', monto);
  else if (c.medio === 'tarjeta') await p.debe('transbank.credito', monto);
  else if (c.medio === 'compensacion') {
    if (!c.proveedor_id) throw new Error('El cliente del cobro por compensación no es proveedor');
    await p.debe('proveedores', monto, { auxiliarTipo: 'proveedor', auxiliarId: c.proveedor_id });
  } else await p.debe(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), monto);
  for (const a of aplicaciones) await p.haber(a.cheque ? 'cheques_protestados' : 'clientes', Number(a.monto), CLIENTE(c.cliente_id));
  await p.haber('anticipos_clientes', Number(c.anticipo), CLIENTE(c.cliente_id));
  return { fecha: fechaIso(c.fecha)!, glosa: `Cobro N° ${c.numero} a ${c.razon_social} (${c.medio})`, partida: p };
}

interface FilaCheque {
  numero: string | null;
  banco: string | null;
  monto: string;
  estado: string;
  cliente_id: string | null;
  cuenta_tesoreria_id: string | null;
  fecha_deposito: string | null;
  fecha_protesto: string | null;
  motivo_protesto: string | null;
}

const chequeDe = async (ctx: Contexto, id: string) =>
  (
    await ctx.q<FilaCheque>(
      `SELECT numero, banco, monto, estado, cliente_id, cuenta_tesoreria_id, fecha_deposito::text AS fecha_deposito, fecha_protesto::text AS fecha_protesto,
              motivo_protesto FROM cheques WHERE id = $1 AND tipo = 'recibido'`,
      [id],
    )
  )[0];

/** Depósito de un cheque recibido: Debe el banco / Haber cheques en cartera. */
export async function deDepositoCheque(ctx: Contexto, id: string): Promise<Borrador | null> {
  const ch = await chequeDe(ctx, id);
  if (!ch?.fecha_deposito) return null;
  const p = ctx.partida();
  await p.debe(await cuentaTesoreria(ctx, ch.cuenta_tesoreria_id), Number(ch.monto));
  await p.haber('cheques_cartera', Number(ch.monto));
  return { fecha: ch.fecha_deposito, glosa: `Depósito del cheque N° ${ch.numero ?? 's/n'}${ch.banco ? ` (${ch.banco})` : ''}`, partida: p };
}

/** Protesto: Debe cheques protestados (auxiliar: el cliente) / Haber el banco (o cheques en cartera si no se depositó). */
export async function deProtestoCheque(ctx: Contexto, id: string): Promise<Borrador | null> {
  const ch = await chequeDe(ctx, id);
  if (!ch || ch.estado !== 'protestado' || !ch.fecha_protesto || !ch.cliente_id) return null;
  const p = ctx.partida();
  await p.debe('cheques_protestados', Number(ch.monto), CLIENTE(ch.cliente_id));
  await p.haber(ch.fecha_deposito ? await cuentaTesoreria(ctx, ch.cuenta_tesoreria_id) : 'cheques_cartera', Number(ch.monto));
  return { fecha: ch.fecha_protesto, glosa: `Protesto del cheque N° ${ch.numero ?? 's/n'}${ch.motivo_protesto ? `: ${ch.motivo_protesto}` : ''}`, partida: p };
}

/**
 * Traspaso de tesorería (caja chica, fondos por rendir, reposición): Debe una cuenta / Haber la otra.
 *
 * Entre cuentas en distinta moneda (hito C7.1): cada lado va en su moneda, a su tipo de cambio; la diferencia entre lo
 * que entra y lo que sale en pesos es diferencia de cambio realizada.
 */
export async function deTraspaso(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [t] = await ctx.q<{
    fecha: string; cuenta_debe_id: string; cuenta_haber_id: string; monto: string; glosa: string; tipo: string; monto_entrada: string | null;
    moneda_salida: string | null; monto_origen_salida: string | null; tipo_cambio_salida: string | null;
    moneda_entrada: string | null; monto_origen_entrada: string | null; tipo_cambio_entrada: string | null;
  }>(
    `SELECT fecha::text AS fecha, cuenta_debe_id, cuenta_haber_id, monto, glosa, tipo, monto_entrada, moneda_salida, monto_origen_salida, tipo_cambio_salida,
            moneda_entrada, monto_origen_entrada, tipo_cambio_entrada
       FROM traspasos_tesoreria WHERE id = $1`,
    [id],
  );
  if (!t) return null;
  const p = ctx.partida();
  if (t.tipo === 'entre_cuentas') {
    const sale = Number(t.monto);
    const entra = Number(t.monto_entrada);
    await p.debe({ cuentaId: t.cuenta_debe_id }, entra, { glosa: t.glosa, origen: origenDe(t.moneda_entrada, t.monto_origen_entrada, t.tipo_cambio_entrada) });
    await p.haber({ cuentaId: t.cuenta_haber_id }, sale, { glosa: t.glosa, origen: origenDe(t.moneda_salida, t.monto_origen_salida, t.tipo_cambio_salida) });
    if (entra > sale) await p.haber('diferencia_cambio_ganancia', entra - sale);
    if (entra < sale) await p.debe('diferencia_cambio_perdida', sale - entra);
    return { fecha: t.fecha, glosa: t.glosa, partida: p };
  }
  await p.debe({ cuentaId: t.cuenta_debe_id }, Number(t.monto), { glosa: t.glosa });
  await p.haber({ cuentaId: t.cuenta_haber_id }, Number(t.monto), { glosa: t.glosa });
  return { fecha: t.fecha, glosa: t.glosa, partida: p };
}

/**
 * Rendición de gastos: Debe la cuenta de la categoría de cada gasto (con su centro de costo) e IVA crédito de las
 * facturas; Haber la caja chica o fondos por rendir.
 */
export async function deRendicion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [r] = await ctx.q<{ numero: string; tipo: string; rendida_en: string | null; cuenta_id: string; responsable_nombre: string | null }>(
    `SELECT r.numero, r.tipo, r.rendida_en::text AS rendida_en, ct.cuenta_id, r.responsable_nombre
       FROM rendiciones r JOIN cuentas_tesoreria ct ON ct.id = r.cuenta_tesoreria_id WHERE r.id = $1`,
    [id],
  );
  if (!r?.rendida_en) return null;
  const gastos = await ctx.q<{ categoria_gasto_id: string; tipo_documento: string; neto: string; iva: string; total: string; centro_costo_id: string | null }>(
    `SELECT categoria_gasto_id, tipo_documento, neto, iva, total, centro_costo_id FROM rendicion_gastos WHERE rendicion_id = $1 ORDER BY fecha, id`,
    [id],
  );
  if (!gastos.length) return null;
  const p = ctx.partida();
  let total = 0;
  for (const g of gastos) {
    const factura = g.tipo_documento === 'factura';
    await p.debe('gasto', factura ? Number(g.neto) : Number(g.total), { referenciaId: g.categoria_gasto_id, centroCostoId: g.centro_costo_id });
    if (factura) await p.debe('iva.credito', Number(g.iva));
    total += Number(g.total);
  }
  if (r.tipo === 'caja_chica') await p.haber({ cuentaId: r.cuenta_id }, total);
  else await p.haber('fondos_por_rendir', total, { glosa: r.responsable_nombre ? `Rinde: ${r.responsable_nombre}` : null });
  const quien = r.tipo === 'caja_chica' ? 'de caja chica' : `de fondos por rendir${r.responsable_nombre ? ` de ${r.responsable_nombre}` : ''}`;
  return { fecha: r.rendida_en, glosa: `Rendición N° ${r.numero} ${quien}`, partida: p };
}

/**
 * Desembolso de un crédito bancario: Debe el banco / Haber préstamos bancarios. En UF o dólares (hito C7.1), el
 * pasivo lleva el capital de origen; el banco también, si la cuenta es de esa moneda.
 */
export async function deCreditoBancario(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [c] = await ctx.q<{
    banco: string; numero: string | null; capital: string; fecha: string; estado: string; cuenta_tesoreria_id: string;
    moneda: string; capital_origen: string | null; tipo_cambio: string | null; moneda_cuenta: string | null;
  }>(
    `SELECT cb.banco, cb.numero, cb.capital, cb.fecha_inicio::text AS fecha, cb.estado, cb.cuenta_tesoreria_id, cb.moneda, cb.capital_origen, cb.tipo_cambio,
            ct.moneda AS moneda_cuenta
       FROM creditos_bancarios cb LEFT JOIN cuentas_tesoreria ct ON ct.id = cb.cuenta_tesoreria_id WHERE cb.id = $1`,
    [id],
  );
  if (!c || c.estado === 'anulado') return null;
  const p = ctx.partida();
  const origen = origenDe(c.moneda, c.capital_origen, c.tipo_cambio);
  await p.debe(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), Number(c.capital), { origen: c.moneda_cuenta === c.moneda ? origen : null });
  await p.haber('creditos_bancarios', Number(c.capital), { origen });
  return { fecha: c.fecha, glosa: `Desembolso del crédito ${c.numero ? `N° ${c.numero} ` : ''}de ${c.banco}`, partida: p };
}

/**
 * Cuota de crédito (id = credito:numero): Debe préstamos bancarios (capital) e intereses pagados / Haber banco.
 *
 * En UF o dólares (hito C7.1): el capital se rebaja a su valor registrado (con su monto de origen), el interés va al
 * valor del día y el banco por lo pagado. La diferencia del capital contra el valor del día (`reajuste`) va a
 * resultado por unidades de reajuste (UF) o a diferencia de cambio (dólares).
 */
export async function deCuotaCredito(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [creditoId, n] = id.split(':');
  if (!creditoId || !n || !/^\d+$/.test(n) || !/^[0-9a-f-]{36}$/i.test(creditoId)) return null;
  const [c] = await ctx.q<{
    capital: string; interes: string; cuota: string; pagada_en: string | null; banco: string; numero: string | null; cuotas: number; cuenta_tesoreria_id: string;
    moneda: string; capital_origen: string | null; cuota_origen: string | null; tipo_cambio: string | null; reajuste: string; moneda_cuenta: string | null;
  }>(
    `SELECT cc.capital, cc.interes, cc.cuota, cc.pagada_en::text AS pagada_en, cb.banco, cb.numero, cb.cuotas, cb.cuenta_tesoreria_id,
            cb.moneda, cc.capital_origen, cc.cuota_origen, cc.tipo_cambio, cc.reajuste, ct.moneda AS moneda_cuenta
       FROM credito_cuotas cc JOIN creditos_bancarios cb ON cb.id = cc.credito_id LEFT JOIN cuentas_tesoreria ct ON ct.id = cb.cuenta_tesoreria_id
      WHERE cc.credito_id = $1::uuid AND cc.numero = $2`,
    [creditoId, Number(n)],
  );
  if (!c?.pagada_en) return null;
  const p = ctx.partida();
  if (c.moneda === 'CLP') {
    await p.debe('creditos_bancarios', Number(c.capital));
    await p.debe('intereses_pagados', Number(c.interes));
    await p.haber(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), Number(c.cuota));
  } else {
    const capital = Number(c.capital);
    const tc = Number(c.tipo_cambio);
    const origenCapital = Number(c.capital_origen) > 0 ? { moneda: c.moneda as Moneda, monto: Number(c.capital_origen), tipoCambio: capital > 0 ? Math.round((capital / Number(c.capital_origen)) * 1e6) / 1e6 : tc } : null;
    await p.debe('creditos_bancarios', capital, { origen: capital > 0 ? origenCapital : null });
    await p.debe('intereses_pagados', Number(c.interes));
    const reajuste = Number(c.reajuste);
    if (reajuste) {
      if (c.moneda === 'CLF') await p.debe('resultado_unidades_reajuste', reajuste);
      else if (reajuste > 0) await p.debe('diferencia_cambio_perdida', reajuste);
      else await p.haber('diferencia_cambio_ganancia', -reajuste);
    }
    await p.haber(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), Number(c.cuota), { origen: c.moneda_cuenta === c.moneda ? origenDe(c.moneda, c.cuota_origen, tc) : null });
  }
  return { fecha: c.pagada_en, glosa: `Cuota ${n}/${c.cuotas} del crédito ${c.numero ? `N° ${c.numero} ` : ''}de ${c.banco}`, partida: p };
}

/** Inversión: Debe inversiones / Haber el banco de origen. */
export async function deInversion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [i] = await ctx.q<{ tipo: string; institucion: string; monto: string; fecha: string; estado: string; cuenta_tesoreria_id: string }>(
    `SELECT tipo, institucion, monto, fecha_inicio::text AS fecha, estado, cuenta_tesoreria_id FROM inversiones WHERE id = $1`,
    [id],
  );
  if (!i || i.estado === 'anulada') return null;
  const p = ctx.partida();
  await p.debe('inversiones', Number(i.monto));
  await p.haber(await cuentaTesoreria(ctx, i.cuenta_tesoreria_id), Number(i.monto));
  return { fecha: i.fecha, glosa: `${i.tipo === 'deposito_plazo' ? 'Depósito a plazo' : 'Fondo mutuo'} en ${i.institucion}`, partida: p };
}

/** Rescate: Debe el banco (lo recibido) / Haber inversiones (capital) e intereses ganados (o Debe intereses pagados si se perdió). */
export async function deRescateInversion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [i] = await ctx.q<{ institucion: string; monto: string; monto_recibido: string | null; fecha: string | null; estado: string; cuenta_tesoreria_id: string }>(
    `SELECT institucion, monto, monto_recibido, fecha_rescate::text AS fecha, estado, cuenta_tesoreria_id FROM inversiones WHERE id = $1`,
    [id],
  );
  if (!i || i.estado !== 'rescatada' || !i.fecha || i.monto_recibido === null) return null;
  const p = ctx.partida();
  const recibido = Number(i.monto_recibido);
  const capital = Number(i.monto);
  await p.debe(await cuentaTesoreria(ctx, i.cuenta_tesoreria_id), recibido);
  await p.haber('inversiones', capital);
  if (recibido > capital) await p.haber('intereses_ganados', recibido - capital);
  if (recibido < capital) await p.debe('intereses_pagados', capital - recibido);
  return { fecha: i.fecha, glosa: `Rescate de la inversión en ${i.institucion}`, partida: p };
}

/** Castigo de una deuda incobrable: Debe deudores incobrables / Haber Clientes. */
export async function deCastigo(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [k] = await ctx.q<{ fecha: string; monto: string; motivo: string; cliente_id: string; numero: string }>(
    `SELECT k.fecha::text AS fecha, k.monto, k.motivo, v.cliente_id, v.numero FROM castigos k JOIN ventas v ON v.id = k.venta_id WHERE k.id = $1`,
    [id],
  );
  if (!k) return null;
  const p = ctx.partida();
  await p.debe('deudores_incobrables', Number(k.monto));
  await p.haber('clientes', Number(k.monto), CLIENTE(k.cliente_id));
  return { fecha: k.fecha, glosa: `Castigo de la venta N° ${k.numero}: ${k.motivo}`, partida: p };
}

interface FilaCesion {
  fecha: string;
  fecha_pago_deudor: string | null;
  monto_cedido: string;
  monto_anticipado: string;
  costo: string;
  con_responsabilidad: boolean;
  factoring_nombre: string;
  factoring_cliente_id: string | null;
  cliente_id: string;
  numero: string;
  estado: string;
  cuenta_tesoreria_id: string | null;
}

const cesionDe = async (ctx: Contexto, id: string) =>
  (
    await ctx.q<FilaCesion>(
      `SELECT ce.fecha::text AS fecha, ce.fecha_pago_deudor::text AS fecha_pago_deudor, ce.monto_cedido, ce.monto_anticipado, ce.costo,
              ce.con_responsabilidad, ce.factoring_nombre, ce.estado, ce.cuenta_tesoreria_id, v.cliente_id, v.numero,
              (SELECT c.id FROM clientes c WHERE c.rut::text = split_part(replace(ce.factoring_rut, '.', ''), '-', 1)) AS factoring_cliente_id
         FROM cesiones ce JOIN ventas v ON v.id = ce.venta_id WHERE ce.id = $1`,
      [id],
    )
  )[0];

/** Lo que el factoring retiene hasta el pago del deudor: al cliente factoring si existe, si no a gastos de factoring. */
async function agregarRemanente(p: Partida, c: FilaCesion) {
  const remanente = Number(c.monto_cedido) - Number(c.monto_anticipado) - Number(c.costo);
  if (remanente <= 0) return;
  if (c.factoring_cliente_id) await p.debe('clientes', remanente, CLIENTE(c.factoring_cliente_id));
  else await p.debe('gastos_factoring', remanente);
}

/**
 * Cesión a factoring. Sin responsabilidad: Debe banco (anticipo), gastos de factoring (costo) y el remanente / Haber
 * Clientes. Con responsabilidad: Debe banco y gastos de factoring / Haber obligaciones por factoring.
 */
export async function deCesion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const c = await cesionDe(ctx, id);
  if (!c) return null;
  const p = ctx.partida();
  const anticipado = Number(c.monto_anticipado);
  const costo = Number(c.costo);
  await p.debe(await cuentaTesoreria(ctx, c.cuenta_tesoreria_id), anticipado);
  await p.debe('gastos_factoring', costo);
  if (c.con_responsabilidad) {
    await p.haber('factoring_por_pagar', anticipado + costo);
  } else {
    await agregarRemanente(p, c);
    await p.haber('clientes', Number(c.monto_cedido), CLIENTE(c.cliente_id));
  }
  const tipo = c.con_responsabilidad ? 'con' : 'sin';
  return { fecha: c.fecha, glosa: `Cesión de la venta N° ${c.numero} a ${c.factoring_nombre} (${tipo} responsabilidad)`, partida: p };
}

/** El deudor pagó al factoring una factura cedida con responsabilidad: Debe obligaciones por factoring / Haber Clientes. */
export async function deCesionPagada(ctx: Contexto, id: string): Promise<Borrador | null> {
  const c = await cesionDe(ctx, id);
  if (!c || !c.con_responsabilidad || c.estado !== 'pagada_por_deudor' || !c.fecha_pago_deudor) return null;
  const p = ctx.partida();
  await p.debe('factoring_por_pagar', Number(c.monto_anticipado) + Number(c.costo));
  await agregarRemanente(p, c);
  await p.haber('clientes', Number(c.monto_cedido), CLIENTE(c.cliente_id));
  return { fecha: c.fecha_pago_deudor, glosa: `Venta N° ${c.numero} cedida a ${c.factoring_nombre}: pagada por el deudor`, partida: p };
}

/**
 * Conciliación que genera asiento. Transbank: Debe banco, comisión neta e IVA de la comisión / Haber Transbank por
 * cobrar de cada medio. Depósito de efectivo: Debe banco / Haber efectivo en tránsito. Regla o cuenta elegida: la
 * cuenta contra el banco según el signo del movimiento.
 */
export async function deConciliacion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [c] = await ctx.q<{
    regla: string; estado: string; detalle: Record<string, any>; cuenta_id: string | null; fecha: string; glosa: string; monto: string; banco: string;
    moneda: string; monto_origen: string | null; tipo_cambio: string | null;
  }>(
    `SELECT co.regla, co.estado, co.detalle, co.cuenta_id, mb.fecha::text AS fecha, mb.glosa, mb.monto, ct.cuenta_id AS banco, ct.moneda, mb.monto_origen, mb.tipo_cambio
       FROM conciliaciones co JOIN movimientos_banco mb ON mb.id = co.movimiento_id JOIN cuentas_tesoreria ct ON ct.id = mb.cuenta_tesoreria_id
      WHERE co.id = $1`,
    [id],
  );
  if (!c || c.estado !== 'confirmada') return null;
  const p = ctx.partida();
  const banco = { cuentaId: c.banco };
  const monto = Number(c.monto);
  if (c.regla === 'transbank') {
    const d = c.detalle;
    await p.debe(banco, monto);
    await p.debe('comisiones_tarjetas', Number(d.comisionNeta));
    await p.debe('iva.credito', Number(d.iva));
    await p.haber('transbank.debito', Number(d.debito));
    await p.haber('transbank.credito', Number(d.credito));
    return { fecha: c.fecha, glosa: `Abono Transbank de las ventas del ${d.fechaVentas} (comisión ${pesos(Number(d.comision))})`, partida: p };
  }
  if (c.regla === 'deposito') {
    await p.debe(banco, monto);
    await p.haber('efectivo_transito', monto);
    return { fecha: c.fecha, glosa: `Depósito de efectivo: ${c.glosa}`.slice(0, 300), partida: p };
  }
  if (!c.cuenta_id) return null;
  const glosa = String(c.detalle?.glosa || c.glosa || 'Movimiento bancario').slice(0, 300);
  // Movimiento de una cuenta en moneda extranjera (hito C7.1): el banco lleva su monto de origen.
  const origen = origenDe(c.moneda, c.monto_origen, c.tipo_cambio);
  if (monto > 0) {
    await p.debe(banco, monto, { origen });
    await p.haber({ cuentaId: c.cuenta_id }, monto, { glosa });
  } else {
    await p.debe({ cuentaId: c.cuenta_id }, -monto, { glosa });
    await p.haber(banco, -monto, { origen });
  }
  return { fecha: c.fecha, glosa, partida: p };
}
