import { randomUUID } from 'node:crypto';
import { calcularCobro, momentoEnChile } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

/** Listas de precios y promociones en la venta, la cotización, la devolución y sus documentos y asientos (hito M1). */
describe('precios en la venta', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  let clienteId: string;
  const p: Record<string, string> = {};
  const hoy = momentoEnChile().fecha;

  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const promocion = async (o: Record<string, unknown>, productos: string[] = []) => {
    const campos = { nombre: 'Promo', alcance: productos.length ? 'productos' : 'todo', desde: hoy, ...o };
    const claves = Object.keys(campos);
    const [f] = await sql<{ id: string }>(
      `INSERT INTO promociones (tenant_id, ${claves.join(', ')}) VALUES ($1, ${claves.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
      [tenantId, ...Object.values(campos)],
    );
    for (const productoId of productos) await sql(`INSERT INTO promocion_productos (tenant_id, promocion_id, producto_id) VALUES ($1, $2, $3)`, [tenantId, f.id, productoId]);
    return f.id;
  };
  const vender = (lineas: Record<string, unknown>[], total: number, extra: Record<string, unknown> = {}) => {
    const { efectivoACobrar } = calcularCobro(total, 0);
    return ctx.http('POST', '/ventas', {
      token: t, cuerpo: { id: randomUUID(), cajaId, lineas, pagos: efectivoACobrar ? [{ medio: 'efectivo', monto: efectivoACobrar }] : [], ...extra },
    });
  };
  const devolver = (ventaId: string, lineas: { linea: number; cantidad: number }[]) =>
    ctx.http('POST', `/ventas/${ventaId}/devoluciones`, { token: t, cuerpo: { id: randomUUID(), cajaId, motivo: 'Cambio de opinión', medio: 'transferencia', clienteId, lineas } });

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { rubro: 'minimarket' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Minimarket' } });
    await ctx.http('PUT', '/facturacion/datos', { token: t, cuerpo: { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [471100] } });
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);
    const [sucursal] = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    sucursalId = sucursal.id;
    cajaId = sucursal.cajas[0].id;
    const cliente = await ctx.http('POST', '/clientes', {
      token: t, cuerpo: { rut: '76.086.428-5', razonSocial: 'Restaurante Cliente SpA', giro: 'Restaurante', direccion: 'Av. Siempre 742', comuna: 'Providencia', ciudad: 'Santiago' },
    });
    clienteId = cliente.cuerpo.id;
    for (const [nombre, precio] of [['cola', 1000], ['agua', 700], ['jugo', 1190], ['vino', 5990]] as const) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre, precio } });
      p[nombre] = r.cuerpo.id;
      await ctx.http('POST', '/stock/movimientos', { token: t, cuerpo: { productoId: p[nombre], sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: 300 } });
    }
    await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 0 } });
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('3x2: descuenta en pesos, la boleta lo informa así y las devoluciones parciales devuelven lo pagado', async () => {
    const id = await promocion({ nombre: '3x2 en cola', tipo: 'lleva_paga', lleva: 3, paga: 2 }, [p.cola]);
    const r = await vender([{ productoId: p.cola, cantidad: 3 }, { productoId: p.agua, cantidad: 1 }], 2700, { totalMostrado: 2700 });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(r.cuerpo.totales).toMatchObject({ total: 2700, descuento: 1000 });
    expect(r.cuerpo.lineas[0]).toMatchObject({ precioBase: 1000, precioUnitario: 1000, descuentoPorcentaje: 0, descuentoPromocion: 1000, descuento: 1000, total: 2000, promocion: { id, nombre: '3x2 en cola' } });
    expect(r.cuerpo.lineas[1]).toMatchObject({ promocion: null, descuentoPromocion: 0 });
    const boleta = falsa.documentos.at(-1)!.cuerpo as any;
    expect(boleta.detalle[0]).toMatchObject({ cantidad: 3, precioUnitario: 1000, descuentoMonto: 1000 });
    expect(boleta.detalle[0]).not.toHaveProperty('descuentoPorcentaje');

    // Devolver las tres de a una: 667 + 666 + 667 = los 2.000 que pagó (al neto, cada nota de crédito redondea la suya).
    const montos: number[] = [];
    for (let i = 0; i < 3; i++) {
      const dev = await devolver(r.cuerpo.id, [{ linea: 1, cantidad: 1 }]);
      expect(dev.estado, JSON.stringify(dev.cuerpo)).toBe(201);
      montos.push(dev.cuerpo.total);
    }
    expect(Math.abs(montos.reduce((a, b) => a + b) - 2000)).toBeLessThanOrEqual(2);
    expect((await sql(`SELECT sum(descuento_promocion)::int AS n FROM devolucion_lineas dl JOIN devoluciones d ON d.id = dl.devolucion_id WHERE d.venta_id = $1`, [r.cuerpo.id]))[0].n).toBe(1000);
    await sql(`UPDATE promociones SET activa = false WHERE id = $1`, [id]);
  });

  it('la lista del cliente gana a la de la sucursal; la factura, su asiento y el margen usan el precio de la lista', async () => {
    const [mayorista] = await sql(`INSERT INTO listas_precios (tenant_id, nombre, ajuste_porcentaje, redondeo) VALUES ($1, 'Mayorista', -10, 10) RETURNING id`, [tenantId]);
    const [local] = await sql(`INSERT INTO listas_precios (tenant_id, nombre, ajuste_porcentaje) VALUES ($1, 'Local caro', 20) RETURNING id`, [tenantId]);
    await sql(`INSERT INTO lista_precio_productos (tenant_id, lista_id, producto_id, precio) VALUES ($1, $2, $3, 5000)`, [tenantId, mayorista.id, p.vino]);
    await sql(`UPDATE clientes SET lista_precio_id = $2 WHERE id = $1`, [clienteId, mayorista.id]);
    await sql(`UPDATE sucursales SET lista_precio_id = $2 WHERE id = $1`, [sucursalId, local.id]);

    const sinCliente = await vender([{ productoId: p.agua, cantidad: 1 }], 840);
    expect(sinCliente.cuerpo.lineas[0]).toMatchObject({ precioBase: 700, precioUnitario: 840 });

    // Mayorista: agua 700 - 10 % = 630; vino a 5.000 fijo. Neto 529 + 4.202 = 4.731; IVA 899.
    const r = await vender([{ productoId: p.agua, cantidad: 1 }, { productoId: p.vino, cantidad: 1 }], 5630, { tipoDocumento: 'factura', clienteId });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(r.cuerpo.lineas.map((l: any) => [l.precioBase, l.precioUnitario])).toEqual([[700, 630], [5990, 5000]]);
    expect(r.cuerpo.totales).toMatchObject({ neto: 4731, iva: 899, total: 5630 });
    expect((falsa.documentos.at(-1)!.cuerpo as any).idDoc).toEqual({ tipoDte: 33, fechaEmision: hoyEnChile(), formaPago: 1 });
    const asientos = (await ctx.http('GET', `/contabilidad/asientos?origen=venta&limite=50`, { token: t })).cuerpo.datos;
    expect(asientos.some((a: any) => a.glosa.includes(`Venta N° ${r.cuerpo.numero} `))).toBe(true);

    // Una lista inactiva deja de aplicarse, sin tener que quitarla del cliente.
    await sql(`UPDATE listas_precios SET activa = false`);
    expect((await vender([{ productoId: p.agua, cantidad: 1 }], 700, { clienteId })).cuerpo.lineas[0]).toMatchObject({ precioUnitario: 700 });
  });

  it('si el total que vio quien vende ya no es el mismo, avisa con el nuevo y no registra la venta', async () => {
    const antes = (await sql(`SELECT count(*)::int AS n FROM ventas`))[0].n;
    const r = await vender([{ productoId: p.agua, cantidad: 2 }], 1300, { totalMostrado: 1300 });
    expect(r.estado).toBe(409);
    expect(r.cuerpo).toMatchObject({ codigo: 'total_cambio', total: 1400 });
    expect(r.cuerpo.mensaje).toContain('$1.400');
    expect((await sql(`SELECT count(*)::int AS n FROM ventas`))[0].n).toBe(antes);
  });

  it('una promoción de una categoría vale en sus subcategorías; el tramo por cantidad cuenta todas las líneas', async () => {
    const [padre] = await sql(`INSERT INTO categorias (tenant_id, nombre) VALUES ($1, 'Bebestibles M1') RETURNING id`, [tenantId]);
    const [hija] = await sql(`INSERT INTO categorias (tenant_id, nombre, padre_id) VALUES ($1, 'Jugos M1', $2) RETURNING id`, [tenantId, padre.id]);
    await sql(`UPDATE productos SET categoria_id = $2 WHERE id = $1`, [p.jugo, hija.id]);
    const id = await promocion({ nombre: 'Bebestibles', tipo: 'porcentaje', porcentaje: 10, alcance: 'categorias' });
    await sql(`INSERT INTO promocion_categorias (tenant_id, promocion_id, categoria_id) VALUES ($1, $2, $3)`, [tenantId, id, padre.id]);
    await sql(`INSERT INTO precios_cantidad (tenant_id, producto_id, desde, precio) VALUES ($1, $2, 6, 600)`, [tenantId, p.agua]);
    const r = await vender([{ productoId: p.jugo, cantidad: 1 }, { productoId: p.agua, cantidad: 4 }, { productoId: p.agua, cantidad: 2 }], 1071 + 3600);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(r.cuerpo.lineas.map((l: any) => [l.precioUnitario, l.descuentoPromocion])).toEqual([[1190, 119], [600, 0], [600, 0]]);
    await sql(`UPDATE promociones SET activa = false WHERE id = $1`, [id]);
  });

  it('la cotización ofrece la promoción por unidad y la venta respeta ese precio aunque la promoción termine', async () => {
    const fija = await promocion({ nombre: 'Vino de la semana', tipo: 'precio_fijo', precio: 4990 }, [p.vino]);
    const nxm = await promocion({ nombre: '3x2 en cola', tipo: 'lleva_paga', lleva: 3, paga: 2 }, [p.cola]);
    const c = await ctx.http('POST', '/cotizaciones', { token: t, cuerpo: { cajaId, lineas: [{ productoId: p.vino, cantidad: 2 }, { productoId: p.cola, cantidad: 3 }] } });
    expect(c.estado, JSON.stringify(c.cuerpo)).toBe(201);
    expect(c.cuerpo.lineas).toMatchObject([
      { precioBase: 5990, precioUnitario: 4990, total: 9980, promocion: { nombre: 'Vino de la semana' } },
      { precioUnitario: 1000, total: 3000, promocion: null },
    ]);
    await sql(`UPDATE promociones SET activa = false WHERE id = ANY($1::uuid[])`, [[fija, nxm]]);
    const r = await vender([{ productoId: p.vino, cantidad: 2 }, { productoId: p.cola, cantidad: 3 }], 12980, { cotizacionId: c.cuerpo.id, totalMostrado: 12980 });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(r.cuerpo.lineas[0]).toMatchObject({ precioUnitario: 4990, descuentoPromocion: 0, promocion: { id: fija } });
  });

  it('una factura a crédito se informa al SII como crédito, con su vencimiento', async () => {
    await sql(`UPDATE clientes SET limite_credito = 1000000, dias_credito = 30 WHERE id = $1`, [clienteId]);
    const r = await vender([{ productoId: p.vino, cantidad: 1 }], 0, { tipoDocumento: 'factura', clienteId, condicion: 'credito' });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect((falsa.documentos.at(-1)!.cuerpo as any).idDoc).toEqual({ tipoDte: 33, fechaEmision: hoyEnChile(), formaPago: 2, fechaVencimiento: r.cuerpo.vencimiento });
  });

  it('el margen y el asiento de una devolución con promoción cuadran con el libro', async () => {
    const margen = (await ctx.http('GET', `/reportes/margen-productos?desde=${hoy}&hasta=${hoy}&limite=100`, { token: t })).cuerpo;
    const netoVentas = (await sql(`SELECT sum(neto + exento)::bigint AS n FROM ventas WHERE estado = 'pagada'`))[0].n;
    const netoDevuelto = (await sql(`SELECT sum(total)::bigint AS n FROM devolucion_lineas`))[0].n;
    expect(margen.totales.venta).toBe(Number(netoVentas) - Number(netoDevuelto));
    const descuadre = (await sql(`SELECT sum(debe - haber)::bigint AS n FROM asiento_lineas`))[0].n;
    expect(Number(descuadre)).toBe(0);
  });
});
