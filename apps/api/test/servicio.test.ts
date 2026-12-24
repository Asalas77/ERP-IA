import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';
import { empresaConBodegas } from './inventario-apoyo';

describe('servicio técnico', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof empresaConBodegas>>;
  let t: string;
  let manoDeObra: string;
  let carbones: string;
  let taladro: string;

  const http = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await http(metodo, ruta, cuerpo, token);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const recibir = (extra: object = {}) => ok('POST', '/servicio/ordenes', { sucursalId: e.a, contacto: 'Rosa Díaz', telefono: '+56 9 1111 2222', equipo: 'Taladro', problema: 'No enciende', ...extra });
  const lineas = (id: string, l: object[]) => http('PUT', `/servicio/ordenes/${id}/lineas`, { lineas: l });
  const accion = (id: string, ruta: string, cuerpo: object = {}) => http('POST', `/servicio/ordenes/${id}/${ruta}`, cuerpo);
  const venderCotizacion = async (cotizacionId: string) => {
    const c = await ok('GET', `/cotizaciones/${cotizacionId}`);
    return http('POST', '/ventas', {
      id: randomUUID(), cajaId: e.cajas[e.a], cotizacionId, lineas: c.lineas.map((l: any) => ({ productoId: l.productoId, cantidad: l.cantidad })),
      pagos: [{ medio: 'efectivo', monto: calcularCobro(c.totales.total, 0).efectivoACobrar }],
    });
  };
  const stock = async (p: string) => Number((await e.sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [p, e.a]))[0].cantidad);

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx, 'Taller de Prueba SpA');
    t = e.t;
    manoDeObra = (await ok('POST', '/productos', { nombre: 'Mano de obra', precio: 10_000, tipo: 'servicio' })).id;
    carbones = (await ok('POST', '/productos', { nombre: 'Juego de carbones', precio: 3_000 })).id;
    taladro = (await ok('POST', '/productos', { nombre: 'Taladro', precio: 50_000, controlSeries: true, garantiaMeses: 6 })).id;
    for (const [productoId, cantidad] of [[carbones, 20], [taladro, 5]] as const) {
      await ok('POST', '/stock/movimientos', { productoId, sucursalId: e.a, tipo: 'ingreso', cantidad, costoUnitario: 1_000 });
    }
  }, 120_000);
  afterAll(() => ctx?.cerrar());

  it('recibe, repara, cobra en la caja y entrega', async () => {
    const o = await recibir();
    expect(o).toMatchObject({ estado: 'recibida', cobro: 'sin_cobro', total: 0, contacto: 'Rosa Díaz' });
    const conLineas = await lineas(o.id, [{ productoId: manoDeObra, cantidad: 1, precio: 15_000 }, { productoId: carbones, cantidad: 2 }]);
    expect(conLineas.cuerpo).toMatchObject({ total: 21_000, cobro: 'por_enviar' });
    await ok('POST', `/servicio/ordenes/${o.id}/estado`, { estado: 'lista', nota: 'Se cambiaron los carbones' });
    expect((await accion(o.id, 'entregar', { resultado: 'reparado' })).estado).toBe(409);

    // Lo ofrecido se respeta aunque después suba el precio.
    await ok('PATCH', `/productos/${carbones}`, { precio: 4_000 });
    const enCaja = (await accion(o.id, 'cobro')).cuerpo;
    expect(enCaja).toMatchObject({ cobro: 'en_caja', total: 21_000 });
    expect((await lineas(o.id, [])).estado).toBe(409);
    expect((await accion(o.id, 'cobro')).estado).toBe(409);
    expect((await accion(o.id, 'entregar', { resultado: 'reparado' })).cuerpo.mensaje).toContain('Falta cobrar');

    const antes = await stock(carbones);
    const v = await venderCotizacion(enCaja.cotizacion.id);
    expect(v.estado, JSON.stringify(v.cuerpo)).toBeLessThan(300);
    expect(v.cuerpo.total ?? v.cuerpo.totales?.total).toBe(21_000);
    expect(await stock(carbones)).toBe(antes - 2);
    expect((await accion(o.id, 'anular', { motivo: 'Se arrepintió' })).estado).toBe(409);

    const fin = (await accion(o.id, 'entregar', { resultado: 'reparado' })).cuerpo;
    expect(fin).toMatchObject({ estado: 'entregada', cobro: 'cobrada', resultado: 'reparado', entregadaA: 'Rosa Díaz' });
    expect(fin.venta.numero).toBeGreaterThan(0);
    // Lo vendido no sale dos veces, y entregada ya no cambia.
    expect(await stock(carbones)).toBe(antes - 2);
    expect((await accion(o.id, 'entregar', { resultado: 'reparado' })).estado).toBe(409);
    expect((await http('PATCH', `/servicio/ordenes/${o.id}`, { problema: 'Otro' })).estado).toBe(409);
    await ok('PATCH', `/productos/${carbones}`, { precio: 3_000 });

    const { documentos } = await ok('GET', `/relacionados/${o.id}?tipo=orden_servicio`);
    expect(documentos.map((d: any) => d.tipo).sort()).toEqual(['cotizacion', 'orden_servicio', 'venta']);
  });

  it('en garantía no cobra: los repuestos salen al entregar, con su asiento', async () => {
    const venta = await ok('POST', '/ventas', {
      id: randomUUID(), cajaId: e.cajas[e.a], lineas: [{ productoId: taladro, cantidad: 1, series: ['TS-1'] }], pagos: [{ medio: 'efectivo', monto: 50_000 }],
    });
    const { datos: [serie] } = await ok('GET', '/inventario/series?buscar=TS-1');
    const o = await recibir({ serieId: serie.id, enGarantia: true });
    expect(o).toMatchObject({ numeroSerie: 'TS-1', enGarantia: true, serie: { ventaNumero: venta.numero, vigenteAlRecibir: true } });
    const antes = await stock(carbones);
    expect((await lineas(o.id, [{ productoId: carbones, cantidad: 1, cubre: 'garantia' }, { productoId: manoDeObra, cantidad: 1, cubre: 'garantia' }])).cuerpo).toMatchObject({ total: 0, cobro: 'sin_cobro' });
    expect((await accion(o.id, 'cobro')).estado).toBe(400);
    expect(await stock(carbones)).toBe(antes);
    const fin = (await accion(o.id, 'entregar', { resultado: 'reparado', entregadaA: 'Su hijo' })).cuerpo;
    expect(fin.lineas.map((l: any) => l.costo)).toEqual([1_000, null]);
    expect(fin.entregadaA).toBe('Su hijo');
    expect(await stock(carbones)).toBe(antes - 1);
    const [m] = await e.sql(`SELECT tipo, motivo FROM movimientos_stock WHERE producto_id = $1 ORDER BY id DESC LIMIT 1`, [carbones]);
    expect(m).toEqual({ tipo: 'merma', motivo: `Garantía, orden de servicio N° ${o.numero}` });
    expect((await ok('GET', `/servicio/ordenes?serieId=${serie.id}`)).total).toBe(1);
  });

  it('un equipo con número de serie no sale como repuesto en garantía', async () => {
    const o = await recibir();
    expect((await lineas(o.id, [{ productoId: taladro, cantidad: 1, cubre: 'garantia' }])).cuerpo.mensaje).toContain('número de serie');
  });

  it('solo la mano de obra lleva un precio propio, y nada se repite', async () => {
    const o = await recibir();
    expect((await lineas(o.id, [{ productoId: carbones, cantidad: 1, precio: 1 }])).estado).toBe(400);
    expect((await lineas(o.id, [{ productoId: carbones, cantidad: 1 }, { productoId: carbones, cantidad: 2 }])).estado).toBe(400);
    expect((await lineas(o.id, [{ productoId: carbones, cantidad: 1 }, { productoId: carbones, cantidad: 2, cubre: 'garantia' }])).cuerpo.total).toBe(3_000);
  });

  it('se retira de la caja para corregirla; una anulada no se vende', async () => {
    const o = await recibir();
    await lineas(o.id, [{ productoId: manoDeObra, cantidad: 1 }]);
    const primera = (await accion(o.id, 'cobro')).cuerpo.cotizacion;
    expect((await accion(o.id, 'cobro/retirar')).cuerpo).toMatchObject({ cobro: 'por_enviar', cotizacion: null });
    expect((await venderCotizacion(primera.id)).estado).toBe(409);
    expect((await accion(o.id, 'cobro/retirar')).estado).toBe(409);
    const segunda = (await accion(o.id, 'cobro')).cuerpo.cotizacion;
    expect((await accion(o.id, 'anular', { motivo: 'No aprobó el presupuesto' })).cuerpo.estado).toBe('anulada');
    expect((await venderCotizacion(segunda.id)).estado).toBe(409);
  });

  it('una enviada que venció se envía de nuevo y la anterior queda anulada', async () => {
    const o = await recibir();
    await lineas(o.id, [{ productoId: manoDeObra, cantidad: 1 }]);
    const primera = (await accion(o.id, 'cobro')).cuerpo.cotizacion;
    await e.sql(`UPDATE cotizaciones SET valida_hasta = valida_hasta - 60 WHERE id = $1`, [primera.id]);
    expect((await ok('GET', `/servicio/ordenes/${o.id}`)).cobro).toBe('por_enviar');
    expect((await accion(o.id, 'cobro')).cuerpo.cotizacion.id).not.toBe(primera.id);
    expect((await ok('GET', `/cotizaciones/${primera.id}`)).estado).toBe('anulada');
  });

  it('factura solo a un cliente con sus datos completos', async () => {
    const o = await recibir();
    await lineas(o.id, [{ productoId: manoDeObra, cantidad: 1 }]);
    expect((await accion(o.id, 'cobro', { tipoDocumento: 'factura' })).cuerpo.mensaje).toContain('elige el cliente');
  });

  it('busca, filtra atrasadas y olvida la serie si se escribe otra', async () => {
    const o = await recibir({ contacto: 'Único Contacto', comprometidaPara: sumarDias(hoyEnChile(), -1), numeroSerie: 'abc-9' });
    expect(o).toMatchObject({ atrasada: true, numeroSerie: 'ABC-9' });
    for (const f of ['buscar=único', `buscar=${o.numero}`, 'buscar=abc-9', 'atrasadas=true']) {
      expect((await ok('GET', `/servicio/ordenes?${encodeURI(f)}`)).datos.map((x: any) => x.id), f).toContain(o.id);
    }
    await ok('POST', `/servicio/ordenes/${o.id}/estado`, { estado: 'lista' });
    expect((await ok('GET', '/servicio/ordenes?atrasadas=true')).total).toBe(0);
    const { datos: [serie] } = await ok('GET', '/inventario/series?buscar=TS-1');
    expect((await ok('PATCH', `/servicio/ordenes/${o.id}`, { serieId: serie.id })).numeroSerie).toBe('TS-1');
    expect(await ok('PATCH', `/servicio/ordenes/${o.id}`, { numeroSerie: 'otra', comprometidaPara: null })).toMatchObject({ serie: null, numeroSerie: 'OTRA', comprometidaPara: null });
    expect((await http('PATCH', `/servicio/ordenes/${o.id}`, { comprometidaPara: '2026-02-30' })).estado).toBe(400);
    expect((await ok('GET', '/buscar?texto=TS-1')).some((r: any) => r.tipo === 'orden_servicio')).toBe(true);
  });

  it('pide el permiso, asigna solo a gente de la empresa y aísla entre empresas', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await http('GET', '/servicio/ordenes', undefined, cajero.tokens.accessToken)).estado).toBe(403);
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const o = await recibir();
    const personas = await ok('GET', '/servicio/tecnicos', undefined, encargado.tokens.accessToken);
    expect((await ok('PATCH', `/servicio/ordenes/${o.id}`, { tecnicoId: personas[0].id })).tecnico).toEqual(personas[0]);
    const otra = await registrarEmpresa(ctx);
    expect((await http('GET', `/servicio/ordenes/${o.id}`, undefined, otra.tokens.accessToken)).estado).toBe(404);
    const [{ id: ajeno }] = await ok('GET', '/servicio/tecnicos', undefined, otra.tokens.accessToken);
    expect((await http('PATCH', `/servicio/ordenes/${o.id}`, { tecnicoId: ajeno })).estado).toBe(400);
  });

  it('todo queda contabilizado', async () => {
    expect(await e.sinAsiento()).toBe(0);
  });
});
