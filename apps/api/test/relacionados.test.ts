import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('documentos relacionados', () => {
  let ctx: Contexto;
  let t: string;
  let sucursalId: string;
  let producto: string;
  let clienteId: string;
  const hoy = hoyEnChile();

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const cadena = async (tipo: string, id: string, token = t) => (await ctx.http('GET', `/relacionados/${id}?tipo=${tipo}`, { token })).cuerpo;
  /** «tipo:id» de cada documento, ordenados. */
  const claves = (c: any) => c.documentos.map((d: any) => `${d.tipo}:${d.id}`).sort();
  const uno = (c: any, id: string) => c.documentos.find((d: any) => d.id === id);

  beforeAll(async () => {
    ctx = await crearContexto();
    t = (await registrarEmpresa(ctx)).tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    producto = (await ok('POST', '/productos', { nombre: 'Harina', precio: 1190 })).id;
    await ok('POST', '/stock/movimientos', { productoId: producto, sucursalId, tipo: 'ingreso', cantidad: 500, costoUnitario: 500 });
    clienteId = (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Panadería SpA', giro: 'Panadería', direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago' })).id;
    await ok('PUT', `/cobranza/clientes/${clienteId}/credito`, { bloqueado: false, limiteCredito: 10_000_000, diasCredito: 30 });
  });
  afterAll(() => ctx.cerrar());

  const pedido = async (cantidad: number) => {
    const p = await ok('POST', '/pedidos', { id: randomUUID(), sucursalId, clienteId, lineas: [{ productoId: producto, cantidad, descuentoPorcentaje: 0 }] });
    return (await ok('POST', `/pedidos/${p.id}/confirmar`, {})).id as string;
  };
  const guia = async (pedidoId: string, cantidad: number) =>
    (await ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad }], destino: { direccion: 'Bodega', comuna: 'Maipú' } })).id as string;

  it('ventas: la misma cadena desde cualquier documento, y un cobro no arrastra otras facturas', async () => {
    const [p1, p2, ajeno] = [await pedido(10), await pedido(5), await pedido(3)];
    const [g1, g2, g3, g4] = [await guia(p1, 4), await guia(p1, 6), await guia(p2, 5), await guia(ajeno, 3)];
    const facturar = async (despachoIds: string[]) => (await ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds })).id as string;
    const f1 = await facturar([g1]);
    // Una factura de dos pedidos los une.
    const f2 = await facturar([g2, g3]);
    const otra = await facturar([g4]);
    const cobro = await ok('POST', '/cobros', { clienteId, fecha: hoy, medio: 'transferencia', monto: 1190 * 18 });
    const esperada = [`pedido:${p1}`, `pedido:${p2}`, `despacho:${g1}`, `despacho:${g2}`, `despacho:${g3}`, `venta:${f1}`, `venta:${f2}`, `cobro:${cobro.id}`].sort();

    for (const [tipo, id] of [['pedido', p1], ['pedido', p2], ['despacho', g1], ['venta', f2]]) {
      const c = await cadena(tipo, id);
      expect(claves(c)).toEqual(esperada);
      expect(c.documentos.filter((d: any) => d.actual).map((d: any) => d.id)).toEqual([id]);
      expect(c.truncado).toBe(false);
    }
    const c = await cadena('venta', f2);
    expect(uno(c, f2)).toMatchObject({ estado: 'pagada', monto: 1190 * 11, clase: 'factura', fecha: hoy });
    expect([...uno(c, f2).desde].sort()).toEqual([p1, p2, g2, g3].sort());
    expect([...uno(c, cobro.id).desde].sort()).toEqual([f1, f2].sort());
    expect(uno(c, p1).desde).toEqual([]);
    // Partiendo del cobro sí están las tres facturas.
    expect(claves(await cadena('cobro', cobro.id))).toEqual([...esperada, `pedido:${ajeno}`, `despacho:${g4}`, `venta:${otra}`].sort());
  });

  it('compras: orden, recepción, factura, nota de crédito y pago', async () => {
    const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Molino SpA' })).id;
    const oc = (await ok('POST', '/ordenes-compra', { proveedorId, sucursalId, lineas: [{ productoId: producto, cantidad: 10, costoUnitario: 1000 }] })).id;
    await ok('POST', `/ordenes-compra/${oc}/recepciones`, { lineas: [{ productoId: producto, cantidad: 10 }] });
    const compra = async (cuerpo: Record<string, unknown>) =>
      (await ok('POST', '/compras', { proveedorId, sucursalId, fechaEmision: hoy, lineas: [{ productoId: producto, descripcion: 'Harina', cantidad: 10, costoUnitario: 1000 }], ...cuerpo })).id as string;
    const f = await compra({ tipo: 'factura', folio: 77, ordenCompraId: oc });
    await ok('POST', `/compras/${f}/aceptar`, {});
    const nc = await compra({ tipo: 'nota_credito', folio: 8, referenciaId: f, lineas: [{ productoId: producto, descripcion: 'Harina', cantidad: 1, costoUnitario: 1000 }] });
    const pago = (await ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: f, monto: 5000 }] })).id;
    const c = await cadena('orden_compra', oc);
    expect(c.documentos.map((d: any) => d.tipo).sort()).toEqual(['compra', 'compra', 'orden_compra', 'pago', 'recepcion']);
    expect(uno(c, f)).toMatchObject({ numero: 77, clase: 'factura', estado: 'aceptada', desde: [oc] });
    expect(uno(c, nc)).toMatchObject({ clase: 'nota_credito', desde: [f] });
    expect(claves(await cadena('pago', pago))).toEqual(claves(c));
    expect(claves(await cadena('compra', nc))).toEqual(claves(c));
  });

  it('cada persona ve solo lo que su rol permite, y otra empresa nada', async () => {
    const p = await pedido(2);
    const g = await guia(p, 2);
    const f = (await ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g] })).id;
    const bodega = (await invitar(ctx, t, { rol: 'Bodega' })).tokens.accessToken;
    // Bodega ve pedidos y guías, no facturas: la factura ni se menciona.
    const c = await cadena('pedido', p, bodega);
    expect(claves(c)).toEqual([`despacho:${g}`, `pedido:${p}`]);
    expect(JSON.stringify(c)).not.toContain(f);
    expect((await ctx.http('GET', `/relacionados/${f}?tipo=venta`, { token: bodega })).estado).toBe(403);
    const otra = (await registrarEmpresa(ctx, { razonSocial: 'Otra SpA' })).tokens.accessToken;
    expect((await ctx.http('GET', `/relacionados/${p}?tipo=pedido`, { token: otra })).estado).toBe(404);
    expect((await ctx.http('GET', `/relacionados/${p}?tipo=documento`, { token: t })).estado).toBe(404);
    expect((await ctx.http('GET', `/relacionados/${p}?tipo=usuario`, { token: t })).estado).toBe(400);
  });

  it('una cadena enorme se corta en 100 y lo avisa', async () => {
    const p = await pedido(1);
    await ctx.db.pg.query(
      `INSERT INTO despachos (tenant_id, numero, tipo, sucursal_id, cliente_id, pedido_id, fecha, destino_direccion, destino_comuna, creado_por)
       SELECT p.tenant_id, 5000 + n, 'venta', p.sucursal_id, p.cliente_id, p.id, now()::date, 'x', 'x', p.vendedor_id FROM pedidos p, generate_series(1, 130) n WHERE p.id = $1`,
      [p],
    );
    const c = await cadena('pedido', p);
    expect(c.truncado).toBe(true);
    expect(c.documentos).toHaveLength(100);
    expect(uno(c, p).actual).toBe(true);
  });
});
