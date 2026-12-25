import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Envases retornables: vendidos con IVA (por defecto) o cobrados como garantía fuera de la boleta. */
describe('garantías de envases', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let vendedorId: string;
  let sucursalId: string;
  let cajaId: string;
  let turnoId: string;
  let envase: string;
  let cerveza: string;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'GET', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await pedir(metodo, ruta, cuerpo);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
    return r.cuerpo;
  };
  const cuerpo = (monto: number, envases: number, extra: Record<string, unknown> = {}) => ({
    id: randomUUID(), cajaId, lineas: [{ productoId: cerveza, cantidad: 2 }, ...(envases ? [{ productoId: envase, cantidad: envases }] : [])], pagos: [{ medio: 'efectivo', monto }], ...extra,
  });
  const recibir = (cantidad: number, id = randomUUID()) => pedir('POST', '/envases/devoluciones', { id, cajaId, lineas: [{ productoId: envase, cantidad }] });
  const saldos = async (origen: string) => {
    const { rows } = await ctx.db.pg.query<{ nombre: string; saldo: string }>(
      `SELECT c.nombre, sum(l.debe - l.haber) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 GROUP BY c.nombre HAVING sum(l.debe - l.haber) <> 0`, [origen]);
    return Object.fromEntries(rows.map((f) => [f.nombre, Number(f.saldo)]));
  };
  const stock = async () => (await ok('GET', `/productos/${envase}`)).stock;

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Botillería Retornable SpA', rubro: 'botilleria' });
    t = d.tokens.accessToken;
    vendedorId = d.yo.usuario.id;
    await ok('PATCH', '/empresa', { giro: 'Botillería' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' });
    await ok('POST', '/facturacion/conectar');
    const [suc] = await ok('GET', '/sucursales');
    sucursalId = suc.id;
    cajaId = suc.cajas[0].id;
    envase = (await ok('POST', '/productos', { nombre: 'Envase 1 L', precio: 300 })).id;
    cerveza = (await ok('POST', '/productos', { nombre: 'Cerveza 1 L', precio: 1190, envaseId: envase })).id;
    await ok('POST', '/stock/movimientos', { productoId: envase, sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: 200 });
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 10_000 })).id;
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('el envase de un producto queda marcado y no se desmarca mientras lo sea', async () => {
    expect(await ok('GET', `/productos/${envase}`)).toMatchObject({ esEnvase: true });
    expect((await pedir('PATCH', `/productos/${envase}`, { esEnvase: false })).estado).toBe(400);
    expect((await pedir('PATCH', `/productos/${envase}`, { precio: 300 })).estado).toBe(200);
  });

  it('por defecto se vende con IVA, en la boleta, y la caja no recibe envases sueltos', async () => {
    const v = await ok('POST', '/ventas', cuerpo(2980, 2));
    expect(v).toMatchObject({ totales: { total: 2980, iva: 476 }, garantias: [], totalCobrado: 2980 });
    expect(falsa.documentos.at(-1)!.cuerpo.detalle).toHaveLength(2);
    expect((await recibir(1)).estado).toBe(409);
    expect((await ok('GET', `/cajas/${cajaId}/turno`)).configuracion).toMatchObject({ garantiaEnvases: false, recibeEnvases: false });
  });

  it('como garantía se cobra con la venta, sin IVA y fuera de la boleta', async () => {
    await ok('PATCH', '/empresa', { garantiaEnvases: true });
    const antes = await stock();
    const v = await ok('POST', '/ventas', cuerpo(2980, 2, { totalMostrado: 2980 }));
    expect(v).toMatchObject({ totales: { total: 2380, neto: 2000, iva: 380, exento: 0 }, garantias: [{ descripcion: 'Envase 1 L', cantidad: 2, precio: 300, total: 600 }], totalCobrado: 2980 });
    expect(v.lineas).toHaveLength(1);
    expect(falsa.documentos.at(-1)!.cuerpo.detalle).toHaveLength(1);
    expect(await stock()).toBe(antes - 2);
    // Anular la boleta con su nota de crédito no toca la garantía.
    expect((await pedir('POST', '/ventas', cuerpo(2380, 2))).estado).toBe(400);
    expect((await pedir('POST', '/ventas', cuerpo(2980, 2, { totalMostrado: 2380 }))).cuerpo).toMatchObject({ codigo: 'total_cambio', total: 2980 });
  });

  it('no lleva descuento, no va sola, ni a crédito, ni en una cotización', async () => {
    const conDescuento = cuerpo(2980, 0);
    expect((await pedir('POST', '/ventas', { ...conDescuento, lineas: [...conDescuento.lineas, { productoId: envase, cantidad: 2, descuentoPorcentaje: 5 }] })).estado).toBe(400);
    expect((await pedir('POST', '/ventas', { ...cuerpo(600, 0), lineas: [{ productoId: envase, cantidad: 2 }] })).cuerpo.mensaje).toMatch(/se cobra con su producto/);
    expect((await pedir('POST', '/ventas', cuerpo(100, 2, { condicion: 'credito' }))).cuerpo.mensaje).toMatch(/no se vende a crédito/);
    expect((await pedir('POST', '/cotizaciones', { cajaId, lineas: [{ productoId: envase, cantidad: 2 }] })).cuerpo.mensaje).toMatch(/envase en garantía/);
  });

  it('una venta sin conexión sube con su garantía', async () => {
    const id = randomUUID();
    const linea = { productoId: cerveza, descripcion: 'Cerveza 1 L', cantidad: 1, precio: 1190, precioBase: 1190, exento: false };
    const base = { id, cajaId, turnoId, vendedorId, ocurridaEn: new Date().toISOString(), lineas: [linea], total: 1190, garantias: [{ productoId: envase, descripcion: 'Envase 1 L', cantidad: 1, precio: 300 }] };
    expect((await pedir('POST', '/ventas/sin-conexion', { ...base, pagos: [{ medio: 'efectivo', monto: 1190 }] })).estado).toBe(400);
    expect(await ok('POST', '/ventas/sin-conexion', { ...base, pagos: [{ medio: 'efectivo', monto: 1490 }] })).toMatchObject({ porRevisar: true });
    // Solo por la caja, que no tiene habilitada la venta sin conexión: la garantía calza.
    expect((await ok('GET', '/ventas/sin-conexion')).datos[0]).toMatchObject({ motivos: ['caja_no_habilitada'], totalServidor: null });
    expect(await ok('GET', `/ventas/${id}`)).toMatchObject({ totales: { total: 1190 }, garantias: [{ cantidad: 1, total: 300 }], totalCobrado: 1490 });
  });

  it('al traer los envases se devuelve la garantía en efectivo, una sola vez', async () => {
    const antes = await stock();
    const id = randomUUID();
    for (let i = 0; i < 2; i++) expect((await recibir(2, id)).cuerpo).toEqual({ id, total: 600, efectivoDevuelto: 600 });
    expect(await stock()).toBe(antes + 2);
    expect(await saldos('garantia_devuelta')).toEqual({ 'Garantías de envases': 600, Caja: -600, 'Inventario de mercaderías': 400, 'Envases en poder de clientes': -400 });
    // El retiro no se contabiliza aparte ni aparece como depósito en el banco.
    expect(await saldos('movimiento_caja')).toEqual({});
    expect((await pedir('POST', '/envases/devoluciones', { id: randomUUID(), cajaId, lineas: [{ productoId: cerveza, cantidad: 1 }] })).estado).toBe(400);
    expect(await ok('GET', '/envases/pendientes')).toEqual({ datos: [{ productoId: envase, nombre: 'Envase 1 L', cobrados: 3, devueltos: 2, pendientes: 1, monto: 300 }], monto: 300 });
  });

  it('quien no puede devolver necesita autorización sobre su límite del día', async () => {
    const cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    const recibe = (cantidad: number) => ctx.http('POST', '/envases/devoluciones', { token: cajero, cuerpo: { id: randomUUID(), cajaId, lineas: [{ productoId: envase, cantidad }] } });
    expect(await recibe(1)).toMatchObject({ estado: 403, cuerpo: { codigo: 'requiere_autorizacion', permiso: 'devoluciones.crear', valor: 300 } });
    await ok('PATCH', '/empresa', { devolucionSinAutorizacion: 500 });
    expect((await recibe(1)).estado).toBe(201);
    // Le quedan $200 en el día.
    expect((await recibe(1)).estado).toBe(403);
  });

  it('el cierre cuadra, y la deuda con los clientes queda en su cuenta', async () => {
    // Fondo 10.000 + ventas 2.980 + 2.980 + 1.490 − garantías devueltas 900.
    const informe = await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: { efectivo: 16_550, debito: 0, credito: 0, transferencia: 0 } });
    expect(informe).toMatchObject({ diferencia: 0, garantias: 900, retiros: 900, ventas: { total: 6550 } });
    expect(await saldos('turno')).toMatchObject({ 'Garantías de envases': -900, 'Envases en poder de clientes': 600, Caja: 7450 });
    const resumen = await ok('GET', '/contabilidad/resumen');
    expect(JSON.stringify(resumen)).not.toMatch(/garantia_devuelta/);
  });

  it('con la opción apagada se siguen recibiendo los que quedaron', async () => {
    await ok('PATCH', '/empresa', { garantiaEnvases: false });
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 10_000 })).id;
    expect((await ok('GET', `/cajas/${cajaId}/turno`)).configuracion).toMatchObject({ garantiaEnvases: false, recibeEnvases: true });
    expect((await ok('GET', '/envases/pendientes')).monto).toBe(0);
    // Un cliente puede traer uno comprado en otra parte.
    expect((await recibir(1)).estado).toBe(201);
  });
});
