import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { conPostgres, Contexto, crearContexto, registrarEmpresa, rutDePrueba } from './harness';

/** Muchas personas gastando a la vez el mismo anticipo, o devolviendo la misma compra, con varias conexiones a PostgreSQL. */
describe.skipIf(!conPostgres)('anticipos y devoluciones a la vez en PostgreSQL', () => {
  let ctx: Contexto;
  let t: string;
  let sucursalId: string;
  const hoy = hoyEnChile();
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'POST', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const estados = (rs: { estado: number }[]) => rs.map((r) => r.estado).sort();
  const sql = async (texto: string, params: unknown[] = []) => (await ctx.db.pg.query<any>(texto, params)).rows;

  beforeAll(async () => {
    ctx = await crearContexto();
    t = (await registrarEmpresa(ctx)).tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
  });
  afterAll(() => ctx?.cerrar());

  it('ocho devoluciones de dinero simultáneas no pasan del saldo a favor del cliente', async () => {
    const cliente = (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Constructora a la Vez', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú' })).id;
    for (const monto of [7000, 6000]) await ok('POST', '/cobros', { clienteId: cliente, fecha: hoy, medio: 'transferencia', monto, saldoAFavor: true });
    const rs = await Promise.all(Array.from({ length: 8 }, () => pedir('POST', '/cobros/anticipos/devolver', { clienteId: cliente, fecha: hoy, monto: 5000, medio: 'efectivo' })));
    expect(estados(rs)).toEqual([201, 201, 409, 409, 409, 409, 409, 409]);
    expect((await ok('GET', `/cobros/anticipos?clienteId=${cliente}`)).total).toBe(3000);
    const [{ peor }] = await sql(
      `SELECT min(c.anticipo - COALESCE((SELECT sum(l.monto) FROM usos_anticipo_cliente_lineas l WHERE l.cobro_id = c.id), 0))::int AS peor FROM cobros c WHERE c.cliente_id = $1`, [cliente],
    );
    expect(peor).toBeGreaterThanOrEqual(0);
  });

  it('usar un anticipo a proveedor y anular su pago a la vez no deja un uso sin dinero', async () => {
    for (let i = 0; i < 5; i++) {
      const proveedor = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: `Proveedor ${i}` })).id;
      const pago = await ok('POST', '/pagos-proveedores', { proveedorId: proveedor, fecha: hoy, medio: 'transferencia', anticipo: 9000 });
      const [uso, anulacion] = await Promise.all([
        pedir('POST', '/pagos-proveedores/anticipos/devolver', { proveedorId: proveedor, fecha: hoy, monto: 9000, medio: 'efectivo' }),
        pedir('POST', `/pagos-proveedores/${pago.id}/anular`, { motivo: 'Pago equivocado' }),
      ]);
      expect([uso.estado < 300, anulacion.estado < 300].filter(Boolean), JSON.stringify([uso, anulacion])).toHaveLength(1);
      expect([uso.estado, anulacion.estado]).toContain(409);
    }
  });

  it('dos devoluciones simultáneas de la misma compra no pasan de lo comprado', async () => {
    const proveedor = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Distribuidora a la Vez' })).id;
    const producto = (await ok('POST', '/productos', { nombre: 'Taladro', precio: 20_000 })).id;
    // Hay más stock que el de la compra: lo que limita es la compra.
    await ok('POST', '/stock/movimientos', { productoId: producto, sucursalId, tipo: 'ingreso', cantidad: 50, costoUnitario: 1000 });
    const c = await ok('POST', '/compras', {
      proveedorId: proveedor, tipo: 'factura', folio: 501, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Taladro', productoId: producto, cantidad: 10, costoUnitario: 1000 }],
    });
    await ok('POST', `/compras/${c.id}/aceptar`, {});
    const devolver = () => pedir('POST', '/devoluciones-proveedor', { id: randomUUID(), proveedorId: proveedor, sucursalId, compraId: c.id, motivo: 'Fallados', emitirGuia: false, lineas: [{ productoId: producto, cantidad: 6 }] });
    const rs = await Promise.all([devolver(), devolver(), devolver()]);
    expect(estados(rs), JSON.stringify(rs.map((r) => r.cuerpo))).toEqual([201, 409, 409]);
    // El mismo formulario enviado dos veces es una sola devolución.
    const igual = { id: randomUUID(), proveedorId: proveedor, sucursalId, compraId: c.id, motivo: 'Fallados', emitirGuia: false, lineas: [{ productoId: producto, cantidad: 2 }] };
    expect(estados(await Promise.all([pedir('POST', '/devoluciones-proveedor', igual), pedir('POST', '/devoluciones-proveedor', igual)]))).toEqual([201, 201]);
    expect(await sql(`SELECT sum(l.cantidad)::int AS n FROM devolucion_proveedor_lineas l JOIN devoluciones_proveedor d ON d.id = l.devolucion_id WHERE d.compra_id = $1`, [c.id])).toEqual([{ n: 8 }]);
  });
});
