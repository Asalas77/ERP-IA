import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Búsqueda global (hito M6). */
describe('búsqueda global', () => {
  let ctx: Contexto;
  let dueno: string;
  let tenantId: string;
  let cajero: string;
  let ajeno: string;

  const buscar = async (texto: string, token = dueno) => {
    const r = await ctx.http<{ tipo: string; nombre: string; numero: number | null; detalle: string | null }[]>('GET', `/buscar?texto=${encodeURIComponent(texto)}`, { token });
    expect(r.estado).toBe(200);
    return r.cuerpo;
  };
  const tipos = (filas: { tipo: string }[]) => filas.map((f) => f.tipo).sort();

  beforeAll(async () => {
    ctx = await crearContexto();
    const e = await registrarEmpresa(ctx, { rubro: 'ferreteria' });
    dueno = e.tokens.accessToken;
    tenantId = e.tenantId;
    cajero = (await invitar(ctx, dueno, { rol: 'Cajero' })).tokens.accessToken;
    ajeno = (await registrarEmpresa(ctx, { rubro: 'ferreteria' })).tokens.accessToken;

    const crear = async (ruta: string, cuerpo: unknown) => {
      const r = await ctx.http('POST', ruta, { token: dueno, cuerpo });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      return r.cuerpo.id as string;
    };
    await crear('/productos', { nombre: 'Cañería de cobre 1/2"', sku: 'CAN-12', precio: 5000, codigosBarra: ['7801234567890'] });
    await crear('/productos', { nombre: 'Codo de cañería', sku: 'COD-1', precio: 900 });
    await crear('/productos', { nombre: 'Taladro 100%_acero', sku: 'TAL-1', precio: 90000 });
    const clienteId = await crear('/clientes', { rut: '76086428-5', razonSocial: 'Constructora Peñalolén SpA', giro: 'Construcción', direccion: 'Calle 1', comuna: 'Santiago' });
    await crear('/proveedores', { rut: '96790240-3', razonSocial: 'Distribuidora del Cobre SA' });

    const sql = (texto: string, params: unknown[]) => ctx.db.pg.query(texto, params);
    const { rows: [{ id: sucursalId }] } = await ctx.db.pg.query<{ id: string }>(`SELECT id FROM sucursales WHERE tenant_id = $1`, [tenantId]);
    const usuarioId = e.yo.usuario.id as string;
    await sql(
      `INSERT INTO pedidos (id, tenant_id, numero, sucursal_id, cliente_id, vendedor_id, orden_cliente, neto, exento, iva, total) VALUES ($1, $2, 25, $3, $4, $5, 'OC-77A', 1000, 0, 190, 1190)`,
      [randomUUID(), tenantId, sucursalId, clienteId, usuarioId],
    );
    await sql(
      `INSERT INTO cotizaciones (tenant_id, numero, sucursal_id, vendedor_id, cliente_id, valida_hasta, neto, exento, iva, total) VALUES ($1, 25, $2, $3, $4, '2030-01-01', 1000, 0, 190, 1190)`,
      [tenantId, sucursalId, usuarioId, clienteId],
    );
  });
  afterAll(() => ctx.cerrar());

  it('encuentra por nombre sin importar tildes ni orden, y pone primero lo que empieza igual', async () => {
    expect((await buscar('caneria')).map((f) => f.nombre)).toEqual(['Cañería de cobre 1/2"', 'Codo de cañería']);
    expect((await buscar('CAÑERÍA codo')).map((f) => f.nombre)).toEqual(['Codo de cañería']);
    expect(tipos(await buscar('cobre'))).toEqual(['producto', 'proveedor']);
  });

  it('encuentra por SKU, código de barras y RUT, con o sin formato', async () => {
    expect((await buscar('can-12')).map((f) => f.nombre)).toEqual(['Cañería de cobre 1/2"']);
    expect((await buscar('7801234567890')).map((f) => f.nombre)).toEqual(['Cañería de cobre 1/2"']);
    for (const rut of ['76.086.428-5', '760864285', '76086428-5', '76.086.428', '76086428']) {
      expect(await buscar(rut), rut).toMatchObject([{ tipo: 'cliente', nombre: 'Constructora Peñalolén SpA', detalle: '76.086.428-5' }]);
    }
  });

  it('encuentra por número en todo, o solo en lo que dice la palabra', async () => {
    expect(tipos(await buscar('25'))).toEqual(['cotizacion', 'pedido']);
    expect(tipos(await buscar('N° 25'))).toEqual(['cotizacion', 'pedido']);
    expect(tipos(await buscar('pedido 25'))).toEqual(['pedido']);
    expect(tipos(await buscar('Cotización #25'))).toEqual(['cotizacion']);
    expect(await buscar('oc-77a')).toMatchObject([{ tipo: 'pedido', numero: 25, detalle: 'OC-77A' }]);
    // «taladro 25» busca un producto, no el pedido 25.
    expect(await buscar('taladro 25')).toEqual([]);
  });

  it('trata % y _ como texto', async () => {
    expect((await buscar('100%_')).map((f) => f.nombre)).toEqual(['Taladro 100%_acero']);
    expect(await buscar('%%')).toEqual([]);
    expect(await buscar('__')).toEqual([]);
  });

  it('muestra solo lo que cada persona puede ver, y nada de otra empresa', async () => {
    expect(tipos(await buscar('cobre', cajero))).toEqual(['producto']);
    expect(tipos(await buscar('25', cajero))).toEqual(['cotizacion']);
    expect(await buscar('pedido 25', cajero)).toEqual([]);
    for (const texto of ['caneria', '76086428', '25', 'oc-77a', 'cobre']) expect(await buscar(texto, ajeno), texto).toEqual([]);
  });

  it('exige sesión y al menos dos caracteres', async () => {
    expect((await ctx.http('GET', '/buscar?texto=cobre')).estado).toBe(401);
    expect((await ctx.http('GET', '/buscar?texto=a', { token: dueno })).estado).toBe(400);
  });
});
