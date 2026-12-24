import { randomUUID } from 'node:crypto';
import { calcularCobro, calcularTotales, MedioPago } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

interface ProductoPrueba {
  id: string;
  precio: number;
  pesable: boolean;
}

/** Generador pseudoaleatorio con semilla, para que el turno sea siempre el mismo. */
function aleatorio(semilla: number) {
  let s = semilla;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

describe('POS: turnos y ventas', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let cajaId: string;
  const productos: ProductoPrueba[] = [];

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    cajaId = sucursales[0].cajas[0].id;
    const catalogo = [
      { nombre: 'Pan amasado', precio: 2490, tipo: 'pesable', unidad: 'KG' },
      { nombre: 'Bebida 1,5 L', precio: 1990 },
      { nombre: 'Leche entera 1 L', precio: 1090 },
      { nombre: 'Chicle', precio: 150 },
      { nombre: 'Queso laminado', precio: 12990, tipo: 'pesable', unidad: 'KG' },
    ];
    for (const p of catalogo) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo: p });
      await ctx.http('POST', '/stock/movimientos', {
        token: t,
        cuerpo: { productoId: r.cuerpo.id, sucursalId: sucursales[0].id, tipo: 'ingreso', cantidad: 1000, costoUnitario: Math.round(p.precio / 2) },
      });
      productos.push({ id: r.cuerpo.id, precio: p.precio, pesable: p.tipo === 'pesable' });
    }
  });
  afterAll(() => ctx.cerrar());

  const vender = (cuerpo: Record<string, unknown>, token = t) => ctx.http('POST', '/ventas', { token, cuerpo: { id: randomUUID(), cajaId, ...cuerpo } });
  const abrir = (fondoInicial: number, token = t) => ctx.http('POST', `/cajas/${cajaId}/turnos`, { token, cuerpo: { fondoInicial } });

  it('un turno de 200 ventas con pagos mixtos, ingresos y retiros cuadra al peso', async () => {
    const turno = await abrir(20000);
    expect(turno.estado).toBe(201);
    expect((await abrir(0)).estado).toBe(409);

    const azar = aleatorio(42);
    const esperado: Record<MedioPago, number> = { efectivo: 20000, debito: 0, credito: 0, transferencia: 0 };
    const vendido = new Map<string, number>();
    let totalVentas = 0;
    let redondeos = 0;

    for (let i = 0; i < 200; i++) {
      const lineas = Array.from({ length: 1 + Math.floor(azar() * 3) }, () => {
        const p = productos[Math.floor(azar() * productos.length)];
        const cantidad = p.pesable ? Math.round((0.1 + azar() * 1.5) * 1000) / 1000 : 1 + Math.floor(azar() * 4);
        return { p, cantidad };
      });
      const { total } = calcularTotales(lineas.map(({ p, cantidad }) => ({ cantidad, precioUnitario: p.precio })), 'boleta', 19);
      const pagos: { medio: MedioPago; monto: number; recibido?: number }[] = [];
      const forma = Math.floor(azar() * 4);
      let tarjeta = 0;
      if (forma === 1) pagos.push({ medio: 'debito', monto: (tarjeta = total) });
      if (forma === 2) pagos.push({ medio: 'credito', monto: (tarjeta = Math.floor(total / 2)) });
      if (forma === 3) pagos.push({ medio: 'transferencia', monto: (tarjeta = total) });
      const cobro = calcularCobro(total, tarjeta);
      if (cobro.efectivoACobrar > 0) {
        pagos.push({ medio: 'efectivo', monto: cobro.efectivoACobrar, recibido: Math.ceil(cobro.efectivoACobrar / 1000) * 1000 + (azar() < 0.3 ? 10000 : 0) });
      }

      const r = await vender({ lineas: lineas.map(({ p, cantidad }) => ({ productoId: p.id, cantidad })), pagos });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      expect(r.cuerpo.totales.total).toBe(total);
      expect(r.cuerpo.redondeo).toBe(cobro.redondeo);
      pagos.forEach((p) => (esperado[p.medio] += p.monto));
      lineas.forEach(({ p, cantidad }) => vendido.set(p.id, Math.round(((vendido.get(p.id) ?? 0) + cantidad) * 1000) / 1000));
      totalVentas += total;
      redondeos += cobro.redondeo;

      if (i === 80) {
        expect((await ctx.http('POST', `/turnos/${turno.cuerpo.id}/movimientos`, { token: t, cuerpo: { tipo: 'retiro', monto: 15000, motivo: 'Depósito al banco' } })).estado).toBe(201);
        esperado.efectivo -= 15000;
      }
      if (i === 120) {
        expect((await ctx.http('POST', `/turnos/${turno.cuerpo.id}/movimientos`, { token: t, cuerpo: { tipo: 'ingreso', monto: 5000, motivo: 'Sencillo' } })).estado).toBe(201);
        esperado.efectivo += 5000;
      }
    }

    const actual = await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t });
    expect(actual.cuerpo.turno).toMatchObject({ ventas: 200, esperado, totalVendido: totalVentas });

    const cierre = await ctx.http('POST', `/turnos/${turno.cuerpo.id}/cerrar`, { token: t, cuerpo: { declarado: esperado } });
    expect(cierre.estado).toBe(200);
    expect(cierre.cuerpo.diferencia).toBe(0);
    expect(cierre.cuerpo.porMedio.every((m: { diferencia: number }) => m.diferencia === 0)).toBe(true);
    expect(cierre.cuerpo.ventas).toEqual({ cantidad: 200, total: totalVentas, redondeo: redondeos });
    // Lo cobrado es el total de las ventas más el redondeo del efectivo.
    const cobrado = Object.values(esperado).reduce((a, b) => a + b, 0) - 20000 + 15000 - 5000;
    expect(cobrado).toBe(totalVentas + redondeos);

    // El stock bajó exactamente lo vendido y sigue siendo la suma de su kardex.
    for (const p of productos) {
      const detalle = (await ctx.http('GET', `/productos/${p.id}`, { token: t })).cuerpo;
      expect(detalle.stock).toBeCloseTo(1000 - (vendido.get(p.id) ?? 0), 3);
    }
    const descuadres = await ctx.db.tx(tenantId, (q) =>
      q(`SELECT 1 FROM stock s WHERE s.cantidad <> (SELECT sum(m.cantidad) FROM movimientos_stock m WHERE m.producto_id = s.producto_id AND m.sucursal_id = s.sucursal_id)`),
    );
    expect(descuadres).toEqual([]);

    expect((await vender({ lineas: [{ productoId: productos[1].id, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 1990 }] })).estado).toBe(409);
  }, 120_000);

  it('reenviar una venta no la duplica', async () => {
    await abrir(10000);
    const cuerpo = { id: randomUUID(), cajaId, lineas: [{ productoId: productos[1].id, cantidad: 2 }], pagos: [{ medio: 'efectivo', monto: 3980, recibido: 5000 }] };
    const primera = await ctx.http('POST', '/ventas', { token: t, cuerpo });
    const segunda = await ctx.http('POST', '/ventas', { token: t, cuerpo });
    expect(primera.cuerpo.numero).toBe(segunda.cuerpo.numero);
    expect(primera.cuerpo.pagos[0]).toMatchObject({ monto: 3980, recibido: 5000, vuelto: 1020 });
    const [{ n }] = await ctx.db.tx(tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM movimientos_stock WHERE origen_id = $1`, [cuerpo.id]));
    expect(n).toBe(1);
  });

  it('valida el efectivo redondeado, los pagos y el tope de descuento', async () => {
    const bebida = productos[1].id;
    const chicle = productos[3].id;
    // 3 chicles = $450: en efectivo se cobran $450; 1 bebida + 1 chicle = $2.140.
    let r = await vender({ lineas: [{ productoId: bebida, cantidad: 1 }, { productoId: chicle, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 2145 }] });
    expect(r.estado).toBe(400);
    expect(r.cuerpo.mensaje).toBe('El pago en efectivo debe ser de $2.140 (redondeado a $10)');
    r = await vender({ lineas: [{ productoId: bebida, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 5000 }] });
    expect(r.cuerpo.mensaje).toMatch(/superan el total/);
    r = await vender({ lineas: [{ productoId: bebida, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 1000 }] });
    expect(r.cuerpo.mensaje).toBe('Falta pagar $990');
    r = await vender({ lineas: [{ productoId: bebida, cantidad: 1.5 }], pagos: [{ medio: 'debito', monto: 2985 }] });
    expect(r.cuerpo.mensaje).toMatch(/se vende por unidades/);

    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const conDescuento = (pct: number) => ({
      lineas: [{ productoId: bebida, cantidad: 1, descuentoPorcentaje: pct }],
      pagos: [{ medio: 'debito', monto: 1990 - Math.round((1990 * pct) / 100) }],
    });
    expect((await vender(conDescuento(10), cajero.tokens.accessToken)).estado).toBe(201);
    const sobreTope = await vender(conDescuento(20), cajero.tokens.accessToken);
    expect(sobreTope.estado).toBe(403);
    expect(sobreTope.cuerpo.mensaje).toMatch(/tope de 10 %/);
    expect((await vender(conDescuento(20), encargado.tokens.accessToken)).estado).toBe(201);
  });

  it('el cierre es ciego para el cajero y muestra la diferencia al cerrar', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const tc = cajero.tokens.accessToken;
    const actual = await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: tc });
    expect(actual.cuerpo.turno).not.toHaveProperty('esperado');
    expect(actual.cuerpo.turno).not.toHaveProperty('totalVendido');
    expect((await ctx.http('POST', `/turnos/${actual.cuerpo.turno.id}/movimientos`, { token: tc, cuerpo: { tipo: 'retiro', monto: 1000, motivo: 'Prueba' } })).estado).toBe(403);
    expect((await ctx.http('POST', `/turnos/${actual.cuerpo.turno.id}/movimientos`, { token: t, cuerpo: { tipo: 'retiro', monto: 99_999_999, motivo: 'Demasiado' } })).estado).toBe(400);

    const informeDueno = (await ctx.http('GET', `/turnos/${actual.cuerpo.turno.id}/informe`, { token: t })).cuerpo;
    const efectivo = informeDueno.porMedio.find((m: { medio: string }) => m.medio === 'efectivo').esperado;
    const cierre = await ctx.http('POST', `/turnos/${actual.cuerpo.turno.id}/cerrar`, {
      token: tc,
      cuerpo: { declarado: { efectivo: efectivo - 500, debito: informeDueno.porMedio[1].esperado, credito: 0, transferencia: 0 } },
    });
    expect(cierre.estado).toBe(200);
    expect(cierre.cuerpo.diferencia).toBe(-500);
    expect((await ctx.http('GET', `/turnos/${actual.cuerpo.turno.id}/informe`, { token: tc })).estado).toBe(403);
  });
});
