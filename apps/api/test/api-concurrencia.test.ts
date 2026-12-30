import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { EntregasService } from '../src/integracion/outbox.service';
import { CLAVES_PERMISOS_INTEGRACION } from '../src/integracion/permisos';
import { conPostgres, Contexto, crearContexto, registrarEmpresa, rutDePrueba } from './harness';

/** Escrituras de otros sistemas, la caja y dos personas a la vez, con varias conexiones a PostgreSQL. */
describe.skipIf(!conPostgres)('API abierta a la vez en PostgreSQL', () => {
  let ctx: Contexto;
  let base: string;
  let tenantId: string;
  let t: string;
  let llave: string;
  let sucursalId: string;
  const hoy = hoyEnChile();
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'POST', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const api = async (metodo: string, ruta: string, cuerpo: unknown, clave = randomUUID() as string) => {
    const r = await fetch(`${base}/integracion/v1${ruta}`, { method: metodo, headers: { authorization: `Bearer ${llave}`, 'content-type': 'application/json', 'idempotency-key': clave }, body: JSON.stringify(cuerpo) });
    return { estado: r.status, cuerpo: (await r.json()) as any };
  };
  const estados = (rs: { estado: number; cuerpo: unknown }[]) => rs.map((r) => r.estado).sort();
  const sql = async (texto: string, params: unknown[] = []) => (await ctx.db.pg.query<any>(texto, params)).rows;
  const producto = async (stock: number) => {
    const p = await ok('POST', '/productos', { nombre: `Producto ${randomUUID().slice(0, 8)}`, precio: 1000 });
    await ok('POST', '/stock/movimientos', { productoId: p.id, sucursalId, tipo: 'ingreso', cantidad: stock, costoUnitario: 500 });
    return p as { id: string; sku: string };
  };
  const cliente = async () => (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'A la Vez Ltda', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú', limiteCredito: 10_000 })) as { id: string; rut: string };

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    const e = await registrarEmpresa(ctx);
    [t, tenantId] = [e.tokens.accessToken, e.tenantId];
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    llave = (await ok('POST', '/integraciones/llaves', { nombre: 'Tienda', sistema: 'otro', permisos: CLAVES_PERMISOS_INTEGRACION, limitePorMinuto: 10_000 })).llave;
    // Con un webhook a todo: los avisos y su trabajo, que es uno solo por webhook, van en las mismas transacciones.
    const eventos = (await ok('GET', '/integraciones/eventos')).map((x: any) => x.evento);
    await ok('POST', '/integraciones/suscripciones', { nombre: 'Todo', url: 'https://tienda.prueba.test/x', eventos });
    ctx.app.get(EntregasService).http = async () => new Response(null, { status: 204 });
  });
  afterAll(() => ctx?.cerrar());

  it('la misma Idempotency-Key muchas veces a la vez aplica una sola vez, en cada escritura', async () => {
    const [p, c] = [await producto(50), await cliente()];
    const casos: [string, string, unknown, string][] = [
      ['PUT', '/productos/por-sku/A-LA-VEZ', { nombre: 'Nuevo', precio: 1 }, `SELECT count(*)::int AS n FROM productos WHERE sku = 'A-LA-VEZ'`],
      ['POST', '/pedidos', { cliente: { id: c.id }, ordenCliente: 'IGUAL', lineas: [{ sku: p.sku, cantidad: 1 }] }, `SELECT count(*)::int AS n FROM pedidos WHERE orden_cliente = 'IGUAL'`],
      ['POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'efectivo', monto: 777, saldoAFavor: true }, `SELECT count(*)::int AS n FROM cobros WHERE monto = 777`],
      ['POST', '/inventario/ajustes', { sucursalId, tipo: 'merma', motivo: 'Una vez', lineas: [{ sku: p.sku, cantidad: 1 }] }, `SELECT count(*)::int AS n FROM movimientos_stock WHERE motivo = 'Una vez'`],
      ['POST', '/lote', { operaciones: [{ id: '1', ruta: 'PUT /productos/por-sku/DE-LOTE', cuerpo: { nombre: 'Lote', precio: 1 } }] }, `SELECT count(*)::int AS n FROM productos WHERE sku = 'DE-LOTE'`],
    ];
    for (const [metodo, ruta, cuerpo, contar] of casos) {
      const clave = randomUUID();
      const rs = await Promise.all(Array.from({ length: 8 }, () => api(metodo, ruta, cuerpo, clave)));
      expect(estados(rs), `${ruta}: ${JSON.stringify(rs[0].cuerpo)}`).toEqual(Array(8).fill(200));
      // La respuesta guardada vuelve con los campos en otro orden: se compara lo que dice.
      for (const r of rs) expect(r.cuerpo, ruta).toEqual(rs[0].cuerpo);
      expect((await sql(contar))[0].n, ruta).toBe(1);
    }
  });

  it('el mismo SKU nuevo, con claves distintas, crea un solo producto', async () => {
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => api('PUT', '/productos/por-sku/NUEVO-6', { nombre: `N${i}`, precio: 1 })));
    expect(estados(rs), JSON.stringify(rs.map((r) => r.cuerpo))).toEqual(Array(6).fill(200));
    expect(new Set(rs.map((r) => r.cuerpo.id)).size).toBe(1);
  });

  it('lotes con lo mismo en distinto orden, ventas de caja y edición de fichas no se traban entre sí', async () => {
    const ps = [await producto(500), await producto(500), await producto(500), await producto(500)];
    const cs = [await cliente(), await cliente()];
    const caja = (await ok('GET', '/sucursales'))[0].cajas[0];
    await ok('POST', `/cajas/${caja.id}/turnos`, { fondoInicial: 0 });
    const antes = await sql(`SELECT count(*)::int AS n FROM movimientos_stock WHERE tenant_id = $1`, [tenantId]);
    const lote = (orden: number[], c: number) => ({
      operaciones: [
        ...orden.map((i) => ({ id: `s${i}`, ruta: 'POST /inventario/ajustes', cuerpo: { sucursalId, tipo: 'merma', motivo: 'Lote', lineas: [{ sku: ps[i].sku, cantidad: 1 }] } })),
        { id: 'p', ruta: 'POST /pedidos', cuerpo: { cliente: { id: cs[c].id }, condicion: 'contado', lineas: orden.map((i) => ({ sku: ps[i].sku, cantidad: 1 })), confirmar: true } },
        { id: 'c', ruta: `PUT /clientes/por-rut/${cs[1 - c].rut}`, cuerpo: { externoId: `x${1 - c}`, telefono: '2 2222 2222', razonSocial: 'A la Vez Ltda' } },
        ...orden.map((i) => ({ id: `f${i}`, ruta: `PUT /productos/por-sku/${ps[i].sku}`, cuerpo: { precio: 1000 } })),
      ],
    });
    const venta = (orden: number[]) =>
      pedir('POST', '/ventas', { id: randomUUID(), cajaId: caja.id, lineas: orden.map((i) => ({ productoId: ps[i].id, cantidad: 1 })), pagos: [{ medio: 'debito', monto: orden.length * 1000 }] });
    const rs = await Promise.all(
      Array.from({ length: 6 }, (_, i) => [
        api('POST', '/lote', lote(i % 2 ? [0, 1, 2, 3] : [3, 2, 1, 0], i % 2)),
        venta(i % 2 ? [2, 0, 3] : [3, 0, 2]),
        pedir('PATCH', `/productos/${ps[i % 4].id}`, { ubicacion: `P-${i}` }),
      ]).flat(),
    );
    expect(rs.filter((r) => r.estado >= 300).map((r) => r.cuerpo)).toEqual([]);
    expect((await sql(`SELECT count(*)::int AS n FROM movimientos_stock WHERE tenant_id = $1`, [tenantId]))[0].n - antes[0].n).toBe(6 * 4 + 6 * 3);
  });

  it('pedidos a la vez no pasan del crédito del cliente', async () => {
    const [p, c] = [await producto(100), await cliente()];
    const rs = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 4 }], confirmar: true })));
    expect(estados(rs), JSON.stringify(rs.map((r) => r.cuerpo))).toEqual([200, 200, 409, 409, 409, 409]);
  });

  it('dos que guardan la misma ficha a la vez: uno guarda y al otro se le avisa', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await producto(1);
      const { version } = await ok('GET', `/productos/${p.id}`);
      const guardar = (precio: number) =>
        fetch(`${base}/productos/${p.id}`, { method: 'PATCH', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', 'if-match': version }, body: JSON.stringify({ precio }) }).then((r) => r.status);
      expect((await Promise.all([guardar(1), guardar(2), guardar(3)])).sort()).toEqual([200, 409, 409]);
    }
  });

  it('todo lo avisado se entrega, aunque los avisos lleguen mientras se envía', async () => {
    const p = await producto(100);
    const corriendo = (async () => {
      for (let i = 0; i < 5; i++) await ctx.worker.procesarPendientes(20);
    })();
    await Promise.all(Array.from({ length: 20 }, () => pedir('POST', '/stock/movimientos', { productoId: p.id, sucursalId, tipo: 'merma', cantidad: 1, motivo: 'Rotos' })));
    await corriendo;
    await ctx.worker.procesarPendientes(50);
    expect(await sql(`SELECT count(*)::int AS n FROM outbox_eventos WHERE tenant_id = $1 AND estado <> 'entregado'`, [tenantId])).toEqual([{ n: 0 }]);
  });
});
