import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compararConPedido } from '../src/mesas/comun';
import { QrService } from '../src/mesas/qr.service';
import { type Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Mesas con cuenta abierta y pedidos de los comensales desde el QR, que un mozo aprueba. */
describe('Mesas', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  async function restaurante(configuracion: Record<string, unknown> = {}) {
    const d = await registrarEmpresa(ctx, { rubro: 'restaurante', razonSocial: 'Picada de Prueba SpA' });
    const t = d.tokens.accessToken;
    const llamar = async (metodo: string, ruta: string, cuerpo?: unknown, token: string | undefined = t) => ctx.http(metodo, ruta, { token, cuerpo });
    const [sucursal] = (await llamar('GET', '/sucursales')).cuerpo;
    const caja = sucursal.cajas[0];
    const categorias: any[] = (await llamar('GET', '/categorias')).cuerpo;
    const grupos: any[] = (await llamar('GET', '/modificadores')).cuerpo;
    const punto = grupos.find((g) => g.nombre === 'Punto de la carne');
    const agregados = grupos.find((g) => g.nombre === 'Agregados');
    const de = (n: string) => categorias.find((c) => c.nombre === n).id;
    const producto = async (cuerpo: Record<string, unknown>) => {
      const r = await llamar('POST', '/productos', { tipo: 'servicio', ...cuerpo });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      return r.cuerpo.id as string;
    };
    const lomo = await producto({ nombre: 'Lomo a lo pobre', precio: 9000, categoriaId: de('Platos'), gruposModificadores: [punto.id, agregados.id] });
    const limonada = await producto({ nombre: 'Limonada', precio: 2500, categoriaId: de('Bebidas') });
    const cerveza = await producto({ nombre: 'Cerveza', precio: 3000, categoriaId: de('Bebidas'), esAlcohol: true });
    await producto({ nombre: 'Harina', precio: 0, categoriaId: de('Insumos') });
    expect((await llamar('PUT', '/mesas/configuracion', { pago: 'al_final', mozos: 'todas', pedidosQr: true, qrAbreMesa: false, ...configuracion })).estado).toBe(200);
    expect((await llamar('POST', '/mesas', { sucursalId: sucursal.id, nombres: ['1', '2'] })).estado).toBe(201);
    const [m1, m2] = (await llamar('GET', '/mesas/configuracion')).cuerpo.mesas;
    expect((await llamar('POST', `/cajas/${caja.id}/turnos`, { fondoInicial: 10000 })).estado).toBe(201);

    const aPunto = punto.opciones.find((o: any) => o.nombre === 'A punto').id;
    const palta = agregados.opciones.find((o: any) => o.nombre === 'Palta').id;
    const dispositivo = randomUUID();
    const pedirQr = (codigo: string, lineas: unknown[], o: Record<string, unknown> = {}) => ctx.http('POST', `/qr/${codigo}/pedidos`, { cuerpo: { id: randomUUID(), dispositivo, lineas, ...o } });
    const comandas = async (estacion: string) => (await llamar('GET', `/comandas?sucursalId=${sucursal.id}&estacion=${estacion}`)).cuerpo as any[];
    const cobrar = (cuentaId: string, pedidoIds: string[], lineas: unknown[], total: number, extra: Record<string, unknown> = {}) =>
      llamar('POST', '/ventas', { id: randomUUID(), cajaId: caja.id, mesa: { cuentaId, pedidoIds }, lineas, totalMostrado: total, pagos: [{ medio: 'efectivo', monto: calcularCobro(total, 0).efectivoACobrar, recibido: 100000 }], ...extra });
    const abrir = async (mesaId = m1.id) => (await llamar('POST', `/mesas/${mesaId}/abrir`, { comensales: 2 })).cuerpo;
    return { ...d, t, llamar, sucursal, caja, lomo, limonada, cerveza, m1, m2, aPunto, palta, dispositivo, pedirQr, comandas, cobrar, abrir };
  }

  it('pide desde el QR, el mozo aprueba, llega a la cocina una vez y se paga al final', async () => {
    const e = await restaurante();
    const carta = await ctx.http('GET', `/qr/${e.m1.codigo}`);
    expect(carta.estado, JSON.stringify(carta.cuerpo)).toBe(200);
    expect(carta.cuerpo).toMatchObject({ local: 'Picada de Prueba SpA', mesa: '1', pideDesdeAqui: true, mesaAbierta: false });
    // Los insumos a $0 no se ofrecen, y no sale nada interno.
    expect(carta.cuerpo.carta.productos.map((p: any) => p.nombre)).toEqual(['Cerveza', 'Limonada', 'Lomo a lo pobre']);
    expect(JSON.stringify(carta.cuerpo)).not.toMatch(/costo|stock|tenant/i);

    const lineas = [{ productoId: e.lomo, cantidad: 2, modificadores: [e.aPunto, e.palta], nota: 'Sin sal' }, { productoId: e.limonada, cantidad: 1 }];
    const cerrada = await e.pedirQr(e.m1.codigo, lineas);
    expect([cerrada.estado, cerrada.cuerpo.codigo]).toEqual([409, 'mesa_cerrada']);

    const cuenta = await e.abrir();
    expect((await e.llamar('POST', `/mesas/${e.m1.id}/abrir`, {})).estado).toBe(409);
    // Sin el punto de la carne no se puede pedir, y lo que no existe tampoco.
    expect((await e.pedirQr(e.m1.codigo, [{ productoId: e.lomo, cantidad: 1 }])).cuerpo.mensaje).toMatch(/punto de la carne/i);
    expect((await e.pedirQr(e.m1.codigo, [{ productoId: randomUUID(), cantidad: 1 }])).estado).toBe(400);

    const id = randomUUID();
    const pedido = await e.pedirQr(e.m1.codigo, lineas, { id, nombre: 'Ana' });
    expect(pedido.estado, JSON.stringify(pedido.cuerpo)).toBe(200);
    expect((await e.pedirQr(e.m1.codigo, lineas, { id, nombre: 'Ana' })).cuerpo.pedidos).toHaveLength(1);
    expect(pedido.cuerpo.pedidos[0]).toMatchObject({ avance: 'por_aprobar', total: 22500 });
    // Otro celular de la misma mesa no lo ve, y la cocina todavía no lo tiene.
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}/pedidos?dispositivo=${randomUUID()}`)).cuerpo.pedidos).toEqual([]);
    expect(await e.comandas('cocina')).toEqual([]);

    const lista = (await e.llamar('GET', `/mesas?sucursalId=${e.sucursal.id}`)).cuerpo;
    expect(lista.mesas[0].cuenta).toMatchObject({ porAprobar: 1, total: 0 });
    expect(lista.mesas[1].cuenta).toBeNull();
    // Con un pedido sin revisar no se cobra ni se libera.
    expect((await e.cobrar(cuenta.id, [id], lineas, 22500)).cuerpo.mensaje).toMatch(/por aprobar/);
    expect((await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/liberar`)).estado).toBe(409);

    const aprobado = await e.llamar('POST', `/mesas/pedidos/${id}/aprobar`, {});
    expect(aprobado.estado, JSON.stringify(aprobado.cuerpo)).toBe(200);
    expect(aprobado.cuerpo).toMatchObject({ total: 22500, pedidos: [{ avance: 'en_preparacion', comensal: 'Ana', numero: 1 }] });
    expect((await e.llamar('POST', `/mesas/pedidos/${id}/aprobar`, {})).estado).toBe(409);
    const [enCocina] = await e.comandas('cocina');
    expect(enCocina).toMatchObject({ mesa: '1', pedido: 1, venta: null, lineas: [{ descripcion: 'Lomo a lo pobre', cantidad: 2, modificadores: ['A punto', 'Palta'], nota: 'Sin sal' }] });
    const [enBar] = await e.comandas('bar');
    for (const c of [enCocina, enBar]) await e.llamar('POST', `/comandas/${c.id}/lista`);
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}/pedidos?dispositivo=${e.dispositivo}`)).cuerpo.pedidos[0].avance).toBe('listo');

    // Piden otra limonada mientras la caja arma el cobro: se rechaza para que la vuelva a cargar.
    const segundo = randomUUID();
    await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/pedidos`, { id: segundo, lineas: [{ productoId: e.limonada, cantidad: 1 }] });
    const viejo = await e.cobrar(cuenta.id, [id], lineas, 22500);
    expect([viejo.estado, viejo.cuerpo.codigo]).toEqual([409, 'mesa_cambio']);

    const todo = [...lineas, { productoId: e.limonada, cantidad: 1 }];
    const venta = await e.cobrar(cuenta.id, [id, segundo], todo, 25000, { propina: 0 });
    expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(201);
    // Lo ya preparado no vuelve a la cocina: la venta no lleva comandas.
    expect(venta.cuerpo).toMatchObject({ pedido: null, comandas: [], totales: { total: 25000 } });
    expect(await e.comandas('cocina')).toHaveLength(1);
    expect(await e.comandas('bar')).toHaveLength(2);
    const cerradaYa = (await e.llamar('GET', `/mesas/cuentas/${cuenta.id}`)).cuerpo;
    expect(cerradaYa).toMatchObject({ estado: 'cerrada', total: 0 });
    expect(cerradaYa.pedidos.every((p: any) => p.cobrado)).toBe(true);
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}`)).cuerpo.mesaAbierta).toBe(false);
  });

  it('se paga al pedir: la cocina lo recibe al cobrar, y la mesa sigue abierta', async () => {
    const e = await restaurante({ pago: 'al_pedir', qrAbreMesa: true });
    const id = randomUUID();
    const lineas = [{ productoId: e.limonada, cantidad: 2 }];
    // El propio QR abre la mesa, sin mozo; la toma quien aprueba.
    expect((await e.pedirQr(e.m1.codigo, lineas, { id })).estado).toBe(200);
    const [m] = (await e.llamar('GET', `/mesas?sucursalId=${e.sucursal.id}`)).cuerpo.mesas;
    expect(m.cuenta.mozo).toBeNull();
    const aprobado = (await e.llamar('POST', `/mesas/pedidos/${id}/aprobar`, {})).cuerpo;
    expect(aprobado).toMatchObject({ mozo: { nombre: 'Dueño de Prueba' }, pedidos: [{ avance: 'por_pagar' }] });
    expect(await e.comandas('bar')).toEqual([]);

    const venta = await e.cobrar(m.cuenta.id, [id], lineas, 5000);
    expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(201);
    expect(venta.cuerpo.comandas).toHaveLength(1);
    const [bar] = await e.comandas('bar');
    expect(bar).toMatchObject({ mesa: '1', lineas: [{ cantidad: 2 }] });
    const despues = (await e.llamar('GET', `/mesas/cuentas/${m.cuenta.id}`)).cuerpo;
    expect(despues).toMatchObject({ estado: 'abierta', total: 0, pedidos: [{ avance: 'en_preparacion', cobrado: true }] });
    await e.llamar('POST', `/comandas/${bar.id}/lista`);
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}/pedidos?dispositivo=${e.dispositivo}`)).cuerpo.pedidos[0].avance).toBe('listo');
    expect((await e.llamar('POST', `/mesas/cuentas/${m.cuenta.id}/liberar`)).cuerpo.estado).toBe('cerrada');
  });

  it('el mozo corrige, rechaza y anula; un pedido en la cocina lo anula solo un encargado', async () => {
    const e = await restaurante();
    const mozo = await invitar(ctx, e.t, { rol: 'Mozo' });
    const tm = mozo.tokens.accessToken;
    const cuenta = await e.abrir();
    const [a, b] = [randomUUID(), randomUUID()];
    await e.pedirQr(e.m1.codigo, [{ productoId: e.cerveza, cantidad: 3 }], { id: a });
    await e.pedirQr(e.m1.codigo, [{ productoId: e.limonada, cantidad: 9 }], { id: b });
    expect((await e.llamar('GET', `/mesas/cuentas/${cuenta.id}`, undefined, tm)).cuerpo.pedidos.map((p: any) => p.conAlcohol)).toEqual([true, false]);
    const corregido = await e.llamar('POST', `/mesas/pedidos/${a}/aprobar`, { lineas: [{ productoId: e.cerveza, cantidad: 2 }] }, tm);
    expect(corregido.cuerpo.total).toBe(6000);
    expect((await e.llamar('POST', `/mesas/pedidos/${b}/rechazar`, { motivo: 'No hay limones' }, tm)).estado).toBe(200);
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}/pedidos?dispositivo=${e.dispositivo}`)).cuerpo.pedidos.find((p: any) => p.id === b)).toMatchObject({ avance: 'rechazado', motivo: 'No hay limones' });
    expect((await e.llamar('POST', `/mesas/pedidos/${a}/anular`, { motivo: 'Se arrepintieron' }, tm)).estado).toBe(403);
    expect((await e.llamar('POST', `/mesas/pedidos/${a}/anular`, { motivo: 'Se arrepintieron' })).cuerpo.total).toBe(0);
    expect(await e.comandas('bar')).toEqual([]);
    // El mozo no configura ni vende.
    expect((await e.llamar('GET', '/mesas/configuracion', undefined, tm)).estado).toBe(403);
    expect((await e.llamar('POST', '/ventas', {}, tm)).estado).toBe(403);
  });

  it('con mesas propias cada mozo atiende las suyas, y quien ve todas también', async () => {
    const e = await restaurante({ mozos: 'propias' });
    const [uno, dos, cajero] = [await invitar(ctx, e.t, { rol: 'Mozo' }), await invitar(ctx, e.t, { rol: 'Mozo' }), await invitar(ctx, e.t, { rol: 'Cajero' })];
    const cuenta = (await e.llamar('POST', `/mesas/${e.m1.id}/abrir`, {}, uno.tokens.accessToken)).cuerpo;
    const pedir = (token: string) => e.llamar('POST', `/mesas/cuentas/${cuenta.id}/pedidos`, { id: randomUUID(), lineas: [{ productoId: e.limonada, cantidad: 1 }] }, token);
    expect((await pedir(dos.tokens.accessToken)).estado).toBe(403);
    expect((await e.llamar('GET', `/mesas?sucursalId=${e.sucursal.id}`, undefined, dos.tokens.accessToken)).cuerpo.mesas[0].cuenta.puedoAtender).toBe(false);
    expect((await pedir(uno.tokens.accessToken)).estado).toBe(200);
    expect((await pedir(cajero.tokens.accessToken)).estado).toBe(200);
    // Con todas, cualquiera.
    await e.llamar('PUT', '/mesas/configuracion', { pago: 'al_final', mozos: 'todas', pedidosQr: true, qrAbreMesa: false });
    expect((await pedir(dos.tokens.accessToken)).estado).toBe(200);
  });

  it('llama al mozo, mueve la mesa, agota un producto y respeta el tope de pedidos', async () => {
    const e = await restaurante();
    expect((await ctx.http('POST', `/qr/${e.m1.codigo}/llamar`, { cuerpo: { para: 'mozo' } })).estado).toBe(409);
    const cuenta = await e.abrir();
    await ctx.http('POST', `/qr/${e.m1.codigo}/llamar`, { cuerpo: { para: 'cuenta' } });
    await ctx.http('POST', `/qr/${e.m1.codigo}/llamar`, { cuerpo: { para: 'mozo' } });
    expect((await e.llamar('GET', `/mesas/cuentas/${cuenta.id}`)).cuerpo.llamado).toBe('cuenta');
    expect((await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/atender`)).cuerpo.llamado).toBeNull();

    await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/pedidos`, { id: randomUUID(), lineas: [{ productoId: e.limonada, cantidad: 1 }] });
    expect((await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/mover`, { mesaId: e.m2.id })).cuerpo.mesa.nombre).toBe('2');
    expect((await e.comandas('bar'))[0].mesa).toBe('2');

    await e.llamar('POST', '/mesas/agotados', { sucursalId: e.sucursal.id, productoId: e.limonada, agotado: true });
    const agotado = await e.pedirQr(e.m2.codigo, [{ productoId: e.limonada, cantidad: 1 }]);
    expect([agotado.estado, agotado.cuerpo.codigo]).toEqual([409, 'agotado']);
    await e.llamar('POST', '/mesas/agotados', { sucursalId: e.sucursal.id, productoId: e.limonada, agotado: false });

    expect((await e.llamar('PUT', '/parametros', { valores: { mesaPedidosPendientes: 2 } })).estado).toBeLessThan(300);
    const uno = () => e.pedirQr(e.m2.codigo, [{ productoId: e.limonada, cantidad: 1 }]);
    expect([(await uno()).estado, (await uno()).estado, (await uno()).estado]).toEqual([200, 200, 409]);
    await e.llamar('PUT', '/mesas/configuracion', { pago: 'al_final', mozos: 'todas', pedidosQr: false, qrAbreMesa: false });
    expect((await uno()).cuerpo.mensaje).toMatch(/los toma el mozo/);
  });

  it('un código solo abre su mesa: no mezcla empresas, se puede renovar y tiene límite', async () => {
    const [e, otra] = [await restaurante(), await restaurante()];
    expect((await otra.llamar('POST', `/mesas/${e.m1.id}/abrir`, {})).estado).toBe(404);
    const cuenta = await e.abrir();
    expect((await otra.llamar('GET', `/mesas/cuentas/${cuenta.id}`)).estado).toBe(404);
    // Un producto de otra empresa no se puede pedir aquí.
    expect((await e.pedirQr(e.m1.codigo, [{ productoId: otra.limonada, cantidad: 1 }])).estado).toBe(400);
    expect((await ctx.http('GET', '/qr/AAAAAAAAAAAA')).estado).toBe(404);
    expect((await ctx.http('GET', '/qr/xx')).estado).toBe(404);
    await e.llamar('PATCH', `/mesas/${e.m1.id}`, { nuevoCodigo: true });
    expect((await ctx.http('GET', `/qr/${e.m1.codigo}`)).estado).toBe(404);

    const qr = ctx.app.get(QrService);
    const antes = qr.activo;
    qr.activo = true;
    qr.pedidosPorMesa.reiniciar();
    qr.pedidosPorIp.reiniciar();
    const estados = [];
    for (let i = 0; i < 21; i++) estados.push((await e.pedirQr(e.m2.codigo, [{ productoId: e.limonada, cantidad: 1 }])).estado);
    qr.activo = antes;
    expect(estados.slice(0, 20).every((x) => x === 409)).toBe(true);
    expect(estados[20]).toBe(429);
  });

  it('lo agregado en la caja va a la cocina y lo quitado de la cuenta queda registrado', async () => {
    const e = await restaurante();
    const cuenta = await e.abrir();
    const id = randomUUID();
    await e.llamar('POST', `/mesas/cuentas/${cuenta.id}/pedidos`, { id, lineas: [{ productoId: e.limonada, cantidad: 2 }, { productoId: e.cerveza, cantidad: 1 }] });
    const venta = await e.cobrar(cuenta.id, [id], [{ productoId: e.limonada, cantidad: 3 }], 7500);
    expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(201);
    expect(venta.cuerpo.comandas).toEqual([{ estacion: 'bar', lineas: [{ descripcion: 'Limonada', cantidad: 1, modificadores: [], nota: null }] }]);
    const registro = JSON.stringify((await e.llamar('GET', '/auditoria')).cuerpo);
    expect(registro).toContain('cobrar_mesa_sin');
    expect(registro).toContain('Cerveza');
  });

  it('compara lo cobrado con lo pedido, línea a línea y con sus opciones', () => {
    const l = (productoId: string, cantidad: number, mods: string[] = [], nota: string | null = null) => ({ productoId, descripcion: productoId, cantidad, precio: 1, nota, modificadores: mods.map((id) => ({ id, nombre: id, precioExtra: 0 })) });
    const cobro = { mesa: '1', mozoId: null, cerrar: true, pedidos: [{ id: 'a', enviado: true, lineas: [l('x', 1, ['m', 'n']), l('x', 1)] }, { id: 'b', enviado: false, lineas: [l('y', 2)] }] };
    const vendidas = [{ productoId: 'x', cantidad: 1, modificadores: ['n', 'm'] }, { productoId: 'x', cantidad: 1, modificadores: ['m'] }, { productoId: 'y', cantidad: 2, modificadores: [] }];
    const r = compararConPedido(vendidas, cobro);
    expect(r.porEnviar).toEqual([{ productoId: 'x', cantidad: 1, modificadores: ['m'] }, { productoId: 'y', cantidad: 2, modificadores: [] }]);
    expect(r.quitadas).toEqual([{ descripcion: 'x', cantidad: 1 }]);
  });
});
