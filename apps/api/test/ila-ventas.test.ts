import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { calcularF29, EntradaF29, IlaF29, montoDe } from '../src/impuestos/f29';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

const HOY = hoyEnChile();
const PERIODO = HOY.slice(0, 7);

/** La factura a quien compra para revender lleva el impuesto a las bebidas (ILA), y el F29 lo declara con su crédito. */
describe('ILA de las ventas a otros comerciantes', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let sucursalId: string;
  let cajaId: string;
  let revendedor: string;
  let bar: string;
  let facturaId: string;
  const p: Record<string, string> = {};
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'GET', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await pedir(metodo, ruta, cuerpo);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
    return r.cuerpo;
  };
  const vender = (monto: number, extra: Record<string, unknown> = {}, lineas = [{ productoId: p.pisco, cantidad: 4 }]) =>
    ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas, pagos: [{ medio: 'transferencia', monto }], ...extra });
  const saldos = async (origen: string, id?: string) => {
    const { rows } = await ctx.db.pg.query<{ nombre: string; saldo: string }>(
      `SELECT c.nombre, sum(l.debe - l.haber) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND ($2::text IS NULL OR a.origen_id = $2) GROUP BY c.nombre HAVING sum(l.debe - l.haber) <> 0`, [origen, id ?? null]);
    return Object.fromEntries(rows.map((f) => [f.nombre, Number(f.saldo)]));
  };
  const montos = (d: any, ...codigos: number[]) => codigos.map((c) => montoDe(d.lineas, c));
  const conClave = (d: any, clave: string) => d.lineas.find((l: any) => l.clave === clave);
  const f29 = (accion: string, cuerpo: unknown = {}) => ok('POST', `/impuestos/f29/${PERIODO}/${accion}`, cuerpo);

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    t = (await registrarEmpresa(ctx, { razonSocial: 'Distribuidora Mixta SpA', rubro: 'botilleria' })).tokens.accessToken;
    await ok('PATCH', '/empresa', { giro: 'Botillería' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' });
    await ok('POST', '/facturacion/conectar');
    const [suc] = await ok('GET', '/sucursales');
    sucursalId = suc.id;
    cajaId = suc.cajas[0].id;
    p.pisco = (await ok('POST', '/productos', { nombre: 'Pisco', precio: 1190, codigoImpuestoAdicional: 24 })).id;
    p.vaso = (await ok('POST', '/productos', { nombre: 'Vaso', precio: 1190 })).id;
    p.pack = (await ok('POST', '/productos', { nombre: 'Pack de pisco', precio: 2380, tipo: 'pack', packDe: p.pisco, packCantidad: 2 })).id;
    const cliente = { giro: 'Botillería', direccion: 'Calle 2', comuna: 'Talca', ciudad: 'Talca' };
    revendedor = (await ok('POST', '/clientes', { ...cliente, rut: '76.086.428-5', razonSocial: 'Botillería Norte SpA' })).id;
    bar = (await ok('POST', '/clientes', { ...cliente, rut: '77.111.222-6', razonSocial: 'Oficina Ltda.' })).id;
    expect(await ok('PATCH', `/clientes/${revendedor}`, { revende: true })).toMatchObject({ revende: true });
    await ok('PUT', `/cobranza/clientes/${revendedor}/credito`, { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false });
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
    const prov = await ok('POST', '/proveedores', { rut: '96.509.660-4', razonSocial: 'Licores S.A.' });
    const c = await ok('POST', '/compras', {
      proveedorId: prov.id, tipo: 'factura', folio: 1, fechaEmision: HOY, sucursalId, impuestoCosto: 1890, lineas: [{ descripcion: 'Pisco', productoId: p.pisco, cantidad: 10, costoUnitario: 600 }],
    });
    await ok('POST', `/compras/${c.id}/aceptar`);
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('la factura a quien revende suma el impuesto, también en un pack; la boleta no', async () => {
    const { contexto } = await ok('GET', `/precios/vigentes?sucursalId=${sucursalId}&clienteId=${revendedor}`);
    expect(contexto.impuestos).toEqual({ [p.pisco]: { codigo: 24, tasa: 31.5 }, [p.pack]: { codigo: 24, tasa: 31.5 } });
    expect((await ok('GET', `/precios/vigentes?sucursalId=${sucursalId}&clienteId=${bar}`)).contexto.impuestos).toEqual({});

    const v = await vender(7210, { tipoDocumento: 'factura', clienteId: revendedor }, [{ productoId: p.pisco, cantidad: 2 }, { productoId: p.pack, cantidad: 1 }, { productoId: p.vaso, cantidad: 1 }]);
    facturaId = v.id;
    expect(v.totales).toMatchObject({ neto: 5000, iva: 950, impuestoAdicional: 1260, total: 7210 });
    expect(falsa.documentos.at(-1)!.cuerpo.impuestosAdicionales).toEqual([{ codigo: 24, tasa: 31.5, monto: 1260 }]);
    expect(await saldos('venta', v.id)).toMatchObject({ 'ILA por pagar': -1260, 'IVA débito fiscal': -950 });

    const boleta = await vender(4760, { clienteId: revendedor });
    expect(boleta.totales).toMatchObject({ impuestoAdicional: 0, total: 4760 });
    expect(falsa.documentos.at(-1)!.cuerpo.impuestosAdicionales).toBeUndefined();
  });

  it('el F29 declara el débito y el crédito en proporción a lo vendido a otros comerciantes', async () => {
    const d = await f29('calcular');
    expect(montos(d, 577, 546, 602, 575, 576, 603, 506, 507)).toEqual([1260, 0, 1260, 1890, 945, 945, 315, 0]);
    expect(conClave(d, 'ila_porcentaje')).toMatchObject({ monto: 50, origen: { tipo: 'calculo' } });
    // El total suma el ILA, y el IVA débito no lo incluye.
    expect(montos(d, 502)).toEqual([950]);
    expect(montoDe(d.lineas, 91)).toBe(montoDe(d.lineas, 89) + 315 + montoDe(d.lineas, 62));
    expect(d.advertencias.join()).toContain('(ILA) y su crédito deben validarlos');
    expect((await ok('GET', `/impuestos/libros/ventas?periodo=${PERIODO}`)).totales).toMatchObject({ otrosImpuestos: 1260 });
  });

  it('el porcentaje y el remanente se pueden ingresar a mano', async () => {
    let d = await ok('PUT', `/impuestos/f29/${PERIODO}/ila`, { proporcion: 40, remanente: 100 });
    expect(montos(d, 576, 508, 603, 506)).toEqual([756, 100, 856, 404]);
    d = await f29('calcular');
    expect(conClave(d, 'ila_porcentaje')).toMatchObject({ monto: 40, origen: { tipo: 'manual' } });
    d = await ok('PUT', `/impuestos/f29/${PERIODO}/ila`, { proporcion: null, remanente: null });
    expect(montos(d, 576, 508, 506)).toEqual([945, 0, 315]);
  });

  it('la nota de crédito revierte el impuesto con que se vendió, aunque el cliente ya no revenda', async () => {
    await ok('PATCH', `/clientes/${revendedor}`, { revende: false });
    const dev = await ok('POST', `/ventas/${facturaId}/devoluciones`, { id: randomUUID(), cajaId, motivo: 'Una botella rota', medio: 'transferencia', lineas: [{ linea: 1, cantidad: 1 }] });
    expect(dev.total).toBe(1505);
    expect(falsa.documentos.at(-1)!.cuerpo).toMatchObject({ idDoc: { tipoDte: 61 }, impuestosAdicionales: [{ codigo: 24, tasa: 31.5, monto: 315 }] });
    expect(await saldos('devolucion', dev.id)).toMatchObject({ 'ILA por pagar': 315, 'IVA débito fiscal': 190 });
    await ok('PATCH', `/clientes/${revendedor}`, { revende: true });
    const d = await f29('calcular');
    // Vendido con ILA: 3.000 de 7.000 netos.
    expect(conClave(d, 'ila_porcentaje').monto).toBe(42.9);
    expect(montos(d, 509, 546, 602, 576, 506)).toEqual([190, 315, 945, 811, 134]);
  });

  it('al presentar, el crédito rebaja el costo de ventas; al rectificar, se reversa y se rehace', async () => {
    await f29('presentar', { folio: 111, fecha: HOY });
    expect(await saldos('ila_credito')).toEqual({ 'ILA por pagar': 811, 'Costo de ventas': -811 });
    await f29('rectificar');
    await ok('PUT', `/impuestos/f29/${PERIODO}/ila`, { proporcion: 40, remanente: null });
    await f29('presentar', { folio: 112, fecha: HOY });
    expect(await saldos('ila_credito')).toEqual({ 'ILA por pagar': 756, 'Costo de ventas': -756 });
    const banco = (await ok('GET', '/tesoreria/cuentas')).datos[0];
    const d = await ok('GET', `/impuestos/f29/${PERIODO}`);
    await f29('pagar', { fecha: HOY, monto: montoDe(d.lineas, 91), cuentaTesoreriaId: banco.id });
    expect(await saldos('pago_f29')).toMatchObject({ 'ILA por pagar': 189 });
    // Cobrado 945 − crédito 756 − pagado 189: la cuenta queda en cero.
    const { rows } = await ctx.db.pg.query<{ saldo: string }>(`SELECT sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE c.nombre = 'ILA por pagar'`);
    expect(Number(rows[0].saldo)).toBe(0);
  });

  it('un pedido, su guía y su factura llevan el mismo impuesto', async () => {
    const base = { sucursalId, clienteId: revendedor, lineas: [{ productoId: p.pisco, cantidad: 2 }] };
    const ped = await ok('POST', '/pedidos', { ...base, id: randomUUID() });
    expect(ped.totales).toMatchObject({ neto: 2000, iva: 380, impuestoAdicional: 630, total: 3010 });
    await ok('POST', `/pedidos/${ped.id}/confirmar`, {});
    const g = await ok('POST', `/pedidos/${ped.id}/despachar`, {
      id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], destino: { direccion: 'Calle 2', comuna: 'Talca' },
      transporte: { categoria: 'autogestionado', transportista: { rut: '76.086.428-5' }, chofer: { rut: '12.345.678-5', nombre: 'Juan Pérez' }, patente: 'BCDF12', fechaSalida: HOY, horaSalida: '23:59' },
    });
    expect(g.totales).toMatchObject({ impuestoAdicional: 315, total: 1505 });
    expect(falsa.documentos.at(-1)!.cuerpo).toMatchObject({ idDoc: { tipoDte: 52 }, impuestosAdicionales: [{ codigo: 24, monto: 315 }] });
    const deGuia = await ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.id] });
    expect(deGuia.totales).toMatchObject({ impuestoAdicional: 315, total: 1505 });
    const directa = await ok('POST', `/pedidos/${ped.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }] });
    expect(directa).toMatchObject({ totales: { impuestoAdicional: 315, total: 1505 }, saldo: 1505 });
    const cot = await ok('POST', '/cotizaciones', { cajaId, tipoDocumento: 'factura', clienteId: revendedor, lineas: base.lineas });
    expect(cot.totales).toMatchObject({ impuestoAdicional: 630, total: 3010 });
  });

  it('los códigos del F29 se configuran: sin ellos el impuesto no se cobra, y no se repiten', async () => {
    const guardar = (codigo: number, f: unknown) => pedir('PUT', `/impuestos/adicionales/${codigo}`, { nombre: 'Licores', tratamiento: 'costo', activo: true, f29: f });
    expect((await guardar(24, { debito: 32, compras: 575, credito: 576 })).estado).toBe(409);
    expect((await guardar(24, { debito: 89, compras: 575, credito: 576 })).estado).toBe(409);
    expect((await guardar(24, { debito: 577, compras: 577, credito: 576 })).estado).toBe(400);
    expect((await guardar(24, null)).estado).toBe(200);
    expect((await ok('GET', `/precios/vigentes?sucursalId=${sucursalId}&clienteId=${revendedor}`)).contexto.impuestos).toEqual({});
    const r = await guardar(24, { debito: 577, compras: 575, credito: 576 });
    expect(r.cuerpo.adicionales.find((a: any) => a.codigo === 24).f29).toEqual({ debito: 577, compras: 575, credito: 576 });
    // Editar sin indicar los códigos los conserva.
    const sinIndicar = await pedir('PUT', '/impuestos/adicionales/24', { nombre: 'Licores', tratamiento: 'costo', activo: true });
    expect(sinIndicar.cuerpo.adicionales.find((a: any) => a.codigo === 24).f29).not.toBeNull();
  });
});

describe('ILA en el F29: remanente y límite del crédito', () => {
  const ila = (extra: Partial<IlaF29>): IlaF29 => ({
    impuestos: [{ codigo: 24, nombre: 'Licores', f29: { debito: 577, compras: 575, credito: 576 } }, { codigo: 27, nombre: 'Bebidas', f29: { debito: 146, compras: 582, credito: 85 } }],
    compras: [
      { compraId: randomUUID(), tipo: 'factura', tipoDte: 33, folio: 1, codigo: 24, monto: 3000 },
      { compraId: randomUUID(), tipo: 'factura', tipoDte: 33, folio: 2, codigo: 27, monto: 1000 },
      { compraId: randomUUID(), tipo: 'nota_credito', tipoDte: 61, folio: 3, codigo: 24, monto: 200 },
    ],
    base: { afectas: 4000, total: 4000 }, remanenteAnterior: 0, proporcionManual: null, remanenteManual: null, ...extra,
  });
  const calcular = (i: IlaF29, conVentas = true) =>
    calcularF29({
      periodo: '2026-11', tasaPpm: 0, rubro: 'botilleria', compras: [], ila: i,
      ventas: conVentas
        ? [{ id: randomUUID(), tipo: 'documento', tipoDte: 33, folio: 1, neto: 4000, exento: 0, iva: 760, total: 6020, sinDocumento: false, documentoId: null, ventaId: null, adicionales: [{ codigo: 24, tasa: 31.5, base: 4000, monto: 1260 }] }]
        : [],
      remanente: { anterior: null, utmActual: 66660, utmAnterior: 66000, manual: null }, anticipo: { monto573: 0, remanenteManual: null, devolucion: null },
    } satisfies EntradaF29);
  const ver = (r: ReturnType<typeof calcular>, ...codigos: number[]) => codigos.map((c) => montoDe(r.lineas, c));

  it('quien vende solo a comerciantes deja remanente, y se reajusta al mes siguiente', () => {
    expect(ver(calcular(ila({})), 576, 85, 559, 603, 506, 507, 91)).toEqual([3000, 1000, 200, 3800, 0, 2540, 760]);
    expect(ver(calcular(ila({ remanenteAnterior: 1000, compras: [] })), 508, 603, 506)).toEqual([1010, 1010, 250]);
  });

  it('quien también vende a consumidores usa crédito solo hasta igualar sus débitos', () => {
    const r = calcular(ila({ base: { afectas: 4000, total: 5000 } }));
    expect(ver(r, 602, 603, 506, 507)).toEqual([1260, 1260, 0, 0]);
    expect(ver(r, 576, 85, 559)).toEqual([1065, 355, 160]);
  });

  it('sin ventas con ILA ni remanente no aparece', () => {
    expect(calcular(ila({}), false).lineas.some((l) => l.seccion === 'ila')).toBe(false);
  });
});
