import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('catálogo de productos', () => {
  let ctx: Contexto;
  let dueno: Awaited<ReturnType<typeof registrarEmpresa>>;
  let t: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    dueno = await registrarEmpresa(ctx, { rubro: 'botilleria' });
    t = dueno.tokens.accessToken;
  });
  afterAll(() => ctx.cerrar());

  const crear = (cuerpo: Record<string, unknown>, token = t) => ctx.http('POST', '/productos', { token, cuerpo });

  it('la empresa nace con las categorías de su rubro', async () => {
    const r = await ctx.http('GET', '/categorias', { token: t });
    expect(r.cuerpo.map((c: { nombre: string }) => c.nombre)).toEqual(['Cervezas', 'Vinos', 'Destilados', 'Bebidas', 'Hielo', 'Snacks', 'Cigarrillos']);
  });

  it('crea productos con SKU automático y los encuentra por palabras, SKU o código de barras', async () => {
    const categorias = (await ctx.http('GET', '/categorias', { token: t })).cuerpo;
    const cervezas = categorias.find((c: { nombre: string }) => c.nombre === 'Cervezas').id;
    const r = await crear({ nombre: 'Cerveza Lager Lata 470cc', precio: 1290, costo: 700, categoriaId: cervezas, esAlcohol: true, codigoImpuestoAdicional: 26, codigosBarra: ['7802100001234'] });
    expect(r.estado).toBe(201);
    expect(r.cuerpo.sku).toBe('P00001');
    await crear({ nombre: 'Pisco Reservado 35° 700 ml', precio: 5990, codigosBarra: ['7801234500001'] });

    const buscar = async (texto: string) =>
      (await ctx.http('GET', `/productos?buscar=${encodeURIComponent(texto)}`, { token: t })).cuerpo.datos.map((p: { nombre: string }) => p.nombre);
    expect(await buscar('lata lager')).toEqual(['Cerveza Lager Lata 470cc']);
    expect(await buscar('pisco reservádo')).toEqual(['Pisco Reservado 35° 700 ml']);
    expect(await buscar('7801234500001')).toEqual(['Pisco Reservado 35° 700 ml']);
    expect(await buscar('p00001')).toEqual(['Cerveza Lager Lata 470cc']);

    const detalle = await ctx.http('GET', `/productos/${r.cuerpo.id}`, { token: t });
    expect(detalle.cuerpo).toMatchObject({
      sku: 'P00001', precio: 1290, costoPromedio: 700, esAlcohol: true, codigoImpuestoAdicional: 26,
      categoria: { nombre: 'Cervezas' }, codigosBarra: ['7802100001234'], stock: 0,
    });
    expect(detalle.cuerpo.stockPorSucursal).toHaveLength(1);
  });

  it('no repite códigos de barra ni SKU', async () => {
    const r = await crear({ nombre: 'Otra cerveza', precio: 990, codigosBarra: ['7802100001234'] });
    expect(r.estado).toBe(409);
    expect(r.cuerpo.mensaje).toMatch(/ya es del producto "Cerveza Lager/);
    expect((await crear({ nombre: 'Copia', precio: 1, sku: 'P00001' })).estado).toBe(409);
  });

  it('valida packs, pesables y envases', async () => {
    const base = await crear({ nombre: 'Cerveza Pale 355cc', precio: 990 });
    const envase = await crear({ nombre: 'Envase retornable 1 L', precio: 300 });
    expect((await crear({ nombre: 'Pack sin base', precio: 5000, tipo: 'pack' })).estado).toBe(400);
    expect((await crear({ nombre: 'Queso mantecoso', precio: 9990, tipo: 'pesable', unidad: 'UN' })).estado).toBe(400);
    const pack = await crear({ nombre: 'Six-pack Pale', precio: 5490, tipo: 'pack', packDe: base.cuerpo.id, packCantidad: 6 });
    expect(pack.estado).toBe(201);
    expect((await crear({ nombre: 'Pack de pack', precio: 1, tipo: 'pack', packDe: pack.cuerpo.id, packCantidad: 2 })).estado).toBe(400);
    const retornable = await crear({ nombre: 'Cerveza 1 L retornable', precio: 1500, envaseId: envase.cuerpo.id });
    expect(retornable.estado).toBe(201);
    const detalle = await ctx.http('GET', `/productos/${pack.cuerpo.id}`, { token: t });
    expect(detalle.cuerpo.productoBase).toEqual({ id: base.cuerpo.id, nombre: 'Cerveza Pale 355cc' });
  });

  it('bodega edita productos pero no precios; el cajero no ve costos ni edita', async () => {
    const bodega = await invitar(ctx, t, { rol: 'Bodega' });
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const p = await crear({ nombre: 'Hielo 2 kg', precio: 1500, costo: 600 });
    const tb = bodega.tokens.accessToken;
    expect((await ctx.http('PATCH', `/productos/${p.cuerpo.id}`, { token: tb, cuerpo: { nombre: 'Hielo en cubos 2 kg' } })).estado).toBe(200);
    expect((await ctx.http('PATCH', `/productos/${p.cuerpo.id}`, { token: tb, cuerpo: { precio: 1700 } })).estado).toBe(403);
    expect((await ctx.http('PATCH', `/productos/${p.cuerpo.id}`, { token: t, cuerpo: { precio: 1700 } })).estado).toBe(200);

    const tc = cajero.tokens.accessToken;
    expect((await crear({ nombre: 'No debería', precio: 1 }, tc)).estado).toBe(403);
    const vistaCajero = await ctx.http('GET', `/productos/${p.cuerpo.id}`, { token: tc });
    expect(vistaCajero.cuerpo).toMatchObject({ nombre: 'Hielo en cubos 2 kg', precio: 1700 });
    expect(vistaCajero.cuerpo).not.toHaveProperty('costoPromedio');
  });

  it('otra empresa no ve los productos', async () => {
    const otra = await registrarEmpresa(ctx);
    const propios = (await ctx.http('GET', '/productos', { token: t })).cuerpo.datos;
    const r = await ctx.http('GET', `/productos/${propios[0].id}`, { token: otra.tokens.accessToken });
    expect(r.estado).toBe(404);
    expect((await ctx.http('GET', '/productos', { token: otra.tokens.accessToken })).cuerpo.total).toBe(0);
  });
});
