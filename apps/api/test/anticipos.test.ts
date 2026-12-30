import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repartirAnticipos } from '../src/comun/anticipos';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { eliminarSaldos } from '../src/consolidacion/calculo';
import { contarSinAsiento, HECHOS_SQL } from '../src/contabilidad/automaticos';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

const hoy = hoyEnChile();
const CAJA = '1.1.01.001', BANCO = '1.1.01.003', CLIENTES = '1.1.02.001', DE_CLIENTES = '2.1.03.006', A_PROVEEDORES = '1.1.05.003', PROVEEDORES = '2.1.01.001', HONORARIOS = '2.1.01.003';

describe('reparto de los anticipos (función pura)', () => {
  it('gasta primero los más antiguos y dice de dónde sale cada peso', () => {
    const anticipos = [{ id: 'a', disponible: 300 }, { id: 'b', disponible: 500 }];
    expect(repartirAnticipos(anticipos, [{ a: 'v1', monto: 200 }, { a: 'v2', monto: 400 }])).toEqual([{ de: 'a', a: 'v1', monto: 200 }, { de: 'a', a: 'v2', monto: 100 }, { de: 'b', a: 'v2', monto: 300 }]);
    expect(repartirAnticipos(anticipos, [{ a: null, monto: 800 }])).toEqual([{ de: 'a', a: null, monto: 300 }, { de: 'b', a: null, monto: 500 }]);
    expect(anticipos[0].disponible).toBe(300);
    expect(() => repartirAnticipos(anticipos, [{ a: 'v1', monto: 801 }])).toThrow();
  });

  it('en la consolidación se eliminan contra otros activos y pasivos, no contra deudores y acreedores', () => {
    const r = eliminarSaldos([{ acreedoraId: 'A', deudoraId: 'B', porCobrar: 1000, porPagar: 1000, anticipoRecibido: 400, anticipoEntregado: 300 }], (x) => x, (x) => x, 'CLP');
    expect(r.ajustes.map((a) => a.lineas.map((l) => l.linea))).toEqual([['sf_otros_pasivos_corrientes', 'sf_otros_activos_corrientes'], ['sf_acreedores', 'sf_deudores']]);
    expect(r.detalle).toMatchObject([{ eliminado: 1000, diferencia: 0 }]);
    expect(r.advertencias).toEqual([expect.stringContaining('$400')]);
  });
});

