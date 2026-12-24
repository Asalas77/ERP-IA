import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { sugerirTraslado } from '../src/inventario/calculo';
import { Contexto, crearContexto, invitar } from './harness';
import { Bodegas, dia, empresaConBodegas } from './inventario-apoyo';

/** Traslados entre sucursales (hito M2). */
describe('traslados entre sucursales', () => {
  let ctx: Contexto;
  let e: Bodegas;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
  });
  afterAll(() => ctx.cerrar());

  const armar = (lineas: [productoId: string, cantidad: number][], extra: Record<string, unknown> = {}) => ({
    origenId: e.a, destinoId: e.b, lineas: lineas.map(([productoId, cantidad]) => ({ productoId, cantidad })), ...extra,
  });
  const recibir = (id: string, recibidas: [recibida: number, motivo?: string][]) =>
    e.llamar('POST', `/inventario/traslados/${id}/recibir`, { lineas: recibidas.map(([recibida, motivoDiferencia], i) => ({ linea: i + 1, recibida, motivoDiferencia })) });
  const asientos = async (origen: string, origenId?: string) => {
    const lista = (await e.ok('GET', `/contabilidad/asientos?origen=${origen}&limite=200`)).datos.filter((a: any) => !origenId || a.origenId === origenId);
    const completos: any[] = [];
    for (const a of lista) completos.push(await e.ok('GET', `/contabilidad/asientos/${a.id}`));
    return completos;
  };

  it('va completo del borrador a la recepción con sus lotes, su costo y su asiento', async () => {
    const leche = await e.producto('Leche');
    const queso = await e.producto('Queso por kilo', { tipo: 'pesable', unidad: 'KG', controlLotes: false });
    await e.ingresar(leche, 10, [{ codigo: 'L1', vencimiento: dia(5), cantidad: 3 }, { codigo: 'L2', vencimiento: dia(9), cantidad: 5 }]);
    await e.ingresar(queso, 4.5, undefined, { costo: 8000 });

    const t = await e.ok('POST', '/inventario/traslados', armar([[leche, 6]], { nota: 'Para el fin de semana' }));
    expect(t).toMatchObject({ estado: 'borrador', nota: 'Para el fin de semana', valor: null, enviadoEn: null, lineas: [{ linea: 1, cantidad: 6, recibida: null, stockOrigen: 10, lotes: [] }] });
    const editado = await e.ok('PATCH', `/inventario/traslados/${t.id}`, { lineas: [{ productoId: leche, cantidad: 7 }, { productoId: queso, cantidad: 1.25 }] });
    expect(editado).toMatchObject({ nota: 'Para el fin de semana', lineas: [{ cantidad: 7 }, { cantidad: 1.25, producto: { unidad: 'KG' } }] });
    // Un borrador no mueve nada.
    expect((await e.estante(leche)).stock).toBe(10);

    const enviado = await e.ok('POST', `/inventario/traslados/${t.id}/enviar`, {});
    // 7 × 500 + 1,25 × 8.000
    expect(enviado).toMatchObject({ estado: 'en_transito', valor: 13_500, lineas: [{ costoUnitario: 500, lotes: [{ codigo: 'L1', cantidad: 3 }, { codigo: 'L2', cantidad: 2 }] }, { costoUnitario: 8000, lotes: [] }] });
    expect(await e.estante(leche)).toEqual({ stock: 3, sinLote: 0, lotes: { L2: 3 } });
    expect(await e.estante(leche, e.b)).toEqual({ stock: 0, sinLote: 0, lotes: {} });
    const ficha = await e.ok('GET', `/productos/${leche}`);
    expect(ficha.stockPorSucursal).toEqual(expect.arrayContaining([
      expect.objectContaining({ sucursal: expect.objectContaining({ id: e.a }), cantidad: 3, enCamino: 0, disponible: 3 }),
      expect.objectContaining({ sucursal: expect.objectContaining({ id: e.b }), cantidad: 0, enCamino: 7, disponible: 0 }),
    ]));
    const l1 = enviado.lineas[0].lotes[0].id;
    expect(await e.ok('GET', `/inventario/lotes/${l1}`)).toMatchObject({ existencias: [], enCamino: [{ trasladoId: t.id, numero: t.numero, cantidad: 3 }] });
    // El control de lotes no se apaga con mercadería en camino, y el panel avisa solo si tarda.
    expect(await e.llamar('PATCH', `/productos/${leche}`, { controlLotes: false })).toMatchObject({ estado: 409, cuerpo: { codigo: 'con_lotes', enCamino: 7 } });
    await e.sql(`UPDATE traslados SET enviado_en = now() - interval '10 days' WHERE id = $1`, [t.id]);
    expect((await e.ok('GET', '/reportes/panel')).alertas).toEqual(expect.arrayContaining([expect.objectContaining({ clave: 'traslados_en_camino' })]));

    const r = await recibir(t.id, [[7], [1.25]]);
    expect(r).toMatchObject({ estado: 200, cuerpo: { estado: 'recibido', lineas: [{ recibida: 7, motivoDiferencia: null }, { recibida: 1.25 }] } });
    expect(await e.estante(leche, e.b)).toEqual({ stock: 7, sinLote: 2, lotes: { L1: 3, L2: 2 } });
    const [a, ...mas] = await asientos('traslado', t.id);
    expect(mas).toEqual([]);
    expect(a.total).toBe(13_500);
    const suma = (campo: string) => a.lineas.reduce((n: number, l: any) => n + l[campo], 0);
    expect([suma('debe'), suma('haber')]).toEqual([13_500, 13_500]);
    const lineas = await e.sql(`SELECT cc.sucursal_id, l.debe::int, l.haber::int FROM asiento_lineas l JOIN centros_costo cc ON cc.id = l.centro_costo_id WHERE l.asiento_id = $1`, [a.id]);
    expect(lineas).toEqual(expect.arrayContaining([{ sucursal_id: e.b, debe: 13_500, haber: 0 }, { sucursal_id: e.a, debe: 0, haber: 13_500 }]));
    expect(await e.sinAsiento()).toBe(0);
    // Todo lo hecho no se repite ni se deshace.
    for (const [accion, cuerpo] of [['enviar', {}], ['anular', { motivo: 'Tarde' }]] as const) expect((await e.llamar('POST', `/inventario/traslados/${t.id}/${accion}`, cuerpo)).estado).toBe(409);
    expect((await recibir(t.id, [[7], [1.25]])).estado).toBe(409);
    expect((await e.llamar('PATCH', `/inventario/traslados/${t.id}`, { nota: 'x' })).estado).toBe(409);
    await e.revisarLibro();
  });

  it('lo que falta entra y sale como merma del destino, con motivo y asiento', async () => {
    const p = await e.producto('Copas');
    await e.ingresar(p, 10, [{ codigo: 'K1', vencimiento: dia(4), cantidad: 4 }, { codigo: 'K2', vencimiento: dia(8), cantidad: 4 }]);
    const t = await e.ok('POST', '/inventario/traslados', armar([[p, 10]], { enviar: true }));
    const mermas = async () => (await e.sql(`SELECT * FROM movimientos_stock WHERE producto_id = $1 AND tipo = 'merma'`, [p])).length;
    expect((await recibir(t.id, [[7]])).estado).toBe(400);
    expect((await recibir(t.id, [[11]])).estado).toBe(400);
    expect((await recibir(t.id, [[6.5, 'Rotas']])).estado).toBe(400);
    expect((await recibir(t.id, [[7, 'Rotas'], [1]])).estado).toBe(400);
    expect(await mermas()).toBe(0);
    const r = await recibir(t.id, [[7, 'Llegaron rotas']]);
    expect(r.cuerpo).toMatchObject({ estado: 'recibido', lineas: [{ cantidad: 10, recibida: 7, motivoDiferencia: 'Llegaron rotas' }] });
    // De los 3 que faltan, 2 venían sin lote y el otro es del que vence antes.
    expect(await e.estante(p, e.b)).toEqual({ stock: 7, sinLote: 0, lotes: { K1: 3, K2: 4 } });
    const [merma] = (await e.ok('GET', `/productos/${p}/kardex?sucursalId=${e.b}`)).datos;
    expect(merma).toMatchObject({ tipo: 'merma', cantidad: -3, saldo: 7, motivo: `Traslado N° ${t.numero}: Llegaron rotas` });
    expect((await asientos('movimiento_stock', String(merma.id)))[0]).toMatchObject({ total: 1500 });
    expect((await e.ok('GET', '/inventario/traslados?estado=recibido')).datos.find((x: any) => x.id === t.id)).toMatchObject({ conDiferencia: true, productos: 1 });
    expect(await e.sinAsiento()).toBe(0);

    // Puede no llegar nada.
    const otro = await e.ok('POST', '/inventario/traslados', { ...armar([[p, 7]], { enviar: true }), origenId: e.b, destinoId: e.a });
    expect((await recibir(otro.id, [[0, 'Se perdió el camión']])).estado).toBe(200);
    expect(await e.estante(p)).toEqual({ stock: 0, sinLote: 0, lotes: {} });
    await e.revisarLibro();
  });

  it('anulado en camino vuelve al origen con sus lotes, salvo que tenga una guía vigente', async () => {
    const p = await e.producto('Vino');
    await e.ingresar(p, 6, [{ codigo: 'V1', cantidad: 5 }]);
    const t = await e.ok('POST', '/inventario/traslados', armar([[p, 4]], { enviar: true }));
    const guia = randomUUID();
    await e.sql(
      `INSERT INTO despachos (id, tenant_id, numero, tipo, sucursal_id, traslado_id, fecha, destino_direccion, destino_comuna, creado_por)
       SELECT $1, tenant_id, 900, 'traslado', origen_id, id, now(), 'Calle 1', 'Arica', creado_por FROM traslados WHERE id = $2`,
      [guia, t.id],
    );
    const anular = (cuerpo: unknown) => e.llamar('POST', `/inventario/traslados/${t.id}/anular`, cuerpo);
    expect((await anular({})).estado).toBe(400);
    expect(await anular({ motivo: 'Se suspendió' })).toMatchObject({ estado: 409, cuerpo: { codigo: 'con_guia', despachoId: guia } });
    await e.sql(`UPDATE despachos SET estado = 'anulado', anulado_en = now() WHERE id = $1`, [guia]);
    expect(await anular({ motivo: 'Se suspendió' })).toMatchObject({ estado: 200, cuerpo: { estado: 'anulado', motivoAnulacion: 'Se suspendió' } });
    expect(await e.estante(p)).toEqual({ stock: 6, sinLote: 1, lotes: { V1: 5 } });
    expect((await e.ok('GET', `/productos/${p}`)).costoPromedio).toBe(500);
    expect((await anular({ motivo: 'Otra vez' })).estado).toBe(409);
    expect(await asientos('traslado', t.id)).toEqual([]);
    // Un borrador se anula sin motivo y sin mover nada.
    const b = await e.ok('POST', '/inventario/traslados', armar([[p, 1]]));
    expect(await e.ok('POST', `/inventario/traslados/${b.id}/anular`, {})).toMatchObject({ estado: 'anulado', enviadoEn: null });
    expect((await e.estante(p)).stock).toBe(6);
    expect(await e.sinAsiento()).toBe(0);
    await e.revisarLibro();
  });

  it('repetir o cruzar peticiones no mueve dos veces', async () => {
    const p = await e.producto('Aceite');
    await e.ingresar(p, 20, [{ codigo: 'AC', cantidad: 20 }]);
    const cuerpo = armar([[p, 5]], { id: randomUUID(), enviar: true });
    const [uno, dos] = [await e.ok('POST', '/inventario/traslados', cuerpo), await e.ok('POST', '/inventario/traslados', cuerpo)];
    expect(dos.numero).toBe(uno.numero);
    expect((await e.estante(p)).stock).toBe(15);
    expect((await e.llamar('POST', `/inventario/traslados/${uno.id}/enviar`, {})).estado).toBe(409);

    const borrador = await e.ok('POST', '/inventario/traslados', armar([[p, 5]]));
    const envios = await Promise.all([1, 2, 3].map(() => e.llamar('POST', `/inventario/traslados/${borrador.id}/enviar`, {})));
    expect(envios.map((x) => x.estado).sort()).toEqual([200, 409, 409]);
    expect((await e.estante(p)).stock).toBe(10);
    const recepciones = await Promise.all([recibir(uno.id, [[5]]), recibir(uno.id, [[4, 'Una rota']]), e.llamar('POST', `/inventario/traslados/${uno.id}/anular`, { motivo: 'Error' })]);
    expect(recepciones.filter((x) => x.estado === 200)).toHaveLength(1);
    expect(recepciones.filter((x) => x.estado === 409)).toHaveLength(2);
    expect(await e.sql(`SELECT 1 FROM movimientos_stock WHERE origen_id = $1 AND tipo = 'traslado_entrada'`, [uno.id])).toHaveLength(1);
    await e.revisarLibro();
  });

  it('valida sucursales, productos y stock del origen', async () => {
    const p = await e.producto('Arroz');
    const otro = await e.producto('Fideos', { controlLotes: false });
    const { id: pack } = await e.ok('POST', '/productos', { nombre: 'Arroz x 6', precio: 5000, tipo: 'pack', packDe: p, packCantidad: 6 });
    const { id: servicio } = await e.ok('POST', '/productos', { nombre: 'Despacho', precio: 2000, tipo: 'servicio' });
    const plato = await e.producto('Arroz graneado', { controlLotes: false });
    await e.ok('PUT', `/recetas/${plato}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: p, cantidad: 0.2 }] });
    const estado = async (cuerpo: unknown) => (await e.llamar('POST', '/inventario/traslados', cuerpo)).estado;
    expect(await estado(armar([[p, 1]], { destinoId: e.a }))).toBe(400);
    expect(await estado(armar([[p, 1]], { destinoId: randomUUID() }))).toBe(400);
    expect(await estado(armar([]))).toBe(400);
    expect(await estado(armar([[p, 1], [p, 2]]))).toBe(400);
    expect(await estado(armar([[p, 0]]))).toBe(400);
    expect(await estado(armar([[p, 1.5]]))).toBe(400);
    for (const x of [pack, servicio, plato, randomUUID()]) expect(await estado(armar([[x, 1]]))).toBe(400);

    await e.ingresar(p, 3, [{ codigo: 'AR', cantidad: 3 }]);
    const falta = await e.llamar('POST', '/inventario/traslados', armar([[p, 5], [otro, 2]], { enviar: true }));
    expect(falta).toMatchObject({ estado: 409, cuerpo: { codigo: 'sin_stock', faltantes: [{ productoId: p, pedida: 5, stock: 3 }, { productoId: otro, pedida: 2, stock: 0 }] } });
    // El intento no dejó un borrador a medias.
    expect((await e.ok('GET', '/inventario/traslados?estado=borrador')).total).toBe(0);
    const t = await e.ok('POST', '/inventario/traslados', armar([[p, 5]], { enviar: true, permitirNegativo: true }));
    expect(await e.estante(p)).toEqual({ stock: -2, sinLote: 0, lotes: {} });
    await recibir(t.id, [[5]]);
    expect(await e.estante(p, e.b)).toEqual({ stock: 5, sinLote: 2, lotes: { AR: 3 } });
    await e.revisarLibro();
  });

  it('lo que va en camino cuenta para el costo promedio, los mínimos, las compras y el valor realizable', async () => {
    const p = await e.producto('Café', { precio: 119, stockMinimo: 10 });
    await e.ingresar(p, 10, undefined, { costo: 1000 });
    const t = await e.ok('POST', '/inventario/traslados', armar([[p, 10]], { enviar: true }));
    const alertas = async () => (await e.ok('GET', '/stock/alertas')).map((x: any) => x.productoId ?? x.id ?? x.producto?.id);
    expect(await alertas()).not.toContain(p);
    const sugerido = async () => (await e.ok('GET', `/produccion/compras-sugeridas?sucursalId=${e.b}`)).grupos.flatMap((g: any) => g.filas).find((f: any) => f.producto.id === p);
    expect(await sugerido()).toBeUndefined();
    // Sin contar los 10 que viajan, el promedio quedaría en 2.000.
    await e.ingresar(p, 10, undefined, { costo: 2000 });
    expect((await e.ok('GET', `/productos/${p}`)).costoPromedio).toBe(1500);
    const periodo = hoyEnChile().slice(0, 7);
    const vnr = (await e.ok('GET', `/contabilidad/ajustes/${periodo}`)).ajustes.find((x: any) => x.tipo === 'vnr').detalle.productos.find((x: any) => x.productoId === p);
    expect(vnr).toMatchObject({ stock: 20, costo: 1500, precioNeto: 100 });
    await recibir(t.id, [[10]]);
    expect((await e.ok('GET', `/productos/${p}`)).costoPromedio).toBe(1500);
    expect(await e.sinAsiento()).toBe(0);
  });

  it('sugiere cuánto traer sin dejar corto al origen', async () => {
    const s = (sucursalId: string, stock: number, salidas: number, extra = {}) => ({ sucursalId, stock, salidas, enCamino: 0, comprometido: 0, ...extra });
    // Sale uno al día aquí y medio allá: faltan 14 − 2 − 3 en camino + 1 pedido = 10, y allá sobran 20 − 7 = 13.
    expect(sugerirTraslado('UN', s('d', 2, 28, { enCamino: 3, comprometido: 1 }), [s('o', 20, 14)], 14, 28)).toEqual([{ sucursalId: 'o', cantidad: 10 }]);
    expect(sugerirTraslado('UN', s('d', 0, 28), [s('o', 10, 14)], 14, 28)).toEqual([{ sucursalId: 'o', cantidad: 3 }]);
    expect(sugerirTraslado('UN', s('d', 0, 28), [s('o', 7, 14)], 14, 28)).toEqual([]);
    expect(sugerirTraslado('UN', s('d', 14, 28), [s('o', 100, 0)], 14, 28)).toEqual([]);

    const p = await e.producto('Té');
    await e.ingresar(p, 50);
    await e.ingresar(p, 28, undefined, { sucursalId: e.b });
    await e.vender([[p, 28]], { sucursalId: e.b });
    await e.vender([[p, 14]]);
    const r = await e.ok('GET', `/inventario/traslados/sugerencias?destinoId=${e.b}&dias=14`);
    const linea = r.grupos.find((g: any) => g.origen.id === e.a).lineas.find((l: any) => l.producto.id === p);
    expect(linea).toMatchObject({ cantidad: 14, stockDestino: 0, enCamino: 0, salidaDiaria: 1, stockOrigen: 36, salidaDiariaOrigen: 0.5 });
    // Con un pedido confirmado en el destino hace falta más, y la ficha lo muestra como comprometido.
    const cliente = await e.ok('POST', '/clientes', { rut: '11.111.111-1', razonSocial: 'Cafetería Uno' });
    const pedido = randomUUID();
    await e.sql(
      `INSERT INTO pedidos (id, tenant_id, numero, sucursal_id, cliente_id, vendedor_id, estado, neto, exento, iva, total, confirmado_en)
       SELECT $1, tenant_id, 900, $2, $3, creado_por, 'confirmado', 0, 0, 0, 0, now() FROM traslados LIMIT 1`,
      [pedido, e.b, cliente.id],
    );
    await e.sql(`INSERT INTO pedido_lineas (tenant_id, pedido_id, linea, producto_id, descripcion, cantidad, precio_unitario, total) VALUES ($1, $2, 1, $3, 'Té', 4, 0, 0)`, [e.tenantId, pedido, p]);
    const nuevo = await e.ok('GET', `/inventario/traslados/sugerencias?destinoId=${e.b}&dias=14`);
    expect(nuevo.grupos.find((g: any) => g.origen.id === e.a).lineas.find((l: any) => l.producto.id === p)).toMatchObject({ cantidad: 18, comprometido: 4 });
    expect((await e.ok('GET', `/productos/${p}`)).stockPorSucursal.find((x: any) => x.sucursal.id === e.b)).toMatchObject({ cantidad: 0, comprometido: 4, disponible: -4 });
  });

  it('exige permisos y no mezcla empresas', async () => {
    const cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    const p = await e.producto('Sal');
    await e.ingresar(p, 5);
    expect((await e.llamar('GET', '/inventario/traslados', undefined, cajero)).estado).toBe(403);
    expect((await e.llamar('POST', '/inventario/traslados', armar([[p, 1]]), cajero)).estado).toBe(403);
    const t = await e.ok('POST', '/inventario/traslados', armar([[p, 1]], { enviar: true }), bodega);

    const otra = await empresaConBodegas(ctx, 'Otra Empresa SpA');
    expect((await otra.llamar('GET', `/inventario/traslados/${t.id}`)).estado).toBe(404);
    expect((await otra.ok('GET', '/inventario/traslados')).total).toBe(0);
    for (const accion of ['enviar', 'recibir', 'anular']) {
      expect((await otra.llamar('POST', `/inventario/traslados/${t.id}/${accion}`, { motivo: 'Ajeno', lineas: [{ linea: 1, recibida: 1 }] })).estado).toBe(404);
    }
    const suyo = await otra.producto('Sal');
    expect((await otra.llamar('POST', '/inventario/traslados', { origenId: otra.a, destinoId: e.b, lineas: [{ productoId: suyo, cantidad: 1 }] })).estado).toBe(400);
    expect((await otra.llamar('POST', '/inventario/traslados', { origenId: otra.a, destinoId: otra.b, lineas: [{ productoId: p, cantidad: 1 }] })).estado).toBe(400);
  });

  it('una secuencia larga y aleatoria nunca descuadra los lotes', async () => {
    const f = await empresaConBodegas(ctx, 'Azar SpA');
    let semilla = 20_261_222;
    const azar = (n: number) => {
      semilla = (semilla + 0x6d2b79f5) | 0;
      let x = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4_294_967_296) * n);
    };
    const uno = <T>(xs: T[]) => xs[azar(xs.length)];
    const productos = [await f.producto('Uno'), await f.producto('Dos'), await f.producto('Tres', { tipo: 'pesable', unidad: 'KG' })];
    const cantidad = (p: string, max: number) => (p === productos[2] ? (azar(max * 1000) + 1) / 1000 : azar(max) + 1);
    const vencimientos = [dia(-5), dia(0), dia(6), dia(30), null];
    const ventas: { id: string; quedan: number }[] = [];
    const enCamino: { id: string; cantidad: number }[] = [];
    const hechos: Record<string, number> = {};
    for (let i = 0; i < 220; i++) {
      const p = uno(productos);
      const sucursalId = uno([f.a, f.b]);
      const paso = uno(['ingreso', 'ingreso', 'venta', 'venta', 'venta', 'devolucion', 'merma', 'conteo', 'asignar', 'quitar', 'enviar', 'enviar', 'recibir', 'recibir', 'anular']);
      const c = cantidad(p, 12);
      let r: { estado: number; cuerpo: any } | null = null;
      if (paso === 'ingreso') {
        const n = azar(5);
        const parte = p === productos[2] ? Math.round(c * 300) / 1000 : Math.floor(c / 2);
        r = await f.llamar('POST', '/stock/movimientos', {
          productoId: p, sucursalId, tipo: 'ingreso', cantidad: c, costoUnitario: 100 + azar(900), ...(parte > 0 && azar(3) ? { lotes: [{ codigo: `L${n}`, vencimiento: vencimientos[n], cantidad: parte }] } : {}),
        });
      } else if (paso === 'venta') {
        const v = await f.vender([[p, c]], { sucursalId });
        ventas.push({ id: v.id, quedan: c });
        r = { estado: 200, cuerpo: v };
      } else if (paso === 'devolucion' && ventas.some((v) => v.quedan > 0)) {
        const v = uno(ventas.filter((x) => x.quedan > 0));
        const parte = azar(2) && Number.isInteger(v.quedan) ? azar(v.quedan) + 1 : v.quedan;
        r = { estado: 200, cuerpo: await f.devolver(v.id, parte) };
        v.quedan = Math.round((v.quedan - parte) * 1000) / 1000;
      } else if (paso === 'merma') {
        const lotes = (await f.ok('GET', `/inventario/lotes?productoId=${p}`)).sucursales.find((x: any) => x.id === sucursalId).lotes;
        const lote = lotes.length && azar(2) ? uno<any>(lotes) : null;
        r = await f.llamar('POST', '/stock/movimientos', {
          productoId: p, sucursalId, tipo: 'merma', motivo: 'Azar', cantidad: lote ? lote.cantidad : c, ...(lote ? { lotes: [{ loteId: lote.id, cantidad: lote.cantidad }] } : {}),
        });
      } else if (paso === 'conteo') r = await f.llamar('POST', '/stock/movimientos', { productoId: p, sucursalId, tipo: 'conteo', cantidad: c });
      else if (paso === 'asignar') {
        const n = azar(5);
        r = await f.llamar('POST', '/inventario/lotes/asignar', { productoId: p, sucursalId, codigo: `L${n}`, vencimiento: vencimientos[n], cantidad: c, motivo: 'Azar' });
      } else if (paso === 'quitar') {
        const lotes = (await f.ok('GET', `/inventario/lotes?productoId=${p}`)).sucursales.find((x: any) => x.id === sucursalId).lotes;
        const lote = uno<any>(lotes);
        if (lote) r = await f.llamar('POST', '/inventario/lotes/quitar', { loteId: lote.id, sucursalId, cantidad: Math.min(c, lote.cantidad + azar(2)), motivo: 'Azar' });
      } else if (paso === 'enviar') {
        r = await f.llamar('POST', '/inventario/traslados', { origenId: sucursalId, destinoId: sucursalId === f.a ? f.b : f.a, lineas: [{ productoId: p, cantidad: c }], enviar: true, permitirNegativo: azar(4) === 0 });
        if (r.estado === 201) enCamino.push({ id: r.cuerpo.id, cantidad: c });
      } else if ((paso === 'recibir' || paso === 'anular') && enCamino.length) {
        const [t] = enCamino.splice(azar(enCamino.length), 1);
        const recibida = azar(3) ? t.cantidad : Math.floor(t.cantidad / 2);
        r = await f.llamar('POST', `/inventario/traslados/${t.id}/${paso}`, paso === 'anular' ? { motivo: 'Azar' } : { lineas: [{ linea: 1, recibida, motivoDiferencia: 'Azar' }] });
      }
      if (!r) continue;
      expect([200, 201, 409], `${paso} N° ${i}: ${JSON.stringify(r.cuerpo)}`).toContain(r.estado);
      if (r.estado < 300) hechos[paso] = (hechos[paso] ?? 0) + 1;
      await f.revisarLibro(`tras el paso ${i} (${paso})`);
    }
    expect(Object.keys(hechos).sort()).toEqual(['anular', 'asignar', 'conteo', 'devolucion', 'enviar', 'ingreso', 'merma', 'quitar', 'recibir', 'venta']);
    expect(await f.sinAsiento()).toBe(0);
    // Son 220 pasos y cada uno revisa el libro completo: en PostgreSQL y con otras pruebas a la vez pasa del minuto.
  }, 240_000);
});
