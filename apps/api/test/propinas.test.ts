import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Propinas: de quién son, cuánto queda por entregar y cómo pasan por la caja y la contabilidad. */
describe('Propinas', () => {
  let ctx: Contexto;
  let t: string;
  let duenoId: string;
  let mozo: Awaited<ReturnType<typeof invitar>>;
  let sucursalId: string;
  let cajaId: string;
  let turnoId: string;
  let plato: string;
  let mesa: string;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await pedir(metodo, ruta, cuerpo, token);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
    return r.cuerpo;
  };
  const vender = (propina: number, extra: object = {}) =>
    ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: plato, cantidad: 1 }], propina, pagos: [{ medio: 'efectivo', monto: 10_000 + propina, recibido: 50_000 }], ...extra });
  const enMesa = async (propina: number) => {
    const c = await ok('POST', `/mesas/${mesa}/abrir`, {}, mozo.tokens.accessToken);
    const id = randomUUID();
    await ok('POST', `/mesas/cuentas/${c.id}/pedidos`, { id, lineas: [{ productoId: plato, cantidad: 1 }] }, mozo.tokens.accessToken);
    return vender(propina, { mesa: { cuentaId: c.id, pedidoIds: [id] } });
  };
  const entregar = (lineas: object[], extra: object = {}) => pedir('POST', '/propinas/entregas', { id: randomUUID(), sucursalId, medio: 'efectivo', turnoId, lineas, ...extra });
  const reporte = () => ok('GET', `/propinas?sucursalId=${sucursalId}`);
  const saldo = async (nombre: string) => {
    const { rows } = await ctx.db.pg.query<{ saldo: string }>(
      `SELECT COALESCE(sum(l.debe - l.haber), 0) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE c.nombre = $1 AND c.tenant_id = (SELECT tenant_id FROM sucursales WHERE id = $2)`, [nombre, sucursalId]);
    return Number(rows[0].saldo);
  };

  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());
  beforeEach(async () => {
    const d = await registrarEmpresa(ctx, { rubro: 'restaurante' });
    t = d.tokens.accessToken;
    duenoId = d.yo.usuario.id;
    mozo = await invitar(ctx, t, { rol: 'Mozo' });
    const [suc] = await ok('GET', '/sucursales');
    sucursalId = suc.id;
    cajaId = suc.cajas[0].id;
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 5000 })).id;
    plato = (await ok('POST', '/productos', { nombre: 'Cazuela', precio: 10_000, tipo: 'servicio' })).id;
    await ok('POST', '/mesas', { sucursalId, nombres: ['1'] });
    mesa = (await ok('GET', '/mesas/configuracion')).mesas[0].id;
  });

  it('cada una es de quien atendió: el mozo de la mesa, o quien vendió en el mostrador', async () => {
    await enMesa(1500);
    await vender(700);
    const r = await reporte();
    expect(r).toMatchObject({ reparto: 'por_persona', cobrado: 2200, entregado: 0, pendiente: 2200 });
    expect(r.personas.find((p: any) => p.id === mozo.usuarioId)).toMatchObject({ ventas: 1, cobrado: 1500, pendiente: 1500 });
    expect(r.personas.find((p: any) => p.id === duenoId)).toMatchObject({ cobrado: 700 });
    expect(await ok('GET', '/propinas/mias', undefined, mozo.tokens.accessToken)).toEqual({ reparto: 'por_persona', hoy: 1500, pendiente: 1500 });
    // El mozo ve lo suyo, no lo de los demás.
    expect((await pedir('GET', `/propinas?sucursalId=${sucursalId}`, undefined, mozo.tokens.accessToken)).estado).toBe(403);
  });

  it('en efectivo sale del turno una sola vez, no pasa de lo que le toca y cuadra con la contabilidad', async () => {
    await enMesa(1500);
    await vender(700);
    const linea = { usuarioId: mozo.usuarioId, monto: 1500 };
    expect((await entregar([{ ...linea, monto: 1510 }])).estado).toBe(409);
    expect((await entregar([{ ...linea, monto: 1495 }])).cuerpo.mensaje).toMatch(/terminar en 0/);
    expect((await entregar([{ nombre: 'Cocina', monto: 100 }])).estado).toBe(400);
    expect((await entregar([{ usuarioId: randomUUID(), monto: 100 }])).estado).toBe(400);
    expect((await entregar([linea], { turnoId: undefined })).estado).toBe(400);

    const antes = (await ok('GET', `/cajas/${cajaId}/turno`)).turno.esperado.efectivo;
    const id = randomUUID();
    await entregar([linea], { id });
    const r = await entregar([linea], { id });
    expect(r.cuerpo).toMatchObject({ entregado: 1500, pendiente: 700, entregas: [{ total: 1500, medio: 'efectivo', de: 'Caja 1' }] });
    expect((await entregar([{ ...linea, monto: 10 }])).estado).toBe(409);
    const esperado = (await ok('GET', `/cajas/${cajaId}/turno`)).turno.esperado;
    expect(esperado.efectivo).toBe(antes - 1500);
    await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: esperado });
    // Quedan por pagar solo las que faltan entregar, y nada quedó en tránsito.
    expect(await saldo('Propinas por pagar')).toBe(-700);
    expect(await saldo('Caja')).toBe(antes - 1500 - 5000);
    expect((await ok('GET', '/contabilidad/resumen')).pendientes ?? 0).toBeFalsy();
    expect((await pedir('POST', `/propinas/entregas/${id}/anular`, { motivo: 'Error' })).estado).toBe(409);
  });

  it('se anula con el turno abierto: vuelve a la caja y a quedar pendiente', async () => {
    await enMesa(1500);
    const antes = (await ok('GET', `/cajas/${cajaId}/turno`)).turno.esperado.efectivo;
    const id = randomUUID();
    await entregar([{ usuarioId: mozo.usuarioId, monto: 1000 }], { id });
    expect(await ok('POST', `/propinas/entregas/${id}/anular`, { motivo: 'Se anotó mal' })).toMatchObject({ pendiente: 1500, entregas: [{ anulada: true, motivo: 'Se anotó mal' }] });
    expect((await ok('GET', `/cajas/${cajaId}/turno`)).turno.esperado.efectivo).toBe(antes);
    expect(await saldo('Propinas por pagar')).toBe(0);
    expect((await pedir('POST', `/propinas/entregas/${id}/anular`, { motivo: 'Otra vez' })).estado).toBe(409);
  });

  it('en un fondo común se reparte entre todos, y por transferencia queda por conciliar por persona', async () => {
    await enMesa(3000);
    await ok('PUT', '/propinas/configuracion', { reparto: 'en_partes' });
    expect((await ok('GET', '/propinas/mias', undefined, mozo.tokens.accessToken)).pendiente).toBeNull();
    const lineas = [{ usuarioId: mozo.usuarioId, monto: 1000 }, { usuarioId: duenoId, monto: 1000 }, { nombre: 'Ayudante de cocina', monto: 1005 }];
    expect((await entregar(lineas, { medio: 'transferencia', turnoId: undefined })).estado).toBe(409);
    lineas[2].monto = 995;
    const r = await entregar(lineas, { medio: 'transferencia', turnoId: undefined });
    expect(r.cuerpo).toMatchObject({ pendiente: 5, entregas: [{ medio: 'transferencia', total: 2995 }] });
    expect(await saldo('Propinas por pagar')).toBe(2995);

    // La cartola trae una transferencia por persona: cada una calza sola, sin otro asiento.
    const [banco] = (await ok('GET', '/tesoreria/cuentas')).datos.filter((c: any) => c.tipo === 'banco');
    const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
    await ok('POST', `/tesoreria/cuentas/${banco.id}/movimientos`, { fecha: hoy, glosa: 'Transferencia ayudante', monto: -995 });
    await ok('POST', `/tesoreria/cuentas/${banco.id}/calzar`);
    const mov = (await ok('GET', `/tesoreria/cuentas/${banco.id}/movimientos`)).datos[0];
    expect(mov.conciliacion).toMatchObject({ referencia: { tipo: 'propina' } });
    // El mozo sin permiso no entrega, y otra empresa no ve nada.
    expect((await pedir('POST', '/propinas/entregas', { id: randomUUID(), sucursalId, medio: 'efectivo', turnoId, lineas: [{ nombre: 'Yo', monto: 10 }] }, mozo.tokens.accessToken)).estado).toBe(403);
    const otra = await registrarEmpresa(ctx, { rubro: 'restaurante' });
    expect((await pedir('GET', `/propinas?sucursalId=${sucursalId}`, undefined, otra.tokens.accessToken)).cuerpo).toMatchObject({ cobrado: 0, entregas: [] });
  });
});
