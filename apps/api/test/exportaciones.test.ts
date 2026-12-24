import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finDeMes } from '../src/activos/depreciacion';
import { hoyEnChile } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

describe('exportaciones (hito C7.2)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let sucursalId: string;
  let vinoId: string;
  let clienteId: string;
  const hoy = hoyEnChile();
  const periodo = hoy.slice(0, 7);

  const llamar = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await llamar(metodo, ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const asientosDe = async (origen: string, origenId: string) => {
    const lista = (await ok('GET', `/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
    return Promise.all(lista.filter((a) => a.origenId === origenId && a.tipo !== 'reversa' && a.vigente).map((a) => ok('GET', `/contabilidad/asientos/${a.id}`)));
  };
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);
  const exportar = (extra: Record<string, unknown> = {}, cantidad = 12, precioUnitario = 8.5) =>
    llamar('POST', '/exportaciones', {
      clienteId, sucursalId, moneda: 'USD', lineas: [{ productoId: vinoId, cantidad, precioUnitario }], aduana: { puertoEmbarque: 906, puertoDesembarque: 141, totalBultos: 1 }, ...extra,
    });

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Viña Exportadora SpA' });
    t = d.tokens.accessToken;
    await ok('PATCH', '/empresa', { giro: 'Producción de vinos' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Ruta 5 km 200', comuna: 'Talca', ciudad: 'Talca', actecos: [110200] });
    expect((await llamar('POST', '/facturacion/conectar')).estado).toBe(200);
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    vinoId = (await ok('POST', '/productos', { nombre: 'Vino tinto reserva 750 ml', precio: 9990 })).id;
    await ok('POST', '/stock/movimientos', { sucursalId, productoId: vinoId, tipo: 'ingreso', cantidad: 100, costoUnitario: 3000 });
    await ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: hoy, valor: 950 }] });
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('tablas de Aduana y cliente extranjero sin RUT', async () => {
    const tablas = await ok('GET', '/exportacion/tablas');
    expect(tablas.paises.length).toBeGreaterThan(200);
    expect(tablas.paises).toEqual(expect.arrayContaining([{ codigo: 225, nombre: expect.stringMatching(/ESTADOS UNIDOS/) }]));
    expect(tablas.monedas).toEqual(expect.arrayContaining([expect.objectContaining({ codigo: 'USD' })]));

    expect((await llamar('POST', '/clientes', { extranjero: true, razonSocial: 'Sin país LLC' })).estado).toBe(400);
    expect((await llamar('POST', '/clientes', { extranjero: true, pais: 1234, razonSocial: 'País inválido' })).estado).toBe(400);
    const c = await ok('POST', '/clientes', { extranjero: true, pais: 225, identificadorFiscal: '12-3456789', razonSocial: 'Wine Imports LLC', direccion: '100 Main St', ciudad: 'Miami' });
    expect(c).toMatchObject({ rut: null, extranjero: true, pais: 225, paisNombre: expect.stringMatching(/ESTADOS UNIDOS/), identificadorFiscal: '12-3456789' });
    clienteId = c.id;
    // Un cliente chileno no recibe factura de exportación.
    const nacional = await ok('POST', '/clientes', { rut: '76.086.428-5', razonSocial: 'Distribuidora Local SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' });
    const mal = await llamar('POST', '/exportaciones', {
      clienteId: nacional.id, sucursalId, moneda: 'USD', lineas: [{ productoId: vinoId, cantidad: 1, precioUnitario: 1 }], aduana: { puertoEmbarque: 906, puertoDesembarque: 141 },
    });
    expect(mal.estado).toBe(400);
  });

  it('emite la factura de exportación en dólares, la contabiliza, la cobra con diferencia de cambio y va al F29 y al libro', async () => {
    expect((await exportar({ aduana: { puertoEmbarque: 9999, puertoDesembarque: 141 } })).estado).toBe(400);
    const r = await exportar();
    expect(r.estado).toBe(201);
    const v = r.cuerpo;
    expect(v).toMatchObject({
      estado: 'emitida', moneda: 'USD', tipoCambio: 950, totalOrigen: 102, total: 96900, saldoOrigen: 102, saldo: 96900, estadoCobro: 'pendiente', condicion: 'credito',
      documento: { tipoDte: 110, folio: 1, estado: 'emitido' },
      aduana: { clausula: { codigo: 5 }, via: { codigo: 1 }, puertoEmbarque: { codigo: 906 }, paisDestino: { codigo: 225 }, totalClausula: 102 },
    });
    expect(v.lineas).toEqual([expect.objectContaining({ cantidad: 12, precioUnitario: 8.5, totalOrigen: 102, total: 96900 })]);

    const enviado = falsa.documentos.find((d) => d.tipoDte === 110)!.cuerpo;
    expect(enviado.exportacion).toMatchObject({ moneda: 'DOLAR USA', tipoCambio: 950, extranjero: { numId: '12-3456789', nacionalidad: 225 } });
    expect(enviado.detalle[0]).toMatchObject({ precioUnitario: 8.5, exento: true });

    const [a] = await asientosDe('venta', v.id);
    expect(neto(a, '1.1.02.001')).toBe(96900);
    expect(a.lineas.find((l: any) => l.cuenta.codigo === '1.1.02.001')).toMatchObject({ moneda: 'USD', montoOrigen: 102, tipoCambio: 950 });
    expect(neto(a, '4.1.01.003')).toBe(-96900);
    expect(neto(a, '5.1.01.001')).toBe(36000);
    expect(cuadra(a)).toBe(true);
    const kardex = (await ok('GET', `/productos/${vinoId}/kardex`)).datos;
    expect(kardex[0]).toMatchObject({ tipo: 'venta', cantidad: -12, saldo: 88 });

    // En Cobranza con su moneda.
    const porCobrar = (await ok('GET', `/cobranza/ventas?clienteId=${clienteId}`)).datos;
    expect(porCobrar).toEqual([expect.objectContaining({ id: v.id, tipoDocumento: 'factura_exportacion', moneda: 'USD', saldoOrigen: 102, saldo: 96900 })]);

    // Se cobra a 960: ganancia de 1.020.
    expect((await llamar('POST', '/cobros', { clienteId, fecha: hoy, medio: 'efectivo', moneda: 'USD', tipoCambio: 960, montoOrigen: 102 })).estado).toBe(400);
    const cobro = await ok('POST', '/cobros', { clienteId, fecha: hoy, medio: 'transferencia', moneda: 'USD', tipoCambio: 960, montoOrigen: 102 });
    expect(cobro).toMatchObject({ moneda: 'USD', montoOrigen: 102, tipoCambio: 960, monto: 97920, montoRebajado: 96900, diferenciaCambio: 1020 });
    const [ac] = await asientosDe('cobro', cobro.id);
    expect(neto(ac, '1.1.01.003')).toBe(97920);
    expect(neto(ac, '1.1.02.001')).toBe(-96900);
    expect(neto(ac, '4.2.01.004')).toBe(-1020);
    expect(cuadra(ac)).toBe(true);
    const pagada = await ok('GET', `/exportaciones/${v.id}`);
    expect(pagada).toMatchObject({ saldoOrigen: 0, saldo: 0, estadoCobro: 'pagada' });
    expect(pagada.cobros).toEqual([expect.objectContaining({ montoOrigen: 102, monto: 97920, montoRebajado: 96900, diferenciaCambio: 1020 })]);

    // Emitida no se anula (requiere nota de crédito de exportación).
    expect((await llamar('POST', `/exportaciones/${v.id}/anular`, { motivo: 'Error' })).estado).toBe(409);

    const libro = await ok('GET', `/impuestos/libros/ventas?periodo=${periodo}`);
    expect(libro.secciones.find((s: any) => s.clave === 'exportaciones').documentos).toEqual([expect.objectContaining({ tipoDte: 110, folio: 1, exento: 96900, iva: 0, rut: '55555555-5' })]);
    const f29 = await ok('POST', `/impuestos/f29/${periodo}/calcular`);
    expect(f29.lineas.find((l: any) => l.codigo === 20)).toMatchObject({ monto: 96900, cantidad: 1, codigoCantidad: 585 });
    expect(f29.lineas.find((l: any) => l.codigo === 538).monto).toBe(0);
    expect(f29.lineas.find((l: any) => l.codigo === 563).monto).toBe(96900);
  });

  it('una exportación por emitir se anula, devuelve el stock y reversa el asiento; la pendiente entra al ajuste de cambio', async () => {
    falsa.fallarProximas(1);
    const v = (await exportar({}, 5, 10)).cuerpo;
    expect(v.documento).toMatchObject({ estado: 'por_emitir', folio: null });
    const anulada = await ok('POST', `/exportaciones/${v.id}/anular`, { motivo: 'El cliente canceló el pedido' });
    expect(anulada).toMatchObject({ estado: 'anulada', estadoCobro: null, anulacion: { motivo: 'El cliente canceló el pedido' } });
    expect(await asientosDe('venta', v.id)).toHaveLength(0);
    expect((await ok('GET', `/productos/${vinoId}/kardex`)).datos[0]).toMatchObject({ cantidad: 5, saldo: 88 });
    expect((await llamar('POST', `/exportaciones/${v.id}/anular`, { motivo: 'Otra vez' })).estado).toBe(409);

    // Una exportación por cobrar en dólares se ajusta al cierre del mes.
    const pendiente = (await exportar({}, 5, 10)).cuerpo;
    await ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: finDeMes(periodo), valor: 1000 }] });
    const dif = await ok('GET', `/contabilidad/diferencias-cambio/${periodo}`);
    expect(dif.partidas).toEqual([
      expect.objectContaining({ tipo: 'cliente', referencia: pendiente.id, enlace: `/exportaciones/${pendiente.id}`, saldoOrigen: 50, saldoPesos: 47500, objetivoPesos: 50000, ajuste: 2500, resultado: 2500 }),
    ]);
    expect((await ok('GET', '/exportaciones')).datos.map((x: any) => x.id)).toEqual([pendiente.id, v.id, expect.any(String)]);
  });

  it('al anular, un producto con lotes vuelve a los mismos de donde salió', async () => {
    const { id: conLotes } = await ok('POST', '/productos', { nombre: 'Vino por lotes', precio: 9990, controlLotes: true });
    const lotes = [{ codigo: 'A', vencimiento: '2040-01-31', cantidad: 3 }, { codigo: 'B', vencimiento: '2040-02-28', cantidad: 4 }];
    await ok('POST', '/stock/movimientos', { sucursalId, productoId: conLotes, tipo: 'ingreso', cantidad: 7, costoUnitario: 3000, lotes });
    const enLotes = async () => Object.fromEntries((await ok('GET', `/inventario/lotes?productoId=${conLotes}`)).sucursales[0].lotes.map((l: any) => [l.codigo, l.cantidad]));
    falsa.fallarProximas(1);
    const e = (await exportar({ lineas: [{ productoId: conLotes, cantidad: 5, precioUnitario: 10 }] })).cuerpo;
    expect(await enLotes()).toEqual({ B: 2 });
    await ok('POST', `/exportaciones/${e.id}/anular`, { motivo: 'El cliente canceló' });
    expect(await enLotes()).toEqual({ A: 3, B: 4 });
  });

  it('pide los números de serie, los lleva en el documento y al anular los devuelve; o se anotan después', async () => {
    const { id: bomba } = await ok('POST', '/productos', { nombre: 'Bomba de vino', precio: 500_000, controlSeries: true, garantiaMeses: 12 });
    await ok('POST', '/stock/movimientos', { sucursalId, productoId: bomba, tipo: 'ingreso', cantidad: 4, costoUnitario: 200_000 });
    await ok('POST', '/inventario/series', { productoId: bomba, sucursalId, numeros: ['X-1', 'X-2', 'X-3'] });
    const linea = (cantidad: number, series?: string[]) => ({ lineas: [{ productoId: bomba, cantidad, precioUnitario: 600, series }] });
    const estado = async (n: string) => (await ok('GET', `/inventario/series?buscar=${n}`)).datos[0]?.estado;

    expect(await exportar(linea(2, ['X-1']))).toMatchObject({ estado: 409, cuerpo: { codigo: 'faltan_series', productos: [{ productoId: bomba, minimo: 2 }] } });
    expect((await exportar(linea(1.5, ['X-1', 'X-2']))).estado).toBe(400);
    expect(await estado('X-1')).toBe('disponible');

    const r = await exportar(linea(2, ['X-1', 'x-2']));
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(r.cuerpo.lineas[0]).toMatchObject({ series: ['X-1', 'X-2'], seriesPorAnotar: 0 });
    expect(falsa.documentos.at(-1)!.cuerpo.detalle[0].descripcion).toBe('N° de serie: X-1, X-2');
    expect(await estado('X-1')).toBe('vendida');
    expect((await exportar(linea(1, ['X-1']))).estado).toBe(409);

    falsa.fallarProximas(1);
    const anulable = (await exportar(linea(1, ['X-3']))).cuerpo;
    await ok('POST', `/exportaciones/${anulable.id}/anular`, { motivo: 'El cliente canceló' });
    expect(await estado('X-3')).toBe('disponible');

    const despues = await exportar({ ...linea(1), seriesDespues: true });
    expect(despues.cuerpo.lineas[0]).toMatchObject({ series: [], seriesPorAnotar: 1 });
    await ok('POST', `/inventario/series/ventas/${despues.cuerpo.id}`, { linea: 1, series: ['X-3'] });
    expect((await ok('GET', `/exportaciones/${despues.cuerpo.id}`)).lineas[0]).toMatchObject({ series: ['X-3'], seriesPorAnotar: 0 });
  });
});
