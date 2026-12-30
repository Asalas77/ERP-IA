import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';
import { Bodegas, empresaConBodegas } from './inventario-apoyo';

describe('preparación de pedidos', () => {
  let ctx: Contexto;
  let e: Bodegas;
  let cliente: string;
  let ubi: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
    await e.ok('PATCH', '/empresa', { giro: 'Distribuidora' });
    cliente = (await e.ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Cliente SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Santiago', ciudad: 'Santiago' })).id;
    await e.ok('PUT', `/cobranza/clientes/${cliente}/credito`, { bloqueado: false, limiteCredito: 10_000_000, diasCredito: 30 });
    ubi = (await e.ok('POST', '/ubicaciones', { sucursalId: e.a, codigo: 'V1' })).id;
    await e.ok('PATCH', `/sucursales/${e.a}`, { usaUbicaciones: true });
  });
  afterAll(() => ctx.cerrar());

  const producto = async (nombre: string) => {
    const id = await e.producto(nombre, { controlLotes: false });
    await e.ok('PUT', `/productos/${id}/ubicaciones/${e.a}/habitual`, { ubicacionId: ubi });
    await e.ingresar(id, 50);
    return id;
  };
  const pedido = async (lineas: [string, number][]) => {
    const p = await e.ok('POST', '/pedidos', { id: randomUUID(), sucursalId: e.a, clienteId: cliente, lineas: lineas.map(([productoId, cantidad]) => ({ productoId, cantidad })) });
    return e.ok('POST', `/pedidos/${p.id}/confirmar`, {});
  };
  const preparar = (pedidoIds: string[], id = randomUUID()) => e.llamar('POST', '/preparaciones', { id, sucursalId: e.a, pedidoIds });
  const linea = async (prep: any, n: number, preparado: number, extra: Record<string, unknown> = {}) =>
    e.ok('PUT', `/preparaciones/${prep.id}/lineas/${n}`, { preparado, version: (await e.ok('GET', `/preparaciones/${prep.id}`)).version, ...extra });
  const stock = async (p: string) => Number((await e.sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [p, e.a]))[0].cantidad);
  const guias = async (pedidoId: string) => e.sql(`SELECT * FROM despachos WHERE pedido_id = $1`, [pedidoId]);

  it('un pedido no entra en dos preparaciones, ni a la vez; anular lo libera', async () => {
    const p = await producto('Arroz');
    const x = await pedido([[p, 5]]);
    const dos = await Promise.all([preparar([x.id]), preparar([x.id])]);
    expect(dos.map((r) => r.estado).sort()).toEqual([201, 409]);
    const hecha = dos.find((r) => r.estado === 201)!.cuerpo;
    expect(hecha).toMatchObject({ estado: 'por_preparar', avance: 0, lineas: [{ pedido: 5, preparado: null, tomar: [{ ubicacion: 'V1', cantidad: 5 }] }] });
    expect((await e.ok('GET', `/preparaciones/por-preparar?sucursalId=${e.a}`)).datos.map((d: any) => d.id)).not.toContain(x.id);
    await e.ok('POST', `/preparaciones/${hecha.id}/anular`, { motivo: 'Me equivoqué' });
    expect((await preparar([x.id])).estado).toBe(201);
  });

  it('prepara con faltante y bultos, y despachar dos veces a la vez no crea dos guías', async () => {
    const a = await producto('Fideos');
    const b = await producto('Sal');
    const x = await pedido([[a, 4], [b, 2]]);
    const y = await pedido([[a, 3]]);
    const prep = (await preparar([x.id, y.id])).cuerpo;
    expect((await e.llamar('PUT', `/preparaciones/${prep.id}/lineas/1`, { preparado: 3, version: prep.version })).estado).toBe(400);
    await linea(prep, 1, 3, { faltante: { motivo: 'Roto' }, bulto: 1 });
    expect((await e.llamar('PUT', `/preparaciones/${prep.id}/lineas/2`, { preparado: 2, version: prep.version })).estado).toBe(409);
    expect((await e.llamar('POST', `/preparaciones/${prep.id}/lista`, {})).estado).toBe(409);
    await linea(prep, 2, 2, { bulto: 2 });
    const casi = await linea(prep, 3, 3, { bulto: 1 });
    expect(casi.avance).toBe(100);
    expect(await stock(a)).toBe(50);
    await e.ok('POST', `/preparaciones/${prep.id}/lista`, {});
    const dos = await Promise.all([e.llamar('POST', `/preparaciones/${prep.id}/despachar`, {}), e.llamar('POST', `/preparaciones/${prep.id}/despachar`, {})]);
    expect(dos.map((r) => r.estado), JSON.stringify(dos[0].cuerpo)).toEqual([200, 200]);
    const fin = await e.ok('GET', `/preparaciones/${prep.id}`);
    expect(fin.estado).toBe('despachada');
    expect(fin.pedidos.every((p: any) => p.despachoId && !p.error)).toBe(true);
    expect(await guias(x.id)).toHaveLength(1);
    expect((await guias(x.id))[0].nota).toBe('Bultos: 2');
    expect(await guias(y.id)).toHaveLength(1);
    expect(await stock(a)).toBe(44);
    const enUbicacion = await e.ok('GET', `/productos/${a}/ubicaciones?sucursalId=${e.a}`);
    expect(enUbicacion.ubicaciones[0].cantidad).toBe(44);
    expect(await e.sinAsiento()).toBe(0);
    // Lo que faltó puede entrar en otra preparación.
    expect((await preparar([x.id])).estado).toBe(201);
  });

  it('una guía que falla no deshace las demás y guarda el motivo', async () => {
    const a = await producto('Azúcar');
    const serie = await e.producto('Radio', { controlLotes: false, controlSeries: true });
    await e.ingresar(serie, 5);
    const x = await pedido([[a, 1]]);
    const y = await pedido([[serie, 1]]);
    const prep = (await preparar([x.id, y.id])).cuerpo;
    for (const l of prep.lineas) await linea(prep, l.linea, l.pedido);
    await e.ok('POST', `/preparaciones/${prep.id}/lista`, {});
    const r = await e.ok('POST', `/preparaciones/${prep.id}/despachar`, {});
    expect(r.estado).toBe('lista');
    expect(r.pedidos.find((p: any) => p.id === x.id)).toMatchObject({ despachoId: expect.any(String), error: null });
    expect(r.pedidos.find((p: any) => p.id === y.id)).toMatchObject({ despachoId: null, error: expect.stringMatching(/serie/i) });
    expect(await guias(x.id)).toHaveLength(1);
    expect(await guias(y.id)).toHaveLength(0);
  });

  it('despachar o cerrar un pedido por el camino normal ajusta su parte y avisa', async () => {
    const a = await producto('Harina');
    const x = await pedido([[a, 6]]);
    const y = await pedido([[a, 2]]);
    const prep = (await preparar([x.id, y.id])).cuerpo;
    const guia = (pedidoId: string, cantidad: number) =>
      e.ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad }], destino: { direccion: 'Bodega', comuna: 'Maipú' } });
    await guia(x.id, 4);
    let r = await e.ok('GET', `/preparaciones/${prep.id}`);
    expect(r.lineas.find((l: any) => l.pedidoId === x.id).pedido).toBe(2);
    expect(r.aviso).toContain(String(x.numero));
    await e.ok('POST', `/pedidos/${x.id}/cerrar`, { motivo: 'No se entrega el resto' });
    await e.ok('POST', `/pedidos/${y.id}/anular`, { motivo: 'Ya no lo quiere' });
    r = await e.ok('GET', `/preparaciones/${prep.id}`);
    expect(r.estado).toBe('anulada');
  });

  it('permisos y aislamiento', async () => {
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    const cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await e.llamar('GET', '/preparaciones', undefined, bodega)).estado).toBe(200);
    expect((await e.llamar('GET', '/preparaciones', undefined, cajero)).estado).toBe(403);
    const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
    const [una] = (await e.ok('GET', '/preparaciones')).datos;
    expect((await e.llamar('GET', `/preparaciones/${una.id}`, undefined, otra)).estado).toBe(404);
  });
});
