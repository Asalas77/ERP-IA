import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('cobranza (hito C3)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let cajaId: string;
  let turnoId: string;
  let taladro: string;
  let clienteId: string;
  const hoy = hoyEnChile();

  const get = async (ruta: string, token = t) => {
    const r = await ctx.http('GET', ruta, { token });
    if (r.estado !== 200) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const post = async (ruta: string, cuerpo: unknown = {}, esperado = 201, token = t) => {
    const r = await ctx.http('POST', ruta, { token, cuerpo });
    if (r.estado !== esperado) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const asientosDe = async (origen: string, origenId?: string) => {
    const lista = (await get(`/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
    const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
    return Promise.all(filtrados.map((a) => get(`/contabilidad/asientos/${a.id}`)));
  };
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);

  /** Venta con factura a crédito de `cantidad` taladros ($11.900 c/u con IVA). */
  const ventaCredito = (cantidad: number, extra: Record<string, unknown> = {}, token = t, cliente = clienteId) =>
    ctx.http('POST', '/ventas', {
      token,
      cuerpo: { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId: cliente, condicion: 'credito', lineas: [{ productoId: taladro, cantidad }], pagos: [], ...extra },
    });
  const nuevoCliente = async (rut: string, razonSocial: string, limite = 1_000_000) => {
    const c = await post('/clientes', { rut, razonSocial, giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' });
    await ctx.http('PUT', `/cobranza/clientes/${c.id}/credito`, { token: t, cuerpo: { limiteCredito: limite, diasCredito: 30, bloqueado: false } });
    return c.id as string;
  };
  const vencer = (ventaId: string, dias: number) => ctx.db.pg.query(`UPDATE ventas SET vencimiento = $2 WHERE id = $1`, [ventaId, sumarDias(hoy, -dias)]);

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería a Crédito SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    cajaId = (await get('/sucursales'))[0].cajas[0].id;
    taladro = (await post('/productos', { nombre: 'Taladro percutor', precio: 11900 })).id;
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Venta de artículos de ferretería' } });
    await ctx.http('PUT', '/facturacion/datos', {
      token: t, cuerpo: { direccion: 'Av. Prueba 123', comuna: 'Santiago', ciudad: 'Santiago', actecos: [475201], resolucionNumero: 0, resolucionFecha: '2026-12-01' },
    });
    await post('/facturacion/conectar', {}, 200);
    await post(`/cajas/${cajaId}/turnos`, { fondoInicial: 50000 });
    turnoId = (await get(`/cajas/${cajaId}/turno`)).turno.id;
    clienteId = (await post('/clientes', { rut: '76.086.428-5', razonSocial: 'Constructora Sur SpA', giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).id;
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  it('venta a crédito: queda con saldo y vencimiento, su asiento deja la deuda en Clientes y el turno no espera ese dinero', async () => {
    // Sin límite de crédito no se vende a crédito.
    const sinLimite = await ventaCredito(1);
    expect(sinLimite.estado).toBe(409);
    expect(sinLimite.cuerpo.mensaje).toMatch(/crédito/);

    const credito = await ctx.http('PUT', `/cobranza/clientes/${clienteId}/credito`, { token: t, cuerpo: { limiteCredito: 100000, diasCredito: 30, bloqueado: false } });
    expect(credito.estado).toBe(200);
    expect(credito.cuerpo).toMatchObject({ limiteCredito: 100000, diasCredito: 30, bloqueado: false, deuda: 0, disponible: 100000 });

    const r = await ventaCredito(2);
    expect(r.estado).toBe(201);
    const venta = await get(`/ventas/${r.cuerpo.id}`);
    expect(venta).toMatchObject({ condicion: 'credito', saldo: 23800, estadoCobro: 'pendiente', vencimiento: sumarDias(hoy, 30) });

    const [a] = await asientosDe('venta', r.cuerpo.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.02.001')).toBe(23800);
    expect(neto(a, '4.1.01.001')).toBe(-20000);
    // La factura se carga una vez a Clientes; sin abono no hay pagos que abonar.
    const lineasClientes = a.lineas.filter((l: any) => (l.cuenta?.codigo ?? l.codigo) === '1.1.02.001');
    expect(lineasClientes.map((l: any) => [Number(l.debe), Number(l.haber)])).toEqual([[23800, 0]]);

    const informe = await get(`/turnos/${turnoId}/informe`);
    const efectivo = informe.porMedio.find((m: any) => m.medio === 'efectivo');
    expect(efectivo?.esperado ?? 50000).toBe(50000);

    const cliente = await get(`/clientes/${clienteId}`);
    expect(cliente).toMatchObject({ deuda: 23800, disponible: 76200, limiteCredito: 100000, diasCredito: 30, bloqueado: false, motivoBloqueo: null });
  });

  it('límite y bloqueo: se rechaza sobre el límite y con el cliente bloqueado; con credito.autorizar pasa y queda auditado', async () => {
    const sobre = await ventaCredito(7);
    expect(sobre.estado).toBe(409);
    expect(sobre.cuerpo.mensaje).toMatch(/límite/);

    await ctx.http('PUT', `/cobranza/clientes/${clienteId}/credito`, { token: t, cuerpo: { limiteCredito: 100000, diasCredito: 30, bloqueado: true, motivoBloqueo: 'Cheque protestado' } });
    const bloqueado = await ventaCredito(1);
    expect(bloqueado.estado).toBe(409);
    expect(bloqueado.cuerpo.mensaje).toMatch(/bloquead/);

    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const sinPermiso = await ventaCredito(1, { autorizarSobreLimite: true }, cajero.tokens.accessToken);
    expect(sinPermiso).toMatchObject({ estado: 409, cuerpo: { codigo: 'requiere_autorizacion', permiso: 'credito.autorizar' } });
    // Con la autorización de quien puede, el cajero registra esa misma venta.
    const { valor, referencia } = sinPermiso.cuerpo;
    const pedida = await post('/autorizaciones', { permiso: 'credito.autorizar', valor, referencia }, 201, cajero.tokens.accessToken);
    await post(`/autorizaciones/${pedida.id}/responder`, { aprobar: true }, 200);
    const prestada = await ctx.http('POST', '/ventas', {
      token: cajero.tokens.accessToken, cabeceras: { 'x-autorizacion': pedida.id },
      cuerpo: { id: referencia, cajaId, tipoDocumento: 'factura', clienteId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad: 1 }], pagos: [], autorizarSobreLimite: true },
    });
    expect(prestada.estado).toBe(201);
    // El cajero tampoco cambia condiciones de crédito.
    expect((await ctx.http('PUT', `/cobranza/clientes/${clienteId}/credito`, { token: cajero.tokens.accessToken, cuerpo: { limiteCredito: 1, diasCredito: 1, bloqueado: false } })).estado).toBe(403);

    const autorizada = await ventaCredito(1, { autorizarSobreLimite: true });
    expect(autorizada.estado).toBe(201);
    const { rows } = await ctx.db.pg.query<{ accion: string }>(`SELECT accion FROM audit_logs WHERE tenant_id = $1 AND entidad_id = $2`, [tenantId, autorizada.cuerpo.id]);
    expect(rows.map((x) => x.accion)).toContain('autorizar_credito');

    await ctx.http('PUT', `/cobranza/clientes/${clienteId}/credito`, { token: t, cuerpo: { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false } });
  });

  it('cobro: FIFO parcial y total, su asiento, y anularlo repone los saldos y reversa el asiento', async () => {
    const id = await nuevoCliente('96.509.660-4', 'Inmobiliaria Norte SpA');
    const v1 = (await ventaCredito(1, {}, t, id)).cuerpo.id; // 11.900
    const v2 = (await ventaCredito(2, {}, t, id)).cuerpo.id; // 23.800

    const parcial = await post('/cobros', { clienteId: id, fecha: hoy, medio: 'transferencia', monto: 5000 });
    expect(parcial).toMatchObject({ monto: 5000, estado: 'vigente', medio: 'transferencia', cliente: { id } });
    expect(parcial.aplicaciones).toEqual([expect.objectContaining({ ventaId: v1, monto: 5000 })]);
    expect((await get(`/ventas/${v1}`)).saldo).toBe(6900);

    const total = await post('/cobros', { clienteId: id, fecha: hoy, medio: 'transferencia', monto: 10000 });
    expect(total.aplicaciones.map((a: any) => [a.ventaId, a.monto])).toEqual([[v1, 6900], [v2, 3100]]);
    expect(await get(`/ventas/${v1}`)).toMatchObject({ saldo: 0, estadoCobro: 'pagada' });
    expect((await get(`/ventas/${v2}`)).saldo).toBe(20700);

    const [a] = await asientosDe('cobro', total.id);
    expect(a.id).toBe(total.asientoId);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.01.003')).toBe(10000);
    expect(neto(a, '1.1.02.001')).toBe(-10000);

    // Cobrar más que la deuda no se puede.
    const demas = await ctx.http('POST', '/cobros', { token: t, cuerpo: { clienteId: id, fecha: hoy, medio: 'transferencia', monto: 999999 } });
    expect(demas.estado).toBe(400);
    expect(demas.cuerpo.mensaje).toMatch(/supera la deuda/);

    const anulado = await post(`/cobros/${total.id}/anular`, { motivo: 'Transferencia rechazada' }, 200);
    expect(anulado.estado).toBe('anulado');
    expect(await get(`/ventas/${v1}`)).toMatchObject({ saldo: 6900, estadoCobro: 'pendiente' });
    expect((await get(`/ventas/${v2}`)).saldo).toBe(23800);
    expect(await asientosDe('cobro', total.id)).toHaveLength(0);
    expect((await get(`/cobros?clienteId=${id}`)).datos).toHaveLength(2);
  });

  it('cheque recibido: cobro, depósito y protesto con la deuda de vuelta en la antigüedad; después se regulariza', async () => {
    const id = await nuevoCliente('77.777.777-7', 'Comercial Cheques Ltda.');
    const v = (await ventaCredito(1, {}, t, id)).cuerpo.id;
    const cobro = await post('/cobros', { clienteId: id, fecha: hoy, medio: 'cheque', monto: 11900, cheque: { banco: 'Banco de Chile', numero: '4455', fechaCobro: hoy } });
    expect(cobro.cheque).toMatchObject({ numero: '4455', estado: 'en_cartera' });
    const [ac] = await asientosDe('cobro', cobro.id);
    expect(neto(ac, '1.1.01.005')).toBe(11900);
    expect((await get(`/ventas/${v}`)).estadoCobro).toBe('pagada');

    const cheques = (await get('/tesoreria/cheques?tipo=recibido')).datos as any[];
    const ch = cheques.find((x) => x.cobroId === cobro.id);
    expect(ch).toMatchObject({ estado: 'en_cartera', contraparte: 'Comercial Cheques Ltda.', cliente: { id } });

    const dep = await post(`/tesoreria/cheques/${ch.id}/depositar`, { fecha: hoy }, 200);
    expect(dep).toMatchObject({ estado: 'depositado', fechaDeposito: hoy, cuentaTesoreria: { nombre: 'Banco principal' } });
    const [ad] = await asientosDe('deposito_cheque', ch.id);
    expect(neto(ad, '1.1.01.003')).toBe(11900);
    expect(neto(ad, '1.1.01.005')).toBe(-11900);

    // Con el cheque depositado, el cobro ya no se puede anular.
    expect((await ctx.http('POST', `/cobros/${cobro.id}/anular`, { token: t, cuerpo: { motivo: 'Error' } })).estado).toBe(409);

    await post(`/tesoreria/cheques/${ch.id}/protestar`, { fecha: hoy, motivo: 'Falta de fondos' }, 200);
    const [ap] = await asientosDe('protesto_cheque', ch.id);
    expect(cuadra(ap)).toBe(true);
    expect(neto(ap, '1.1.02.005')).toBe(11900);
    expect(neto(ap, '1.1.01.003')).toBe(-11900);
    expect(ap.lineas.find((l: any) => l.cuenta.codigo === '1.1.02.005').auxiliar).toMatchObject({ tipo: 'cliente', id });

    const ant = await get('/cobranza/antiguedad');
    expect(ant.tramos).toEqual(['al_dia', '1_30', '31_60', '61_90', 'mas_90']);
    const fila = ant.clientes.find((c: any) => c.cliente.id === id);
    expect(fila).toMatchObject({ total: 11900, tramos: { al_dia: 11900 } });
    expect((await get(`/clientes/${id}`)).deuda).toBe(11900);

    const reg = await post('/cobros', { clienteId: id, fecha: hoy, medio: 'transferencia', monto: 11900, aplicaciones: [{ chequeId: ch.id, monto: 11900 }] });
    const [ar] = await asientosDe('cobro', reg.id);
    expect(neto(ar, '1.1.02.005')).toBe(-11900);
    expect((await get('/cobranza/antiguedad')).clientes.find((c: any) => c.cliente.id === id)).toBeUndefined();
    const ficha = await get(`/cobranza/clientes/${id}`);
    expect(ficha).toMatchObject({ deuda: 0, cheques: [expect.objectContaining({ estado: 'protestado', pendiente: 0 })] });
  });

  it('antigüedad por tramos y ficha del cliente', async () => {
    const id = await nuevoCliente('11.111.111-1', 'Tramos SpA');
    const a = (await ventaCredito(1, {}, t, id)).cuerpo.id;
    const b = (await ventaCredito(1, {}, t, id)).cuerpo.id;
    const c = (await ventaCredito(1, {}, t, id)).cuerpo.id;
    await vencer(a, 10);
    await vencer(b, 45);
    await vencer(c, 120);
    const fila = (await get('/cobranza/antiguedad')).clientes.find((x: any) => x.cliente.id === id);
    expect(fila).toMatchObject({ total: 35700, tramos: { al_dia: 0, '1_30': 11900, '31_60': 11900, '61_90': 0, mas_90: 11900 } });
    expect(fila.cliente).toMatchObject({ razonSocial: 'Tramos SpA', bloqueado: false, limiteCredito: 1_000_000 });

    const ficha = await get(`/cobranza/clientes/${id}`);
    expect(ficha.deuda).toBe(35700);
    expect(ficha.disponible).toBe(1_000_000 - 35700);
    expect(ficha.ventas.find((v: any) => v.id === c)).toMatchObject({ saldo: 11900, diasAtraso: 120, estadoCobro: 'pendiente', cesion: null });
    const vencidas = (await get(`/cobranza/ventas?clienteId=${id}&vencidas=1`)).datos;
    expect(vencidas).toHaveLength(3);
  });

  it('castigo: se rechaza con menos de 90 días de vencida; con más, se registra con su asiento', async () => {
    const id = await nuevoCliente('22.222.222-2', 'Deudor Moroso SpA');
    const v = (await ventaCredito(1, {}, t, id)).cuerpo.id;
    await vencer(v, 60);
    const pronto = await ctx.http('POST', `/cobranza/ventas/${v}/castigar`, { token: t, cuerpo: { motivo: 'Empresa cerrada' } });
    expect(pronto.estado).toBe(409);
    expect(pronto.cuerpo.mensaje).toMatch(/90 días/);
    await vencer(v, 120);
    const k = await post(`/cobranza/ventas/${v}/castigar`, { motivo: 'Empresa cerrada' }, 200);
    const [a] = await asientosDe('castigo', k.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '6.1.02.003')).toBe(11900);
    expect(neto(a, '1.1.02.001')).toBe(-11900);
    expect(await get(`/ventas/${v}`)).toMatchObject({ saldo: 0, estadoCobro: 'castigada' });
    const { rows } = await ctx.db.pg.query(`SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND entidad_id = $2 AND accion = 'castigar'`, [tenantId, v]);
    expect(rows).toHaveLength(1);
  });

  it('factoring sin responsabilidad y con responsabilidad', async () => {
    const id = await nuevoCliente('33.333.333-3', 'Cliente Cedido SpA');
    const sin = (await ventaCredito(10, {}, t, id)).cuerpo.id; // 119.000
    const c1 = await post(`/cobranza/ventas/${sin}/ceder`, {
      factoringNombre: 'Factoring Uno', factoringRut: '44.444.444-4', fecha: hoy, montoAnticipado: 100000, costo: 5000, conResponsabilidad: false, archivoNombre: 'aec.xml',
    }, 200);
    expect(c1).toMatchObject({ estado: 'vigente', montoCedido: 119000, conResponsabilidad: false });
    const [a1] = await asientosDe('cesion', c1.id);
    expect(cuadra(a1)).toBe(true);
    expect(neto(a1, '1.1.01.003')).toBe(100000);
    // Costo más el remanente sin cliente factoring.
    expect(neto(a1, '6.1.03.003')).toBe(19000);
    expect(neto(a1, '1.1.02.001')).toBe(-119000);
    expect(await get(`/ventas/${sin}`)).toMatchObject({ saldo: 0, estadoCobro: 'cedida' });

    const con = (await ventaCredito(10, {}, t, id)).cuerpo.id;
    const c2 = await post(`/cobranza/ventas/${con}/ceder`, {
      factoringNombre: 'Factoring Dos', factoringRut: '44.444.444-4', fecha: hoy, montoAnticipado: 110000, costo: 9000, conResponsabilidad: true,
    }, 200);
    const [a2] = await asientosDe('cesion', c2.id);
    expect(neto(a2, '2.1.04.002')).toBe(-119000);
    expect(neto(a2, '6.1.03.003')).toBe(9000);
    expect((await get(`/ventas/${con}`)).estadoCobro).toBe('pendiente');
    const ficha = await get(`/cobranza/clientes/${id}`);
    expect(ficha.ventas.find((v: any) => v.id === con).cesion).toMatchObject({ id: c2.id, factoringNombre: 'Factoring Dos', conResponsabilidad: true, estado: 'vigente' });

    const pagada = await post(`/cobranza/cesiones/${c2.id}/pagada-por-deudor`, { fecha: hoy }, 200);
    expect(pagada.estado).toBe('pagada_por_deudor');
    const [a3] = await asientosDe('cesion_pagada', c2.id);
    expect(cuadra(a3)).toBe(true);
    expect(neto(a3, '2.1.04.002')).toBe(119000);
    expect(neto(a3, '1.1.02.001')).toBe(-119000);
    expect(await get(`/ventas/${con}`)).toMatchObject({ saldo: 0, estadoCobro: 'pagada' });
  });

  it('intereses por mora: cálculo, emisión de la nota de débito 56 y su venta a crédito con asiento', async () => {
    const id = await nuevoCliente('55.555.555-5', 'Pagador Lento SpA');
    const v = (await ventaCredito(10, {}, t, id)).cuerpo.id; // 119.000
    await vencer(v, 20);
    const calculo = await post(`/cobranza/intereses/calcular?hasta=${hoy}`, {}, 200);
    const fila = calculo.datos.find((x: any) => x.cliente.id === id);
    // 1,5 % mensual × 20 días / 30 × 119.000 = 1.190
    expect(fila).toMatchObject({ monto: 1190, ventas: [expect.objectContaining({ id: v, saldo: 119000, diasAtraso: 20, interes: 1190 })] });

    const antes = falsa.documentos.length;
    const r = await post('/cobranza/intereses/emitir', { clienteId: id, ventaIds: [v], monto: 1190 });
    expect(r.venta).toMatchObject({ neto: 1190, iva: 226, total: 1416, saldo: 1416 });
    expect(r.documento).toMatchObject({ tipoDte: 56 });
    const nd = falsa.documentos.slice(antes).find((d) => d.tipoDte === 56)!;
    expect(nd).toBeTruthy();
    expect(nd.cuerpo.referencias[0]).toMatchObject({ tipoDocRef: '33', codRef: 3, razonRef: 'Intereses por mora' });

    const [a] = await asientosDe('nota_debito', r.venta.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.02.001')).toBe(1416);
    expect(neto(a, '4.2.01.002')).toBe(-1190);
    expect(neto(a, '2.1.02.001')).toBe(-226);
    expect((await get(`/clientes/${id}`)).deuda).toBe(119000 + 1416);

    // Sin facturación activa, 409.
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Sin Facturación SpA' });
    const ot = otra.tokens.accessToken;
    const cli = (await ctx.http('POST', '/clientes', { token: ot, cuerpo: { rut: '66.666.666-6', razonSocial: 'Cliente X SpA' } })).cuerpo.id;
    const sinFe = await ctx.http('POST', '/cobranza/intereses/emitir', { token: ot, cuerpo: { clienteId: cli, ventaIds: [randomUUID()], monto: 100 } });
    expect(sinFe.estado).toBe(409);
    expect(sinFe.cuerpo.mensaje).toMatch(/facturación electrónica no está activa/);
  });

  it('una devolución de una venta a crédito rebaja el saldo en vez de devolver efectivo', async () => {
    const id = await nuevoCliente('88.888.888-8', 'Devuelve SpA');
    const v = (await ventaCredito(2, {}, t, id)).cuerpo.id;
    const dev = await ctx.http('POST', `/ventas/${v}/devoluciones`, { token: t, cuerpo: { id: randomUUID(), cajaId, motivo: 'Producto fallado', lineas: [{ linea: 1, cantidad: 1 }] } });
    expect(dev.estado).toBe(201);
    expect((await get(`/ventas/${v}`)).saldo).toBe(11900);
    const [a] = await asientosDe('devolucion', dev.cuerpo.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.02.001')).toBe(-11900);
    expect(neto(a, '1.1.01.001')).toBe(0);
  });

  it('la RLS separa los cobros de dos empresas', async () => {
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA' });
    const ot = otra.tokens.accessToken;
    expect((await get('/cobros', ot)).datos).toHaveLength(0);
    const mios = (await get('/cobros')).datos as any[];
    expect(mios.length).toBeGreaterThan(0);
    expect((await ctx.http('GET', `/cobros/${mios[0].id}`, { token: ot })).estado).toBe(404);
    expect((await ctx.http('GET', `/cobranza/clientes/${clienteId}`, { token: ot })).estado).toBe(404);
    expect((await get('/cobranza/antiguedad', ot)).clientes).toHaveLength(0);
  });
});