async function preparar(ctx: Contexto) {
  const e = await registrarEmpresa(ctx, { rubro: 'ferreteria' });
  const t = e.tokens.accessToken;
  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const [su] = await ok('GET', '/sucursales');
  const cajaId = su.cajas[0].id as string;
  await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
  const taladro = (await ok('POST', '/productos', { nombre: 'Taladro', precio: 11_900 })).id as string;
  await ok('POST', '/stock/movimientos', { productoId: taladro, sucursalId: su.id, tipo: 'ingreso', cantidad: 100, costoUnitario: 4000 });
  const cliente = async (nombre: string, limiteCredito = 1_000_000) => {
    const { id } = await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: nombre, giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' });
    await ok('PUT', `/cobranza/clientes/${id}/credito`, { limiteCredito, diasCredito: 30, bloqueado: false });
    return id as string;
  };
  const vender = (clienteId: string, cantidad: number) =>
    llamar('POST', '/ventas', { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad }], pagos: [] });
  const venta = async (clienteId: string, cantidad: number) => {
    const r = await vender(clienteId, cantidad);
    if (r.estado !== 201) throw new Error(JSON.stringify(r.cuerpo));
    return r.cuerpo.id as string;
  };
  const cobrar = (clienteId: string, monto: number, extra: object = {}) => ok('POST', '/cobros', { clienteId, fecha: hoy, medio: 'transferencia', monto, saldoAFavor: true, ...extra });
  const aplicar = (clienteId: string, aplicaciones: [ventaId: string, monto: number][], extra: object = {}) =>
    llamar('POST', '/cobros/anticipos/aplicar', { clienteId, fecha: hoy, aplicaciones: aplicaciones.map(([ventaId, monto]) => ({ ventaId, monto })), ...extra });
  const aFavor = async (clienteId: string) => (await ok('GET', `/cobros/anticipos?clienteId=${clienteId}`)).total as number;

  const proveedor = async (nombre: string) => (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: nombre })).id as string;
  const gasto = (await ok('GET', '/categorias-gasto')).find((c: any) => c.nombre === 'Otros gastos').id;
  let folio = 100;
  const compra = async (proveedorId: string, monto: number, tipo = 'factura') => {
    const c = await ok('POST', '/compras', { proveedorId, tipo, folio: ++folio, fechaEmision: hoy, sucursalId: su.id, lineas: [{ descripcion: 'Servicio', categoriaGastoId: gasto, cantidad: 1, costoUnitario: monto }] });
    return (await ok('POST', `/compras/${c.id}/aceptar`, {})) as any;
  };
  const adelantar = (proveedorId: string, anticipo: number, extra: object = {}) => ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', anticipo, ...extra });

  /** { código de cuenta: debe - haber } del asiento vigente de un hecho; nulo si no tiene. */
  const asiento = async (origen: string, id: string) => {
    const filas = await sql<{ codigo: string; neto: string }>(
      `SELECT c.codigo, sum(l.debe - l.haber) AS neto FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND a.origen_id = $2 AND a.vigente AND a.tipo <> 'reversa' GROUP BY 1 ORDER BY 1`, [origen, id],
    );
    return filas.length ? Object.fromEntries(filas.map((f) => [f.codigo, Number(f.neto)])) : null;
  };
  /** Saldo de una cuenta, de todos o de un auxiliar, con los asientos reversados y sus reversas. */
  const saldo = async (codigo: string, auxiliarId: string | null = null) =>
    Number((await sql(`SELECT COALESCE(sum(l.debe - l.haber), 0) AS s FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE c.tenant_id = $1 AND c.codigo = $2 AND ($3::uuid IS NULL OR l.auxiliar_id = $3)`, [e.tenantId, codigo, auxiliarId]))[0].s);
  const sinAsiento = () => ctx.db.tx(e.tenantId, (q) => contarSinAsiento(q, '2000-01-01', '2100-01-01'));
  /** Cuántos usos vigentes conoce la contabilidad: los que se contabilizan solos al recontabilizar un período. */
  const usosContables = async (origen: string) => (await ctx.db.tx(e.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM (${HECHOS_SQL}) h WHERE h.origen = $1`, [origen])))[0].n;
  const banco = async () => (await ok('GET', '/tesoreria/cuentas')).datos.find((c: any) => c.tipo === 'banco').id as string;
  return { ...e, t, llamar, ok, sql, sucursalId: su.id as string, cajaId, taladro, cliente, vender, venta, cobrar, aplicar, aFavor, proveedor, compra, adelantar, asiento, saldo, sinAsiento, usosContables, banco };
}

describe('saldo a favor de los clientes', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    ctx = await crearContexto();
    e = await preparar(ctx);
  });
  afterAll(() => ctx.cerrar());

  it('cobrar de más se rechaza con los números, salvo que se pida dejarlo a favor', async () => {
    const c = await e.cliente('Constructora Uno');
    const v = await e.venta(c, 1);
    const cobro = { clienteId: c, fecha: hoy, medio: 'transferencia', monto: 20_000 };
    const r = await e.llamar('POST', '/cobros', cobro);
    expect(r).toMatchObject({ estado: 400, cuerpo: { codigo: 'cobro_excede_deuda', deuda: 11_900, excedente: 8100 } });
    expect(r.cuerpo.mensaje).toContain('debe $11.900');
    expect(await e.llamar('POST', '/cobros', { ...cobro, aplicaciones: [{ ventaId: v, monto: 5000 }] })).toMatchObject({ estado: 400, cuerpo: { codigo: 'cobro_excede_deuda', deuda: 11_900, excedente: 15_000 } });
    // Repartir más de lo recibido no es un anticipo.
    expect((await e.llamar('POST', '/cobros', { ...cobro, monto: 1000, saldoAFavor: true, aplicaciones: [{ ventaId: v, monto: 5000 }] })).cuerpo.mensaje).toContain('suman $5.000');

    const x = await e.ok('POST', '/cobros', { ...cobro, saldoAFavor: true });
    expect(x).toMatchObject({ monto: 20_000, montoRebajado: 11_900, diferenciaCambio: 0, anticipo: 8100, anticipoDisponible: 8100, pedido: null, usosAnticipo: [], aplicaciones: [{ ventaId: v, monto: 11_900 }] });
    expect(await e.asiento('cobro', x.id)).toEqual({ [BANCO]: 20_000, [CLIENTES]: -11_900, [DE_CLIENTES]: -8100 });
    expect(await e.saldo(DE_CLIENTES, c)).toBe(-8100);

    // Con ventas elegidas, lo que sobra queda a favor aunque el cliente deba más.
    const v2 = await e.venta(c, 2);
    const y = await e.cobrar(c, 10_000, { aplicaciones: [{ ventaId: v2, monto: 4000 }] });
    expect(y).toMatchObject({ anticipo: 6000, aplicaciones: [{ ventaId: v2, monto: 4000 }] });
    expect(await e.aFavor(c)).toBe(14_100);
  });

  it('con una lista vacía todo queda a favor aunque deba; sin pedirlo, la lista vacía es como no indicarla', async () => {
    const c = await e.cliente('Abona Después Ltda.');
    const v = await e.venta(c, 1);
    const x = await e.cobrar(c, 15_000, { aplicaciones: [] });
    expect(x).toMatchObject({ monto: 15_000, anticipo: 15_000, anticipoDisponible: 15_000, aplicaciones: [] });
    expect(await e.asiento('cobro', x.id)).toEqual({ [BANCO]: 15_000, [DE_CLIENTES]: -15_000 });
    expect(await e.ok('GET', `/ventas/${v}`)).toMatchObject({ saldo: 11_900, estadoCobro: 'pendiente' });
    expect(await e.ok('GET', `/cobranza/clientes/${c}`)).toMatchObject({ deuda: 11_900, saldoAFavor: 15_000 });
    // Sin `saldoAFavor` paga lo más antiguo y no acepta de más, igual que sin la lista.
    const cobro = { clienteId: c, fecha: hoy, medio: 'transferencia', aplicaciones: [] };
    expect(await e.llamar('POST', '/cobros', { ...cobro, monto: 12_000 })).toMatchObject({ estado: 400, cuerpo: { codigo: 'cobro_excede_deuda', deuda: 11_900, excedente: 100 } });
    expect(await e.ok('POST', '/cobros', { ...cobro, monto: 1900 })).toMatchObject({ anticipo: 0, aplicaciones: [{ ventaId: v, monto: 1900 }] });
    // Sin la lista, primero paga lo que debe.
    expect(await e.cobrar(c, 10_500)).toMatchObject({ anticipo: 500, aplicaciones: [{ ventaId: v, monto: 10_000 }] });
  });

  it('un cliente sin deuda puede dejarlo todo, y aparece en la antigüedad y en su ficha sin restarse', async () => {
    const antes = (await e.ok('GET', '/cobranza/antiguedad')).totales;
    const c = await e.cliente('Sin Deuda SpA', 0);
    const x = await e.cobrar(c, 50_000, { medio: 'efectivo' });
    expect(x).toMatchObject({ anticipo: 50_000, aplicaciones: [] });
    expect(await e.asiento('cobro', x.id)).toEqual({ [CAJA]: 50_000, [DE_CLIENTES]: -50_000 });
    const a = await e.ok('GET', '/cobranza/antiguedad');
    expect(a.clientes.find((f: any) => f.cliente.id === c)).toMatchObject({ total: 0, saldoAFavor: 50_000, tramos: { al_dia: 0 } });
    expect(a.totales).toEqual({ ...antes, saldoAFavor: antes.saldoAFavor + 50_000 });
    expect(await e.ok('GET', `/cobranza/clientes/${c}`)).toMatchObject({ deuda: 0, saldoAFavor: 50_000, disponible: 50_000, cliente: { deuda: 0, disponible: 50_000 }, cobros: [{ anticipoDisponible: 50_000 }] });
    expect(await e.ok('GET', `/cobros/anticipos?clienteId=${c}`)).toMatchObject({
      total: 50_000, clientes: [{ cliente: { id: c, razonSocial: 'Sin Deuda SpA' }, disponible: 50_000, cobros: [{ cobroId: x.id, numero: x.numero, fecha: hoy, medio: 'efectivo', anticipo: 50_000, disponible: 50_000, pedido: null }] }],
    });
  });

  it('se aplica a las ventas desde el cobro más antiguo, y anularlo lo deja todo como estaba', async () => {
    const c = await e.cliente('Dos Cobros Ltda.');
    const nuevo = await e.cobrar(c, 9000);
    const viejo = await e.cobrar(c, 7000, { fecha: sumarDias(hoy, -3) });
    const v1 = await e.venta(c, 1), v2 = await e.venta(c, 1);
    expect((await e.aplicar(c, [[v1, 11_901]])).cuerpo.mensaje).toContain('supera el saldo');
    expect(await e.aplicar(c, [[v1, 11_900], [v2, 4101]])).toMatchObject({ estado: 409, cuerpo: { codigo: 'saldo_a_favor_insuficiente', disponible: 16_000 } });
    expect((await e.aplicar(c, [[v1, 100], [v1, 100]])).estado).toBe(400);
    // Hace dos días solo estaba el cobro antiguo.
    expect((await e.aplicar(c, [[v1, 8000]], { fecha: sumarDias(hoy, -2) })).cuerpo.mensaje).toContain('$7.000');

    const u = (await e.aplicar(c, [[v1, 11_900], [v2, 1000]])).cuerpo;
    expect(u).toMatchObject({ tipo: 'aplicacion', monto: 12_900, estado: 'vigente', medio: null, cuentaTesoreria: null });
    expect(u.lineas.map((l: any) => [l.cobroId, l.ventaId, l.monto])).toEqual([[viejo.id, v1, 7000], [nuevo.id, v1, 4900], [nuevo.id, v2, 1000]]);
    expect(await e.asiento('uso_anticipo_cliente', u.id)).toEqual({ [CLIENTES]: -12_900, [DE_CLIENTES]: 12_900 });
    expect(await e.ok('GET', `/ventas/${v1}`)).toMatchObject({ saldo: 0, estadoCobro: 'pagada' });
    expect(await e.ok('GET', `/ventas/${v2}`)).toMatchObject({ saldo: 10_900, estadoCobro: 'pendiente' });
    expect(await e.aFavor(c)).toBe(3100);
    expect(await e.ok('GET', `/cobros/${nuevo.id}`)).toMatchObject({ anticipo: 9000, anticipoDisponible: 3100, usosAnticipo: [{ id: u.id, monto: 12_900 }] });

    // El cobro usado no se anula sin anular antes su uso, y el mensaje dice cuál.
    const r = await e.llamar('POST', `/cobros/${viejo.id}/anular`, { motivo: 'Se equivocó' });
    expect(r).toMatchObject({ estado: 409, cuerpo: { codigo: 'anticipo_usado', usos: [{ id: u.id, numero: u.numero }] } });
    expect(r.cuerpo.mensaje).toContain(`N° ${u.numero}`);
    const anulado = await e.ok('POST', `/cobros/anticipos/usos/${u.id}/anular`, { motivo: 'Era otra factura' });
    expect(anulado).toMatchObject({ estado: 'anulado', nota: 'Anulado: Era otra factura', asientoId: null });
    expect((await e.llamar('POST', `/cobros/anticipos/usos/${u.id}/anular`, { motivo: 'Otra vez' })).estado).toBe(409);
    expect(await e.ok('GET', `/ventas/${v1}`)).toMatchObject({ saldo: 11_900, estadoCobro: 'pendiente' });
    expect(await e.aFavor(c)).toBe(16_000);
    for (const x of [viejo, nuevo]) await e.ok('POST', `/cobros/${x.id}/anular`, { motivo: 'Transferencia rechazada' });
    expect(await e.aFavor(c)).toBe(0);
    expect(await e.saldo(DE_CLIENTES, c)).toBe(0);
    expect(await e.saldo(CLIENTES, c)).toBe(23_800);
  });

  it('dos usos a la vez no gastan el mismo dinero', async () => {
    const c = await e.cliente('Apurados SpA');
    await e.cobrar(c, 10_000);
    const v1 = await e.venta(c, 1), v2 = await e.venta(c, 1);
    const rs = await Promise.all([
      e.aplicar(c, [[v1, 7000]]), e.aplicar(c, [[v2, 7000]]),
      e.llamar('POST', '/cobros/anticipos/devolver', { clienteId: c, fecha: hoy, monto: 7000, medio: 'efectivo' }),
    ]);
    expect(rs.map((r) => r.estado).sort()).toEqual([201, 409, 409]);
    expect(await e.aFavor(c)).toBe(3000);
    expect(await e.saldo(DE_CLIENTES, c)).toBe(-3000);
    const [{ usado }] = await e.sql(`SELECT sum(l.monto) AS usado FROM usos_anticipo_cliente_lineas l JOIN usos_anticipo_cliente u ON u.id = l.uso_id WHERE u.cliente_id = $1`, [c]);
    expect(Number(usado)).toBe(7000);
  });

  it('devolver el dinero por transferencia se concilia con la cartola, y conciliado no se anula', async () => {
    const c = await e.cliente('Se Arrepintió Ltda.');
    await e.cobrar(c, 30_000);
    const cuenta = await e.banco();
    const devolver = (extra: object) => e.llamar('POST', '/cobros/anticipos/devolver', { clienteId: c, fecha: hoy, monto: 12_345, medio: 'transferencia', ...extra });
    expect((await devolver({ medio: 'efectivo', cuentaTesoreriaId: cuenta })).estado).toBe(400);
    expect((await devolver({ monto: 30_001 })).estado).toBe(409);
    const u = (await devolver({ nota: 'Pedido suspendido' })).cuerpo;
    expect(u).toMatchObject({ tipo: 'devolucion', monto: 12_345, medio: 'transferencia', cuentaTesoreria: { id: cuenta }, nota: 'Pedido suspendido', lineas: [{ ventaId: null, folio: null, monto: 12_345 }] });
    expect(await e.asiento('uso_anticipo_cliente', u.id)).toEqual({ [BANCO]: -12_345, [DE_CLIENTES]: 12_345 });

    await e.ok('POST', `/tesoreria/cuentas/${cuenta}/movimientos`, { fecha: hoy, glosa: 'Transferencia enviada', monto: -12_345 });
    await e.ok('POST', `/tesoreria/cuentas/${cuenta}/calzar`);
    const mov = (await e.ok('GET', `/tesoreria/cuentas/${cuenta}/movimientos`)).datos.find((m: any) => m.monto === -12_345);
    expect(mov.conciliacion).toMatchObject({ regla: 'exacta', referencia: { tipo: 'anticipo_cliente_devuelto', id: u.id, texto: 'Saldo a favor devuelto a Se Arrepintió Ltda.' } });
    await e.ok('POST', '/tesoreria/conciliaciones/confirmar', { ids: [mov.conciliacion.id] });
    const informe = await e.ok('GET', `/tesoreria/cuentas/${cuenta}/conciliacion`);
    expect(informe.libroNoConciliado.some((x: any) => x.id === u.id)).toBe(false);
    expect((await e.llamar('POST', `/cobros/anticipos/usos/${u.id}/anular`, { motivo: 'No se envió' })).cuerpo.mensaje).toContain('conciliad');
    await e.ok('POST', `/tesoreria/conciliaciones/${mov.conciliacion.id}/deshacer`);
    await e.ok('POST', `/cobros/anticipos/usos/${u.id}/anular`, { motivo: 'No se envió' });

    const enEfectivo = (await devolver({ medio: 'efectivo', monto: 30_000 })).cuerpo;
    expect(await e.asiento('uso_anticipo_cliente', enEfectivo.id)).toEqual({ [CAJA]: -30_000, [DE_CLIENTES]: 30_000 });
    expect(await e.saldo(DE_CLIENTES, c)).toBe(0);
  });

  it('el anticipo de un cheque protestado no se usa hasta regularizarlo', async () => {
    const c = await e.cliente('Cheque Malo SpA');
    const x = await e.cobrar(c, 20_000, { medio: 'cheque', cheque: { numero: '991' } });
    expect(x.anticipoDisponible).toBe(20_000);
    await e.ok('POST', `/tesoreria/cheques/${x.cheque.id}/protestar`, { fecha: hoy, motivo: 'Sin fondos' });
    const v = await e.venta(c, 1);
    expect(await e.aFavor(c)).toBe(0);
    expect((await e.aplicar(c, [[v, 1000]])).estado).toBe(409);
    await e.cobrar(c, 20_000, { aplicaciones: [{ chequeId: x.cheque.id, monto: 20_000 }] });
    expect(await e.aFavor(c)).toBe(20_000);
    expect((await e.aplicar(c, [[v, 1000]])).estado).toBe(201);
  });

  it('una compensación o un cobro en dólares no dejan anticipo', async () => {
    const rut = rutDePrueba();
    const { id: c } = await e.ok('POST', '/clientes', { rut, razonSocial: 'Cliente y Proveedor' });
    await e.ok('POST', '/proveedores', { rut, razonSocial: 'Cliente y Proveedor' });
    const cobro = { clienteId: c, fecha: hoy, saldoAFavor: true };
    expect((await e.llamar('POST', '/cobros', { ...cobro, medio: 'compensacion', monto: 1000 })).cuerpo.mensaje).toContain('compensación');
    expect((await e.llamar('POST', '/cobros', { ...cobro, medio: 'transferencia', moneda: 'USD', montoOrigen: 10, tipoCambio: 900 })).cuerpo.mensaje).toContain('en pesos');
  });

  it('sin crédito aprobado se le vende a crédito hasta su saldo a favor; bloqueado, nada', async () => {
    const c = await e.cliente('Paga Antes Ltda.', 0);
    await e.cobrar(c, 12_000);
    const v = await e.venta(c, 1);
    // Ya usó 11.900 de los 12.000, aunque todavía no se apliquen.
    const r = await e.vender(c, 1);
    expect(r.estado).toBe(409);
    expect(r.cuerpo.mensaje).toContain('no tiene crédito aprobado');
    expect(r.cuerpo.mensaje).toContain('saldo a favor $12.000');
    expect(await e.ok('GET', `/clientes/${c}`)).toMatchObject({ deuda: 11_900, saldoAFavor: 12_000, disponible: 100 });
    await e.aplicar(c, [[v, 11_900]]);
    expect(await e.ok('GET', `/clientes/${c}`)).toMatchObject({ deuda: 0, saldoAFavor: 100, disponible: 100 });
    await e.cobrar(c, 100_000);
    await e.ok('PUT', `/cobranza/clientes/${c}/credito`, { limiteCredito: 0, diasCredito: 30, bloqueado: true, motivoBloqueo: 'En revisión' });
    expect((await e.vender(c, 1)).cuerpo.mensaje).toContain('bloqueado');
  });

  it('el anticipo de un pedido se ve en él y paga su factura en la misma operación', async () => {
    const c = await e.cliente('Con Pedido SpA'), otro = await e.cliente('Otro SpA');
    const pedir = async (clienteId: string) => {
      const p = await e.ok('POST', '/pedidos', { id: randomUUID(), sucursalId: e.sucursalId, clienteId, lineas: [{ productoId: e.taladro, cantidad: 3 }] });
      return e.ok('POST', `/pedidos/${p.id}/confirmar`, {});
    };
    const p = await pedir(c), ajeno = await pedir(otro);
    const cobro = { clienteId: c, fecha: hoy, medio: 'transferencia', monto: 20_000, saldoAFavor: true };
    expect((await e.llamar('POST', '/cobros', { ...cobro, pedidoId: ajeno.id })).estado).toBe(400);
    const x = await e.ok('POST', '/cobros', { ...cobro, pedidoId: p.id });
    expect(x.pedido).toEqual({ id: p.id, numero: p.numero });
    const visto = await e.ok('GET', `/pedidos/${p.id}`);
    expect(visto).toMatchObject({ anticipos: [{ cobroId: x.id, numero: x.numero, fecha: hoy, anticipo: 20_000, disponible: 20_000 }], saldoAFavor: 20_000 });
    // Bodega ve el pedido, no la cobranza.
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    expect(await e.ok('GET', `/pedidos/${p.id}`, undefined, bodega)).toMatchObject({ anticipos: [], saldoAFavor: null });

    const facturar = (cantidad: number, extra: object = {}) => e.ok('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad }], ...extra });
    const f1 = await facturar(1, { aplicarSaldoAFavor: true });
    expect(f1).toMatchObject({ saldo: 0, estadoCobro: 'pagada' });
    expect(await e.saldo(CLIENTES, c)).toBe(0);
    expect(await e.saldo(DE_CLIENTES, c)).toBe(-8100);
    const f2 = await facturar(1);
    expect(f2.saldo).toBe(11_900);
    // Lo que queda no alcanza: paga hasta donde llega.
    const despacho = await e.ok('POST', `/pedidos/${p.id}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], destino: { direccion: 'Bodega 1', comuna: 'Maipú' } });
    const f3 = await e.ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [despacho.id], aplicarSaldoAFavor: true });
    expect(f3).toMatchObject({ saldo: 3800, estadoCobro: 'pendiente' });
    expect(await e.saldo(DE_CLIENTES, c)).toBe(0);
    expect(await e.saldo(CLIENTES, c)).toBe(15_700);

    // La cadena une el cobro con el pedido y con las facturas que pagó, no con la que no.
    const r = await e.ok('GET', `/relacionados/${x.id}?tipo=cobro`);
    const ventas = r.documentos.filter((d: any) => d.tipo === 'venta').map((d: any) => d.id);
    expect(ventas).toEqual(expect.arrayContaining([f1.id, f3.id]));
    expect(r.documentos.find((d: any) => d.tipo === 'cobro').desde.sort()).toEqual([p.id, f1.id, f3.id].sort());
    // Un cobro que se usa entero en la deuda no deja nada para el pedido.
    expect((await e.llamar('POST', '/cobros', { ...cobro, monto: 100, pedidoId: p.id })).cuerpo.mensaje).toContain('no queda saldo a favor');
  });

  it('en un pedido al contado también paga la factura, y lo que no alcanza queda por cobrar con vencimiento hoy', async () => {
    const c = await e.cliente('Al Contado SpA', 0);
    const p = await e.ok('POST', '/pedidos', { id: randomUUID(), sucursalId: e.sucursalId, clienteId: c, condicion: 'contado', lineas: [{ productoId: e.taladro, cantidad: 2 }] });
    await e.ok('POST', `/pedidos/${p.id}/confirmar`, {});
    await e.cobrar(c, 15_000, { pedidoId: p.id });
    const facturar = () => e.ok('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], aplicarSaldoAFavor: true });
    expect(await facturar()).toMatchObject({ saldo: 0, estadoCobro: 'pagada' });
    expect(await facturar()).toMatchObject({ saldo: 8800, estadoCobro: 'pendiente', vencimiento: hoy });
    expect(await e.saldo(CLIENTES, c)).toBe(8800);
    expect(await e.saldo(DE_CLIENTES, c)).toBe(0);
  });

  it('lo cobrado por adelantado no se espera de nuevo, y los reportes lo muestran aparte', async () => {
    const c = await e.cliente('Proyectado SpA');
    const flujo = async () => (await e.ok('GET', '/tesoreria/flujo?dias=60')).semanas.reduce((t: number, s: any) => t + s.cobros + s.vencidoPorCobrar, 0);
    const antes = await flujo();
    await e.cobrar(c, 15_000);
    const v = await e.venta(c, 2);
    expect(await flujo()).toBe(antes + 23_800 - 15_000);
    await e.aplicar(c, [[v, 15_000]]);
    expect(await flujo()).toBe(antes + 8800);
    await e.cobrar(c, 10_000);
    const a = await e.ok('GET', '/cobranza/antiguedad');
    const r = await e.ok('POST', '/reportes/medida/ejecutar', { conjunto: 'por_cobrar', medidas: ['saldo', 'documentos', 'saldo_a_favor'], dimensiones: ['cliente'] });
    expect(r.totales).toMatchObject({ saldo: a.totales.total, saldo_a_favor: a.totales.saldoAFavor });
    expect(r.filas.find((f: any) => f.cliente_id === c)).toMatchObject({ saldo: 0, documentos: 0, saldo_a_favor: 1200 });
  });

  it('todo quedó contabilizado y la cuenta de anticipos es lo que los clientes tienen a favor', async () => {
    expect(await e.sinAsiento()).toBe(0);
    expect(await e.usosContables('uso_anticipo_cliente')).toBe(Number((await e.sql(`SELECT count(*) AS n FROM usos_anticipo_cliente WHERE tenant_id = $1 AND estado = 'vigente'`, [e.tenantId]))[0].n));
    expect(await e.saldo(DE_CLIENTES)).toBe(-(await e.ok('GET', '/cobros/anticipos')).total);
    const estados = await e.ok('GET', '/contabilidad/estados?comparativo=no');
    expect(estados.flujo.diferencia).toBe(0);
    const otros = estados.situacion.secciones.flatMap((s: any) => s.lineas).find((l: any) => l.codigo === 'sf_otros_pasivos_corrientes');
    expect(otros.cuentas.some((x: any) => x.codigo === DE_CLIENTES)).toBe(true);
  });

  it('permisos y aislamiento entre empresas', async () => {
    const c = await e.cliente('Reservado SpA');
    const x = await e.cobrar(c, 9000);
    const v = await e.venta(c, 1);
    const cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await e.llamar('GET', '/cobros/anticipos', undefined, cajero)).estado).toBe(200);
    const uso = { clienteId: c, fecha: hoy, aplicaciones: [{ ventaId: v, monto: 1000 }] };
    expect((await e.llamar('POST', '/cobros/anticipos/aplicar', uso, cajero)).estado).toBe(403);
    const u = await e.ok('POST', '/cobros/anticipos/aplicar', uso);

    const otra = await preparar(ctx);
    expect(await otra.ok('GET', '/cobros/anticipos')).toEqual({ total: 0, clientes: [] });
    expect((await otra.llamar('POST', '/cobros/anticipos/aplicar', uso)).estado).toBe(404);
    expect((await otra.llamar('POST', '/cobros/anticipos/devolver', { clienteId: c, fecha: hoy, monto: 100, medio: 'efectivo' })).estado).toBe(404);
    expect((await otra.llamar('POST', `/cobros/anticipos/usos/${u.id}/anular`, { motivo: 'No es mío' })).estado).toBe(404);
    // Ni con un cliente propio alcanza la venta ajena.
    const propio = await otra.cliente('Propio SpA');
    await otra.cobrar(propio, 5000);
    expect((await otra.aplicar(propio, [[v, 1000]])).estado).toBe(400);
    const filas = await ctx.db.tx(otra.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM usos_anticipo_cliente WHERE id = $1`, [u.id]));
    expect(filas[0].n).toBe(0);
    expect((await e.ok('GET', `/cobros/${x.id}`)).anticipoDisponible).toBe(8000);
  });
});

describe('anticipos a proveedores', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    ctx = await crearContexto();
    e = await preparar(ctx);
  });
  afterAll(() => ctx.cerrar());
  const aplicar = (proveedorId: string, aplicaciones: [compraId: string, monto: number][]) =>
    e.llamar('POST', '/pagos-proveedores/anticipos/aplicar', { proveedorId, fecha: hoy, aplicaciones: aplicaciones.map(([compraId, monto]) => ({ compraId, monto })) });
  const disponible = async (proveedorId: string) => (await e.ok('GET', `/pagos-proveedores/anticipos?proveedorId=${proveedorId}`)).total as number;

  it('se paga antes de tener la factura, por una orden de compra, y queda a favor sin restarse de la deuda', async () => {
    const p = await e.proveedor('Importadora Norte'), otro = await e.proveedor('Otro Proveedor');
    const orden = async (proveedorId: string) => e.ok('POST', '/ordenes-compra', { proveedorId, sucursalId: e.sucursalId, lineas: [{ productoId: e.taladro, cantidad: 10, costoUnitario: 4000 }] });
    const oc = await orden(p), ajena = await orden(otro);
    const pago = { proveedorId: p, fecha: hoy, medio: 'transferencia' };
    expect((await e.llamar('POST', '/pagos-proveedores', pago)).estado).toBe(400);
    expect((await e.llamar('POST', '/pagos-proveedores', { ...pago, anticipo: 0 })).estado).toBe(400);
    expect((await e.llamar('POST', '/pagos-proveedores', { ...pago, anticipo: 100, ordenCompraId: ajena.id })).estado).toBe(400);
    expect((await e.llamar('POST', '/pagos-proveedores', { ...pago, moneda: 'USD', tipoCambio: 900, anticipo: 100 })).cuerpo.mensaje).toContain('en pesos');
    await e.ok('POST', `/ordenes-compra/${ajena.id}/anular`);
    expect((await e.llamar('POST', '/pagos-proveedores', { ...pago, proveedorId: otro, anticipo: 100, ordenCompraId: ajena.id })).cuerpo.mensaje).toContain('anulada');

    const x = await e.adelantar(p, 20_000, { ordenCompraId: oc.id });
    expect(x).toMatchObject({ monto: 20_000, anticipo: 20_000, anticipoDisponible: 20_000, montoRebajado: 0, diferenciaCambio: 0, ordenCompra: { id: oc.id, numero: oc.numero }, usosAnticipo: [], aplicaciones: [] });
    expect(await e.asiento('pago_proveedor', x.id)).toEqual({ [BANCO]: -20_000, [A_PROVEEDORES]: 20_000 });
    expect((await e.ok('GET', `/ordenes-compra/${oc.id}`)).anticipos).toEqual([{ pagoId: x.id, numero: x.numero, fecha: hoy, anticipo: 20_000, disponible: 20_000 }]);
    const cxp = await e.ok('GET', '/cuentas-por-pagar');
    expect(cxp.proveedores.find((f: any) => f.proveedor.id === p)).toMatchObject({ saldo: 0, saldoAFavor: 20_000 });
    expect(cxp.totales).toMatchObject({ saldo: 0, saldoAFavor: 20_000 });
    expect(await e.ok('GET', '/pagos-proveedores/anticipos')).toMatchObject({
      total: 20_000, proveedores: [{ proveedor: { id: p }, disponible: 20_000, pagos: [{ pagoId: x.id, numero: x.numero, medio: 'transferencia', anticipo: 20_000, disponible: 20_000, ordenCompra: { id: oc.id, numero: oc.numero } }] }],
    });
    const r = await e.ok('GET', `/relacionados/${oc.id}?tipo=orden_compra`);
    expect(r.documentos.find((d: any) => d.tipo === 'pago')).toMatchObject({ id: x.id, desde: [oc.id] });
  });

  it('un pago puede cubrir documentos y dejar el resto como anticipo; aplicarlo rebaja facturas y honorarios', async () => {
    const p = await e.proveedor('Mixto Ltda.');
    const f = await e.compra(p, 10_000); // 11.900
    const h = await e.compra(p, 100_000, 'boleta_honorarios');
    const x = await e.adelantar(p, 50_000, { aplicaciones: [{ compraId: f.id, monto: 1900 }] });
    expect(x).toMatchObject({ monto: 51_900, anticipo: 50_000, montoRebajado: 1900, diferenciaCambio: 0 });
    expect(await e.asiento('pago_proveedor', x.id)).toEqual({ [BANCO]: -51_900, [PROVEEDORES]: 1900, [A_PROVEEDORES]: 50_000 });

    expect((await aplicar(p, [[f.id, 10_001]])).cuerpo.mensaje).toContain('supera el saldo');
    expect((await aplicar(p, [[h.id, 50_001]])).estado).toBe(409);
    const u = (await aplicar(p, [[f.id, 10_000], [h.id, 25_000]])).cuerpo;
    expect(u).toMatchObject({ tipo: 'aplicacion', monto: 35_000, lineas: [{ pagoId: x.id, pagoNumero: x.numero, compraId: f.id, folio: f.folio, tipo: 'factura', monto: 10_000 }, { compraId: h.id, tipo: 'boleta_honorarios', monto: 25_000 }] });
    expect(await e.asiento('uso_anticipo_proveedor', u.id)).toEqual({ [PROVEEDORES]: 10_000, [HONORARIOS]: 25_000, [A_PROVEEDORES]: -35_000 });
    const pagada = await e.ok('GET', `/compras/${f.id}`);
    expect(pagada.saldo).toBe(0);
    expect(pagada.pagos.map((y: any) => [y.id, y.medio, y.monto])).toEqual([[x.id, 'transferencia', 1900], [x.id, 'anticipo', 10_000]]);
    expect((await e.ok('GET', `/compras/${h.id}`)).saldo).toBe(h.saldo - 25_000);
    expect(await disponible(p)).toBe(15_000);
    expect((await e.ok('GET', `/pagos-proveedores?proveedorId=${p}`))[0]).toMatchObject({ anticipoDisponible: 15_000, usosAnticipo: [{ id: u.id }] });
    // Ya no se puede pagar lo mismo otra vez.
    expect((await e.llamar('POST', '/pagos-proveedores', { proveedorId: p, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: f.id, monto: 1 }] })).estado).toBe(400);

    // Ni la factura ni el pago se anulan mientras el uso siga vigente.
    const r = await e.llamar('POST', `/pagos-proveedores/${x.id}/anular`, { motivo: 'Error' });
    expect(r).toMatchObject({ estado: 409, cuerpo: { codigo: 'anticipo_usado', usos: [{ numero: u.numero }] } });
    await e.ok('POST', `/pagos-proveedores/anticipos/usos/${u.id}/anular`, { motivo: 'Mal aplicado' });
    expect((await e.ok('GET', `/compras/${f.id}`)).saldo).toBe(10_000);
    await e.ok('POST', `/pagos-proveedores/${x.id}/anular`, { motivo: 'Error' });
    expect(await disponible(p)).toBe(0);
    expect(await e.saldo(A_PROVEEDORES, p)).toBe(0);
    expect(await e.saldo(PROVEEDORES, p)).toBe(-11_900);
  });

  it('una factura pagada con un anticipo no se anula sin anular antes el uso', async () => {
    const p = await e.proveedor('Pagado Antes SpA');
    await e.adelantar(p, 11_900);
    const f = await e.compra(p, 10_000);
    const u = (await aplicar(p, [[f.id, 11_900]])).cuerpo;
    expect((await e.llamar('POST', `/compras/${f.id}/anular`)).cuerpo.mensaje).toContain(`N° ${u.numero}`);
    await e.ok('POST', `/pagos-proveedores/anticipos/usos/${u.id}/anular`, { motivo: 'Factura mal hecha' });
    await e.ok('POST', `/compras/${f.id}/anular`);
    expect(await disponible(p)).toBe(11_900);
    expect(await e.saldo(PROVEEDORES, p)).toBe(0);
  });

  it('dos usos a la vez no gastan el mismo anticipo, ni un pago y un uso pagan dos veces la misma factura', async () => {
    const p = await e.proveedor('Simultáneo Ltda.');
    await e.adelantar(p, 10_000);
    const f1 = await e.compra(p, 10_000), f2 = await e.compra(p, 10_000);
    const rs = await Promise.all([aplicar(p, [[f1.id, 6000]]), aplicar(p, [[f2.id, 6000]])]);
    expect(rs.map((r) => r.estado).sort()).toEqual([201, 409]);
    expect(await disponible(p)).toBe(4000);
    await e.adelantar(p, 20_000);
    const f3 = await e.compra(p, 10_000);
    const xs = await Promise.all([aplicar(p, [[f3.id, 11_900]]), e.llamar('POST', '/pagos-proveedores', { proveedorId: p, fecha: hoy, medio: 'efectivo', aplicaciones: [{ compraId: f3.id, monto: 11_900 }] })]);
    expect(xs.filter((r) => r.estado === 201)).toHaveLength(1);
    expect((await e.ok('GET', `/compras/${f3.id}`)).saldo).toBe(0);
  });

  it('el proveedor devuelve el dinero: entra al banco y se concilia como abono', async () => {
    const p = await e.proveedor('Devuelve SpA');
    await e.adelantar(p, 40_000);
    const cuenta = await e.banco();
    const u = await e.ok('POST', '/pagos-proveedores/anticipos/devolver', { proveedorId: p, fecha: hoy, monto: 15_555, medio: 'transferencia', cuentaTesoreriaId: cuenta });
    expect(await e.asiento('uso_anticipo_proveedor', u.id)).toEqual({ [BANCO]: 15_555, [A_PROVEEDORES]: -15_555 });
    const mov = await e.ok('POST', `/tesoreria/cuentas/${cuenta}/movimientos`, { fecha: hoy, glosa: 'Abono', monto: 15_555 });
    // Al anotarlo se propone solo; al descartar la propuesta, queda entre los candidatos para elegirlo a mano.
    const [propuesto] = (await e.ok('GET', `/tesoreria/cuentas/${cuenta}/movimientos`)).datos.filter((m: any) => m.id === mov.id);
    expect(propuesto.conciliacion).toMatchObject({ referencia: { tipo: 'anticipo_proveedor_devuelto', id: u.id } });
    await e.ok('POST', `/tesoreria/conciliaciones/${propuesto.conciliacion.id}/descartar`);
    const candidatos = (await e.ok('GET', `/tesoreria/movimientos/${mov.id}/candidatos`)).datos;
    expect(candidatos[0]).toMatchObject({ tipo: 'anticipo_proveedor_devuelto', id: u.id, monto: 15_555, texto: 'Anticipo devuelto por Devuelve SpA' });
    await e.ok('POST', `/tesoreria/movimientos/${mov.id}/conciliar`, { referencia: { tipo: 'anticipo_proveedor_devuelto', id: u.id } });
    expect((await e.llamar('POST', `/pagos-proveedores/anticipos/usos/${u.id}/anular`, { motivo: 'Error' })).estado).toBe(409);
    const enCaja = await e.ok('POST', '/pagos-proveedores/anticipos/devolver', { proveedorId: p, fecha: hoy, monto: 24_445, medio: 'efectivo' });
    expect(await e.asiento('uso_anticipo_proveedor', enCaja.id)).toEqual({ [CAJA]: 24_445, [A_PROVEEDORES]: -24_445 });
    expect(await e.saldo(A_PROVEEDORES, p)).toBe(0);
  });

  it('el flujo no paga de nuevo lo adelantado, la nómina avisa y el reporte lo muestra aparte', async () => {
    const p = await e.proveedor('Nómina SpA');
    const flujo = async () => (await e.ok('GET', '/tesoreria/flujo?dias=60')).semanas.reduce((t: number, s: any) => t + s.pagos, 0);
    const antes = await flujo();
    const f = await e.compra(p, 10_000);
    expect(await flujo()).toBe(antes + 11_900);
    await e.adelantar(p, 5000);
    expect(await flujo()).toBe(antes + 6900);
    const n = await e.ok('POST', '/nominas', { cuentaTesoreriaId: await e.banco(), compraIds: [f.id] });
    expect(n.advertencias.some((x: string) => x.includes('Nómina SpA tiene $5.000 en anticipos'))).toBe(true);
    const cxp = await e.ok('GET', '/cuentas-por-pagar');
    const r = await e.ok('POST', '/reportes/medida/ejecutar', { conjunto: 'por_pagar', medidas: ['saldo', 'saldo_a_favor'], dimensiones: ['proveedor'] });
    expect(r.totales).toEqual({ saldo: cxp.totales.saldo, saldo_a_favor: cxp.totales.saldoAFavor });
  });

  it('un activo fijo pagado con un anticipo es una inversión en el flujo de efectivo', async () => {
    const p = await e.proveedor('Muebles SpA');
    const inversion = async () => (await e.ok('GET', '/contabilidad/estados?comparativo=no')).flujo;
    const antes = await inversion();
    await e.adelantar(p, 119_000);
    const [clase] = await e.sql(`SELECT id FROM clases_activo WHERE tenant_id = $1 AND codigo = 'MUE'`, [e.tenantId]);
    const f = await e.ok('POST', '/compras', { proveedorId: p, tipo: 'factura', folio: 77, fechaEmision: hoy, sucursalId: e.sucursalId, lineas: [{ descripcion: 'Escritorio', claseActivoId: clase.id, cantidad: 1, costoUnitario: 100_000 }] });
    await e.ok('POST', `/compras/${f.id}/aceptar`, {});
    expect((await inversion()).totalInversion.actual).toBe(antes.totalInversion.actual);
    await e.ok('POST', '/pagos-proveedores/anticipos/aplicar', { proveedorId: p, fecha: hoy, aplicaciones: [{ compraId: f.id, monto: 119_000 }] });
    const despues = await inversion();
    expect(despues.totalInversion.actual).toBe(antes.totalInversion.actual - 100_000);
    expect(despues.diferencia).toBe(0);
  });

  it('todo quedó contabilizado y la cuenta de anticipos es lo que hay a favor', async () => {
    expect(await e.usosContables('uso_anticipo_proveedor')).toBeGreaterThan(0);
    expect(await e.sinAsiento()).toBe(0);
    expect(await e.saldo(A_PROVEEDORES)).toBe((await e.ok('GET', '/pagos-proveedores/anticipos')).total);
    expect((await e.ok('GET', '/contabilidad/estados?comparativo=no')).flujo.diferencia).toBe(0);
  });

  it('permisos y aislamiento entre empresas', async () => {
    const p = await e.proveedor('Privado Ltda.');
    await e.adelantar(p, 1000);
    const f = await e.compra(p, 10_000);
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    expect((await e.llamar('GET', '/pagos-proveedores/anticipos', undefined, bodega)).estado).toBe(200);
    const uso = { proveedorId: p, fecha: hoy, aplicaciones: [{ compraId: f.id, monto: 500 }] };
    expect((await e.llamar('POST', '/pagos-proveedores/anticipos/aplicar', uso, bodega)).estado).toBe(403);
    const u = await e.ok('POST', '/pagos-proveedores/anticipos/aplicar', uso);
    const otra = await registrarEmpresa(ctx);
    const ajeno = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: otra.tokens.accessToken, cuerpo });
    expect((await ajeno('GET', '/pagos-proveedores/anticipos')).cuerpo).toEqual({ total: 0, proveedores: [] });
    expect((await ajeno('POST', '/pagos-proveedores/anticipos/aplicar', uso)).estado).toBe(404);
    expect((await ajeno('POST', `/pagos-proveedores/anticipos/usos/${u.id}/anular`, { motivo: 'No es mío' })).estado).toBe(404);
  });
});
