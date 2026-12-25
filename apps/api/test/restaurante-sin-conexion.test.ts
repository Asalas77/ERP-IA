import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

/** Restaurante sin conexión (docs/diseno-caja-sin-conexion.md, etapa 3): opciones, propina, pedidos y comandas. */
describe('restaurante sin conexión', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let dueno: string;
  let sucursalId: string;
  let cajaId: string;
  let turnoId: string;
  let burger: string;
  let jugo: string;
  let palta: string;
  let queso: { id: string; nombre: string; precioExtra: number };
  let punto: { id: string; nombre: string; precioExtra: number };

  const http = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await http(metodo, ruta, cuerpo);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const sql = <T = any>(consulta: string, valores: unknown[] = []) => ctx.db.tx(tenantId, (q) => q<any>(consulta, valores)) as Promise<T[]>;
  const efectivo = (monto: number) => [{ medio: 'efectivo', monto: calcularCobro(monto, 0).efectivoACobrar }];
  /** Una hamburguesa a punto con queso ($6.490) y un jugo ($2.500), con $899 de propina. */
  const pedido = (numero: number, extra: object = {}) => ({
    id: randomUUID(), cajaId, turnoId, vendedorId: dueno, ocurridaEn: new Date().toISOString(), total: 8990, propina: 899, pagos: efectivo(9889),
    pedido: { serie: 'A', numero }, comandasImpresas: true,
    lineas: [
      { productoId: burger, descripcion: 'Hamburguesa (A punto, Queso)', cantidad: 1, precio: 6490, precioBase: 6490, exento: false, modificadores: [punto, queso], nota: 'sin pepinillos' },
      { productoId: jugo, descripcion: 'Jugo', cantidad: 1, precio: 2500, precioBase: 2500, exento: false },
    ],
    ...extra,
  });
  const subir = (v: object) => http('POST', '/ventas/sin-conexion', v);
  const enPantalla = async (estacion: string) => (await ok('GET', `/comandas?sucursalId=${sucursalId}&estacion=${estacion}`)) as any[];
  const motivos = async (id: string) => (await sql(`SELECT motivos FROM ventas_sin_conexion WHERE venta_id = $1`, [id]))[0]?.motivos;
  const stock = async (id: string) => Number((await sql(`SELECT COALESCE(sum(cantidad), 0) AS n FROM movimientos_stock WHERE producto_id = $1`, [id]))[0].n);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { rubro: 'restaurante' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    dueno = (await ok('GET', '/auth/yo')).usuario.id;
    const [s] = await ok('GET', '/sucursales');
    [sucursalId, cajaId] = [s.id, s.cajas[0].id];
    const categorias = (await ok('GET', '/categorias')) as { id: string; estacion: string | null }[];
    const de = (estacion: string) => categorias.find((c) => c.estacion === estacion)!.id;
    const g1 = await ok('POST', '/modificadores', { nombre: 'Punto', obligatorio: true, maximo: 1, opciones: [{ nombre: 'A punto' }, { nombre: 'Tres cuartos' }] });
    const g2 = await ok('POST', '/modificadores', { nombre: 'Extras', maximo: 2, opciones: [{ nombre: 'Queso', precioExtra: 500 }] });
    const opcion = (g: any) => ({ id: g.opciones[0].id, nombre: g.opciones[0].nombre, precioExtra: g.opciones[0].precioExtra });
    [punto, queso] = [opcion(g1), opcion(g2)];
    burger = (await ok('POST', '/productos', { nombre: 'Hamburguesa', precio: 5990, categoriaId: de('cocina'), gruposModificadores: [g1.id, g2.id] })).id;
    jugo = (await ok('POST', '/productos', { nombre: 'Jugo', precio: 2500, categoriaId: de('bar') })).id;
    palta = (await ok('POST', '/productos', { nombre: 'Lámina de queso', precio: 0 })).id;
    // El queso extra descuenta su insumo: el plato tiene receta de venta.
    const carne = (await ok('POST', '/productos', { nombre: 'Carne', precio: 0 })).id;
    await ok('PUT', `/recetas/${burger}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: carne, cantidad: 1 }] });
    await sql(`INSERT INTO modificador_insumos (tenant_id, modificador_id, producto_id, cantidad) VALUES ($1,$2,$3,1)`, [tenantId, queso.id, palta]);
    const caja = await ok('PATCH', `/cajas/${cajaId}`, { sinConexion: true });
    expect(caja).toMatchObject({ sinConexion: true, seriePedido: 'A' });
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 })).id;
  }, 120_000);
  afterAll(() => ctx?.cerrar());

  it('cada caja de la sucursal numera con su letra, y la conserva', async () => {
    const otra = await ok('POST', `/sucursales/${sucursalId}/cajas`, { nombre: 'Caja 2', modoPos: 'rapido' });
    expect((await ok('PATCH', `/cajas/${otra.id}`, { sinConexion: true })).seriePedido).toBeNull();
    expect((await ok('PATCH', `/cajas/${otra.id}`, { modoPos: 'restaurante' })).seriePedido).toBe('B');
    await ok('PATCH', `/cajas/${otra.id}`, { sinConexion: false });
    expect((await ok('PATCH', `/cajas/${otra.id}`, { sinConexion: true })).seriePedido).toBe('B');
    expect((await ok('GET', `/cajas/${cajaId}/turno`)).caja.seriePedido).toBe('A');
  });

  it('registra opciones, nota, propina y número, y no repite en la cocina lo que ya salió en papel', async () => {
    const antes = await stock(palta);
    const v = pedido(1);
    const r = await subir(v);
    expect([r.estado, r.cuerpo.porRevisar], JSON.stringify(r.cuerpo)).toEqual([200, false]);
    const venta = await ok('GET', `/ventas/${v.id}`);
    expect(venta).toMatchObject({ pedido: 1, pedidoSerie: 'A', propina: 899, totales: { total: 8990 }, redondeo: 1, totalCobrado: 9890 });
    expect(venta.lineas[0]).toMatchObject({ descripcion: 'Hamburguesa (A punto, Queso)', nota: 'sin pepinillos', modificadores: [punto, queso] });
    expect(venta.comandas).toEqual([
      { estacion: 'bar', lineas: [{ descripcion: 'Jugo', cantidad: 1, modificadores: [], nota: null }] },
      { estacion: 'cocina', lineas: [{ descripcion: 'Hamburguesa', cantidad: 1, modificadores: ['A punto', 'Queso'], nota: 'sin pepinillos' }] },
    ]);
    expect(await enPantalla('cocina')).toMatchObject([{ pedido: 1, pedidoSerie: 'A', estado: 'lista' }]);
    expect(await stock(palta)).toBe(antes - 1);
  });

  it('lo que nadie imprimió aparece pendiente en la cocina al subir', async () => {
    await subir(pedido(2, { comandasImpresas: false }));
    expect((await enPantalla('cocina')).filter((c) => c.estado === 'pendiente')).toMatchObject([{ pedido: 2, pedidoSerie: 'A' }]);
    expect((await enPantalla('bar')).filter((c) => c.estado === 'pendiente')).toHaveLength(1);
  });

  it('si el pedido alcanzó a entrar en línea, toma el número que se llevó el cliente y no se prepara dos veces', async () => {
    const v = pedido(3);
    const enLinea = await ok('POST', '/ventas', {
      id: v.id, cajaId, propina: 899, pagos: v.pagos,
      lineas: [{ productoId: burger, cantidad: 1, modificadores: [punto.id, queso.id], nota: 'sin pepinillos' }, { productoId: jugo, cantidad: 1 }],
    });
    expect(enLinea).toMatchObject({ pedidoSerie: null });
    const r = await subir(v);
    expect(r.cuerpo).toMatchObject({ repetida: true, porRevisar: false });
    expect(await ok('GET', `/ventas/${v.id}`)).toMatchObject({ pedido: 3, pedidoSerie: 'A' });
    expect((await enPantalla('cocina')).find((c) => c.pedido === 3)).toMatchObject({ pedidoSerie: 'A', estado: 'lista' });
    expect((await enPantalla('cocina')).filter((c) => c.estado === 'pendiente')).toHaveLength(1);
  });

  it('respeta lo cobrado si cambiaron las opciones, y lo deja por revisar', async () => {
    const [grupo] = ((await ok('GET', '/modificadores')) as any[]).filter((g) => g.nombre === 'Extras');
    await ok('PATCH', `/modificadores/${grupo.id}`, { opciones: [{ id: queso.id, nombre: 'Queso', precioExtra: 900 }] });
    const cara = pedido(4);
    expect((await subir(cara)).cuerpo.porRevisar).toBe(true);
    expect(await motivos(cara.id)).toEqual(['precio_distinto']);
    await ok('PATCH', `/modificadores/${grupo.id}`, { opciones: [{ nombre: 'Tocino', precioExtra: 700 }] });
    const retirada = pedido(5);
    await subir(retirada);
    expect(await motivos(retirada.id)).toEqual(['modificadores']);
    expect((await ok('GET', `/ventas/${retirada.id}`)).totales.total).toBe(8990);
  });

  it('rechaza una propina mayor que la venta o pagos que no la cubren', async () => {
    expect((await subir(pedido(6, { propina: 9000, pagos: efectivo(17_990) }))).cuerpo.mensaje).toMatch(/propina/);
    expect((await subir(pedido(6, { pagos: efectivo(8990) }))).estado).toBe(400);
  });

  it('el turno separa las propinas, y una que llega con el turno cerrado queda contabilizada', async () => {
    const informe = await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: { efectivo: 9890 * 6, debito: 0, credito: 0, transferencia: 0 } });
    expect(informe).toMatchObject({ propinas: 899 * 5, diferencia: 9890 });
    const tarde = pedido(7, { lineas: [{ productoId: jugo, descripcion: 'Jugo', cantidad: 1, precio: 2500, precioBase: 2500, exento: false }], total: 2500, propina: 250, pagos: efectivo(2750) });
    expect((await subir(tarde)).estado).toBe(200);
    expect(await motivos(tarde.id)).toEqual(['turno_cerrado']);
    const [propinas] = await sql(
      `SELECT sum(l.haber - l.debe) AS n FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE c.nombre = 'Propinas por pagar'`,
    );
    expect(Number(propinas.n)).toBe(899 * 5 + 250);
  });
});
