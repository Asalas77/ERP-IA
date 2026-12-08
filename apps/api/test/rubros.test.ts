import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** La venta típica de cada rubro, de principio a fin (criterio de listo del hito 4). */
describe('Rubros', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  async function empresa(rubro: string) {
    const d = await registrarEmpresa(ctx, { rubro });
    const t = d.tokens.accessToken;
    const [sucursal] = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    const caja = sucursal.cajas[0];
    const categorias: { id: string; nombre: string; estacion: string | null }[] = (await ctx.http('GET', '/categorias', { token: t })).cuerpo;
    const producto = async (cuerpo: Record<string, unknown>, stock = 0) => {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      if (stock) await ctx.http('POST', '/stock/movimientos', { token: t, cuerpo: { productoId: r.cuerpo.id, sucursalId: sucursal.id, tipo: 'ingreso', cantidad: stock, costoUnitario: 100 } });
      return r.cuerpo.id as string;
    };
    expect((await ctx.http('POST', `/cajas/${caja.id}/turnos`, { token: t, cuerpo: { fondoInicial: 10000 } })).estado).toBe(201);
    const vender = (cuerpo: Record<string, unknown>, token = t) => ctx.http('POST', '/ventas', { token, cuerpo: { id: randomUUID(), cajaId: caja.id, ...cuerpo } });
    return { ...d, t, sucursal, caja, categorias, producto, vender };
  }
  const efectivo = (total: number) => [{ medio: 'efectivo', monto: calcularCobro(total, 0).efectivoACobrar, recibido: 50000 }];

  describe('restaurante', () => {
    it('nace con su preset: modo restaurante, estaciones de comanda y modificadores de ejemplo', async () => {
      const e = await empresa('restaurante');
      expect(e.caja.modoPos).toBe('restaurante');
      expect(e.categorias.map((c) => [c.nombre, c.estacion])).toEqual([['Platos', 'cocina'], ['Bebidas', 'bar'], ['Postres', 'cocina'], ['Insumos', null]]);
      const grupos = (await ctx.http('GET', '/modificadores', { token: e.t })).cuerpo;
      expect(grupos.map((g: any) => g.nombre).sort()).toEqual(['Agregados', 'Punto de la carne', 'Sin']);
    });

    it('vende con modificadores y propina, numera el pedido y manda las comandas a cocina y bar', async () => {
      const e = await empresa('restaurante');
      const grupos: any[] = (await ctx.http('GET', '/modificadores', { token: e.t })).cuerpo;
      const punto = grupos.find((g) => g.nombre === 'Punto de la carne');
      const agregados = grupos.find((g) => g.nombre === 'Agregados');
      const platos = e.categorias.find((c) => c.nombre === 'Platos')!.id;
      const bebidas = e.categorias.find((c) => c.nombre === 'Bebidas')!.id;
      const hamburguesa = await e.producto({ nombre: 'Hamburguesa clásica', precio: 7990, tipo: 'servicio', categoriaId: platos, gruposModificadores: [punto.id, agregados.id] });
      const limonada = await e.producto({ nombre: 'Limonada', precio: 2500, tipo: 'servicio', categoriaId: bebidas });
      const ficha = (await ctx.http('GET', `/productos/${hamburguesa}`, { token: e.t })).cuerpo;
      expect(ficha.gruposModificadores).toEqual([punto.id, agregados.id]);

      const aPunto = punto.opciones.find((o: any) => o.nombre === 'A punto').id;
      const palta = agregados.opciones.find((o: any) => o.nombre === 'Palta').id;
      // El punto es obligatorio, y una opción de otro grupo no corresponde.
      expect((await e.vender({ lineas: [{ productoId: hamburguesa, cantidad: 1 }], pagos: efectivo(7990) })).cuerpo.mensaje).toMatch(/punto de la carne/i);
      const sin = grupos.find((g) => g.nombre === 'Sin').opciones[0].id;
      expect((await e.vender({ lineas: [{ productoId: hamburguesa, cantidad: 1, modificadores: [aPunto, sin] }], pagos: efectivo(7990) })).estado).toBe(400);
      expect((await e.vender({ lineas: [{ productoId: limonada, cantidad: 1, modificadores: [aPunto] }], pagos: efectivo(2500) })).estado).toBe(400);

      // 2 hamburguesas con palta (7.990 + 1.000) y una limonada: 20.480, más 10 % de propina.
      const total = 2 * 8990 + 2500;
      const propina = 2048;
      const r = await e.vender({
        lineas: [
          { productoId: hamburguesa, cantidad: 2, modificadores: [aPunto, palta], nota: 'Una sin pepinillos' },
          { productoId: limonada, cantidad: 1 },
        ],
        propina,
        pagos: efectivo(total + propina),
      });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      expect(r.cuerpo).toMatchObject({ pedido: 1, propina, totales: { total } });
      expect(r.cuerpo.lineas[0]).toMatchObject({ descripcion: 'Hamburguesa clásica (A punto, Palta)', precioUnitario: 8990, nota: 'Una sin pepinillos' });
      expect(r.cuerpo.comandas).toEqual([
        { estacion: 'bar', lineas: [{ descripcion: 'Limonada', cantidad: 1, modificadores: [], nota: null }] },
        { estacion: 'cocina', lineas: [{ descripcion: 'Hamburguesa clásica', cantidad: 2, modificadores: ['A punto', 'Palta'], nota: 'Una sin pepinillos' }] },
      ]);
      expect(r.cuerpo.totalCobrado).toBe(calcularCobro(total + propina, 0).efectivoACobrar);

      const segunda = await e.vender({ lineas: [{ productoId: limonada, cantidad: 2 }], pagos: [{ medio: 'debito', monto: 5000 }] });
      expect(segunda.cuerpo.pedido).toBe(2);

      const cocina = await ctx.http('GET', `/comandas?sucursalId=${e.sucursal.id}&estacion=cocina`, { token: e.t });
      expect(cocina.cuerpo).toHaveLength(1);
      const bar = (await ctx.http('GET', `/comandas?sucursalId=${e.sucursal.id}&estacion=bar`, { token: e.t })).cuerpo;
      expect(bar.map((c: any) => [c.pedido, c.estado])).toEqual([[1, 'pendiente'], [2, 'pendiente']]);
      expect((await ctx.http('POST', `/comandas/${bar[0].id}/lista`, { token: e.t })).estado).toBe(200);
      const barDespues = (await ctx.http('GET', `/comandas?sucursalId=${e.sucursal.id}&estacion=bar`, { token: e.t })).cuerpo;
      expect(barDespues.map((c: any) => [c.pedido, c.estado])).toEqual([[2, 'pendiente'], [1, 'lista']]);

      // La propina no es venta, pero está en la caja: el turno la informa aparte y la espera en el efectivo.
      const informe = (await ctx.http('GET', `/turnos/${r.cuerpo.turnoId}/informe`, { token: e.t })).cuerpo;
      expect(informe.propinas).toBe(propina);
      expect(informe.ventas.total).toBe(total + 5000);
      expect(informe.porMedio.find((m: any) => m.medio === 'efectivo').esperado).toBe(10000 + r.cuerpo.totalCobrado);
    });

    it('administra grupos de modificadores sin perder las opciones vendidas', async () => {
      const e = await empresa('restaurante');
      const creado = await ctx.http('POST', '/modificadores', {
        token: e.t,
        cuerpo: { nombre: 'Salsas', maximo: 2, opciones: [{ nombre: 'Ketchup' }, { nombre: 'Mostaza' }, { nombre: 'Ají', precioExtra: 300 }] },
      });
      expect(creado.estado).toBe(201);
      expect((await ctx.http('POST', '/modificadores', { token: e.t, cuerpo: { nombre: 'salsas', opciones: [{ nombre: 'X' }] } })).estado).toBe(400);
      const [ketchup] = creado.cuerpo.opciones;
      const editado = await ctx.http('PATCH', `/modificadores/${creado.cuerpo.id}`, { token: e.t, cuerpo: { opciones: [{ id: ketchup.id, nombre: 'Kétchup' }, { nombre: 'Mayo casera', precioExtra: 500 }] } });
      expect(editado.cuerpo.opciones.map((o: any) => [o.nombre, o.activo])).toEqual([['Kétchup', true], ['Mayo casera', true], ['Mostaza', false], ['Ají', false]]);
      const cajero = await invitar(ctx, e.t, { rol: 'Cajero' });
      expect((await ctx.http('POST', '/modificadores', { token: cajero.tokens.accessToken, cuerpo: { nombre: 'Otro', opciones: [{ nombre: 'X' }] } })).estado).toBe(403);
    });
  });

  describe('ferretería', () => {
    it('cotiza en el mesón y vende la cotización con sus precios, aunque el precio haya cambiado', async () => {
      const e = await empresa('ferreteria');
      expect(e.caja.modoPos).toBe('meson');
      const cable = await e.producto({ nombre: 'Cable eléctrico 2,5 mm', precio: 890, unidad: 'MT', tipo: 'pesable', ubicacion: 'Pasillo 3' }, 500);
      const taladro = await e.producto({ nombre: 'Taladro percutor 650 W', precio: 39990 }, 5);
      const cliente = (
        await ctx.http('POST', '/clientes', {
          token: e.t,
          cuerpo: { rut: '77.777.777-7', razonSocial: 'Constructora Prueba Ltda', giro: 'Construcción', direccion: 'Calle Obra 45', comuna: 'Maipú', ciudad: 'Santiago' },
        })
      ).cuerpo;

      const cotizacion = await ctx.http('POST', '/cotizaciones', {
        token: e.t,
        cuerpo: {
          cajaId: e.caja.id, tipoDocumento: 'factura', clienteId: cliente.id, validaDias: 10, nota: 'Retira en bodega',
          lineas: [{ productoId: cable, cantidad: 25.5, descuentoPorcentaje: 5 }, { productoId: taladro, cantidad: 1 }],
        },
      });
      expect(cotizacion.estado, JSON.stringify(cotizacion.cuerpo)).toBe(201);
      expect(cotizacion.cuerpo).toMatchObject({ numero: 1, estado: 'vigente', cliente: { razonSocial: 'Constructora Prueba Ltda' } });
      // La vigencia es una fecha de Chile (AAAA-MM-DD), sin correrse por la zona horaria.
      const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
      const enDiez = new Date(`${hoy}T12:00:00Z`);
      enDiez.setUTCDate(enDiez.getUTCDate() + 10);
      expect(cotizacion.cuerpo.validaHasta).toBe(enDiez.toISOString().slice(0, 10));
      const totalCotizado = cotizacion.cuerpo.totales.total;
      expect((await ctx.http('GET', '/cotizaciones?estado=vigente', { token: e.t })).cuerpo.map((c: any) => c.numero)).toEqual([1]);

      // Sube el precio del cable: la cotización vigente mantiene el suyo.
      await ctx.http('PATCH', `/productos/${cable}`, { token: e.t, cuerpo: { precio: 990 } });
      const cajero = await invitar(ctx, e.t, { rol: 'Cajero' });
      const venta = await e.vender(
        {
          cotizacionId: cotizacion.cuerpo.id, tipoDocumento: 'factura', clienteId: cliente.id,
          lineas: [{ productoId: cable, cantidad: 25.5, descuentoPorcentaje: 5 }, { productoId: taladro, cantidad: 1 }],
          pagos: [{ medio: 'transferencia', monto: totalCotizado }],
        },
        cajero.tokens.accessToken,
      );
      expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(201);
      expect(venta.cuerpo.totales.total).toBe(totalCotizado);
      expect(venta.cuerpo.lineas[0]).toMatchObject({ precioUnitario: 890, cantidad: 25.5 });
      expect(venta.cuerpo.cotizacionId).toBe(cotizacion.cuerpo.id);

      const despues = (await ctx.http('GET', `/cotizaciones/${cotizacion.cuerpo.id}`, { token: e.t })).cuerpo;
      expect(despues).toMatchObject({ estado: 'vendida', venta: { id: venta.cuerpo.id } });
      // Una cotización se vende una sola vez.
      const otra = await e.vender({ cotizacionId: cotizacion.cuerpo.id, lineas: [{ productoId: taladro, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 39990 }] });
      expect(otra.estado).toBe(409);
      const stock = (await ctx.http('GET', `/productos/${cable}`, { token: e.t })).cuerpo.stock;
      expect(stock).toBe(474.5);
    });

    it('no vende una cotización vencida ni anulada, y el cajero no se salta su tope cotizando', async () => {
      const e = await empresa('ferreteria');
      const martillo = await e.producto({ nombre: 'Martillo carpintero', precio: 8990 }, 10);
      const cotizar = (cuerpo: Record<string, unknown>, token = e.t) =>
        ctx.http('POST', '/cotizaciones', { token, cuerpo: { cajaId: e.caja.id, lineas: [{ productoId: martillo, cantidad: 2 }], ...cuerpo } });
      const vencida = (await cotizar({ validaDias: 1 })).cuerpo;
      await ctx.db.tx(e.tenantId, (q) => q(`UPDATE cotizaciones SET valida_hasta = valida_hasta - 5 WHERE id = $1`, [vencida.id]));
      const venderla = (id: string) => e.vender({ cotizacionId: id, lineas: [{ productoId: martillo, cantidad: 2 }], pagos: [{ medio: 'debito', monto: 17980 }] });
      expect((await venderla(vencida.id)).cuerpo.mensaje).toMatch(/vencida/);

      const anulada = (await cotizar({})).cuerpo;
      expect((await ctx.http('POST', `/cotizaciones/${anulada.id}/anular`, { token: e.t })).cuerpo.estado).toBe('anulada');
      expect((await venderla(anulada.id)).estado).toBe(409);

      const cajero = await invitar(ctx, e.t, { rol: 'Cajero' });
      const sobreTope = await cotizar({ lineas: [{ productoId: martillo, cantidad: 1, descuentoPorcentaje: 50 }] }, cajero.tokens.accessToken);
      expect(sobreTope.estado).toBe(403);
    });
  });

  describe('botillería', () => {
    it('vende un six-pack con envases: descuenta 6 unidades del producto base y cobra los envases', async () => {
      const e = await empresa('botilleria');
      expect(e.caja.modoPos).toBe('rapido');
      const cervezas = e.categorias.find((c) => c.nombre === 'Cervezas')!.id;
      const envase = await e.producto({ nombre: 'Envase retornable 1 L', precio: 250 }, 100);
      const lata = await e.producto({ nombre: 'Cerveza lager 1 L retornable', precio: 1590, categoriaId: cervezas, esAlcohol: true, codigoImpuestoAdicional: 26, envaseId: envase }, 60);
      const pack = await e.producto({ nombre: 'Six-pack cerveza lager', precio: 8490, tipo: 'pack', packDe: lata, packCantidad: 6, categoriaId: cervezas, esAlcohol: true });
      const total = 8490 + 6 * 250;
      const r = await e.vender({ lineas: [{ productoId: pack, cantidad: 1 }, { productoId: envase, cantidad: 6 }], pagos: efectivo(total) });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      expect(r.cuerpo.totales.total).toBe(total);
      expect((await ctx.http('GET', `/productos/${lata}`, { token: e.t })).cuerpo.stock).toBe(54);
      expect((await ctx.http('GET', `/productos/${envase}`, { token: e.t })).cuerpo.stock).toBe(94);
    });
  });
});
