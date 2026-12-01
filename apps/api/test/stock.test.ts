import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('stock y kardex', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    sucursalId = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo[0].id;
  });
  afterAll(() => ctx.cerrar());

  const crear = async (cuerpo: Record<string, unknown>) => (await ctx.http('POST', '/productos', { token: t, cuerpo })).cuerpo.id as string;
  const mover = (cuerpo: Record<string, unknown>, token = t) => ctx.http('POST', '/stock/movimientos', { token, cuerpo: { sucursalId, ...cuerpo } });
  const detalle = async (id: string) => (await ctx.http('GET', `/productos/${id}`, { token: t })).cuerpo;

  it('ingresos, merma y conteo mueven el stock, y el costo promedio se pondera', async () => {
    const id = await crear({ nombre: 'Arroz grado 1 1 kg', precio: 1690 });
    expect((await mover({ productoId: id, tipo: 'ingreso', cantidad: 10, costoUnitario: 1000 })).cuerpo.saldo).toBe(10);
    expect((await mover({ productoId: id, tipo: 'ingreso', cantidad: 10, costoUnitario: 1200 })).cuerpo.saldo).toBe(20);
    expect((await detalle(id)).costoPromedio).toBe(1100);
    expect((await mover({ productoId: id, tipo: 'merma', cantidad: 2, motivo: 'Envase roto' })).cuerpo.saldo).toBe(18);
    const conteo = await mover({ productoId: id, tipo: 'conteo', cantidad: 15 });
    expect(conteo.cuerpo).toMatchObject({ cantidad: -3, saldo: 15 });
    expect((await mover({ productoId: id, tipo: 'conteo', cantidad: 15 })).cuerpo.sinCambios).toBe(true);

    const kardex = await ctx.http('GET', `/productos/${id}/kardex`, { token: t });
    expect(kardex.cuerpo.datos.map((m: { tipo: string; cantidad: number; saldo: number }) => [m.tipo, m.cantidad, m.saldo])).toEqual([
      ['ajuste', -3, 15],
      ['merma', -2, 18],
      ['ingreso', 10, 20],
      ['ingreso', 10, 10],
    ]);
    expect(kardex.cuerpo.datos[0].motivo).toBe('Toma de inventario');
  });

  it('un pack mueve unidades de su producto base', async () => {
    const base = await crear({ nombre: 'Bebida lata 350 ml', precio: 790 });
    const pack = await crear({ nombre: 'Pack 6 bebidas', precio: 4290, tipo: 'pack', packDe: base, packCantidad: 6 });
    const r = await mover({ productoId: pack, tipo: 'ingreso', cantidad: 2, costoUnitario: 2400 });
    expect(r.cuerpo).toMatchObject({ productoId: base, cantidad: 12, saldo: 12 });
    expect((await detalle(base)).costoPromedio).toBe(400);
    expect((await detalle(pack)).stock).toBe(2);
    expect((await mover({ productoId: pack, tipo: 'conteo', cantidad: 1 })).estado).toBe(400);
  });

  it('respeta la unidad: enteros por unidad, decimales por kilo; los servicios no llevan stock', async () => {
    const unidad = await crear({ nombre: 'Clavo 2" (caja)', precio: 2990 });
    const kilo = await crear({ nombre: 'Clavo corriente 2"', precio: 2490, tipo: 'pesable', unidad: 'KG' });
    const servicio = await crear({ nombre: 'Corte de llaves', precio: 2000, tipo: 'servicio' });
    expect((await mover({ productoId: unidad, tipo: 'ingreso', cantidad: 1.5 })).estado).toBe(400);
    expect((await mover({ productoId: kilo, tipo: 'ingreso', cantidad: 1.25 })).cuerpo.saldo).toBe(1.25);
    expect((await mover({ productoId: servicio, tipo: 'ingreso', cantidad: 1 })).estado).toBe(400);
    expect((await mover({ productoId: unidad, tipo: 'ajuste', cantidad: 3 })).estado).toBe(400);
  });

  it('avisa los productos bajo su stock mínimo', async () => {
    const id = await crear({ nombre: 'Aceite maravilla 1 L', precio: 2290, stockMinimo: 20 });
    await mover({ productoId: id, tipo: 'ingreso', cantidad: 15 });
    const alertas = await ctx.http('GET', '/stock/alertas', { token: t });
    expect(alertas.cuerpo).toContainEqual(expect.objectContaining({ nombre: 'Aceite maravilla 1 L', stock: 15, stockMinimo: 20 }));
  });

  it('el cajero no mueve stock, y el kardex no se puede editar ni borrar', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const id = await crear({ nombre: 'Azúcar 1 kg', precio: 1390 });
    expect((await mover({ productoId: id, tipo: 'ingreso', cantidad: 5 }, cajero.tokens.accessToken)).estado).toBe(403);
    await expect(ctx.db.tx(tenantId, (q) => q(`UPDATE movimientos_stock SET cantidad = 1`))).rejects.toThrow(/permission denied/);
    await expect(ctx.db.tx(tenantId, (q) => q(`DELETE FROM movimientos_stock`))).rejects.toThrow(/permission denied/);
  });

  it('el stock de cada producto es siempre la suma de su kardex', async () => {
    const descuadres = await ctx.db.tx(tenantId, (q) =>
      q(`SELECT s.producto_id FROM stock s
          WHERE s.cantidad <> (SELECT COALESCE(sum(m.cantidad), 0) FROM movimientos_stock m
                                WHERE m.producto_id = s.producto_id AND m.sucursal_id = s.sucursal_id)`),
    );
    expect(descuadres).toEqual([]);
  });
});
