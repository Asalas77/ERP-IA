import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PARAMETROS_INICIALES } from '@erpia/dominio';
import { hoyEnChile } from '../src/comun/fechas';
import { contarSinAsiento } from '../src/contabilidad/automaticos';
import { alertasGuias, alertasPedidos } from '../src/pedidos/alertas';
import { fechaDeFactura, plazoFactura } from '../src/pedidos/plazos';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';
import { dia, empresaConBodegas } from './inventario-apoyo';

describe('plazos para facturar guías (función pura)', () => {
  it('este mes, mes anterior hasta el día 10 y vencido', () => {
    expect(plazoFactura('2026-12', '2026-12-31', 10)).toMatchObject({ estado: 'este_mes', limite: '2027-01-10' });
    expect(plazoFactura('2026-12', '2027-01-05', 10)).toEqual({ estado: 'mes_anterior', finDeMes: '2026-12-31', limite: '2027-01-10', dias: 5 });
    expect(plazoFactura('2026-12', '2027-01-10', 10)).toMatchObject({ estado: 'mes_anterior', dias: 0 });
    expect(plazoFactura('2026-12', '2027-01-11', 10)).toMatchObject({ estado: 'vencido', dias: -1 });
    expect(plazoFactura('2028-02', '2028-03-01', 10).finDeMes).toBe('2028-02-29');
  });

  it('la fecha de la factura', () => {
    expect(fechaDeFactura('2026-12', '2026-12-20', 10, {})).toBe('2026-12-20');
    expect(fechaDeFactura('2026-12', '2027-01-10', 10, {})).toBe('2026-12-31');
    expect(fechaDeFactura('2026-12', '2027-01-10', 10, { fecha: 'hoy' })).toBe('2027-01-10');
    expect(() => fechaDeFactura('2026-12', '2027-01-11', 10, {})).toThrow(/venció el 10 de enero/);
    expect(() => fechaDeFactura('2026-12', '2027-01-11', 10, { fecha: 'mes_entrega', fueraDePlazo: true })).toThrow();
    expect(fechaDeFactura('2026-12', '2027-01-11', 10, { fueraDePlazo: true })).toBe('2027-01-11');
  });

  it('las alertas suben de gravedad desde el día 6 y cuando el plazo pasó', () => {
    const meses = [{ mes: '2026-12', guias: 4, total: 1_500_000 }];
    expect(alertasGuias(meses, '2027-01-05', PARAMETROS_INICIALES)).toMatchObject([{ clave: 'guias_por_facturar', gravedad: 'media', texto: 'Tienes hasta el 10 de enero para facturar 4 guías de diciembre ($1.500.000)' }]);
    expect(alertasGuias(meses, '2027-01-06', PARAMETROS_INICIALES)).toMatchObject([{ gravedad: 'alta' }]);
    expect(alertasGuias(meses, '2027-01-11', PARAMETROS_INICIALES)).toMatchObject([{ clave: 'guias_fuera_de_plazo', gravedad: 'alta' }]);
    expect(alertasGuias([], '2027-01-11', PARAMETROS_INICIALES)).toEqual([]);
  });
});

/** Una empresa lista para vender a otras empresas: productos con stock y costo, y clientes con datos para facturar. */
async function preparar(ctx: Contexto, o: { electronica: boolean; rubro?: string }) {
  const e = await registrarEmpresa(ctx, { rubro: o.rubro });
  let t = e.tokens.accessToken;
  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token?: string) => ctx.http(metodo, ruta, { token: token ?? t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await llamar(metodo, ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  await ok('PATCH', '/empresa', { giro: 'Distribuidora' });
  if (o.electronica) {
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [471100] });
    await ok('POST', '/facturacion/conectar');
  }
  const [su] = await ok('GET', '/sucursales');
  const sucursalId = su.id as string;
  const cajaId = su.cajas[0].id as string;
  const producto = async (nombre: string, precio: number, costo: number | null, extra: Record<string, unknown> = {}) => {
    const { id } = await ok('POST', '/productos', { nombre, precio, ...extra });
    if (costo !== null) await ok('POST', '/stock/movimientos', { productoId: id, sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: costo });
    return id as string;
  };
  const cliente = async (razonSocial = 'Restaurante Cliente SpA', credito = { limiteCredito: 10_000_000, diasCredito: 30 }) => {
    const { id } = await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial, giro: 'Restaurante', direccion: 'Av. Siempre 742', comuna: 'Providencia', ciudad: 'Santiago' });
    await ok('PUT', `/cobranza/clientes/${id}/credito`, { bloqueado: false, ...credito });
    return id as string;
  };
  const pedir = (clienteId: string, lineas: [productoId: string, cantidad: number, descuento?: number][], extra: Record<string, unknown> = {}) =>
    ok('POST', '/pedidos', { id: randomUUID(), sucursalId, clienteId, ...extra, lineas: lineas.map(([productoId, cantidad, d]) => ({ productoId, cantidad, descuentoPorcentaje: d ?? 0 })) });
  const confirmado = async (...a: Parameters<typeof pedir>) => ok('POST', `/pedidos/${(await pedir(...a)).id}/confirmar`, {});
  const transporte = () => ({ categoria: 'autogestionado', transportista: { rut: '76.086.428-5' }, chofer: { rut: '12.345.678-5', nombre: 'Juan Pérez' }, patente: 'bcdf-12', fechaSalida: hoyEnChile() });
  const cuerpoDespacho = (lineas: [linea: number, cantidad: number][], extra: Record<string, unknown> = {}) => ({
    id: randomUUID(), lineas: lineas.map(([linea, cantidad]) => ({ linea, cantidad })), destino: { direccion: 'Bodega 12', comuna: 'Maipú' }, ...(o.electronica ? { transporte: transporte() } : {}), ...extra,
  });
  const despachar = (pedidoId: string, lineas: [linea: number, cantidad: number][], extra?: Record<string, unknown>) => ok('POST', `/pedidos/${pedidoId}/despachar`, cuerpoDespacho(lineas, extra));
  const facturar = (despachoIds: string[], extra: Record<string, unknown> = {}) => ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds, ...extra });
  const stock = async (productoId: string) => Number((await sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [productoId, sucursalId]))[0]?.cantidad ?? 0);
  /** { código de cuenta: debe - haber } del asiento vigente de un hecho; nulo si no tiene. */
  const asiento = async (origen: string, id: string) => {
    const filas = await sql<{ codigo: string; neto: string }>(
      `SELECT c.codigo, sum(l.debe - l.haber) AS neto FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND a.origen_id = $2 AND a.vigente AND a.tipo <> 'reversa' GROUP BY 1 ORDER BY 1`,
      [origen, id],
    );
    return filas.length ? Object.fromEntries(filas.map((f) => [f.codigo, Number(f.neto)])) : null;
  };
  /** Saldo de una cuenta con todos sus asientos, también los reversados y sus reversas. */
  const saldo = async (codigo: string) =>
    Number((await sql(`SELECT COALESCE(sum(l.debe - l.haber), 0) AS s FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE c.tenant_id = $1 AND c.codigo = $2`, [e.tenantId, codigo]))[0].s);
  const sinAsiento = () => ctx.db.tx(e.tenantId, (q) => contarSinAsiento(q, '2000-01-01', '2100-01-01'));
  return {
    ...e, llamar, ok, sql, sucursalId, cajaId, producto, cliente, pedir, confirmado, transporte, cuerpoDespacho, despachar, facturar, stock, asiento, saldo, sinAsiento,
    token: () => t,
    /** Cambia el reloj de la API y vuelve a entrar, para que la sesión valga en esa fecha. */
    async viajar(fecha: string) {
      vi.setSystemTime(new Date(`${fecha}T15:00:00Z`));
      t = (await ctx.http('POST', '/auth/login', { cuerpo: { email: e.email, password: CLAVE } })).cuerpo.accessToken;
    },
  };
}
type Empresa = Awaited<ReturnType<typeof preparar>>;

const POR_FACTURAR = '1.1.04.005';
const CLIENTES = '1.1.02.001';

describe('venta a empresas con facturación electrónica', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let e: Empresa;
  let clienteId: string;
  let cerveza: string;
  let pack: string;
  let queso: string;
  let libro: string;

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    e = await preparar(ctx, { electronica: true });
    clienteId = await e.cliente();
    cerveza = await e.producto('Cerveza', 1190, 500);
    pack = await e.producto('Six-pack', 5950, null, { tipo: 'pack', packDe: cerveza, packCantidad: 6 });
    queso = await e.producto('Queso', 11900, 6000, { tipo: 'pesable', unidad: 'KG' });
    libro = await e.producto('Libro', 7990, 3000, { exento: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('ciclo completo: dos entregas parciales y una factura, al peso, con su asiento, y la cuenta puente en cero', async () => {
    const lineas: [string, number, number?][] = [[cerveza, 10, 10], [queso, 1.5], [libro, 1]];
    const calculo = await e.ok('POST', '/pedidos/calcular', { sucursalId: e.sucursalId, clienteId, lineas: lineas.map(([productoId, cantidad, d]) => ({ productoId, cantidad, descuentoPorcentaje: d ?? 0 })) });
    // Neto: 10 × 1.000 × 0,9 + 1,5 × 10.000 = 24.000; IVA 4.560; exento 7.990.
    const totales = { neto: 24_000, exento: 7990, iva: 4560, total: 36_550 };
    expect(calculo.totales).toMatchObject(totales);
    expect(calculo.lineas[0]).toMatchObject({ stock: 100, comprometido: 0, disponible: 100, falta: 0, bajoCosto: false });

    const p = await e.pedir(clienteId, lineas, { ordenCliente: 'OC-55' });
    expect(p).toMatchObject({ estado: 'borrador', estadoEntrega: 'pendiente', totales, electronica: true, cliente: { facturable: true } });
    expect((await e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 1]]))).estado).toBe(409);
    await e.ok('POST', `/pedidos/${p.id}/confirmar`, {});

    // Comprometido: otro pedido lo ve, pero nada se bloquea.
    const otro = await e.ok('POST', '/pedidos/calcular', { sucursalId: e.sucursalId, clienteId, lineas: [{ productoId: cerveza, cantidad: 95 }] });
    expect(otro.lineas[0]).toMatchObject({ stock: 100, comprometido: 10, disponible: 90, falta: 5 });

    // Primera entrega: neto 3.600 + 5.000.
    const g1 = await e.despachar(p.id, [[1, 4], [2, 0.5]]);
    expect(g1).toMatchObject({ estado: 'emitido', tipo: 'venta', totales: { neto: 8600, exento: 0, iva: 1634, total: 10_234 }, documento: { tipoDte: 52, folio: 1, estado: 'emitido' }, transporte: { patente: 'BCDF12' } });
    const dte = falsa.documentos.at(-1)!.cuerpo;
    expect(dte).toMatchObject({
      idDoc: { tipoDte: 52, indTraslado: 1, fechaEmision: hoyEnChile() }, detalle: [{ cantidad: 4, precioUnitario: 900 }, { cantidad: 0.5, precioUnitario: 10_000 }],
      traslado: { categoria: 'autogestionado', destino: { direccion: 'Bodega 12', comuna: 'Maipú' } }, referencias: [{ tipoDocRef: '801', folioRef: 'OC-55' }],
    });
    expect(await e.stock(cerveza)).toBe(96);
    expect(await e.asiento('despacho', g1.id)).toMatchObject({ [POR_FACTURAR]: 5000 });
    expect(await e.ok('GET', `/pedidos/${p.id}`)).toMatchObject({ estado: 'confirmado', estadoEntrega: 'parcial', estadoFacturacion: 'pendiente', lineas: [{ despachada: 4, pendiente: 6 }, { pendiente: 1 }, { pendiente: 1 }] });

    // No se puede pasar de lo pendiente ni partir una unidad.
    expect((await e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 7]]))).estado).toBe(409);
    expect((await e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 0.5]]))).estado).toBe(400);
    const sinChofer = await e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 1]], { transporte: { ...e.transporte(), chofer: { rut: '12.345.678-5' } } }));
    expect(sinChofer).toMatchObject({ estado: 400, cuerpo: { errores: { 'transporte.chofer.nombre': ['Indica el nombre del chofer'] } } });

    const g2 = await e.despachar(p.id, [[1, 6], [2, 1], [3, 1]]);
    expect(g2.totales).toEqual({ neto: 15_400, exento: 7990, iva: 2926, impuestoAdicional: 0, total: 26_316 });
    expect(await e.saldo(POR_FACTURAR)).toBe(17_000);
    // Entregado pero no facturado: las guías no son ventas ni débito fiscal.
    const mes = hoyEnChile().slice(0, 7);
    expect((await e.sql(`SELECT count(*)::int AS n FROM ventas WHERE tenant_id = $1`, [e.tenantId]))[0].n).toBe(0);
    const libroVentas = await e.ok('GET', `/impuestos/libros/ventas?periodo=${mes}`);
    expect(libroVentas.secciones.flatMap((s: any) => s.documentos)).toEqual([]);
    const f29 = await e.ok('POST', `/impuestos/f29/${mes}/calcular`);
    expect(f29.lineas.find((l: any) => l.codigo === 538).monto).toBe(0);

    const grupos = (await e.ok('GET', '/despachos/por-facturar')).grupos;
    expect(grupos).toMatchObject([{ mes, total: 36_550, cliente: { id: clienteId }, plazo: { estado: 'este_mes', impedimento: null }, guias: [{ id: g1.id, documento: { folio: 1 } }, { id: g2.id }] }]);

    const v = await e.facturar([g1.id, g2.id]);
    expect(v).toMatchObject({ canal: 'empresa', totales, saldo: 36_550, estadoCobro: 'pendiente', documento: { tipoDte: 33, estado: 'emitido' } });
    const factura = falsa.documentos.at(-1)!.cuerpo;
    expect(factura.idDoc).toMatchObject({ tipoDte: 33, formaPago: 2, fechaVencimiento: dia(30), fechaEmision: hoyEnChile() });
    expect(factura.referencias).toEqual([
      { tipoDocRef: '52', folioRef: 1, fechaRef: hoyEnChile() }, { tipoDocRef: '52', folioRef: 2, fechaRef: hoyEnChile() }, { tipoDocRef: '801', folioRef: 'OC-55', fechaRef: hoyEnChile() },
    ]);
    // Costo: 10 × 500 + 1,5 × 6.000 + 3.000 = 17.000, contra la cuenta puente.
    const a = (await e.asiento('venta', v.id))!;
    expect(a).toMatchObject({ [CLIENTES]: 36_550, [POR_FACTURAR]: -17_000 });
    expect(Object.values(a).reduce((x, y) => x + y, 0)).toBe(0);
    expect(await e.saldo(POR_FACTURAR)).toBe(0);
    expect(await e.sinAsiento()).toBe(0);
    // La factura no vuelve a sacar la mercadería.
    expect([await e.stock(cerveza), await e.stock(queso), await e.stock(libro)]).toEqual([90, 98.5, 99]);
    expect(await e.ok('GET', `/pedidos/${p.id}`)).toMatchObject({ estado: 'cerrado', cierre: { por: null }, estadoEntrega: 'entregado', estadoFacturacion: 'facturado', facturas: [{ id: v.id, saldo: 36_550 }] });
    expect((await e.llamar('POST', `/despachos/${g1.id}/anular`, { motivo: 'Tarde' })).estado).toBe(409);

    // El margen del mes: 24.000 + 7.990 - 17.000.
    const margen = await e.ok('GET', `/reportes/margen-productos?desde=${hoyEnChile()}&hasta=${hoyEnChile()}&limite=50`);
    expect(margen.datos.reduce((n: number, x: any) => n + x.margen, 0)).toBe(14_990);
    // Aparecen en Documentos con su número.
    const documentos = (await e.ok('GET', '/documentos?limite=50')).datos;
    expect(documentos.flatMap((d: any) => d.despacho?.numero ?? []).sort()).toEqual([g1.numero, g2.numero]);
  });

  it('se cobra en Cobranza y su nota de crédito devuelve la mercadería una sola vez, al costo con que salió', async () => {
    const c = await e.cliente('Hotel del Lago SpA');
    const p = await e.confirmado(c, [[cerveza, 10]]);
    const g = await e.despachar(p.id, [[1, 10]]);
    const v = await e.facturar([g.id], { vencimiento: dia(45) });
    expect(v.vencimiento).toBe(dia(45));
    const cobro = await e.ok('POST', '/cobros', { clienteId: c, fecha: hoyEnChile(), medio: 'transferencia', monto: 5000 });
    expect(cobro.aplicaciones).toMatchObject([{ ventaId: v.id, monto: 5000 }]);
    const antes = await e.stock(cerveza);
    const nc = await e.ok('POST', `/ventas/${v.id}/devoluciones`, { id: randomUUID(), motivo: 'Llegaron rotas', medio: 'transferencia', lineas: [{ linea: 1, cantidad: 2 }] });
    expect(nc).toMatchObject({ total: 2380, aplicadoSaldo: 2380, documento: { tipoDte: 61, estado: 'emitido' } });
    expect(await e.stock(cerveza)).toBe(antes + 2);
    const [k] = await e.sql(`SELECT cantidad, costo_unitario FROM movimientos_stock WHERE origen_tipo = 'devolucion' AND origen_id = $1`, [nc.id]);
    expect([Number(k.cantidad), Number(k.costo_unitario)]).toEqual([2, 500]);
    expect((await e.ok('GET', `/ventas/${v.id}`)).saldo).toBe(11_900 - 5000 - 2380);
    expect(await e.saldo(POR_FACTURAR)).toBe(0);
    expect(await e.sinAsiento()).toBe(0);
  });

  it('los totales de la factura salen de sus líneas, no de sumar los de las guías', async () => {
    const vaso = await e.producto('Vaso', 1000, 100);
    const p = await e.confirmado(clienteId, [[vaso, 3]]);
    const guias = [await e.despachar(p.id, [[1, 1]]), await e.despachar(p.id, [[1, 1]]), await e.despachar(p.id, [[1, 1]])];
    expect(guias.map((g) => g.total)).toEqual([1000, 1000, 1000]);
    // 3 × 840 = 2.520 de neto y 479 de IVA.
    expect((await e.facturar(guias.map((g) => g.id))).totales).toMatchObject({ neto: 2520, iva: 479, total: 2999 });
  });

  it('anular una guía devuelve la mercadería a su costo, libera el pedido y no se informa al SII', async () => {
    const vino = await e.producto('Vino', 5950, 2000);
    const p = await e.confirmado(clienteId, [[vino, 10]]);
    const g = await e.despachar(p.id, [[1, 10]]);
    // Entretanto llega más mercadería a otro costo.
    await e.ok('POST', '/stock/movimientos', { productoId: vino, sucursalId: e.sucursalId, tipo: 'ingreso', cantidad: 90, costoUnitario: 3000 });
    const emitidos = falsa.documentos.length;
    const r = await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'El cliente no estaba' });
    expect(r).toMatchObject({ estado: 'anulado', anulacion: { motivo: 'El cliente no estaba' }, documento: { folio: g.documento.folio, estado: 'emitido' } });
    expect(falsa.documentos).toHaveLength(emitidos);
    expect(await e.stock(vino)).toBe(190);
    const [k] = await e.sql(`SELECT cantidad, costo_unitario FROM movimientos_stock WHERE origen_tipo = 'despacho' AND origen_id = $1 AND tipo = 'devolucion'`, [g.id]);
    expect([Number(k.cantidad), Number(k.costo_unitario)]).toEqual([10, 2000]);
    expect(await e.asiento('despacho', g.id)).toBeNull();
    expect(await e.saldo(POR_FACTURAR)).toBe(0);
    expect(await e.ok('GET', `/pedidos/${p.id}`)).toMatchObject({ estado: 'confirmado', estadoEntrega: 'pendiente', lineas: [{ pendiente: 10 }] });
    expect((await e.llamar('POST', `/despachos/${g.id}/anular`, { motivo: 'Otra vez' })).estado).toBe(409);
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.id] })).estado).toBe(409);

    const mes = hoyEnChile().slice(0, 7);
    const fila = (await e.ok('GET', `/despachos/libro?mes=${mes}`)).datos.find((x: any) => x.id === g.id);
    expect(fila).toMatchObject({ estado: 'anulada', factura: null, total: 59_500 });
    const csv = await fetch(`${await ctx.app.getUrl()}/api/despachos/libro.csv?mes=${mes}`, { headers: { authorization: `Bearer ${e.token()}` } });
    expect(csv.headers.get('content-disposition')).toContain(`libro-guias-${mes}.csv`);
    expect(await csv.text()).toContain(`Venta;50000;0;9500;0;59500;Anulada;`);
    await e.ok('POST', `/pedidos/${p.id}/anular`, { motivo: 'Ya no lo quiere' });
  });

  it('una guía sin folio no se factura, y si se anula nunca se emite', async () => {
    falsa.fallarProximas(1);
    const p = await e.confirmado(clienteId, [[cerveza, 2]]);
    const g = await e.despachar(p.id, [[1, 2]]);
    expect(g.documento.folio).toBeNull();
    expect(await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.id] })).toMatchObject({ estado: 409, cuerpo: { codigo: 'guia_sin_folio' } });
    const emitidos = falsa.documentos.length;
    expect((await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'Error de digitación' })).documento.estado).toBe('anulado');
    const pendientes = await e.sql(`UPDATE jobs SET ejecutar_en = now() WHERE tenant_id = $1 AND estado = 'pendiente' RETURNING id`, [e.tenantId]);
    expect(pendientes.length).toBeGreaterThan(0);
    await ctx.worker.procesarPendientes(50);
    expect(falsa.documentos).toHaveLength(emitidos);
    const libroGuias = await e.ok('GET', `/despachos/libro?mes=${hoyEnChile().slice(0, 7)}`);
    expect(libroGuias.datos.some((x: any) => x.id === g.id)).toBe(false);
    await e.ok('POST', `/pedidos/${p.id}/anular`, { motivo: 'Prueba terminada' });
  });

  it('factura directa: saca la mercadería, avanza el pedido y no usa la cuenta puente', async () => {
    const p = await e.confirmado(clienteId, [[cerveza, 5], [queso, 1]], { condicion: 'contado' });
    const antes = await e.stock(cerveza);
    expect((await e.llamar('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 5 }], condicion: 'credito' })).estado).toBe(409);
    const v = await e.ok('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 5 }] });
    // Al contado: queda por cobrar con vencimiento hoy, y el documento dice contado.
    expect(v).toMatchObject({ canal: 'empresa', totales: { total: 5950 }, vencimiento: hoyEnChile(), estadoCobro: 'pendiente' });
    expect(falsa.documentos.at(-1)!.cuerpo.idDoc).toMatchObject({ tipoDte: 33, formaPago: 1 });
    expect(await e.stock(cerveza)).toBe(antes - 5);
    expect(await e.asiento('venta', v.id)).not.toHaveProperty([POR_FACTURAR]);
    expect(await e.ok('GET', `/pedidos/${p.id}`)).toMatchObject({ estado: 'confirmado', estadoEntrega: 'parcial', estadoFacturacion: 'parcial' });
    expect(await e.ok('POST', `/pedidos/${p.id}/cerrar`, { motivo: 'No quiere el queso' })).toMatchObject({ estado: 'cerrado', cierre: { motivo: 'No quiere el queso' } });
    expect(await e.sinAsiento()).toBe(0);
  });

  it('una factura solo de exentos es una 34', async () => {
    const p = await e.confirmado(clienteId, [[libro, 2]]);
    const v = await e.ok('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 2 }] });
    expect(v).toMatchObject({ documento: { tipoDte: 34, estado: 'emitido' }, totales: { exento: 15_980, iva: 0 } });
  });

  it('un pack se entrega entero y descuenta sus unidades', async () => {
    const antes = await e.stock(cerveza);
    const p = await e.confirmado(clienteId, [[pack, 2]]);
    expect(p.lineas[0]).toMatchObject({ falta: 0, disponible: Math.floor(antes / 6) });
    const g = await e.despachar(p.id, [[1, 2]]);
    expect(await e.stock(cerveza)).toBe(antes - 12);
    expect(await e.asiento('despacho', g.id)).toMatchObject({ [POR_FACTURAR]: 6000 });
    await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'Se devolvió' });
    expect(await e.stock(cerveza)).toBe(antes);
    const v = await e.facturar([(await e.despachar(p.id, [[1, 2]])).id]);
    await e.ok('POST', `/ventas/${v.id}/devoluciones`, { id: randomUUID(), motivo: 'Una venía abierta', medio: 'transferencia', lineas: [{ linea: 1, cantidad: 1 }] });
    expect(await e.stock(cerveza)).toBe(antes - 6);
    expect(await e.saldo(POR_FACTURAR)).toBe(0);
  });

  it('de cotización a pedido: respeta los precios y no se vende dos veces', async () => {
    const c = await e.ok('POST', '/cotizaciones', { cajaId: e.cajaId, clienteId, tipoDocumento: 'factura', lineas: [{ productoId: queso, cantidad: 2 }] });
    await e.ok('PATCH', `/productos/${queso}`, { precio: 14_900 });
    const p = await e.ok('POST', '/pedidos/desde-cotizacion', { cotizacionId: c.id });
    expect(p).toMatchObject({ estado: 'borrador', cotizacion: { id: c.id }, lineas: [{ precioUnitario: 11_900 }], totales: { total: 23_800 } });
    expect(await e.ok('GET', `/cotizaciones/${c.id}`)).toMatchObject({ estado: 'pedida', pedido: { id: p.id, numero: p.numero } });
    expect((await e.llamar('POST', '/pedidos/desde-cotizacion', { cotizacionId: c.id })).estado).toBe(409);
    // Editar el borrador conserva lo ofrecido.
    const editado = await e.ok('PUT', `/pedidos/${p.id}`, { sucursalId: e.sucursalId, clienteId, lineas: [{ productoId: queso, cantidad: 3 }] });
    expect(editado.totales.total).toBe(35_700);
    await e.ok('POST', `/pedidos/${p.id}/anular`, {});
    expect((await e.ok('GET', `/cotizaciones/${c.id}`)).estado).toBe('vigente');
    await e.ok('PATCH', `/productos/${queso}`, { precio: 11_900 });
  });

  it('el límite de crédito mira la exposición: deuda, guías por facturar y pedidos por entregar', async () => {
    const c = await e.cliente('Almacén Justo Ltda.', { limiteCredito: 30_000, diasCredito: 15 });
    const p = await e.confirmado(c, [[cerveza, 10], [queso, 1]]); // 23.800
    const g = await e.despachar(p.id, [[1, 10]]); // 11.900 por facturar; quedan 11.900 por entregar
    const p2 = await e.pedir(c, [[cerveza, 10]]);
    const r = await e.llamar('POST', `/pedidos/${p2.id}/confirmar`, {});
    expect(r).toMatchObject({ estado: 409, cuerpo: { codigo: 'sobre_limite', limite: 30_000, deuda: 0, guiasPorFacturar: 11_900, pedidosPorEntregar: 11_900, pedido: 11_900 } });
    const encargado = await invitar(ctx, e.token(), { rol: 'Encargado' });
    expect((await e.llamar('POST', `/pedidos/${p2.id}/confirmar`, { autorizarSobreLimite: true }, encargado.tokens.accessToken)).estado).toBe(409);

    // El POS también cuenta las guías por facturar: 11.900 + 23.800 pasa de 30.000.
    await e.ok('POST', `/cajas/${e.cajaId}/turnos`, { fondoInicial: 0 });
    const pos = await e.llamar('POST', '/ventas', {
      id: randomUUID(), cajaId: e.cajaId, tipoDocumento: 'factura', clienteId: c, condicion: 'credito', lineas: [{ productoId: queso, cantidad: 2 }], pagos: [],
    });
    expect(pos.estado).toBe(409);

    await e.facturar([g.id]);
    expect((await e.llamar('POST', `/pedidos/${p2.id}/confirmar`, {})).cuerpo).toMatchObject({ deuda: 11_900, guiasPorFacturar: 0, pedidosPorEntregar: 11_900 });
    await e.ok('POST', `/pedidos/${p2.id}/confirmar`, { autorizarSobreLimite: true });
    const [{ cambios }] = await e.sql(`SELECT cambios FROM audit_logs WHERE entidad = 'pedido' AND entidad_id = $1 AND accion = 'confirmar'`, [p2.id]);
    expect(cambios.creditoAutorizado).toMatchObject({ deuda: 11_900, limite: 30_000 });
  });

  it('dos operaciones simultáneas: solo una entra; la misma reenviada no se duplica', async () => {
    const p = await e.confirmado(clienteId, [[cerveza, 3]]);
    const rs = await Promise.all([1, 2].map(() => e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 3]]))));
    expect(rs.map((r) => r.estado).sort()).toEqual([201, 409]);
    const g = rs.find((r) => r.estado === 201)!.cuerpo;
    const facturas = await Promise.all([1, 2].map(() => e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.id] })));
    expect(facturas.map((r) => r.estado).sort()).toEqual([201, 409]);

    const p2 = await e.confirmado(clienteId, [[cerveza, 3]]);
    const mismo = e.cuerpoDespacho([[1, 3]]);
    const iguales = await Promise.all([1, 2].map(() => e.llamar('POST', `/pedidos/${p2.id}/despachar`, mismo)));
    expect(iguales.map((r) => [r.estado, r.cuerpo.id])).toEqual([[201, mismo.id], [201, mismo.id]]);
    expect((await e.ok('GET', `/pedidos/${p2.id}`)).guias).toHaveLength(1);
    const misma = { id: randomUUID(), despachoIds: [mismo.id] };
    const repetidas = await Promise.all([1, 2].map(() => e.llamar('POST', '/despachos/facturar', misma)));
    expect(repetidas.map((r) => r.estado)).toEqual([201, 201]);
    expect(repetidas[0].cuerpo.numero).toBe(repetidas[1].cuerpo.numero);
    const pedido = { id: randomUUID(), sucursalId: e.sucursalId, clienteId, lineas: [{ productoId: cerveza, cantidad: 1 }] };
    expect((await e.ok('POST', '/pedidos', pedido)).numero).toBe((await e.ok('POST', '/pedidos', pedido)).numero);
  });

  it('una factura no mezcla clientes, y el transporte usado queda para la próxima', async () => {
    const otro = await e.cliente('Otra Empresa SpA');
    const [a, b] = [await e.confirmado(clienteId, [[cerveza, 1]]), await e.confirmado(otro, [[cerveza, 1]])];
    const guias = [await e.despachar(a.id, [[1, 1]]), await e.despachar(b.id, [[1, 1]])];
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: guias.map((g) => g.id) })).estado).toBe(400);
    for (const g of guias) await e.facturar([g.id]);
    expect(await e.ok('GET', '/despachos/transportes')).toEqual({ choferes: [{ rut: '12345678-5', nombre: 'Juan Pérez' }], patentes: ['BCDF12'], transportistas: [] });
    expect((await e.ok('GET', `/despachos?clienteId=${otro}`)).datos).toMatchObject([{ id: guias[1].id, estado: 'facturado' }]);
    expect((await e.ok('GET', '/pedidos?buscar=Otra')).datos).toMatchObject([{ id: b.id, estado: 'cerrado' }]);
  });

  describe('números de serie', () => {
    let taladro: string;
    let duo: string;
    const estado = async (numero: string) => (await e.ok('GET', `/inventario/series?buscar=${numero}`)).datos[0];
    const ultimo = () => falsa.documentos.at(-1)!.cuerpo;
    beforeAll(async () => {
      taladro = await e.producto('Taladro', 50_000, 20_000, { controlSeries: true, garantiaMeses: 6 });
      duo = await e.producto('Dúo de taladros', 90_000, null, { tipo: 'pack', packDe: taladro, packCantidad: 2 });
      await e.ok('POST', '/inventario/series', { productoId: taladro, sucursalId: e.sucursalId, numeros: ['P-1', 'P-2', 'P-3', 'P-4'] });
    });

    it('la guía los pide y los lleva; quedan entregados y la factura los da por vendidos, con la garantía desde la entrega', async () => {
      const p = await e.confirmado(clienteId, [[cerveza, 1], [taladro, 3]]);
      expect(p.lineas.map((l: any) => l.seriesPorUnidad)).toEqual([0, 1]);
      const antes = await e.stock(taladro);
      const cuerpo = (series: string[]) => ({ ...e.cuerpoDespacho([]), lineas: [{ linea: 1, cantidad: 1 }, { linea: 2, cantidad: 2, series }] });
      expect(await e.llamar('POST', `/pedidos/${p.id}/despachar`, cuerpo(['P-1']))).toMatchObject({ estado: 409, cuerpo: { codigo: 'faltan_series', productos: [{ productoId: taladro, minimo: 2 }] } });
      expect((await e.llamar('POST', `/pedidos/${p.id}/despachar`, cuerpo(['P-1', 'P-2', 'P-3']))).estado).toBe(400);
      expect((await e.llamar('POST', `/pedidos/${p.id}/despachar`, { ...cuerpo(['P-1', 'P-2']), lineas: [{ linea: 1, cantidad: 1, series: ['P-1'] }] })).estado).toBe(400);
      expect(await e.stock(taladro)).toBe(antes);
      expect((await estado('P-1')).estado).toBe('disponible');

      const g = await e.ok('POST', `/pedidos/${p.id}/despachar`, cuerpo(['P-1', 'p-2']));
      expect(g.lineas.map((l: any) => l.series)).toEqual([[], ['P-1', 'P-2']]);
      expect(ultimo().detalle[1].descripcion).toBe('N° de serie: P-1, P-2');
      expect(await estado('P-1')).toMatchObject({ estado: 'entregada', venta: null, garantia: null, guia: { numero: g.numero, cliente: { id: clienteId } } });
      // No se entrega dos veces, ni se da de baja, ni aparece en un conteo.
      const otra = await e.confirmado(clienteId, [[taladro, 1]]);
      expect((await e.llamar('POST', `/pedidos/${otra.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1, series: ['P-1'] }] })).cuerpo.mensaje).toContain('ya se entregó');
      expect((await e.llamar('PATCH', `/inventario/series/${(await estado('P-1')).id}`, { estado: 'baja', motivo: 'Robado' })).estado).toBe(409);
      expect((await e.llamar('POST', '/stock/movimientos', { productoId: taladro, sucursalId: e.sucursalId, tipo: 'conteo', cantidad: 1, series: ['P-1'] })).cuerpo.mensaje).toContain('ya se entregó');

      const f = await e.facturar([g.id]);
      expect(f.lineas.map((l: any) => [l.series, l.seriesVendidas, l.seriesPorAnotar])).toEqual([[[], [], 0], [['P-1', 'P-2'], ['P-1', 'P-2'], 0]]);
      expect(ultimo().detalle[1].descripcion).toBe('N° de serie: P-1, P-2');
      const [{ hasta }] = await e.sql(`SELECT ($1::date + interval '6 months')::date::text AS hasta`, [g.fecha]);
      const x = await estado('P-1');
      expect(x).toMatchObject({ estado: 'vendida', guia: null, venta: { id: f.id }, garantia: { hasta, vigente: true } });
      expect((await e.ok('GET', `/inventario/series/${x.id}`)).historia.map((h: any) => [h.tipo, h.guiaNumero])).toEqual([['venta', null], ['entrega', g.numero], ['ingreso', null]]);
    });

    it('anular la guía los devuelve al stock', async () => {
      const p = await e.confirmado(clienteId, [[taladro, 1]]);
      const g = await e.ok('POST', `/pedidos/${p.id}/despachar`, { ...e.cuerpoDespacho([]), lineas: [{ linea: 1, cantidad: 1, series: ['P-3'] }] });
      await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'No lo recibieron' });
      expect(await estado('P-3')).toMatchObject({ estado: 'disponible', guia: null });
    });

    it('la factura directa los pide, también en un pack; o se anotan después', async () => {
      const p = await e.confirmado(clienteId, [[duo, 2], [taladro, 1]]);
      expect(p.lineas.map((l: any) => l.seriesPorUnidad)).toEqual([2, 1]);
      const facturar = (lineas: object[], extra = {}) => e.llamar('POST', `/pedidos/${p.id}/facturar`, { id: randomUUID(), lineas, ...extra });
      expect((await facturar([{ linea: 1, cantidad: 1, series: ['P-3'] }])).cuerpo).toMatchObject({ codigo: 'faltan_series', productos: [{ minimo: 2 }] });
      const f = await facturar([{ linea: 1, cantidad: 1, series: ['P-3', 'P-4'] }]);
      expect(f.estado, JSON.stringify(f.cuerpo)).toBeLessThan(300);
      expect(f.cuerpo.lineas[0]).toMatchObject({ series: ['P-3', 'P-4'], seriesPorAnotar: 0 });
      expect(ultimo().detalle[0].descripcion).toBe('N° de serie: P-3, P-4');
      const despues = await facturar([{ linea: 1, cantidad: 1, series: ['P-9'] }, { linea: 2, cantidad: 1 }], { seriesDespues: true });
      expect(despues.cuerpo.lineas.map((l: any) => l.seriesPorAnotar)).toEqual([1, 1]);
      await e.ok('POST', `/inventario/series/ventas/${despues.cuerpo.id}`, { linea: 1, series: ['P-10'] });
      expect((await e.ok('GET', `/ventas/${despues.cuerpo.id}`)).lineas[0]).toMatchObject({ series: ['P-9', 'P-10'], seriesPorAnotar: 0 });
    });
  });

  it('guía de un traslado entre sucursales: tipo 5, sin mover stock ni asiento, y bloquea deshacer el traslado', async () => {
    const norte = await e.ok('POST', '/sucursales', { nombre: 'Norte' });
    const { id: visicooler } = await e.ok('POST', '/productos', { nombre: 'Visicooler', precio: 200_000, controlSeries: true });
    await e.ok('POST', '/stock/movimientos', { productoId: visicooler, sucursalId: e.sucursalId, tipo: 'ingreso', cantidad: 2, costoUnitario: 100_000 });
    await e.ok('POST', '/inventario/series', { productoId: visicooler, sucursalId: e.sucursalId, numeros: ['VC-1', 'VC-2'] });
    const t = await e.ok('POST', '/inventario/traslados', { origenId: e.sucursalId, destinoId: norte.id, lineas: [{ productoId: cerveza, cantidad: 2 }, { productoId: visicooler, cantidad: 2 }] });
    const cuerpo = () => ({ id: randomUUID(), trasladoId: t.id, transporte: e.transporte() });
    expect((await e.llamar('POST', '/despachos/traslado', cuerpo())).estado).toBe(409);
    await e.ok('POST', `/inventario/traslados/${t.id}/enviar`, { series: [{ productoId: visicooler, numeros: ['VC-2', 'VC-1'] }] });
    expect((await e.llamar('POST', '/despachos/traslado', cuerpo())).estado).toBe(400); // sin dirección
    await e.ok('PATCH', `/sucursales/${norte.id}`, { direccion: 'Camino Norte 100', comuna: 'Colina' });
    const antes = await e.stock(cerveza);
    const g = await e.ok('POST', '/despachos/traslado', cuerpo());
    expect(g).toMatchObject({ tipo: 'traslado', total: 0, cliente: null, traslado: { id: t.id }, destino: { direccion: 'Camino Norte 100', comuna: 'Colina' }, documento: { tipoDte: 52, estado: 'emitido' } });
    expect(falsa.documentos.at(-1)!.cuerpo).toMatchObject({ idDoc: { indTraslado: 5 }, traslado: { motivoSinPrecio: expect.any(String) } });
    const detalle = falsa.documentos.at(-1)!.cuerpo.detalle;
    expect(detalle[0]).not.toHaveProperty('descripcion');
    expect(detalle[1]).toMatchObject({ nombre: 'Visicooler', descripcion: 'N° de serie: VC-1, VC-2' });
    expect(await e.stock(cerveza)).toBe(antes);
    expect(await e.asiento('despacho', g.id)).toBeNull();
    expect(await e.sinAsiento()).toBe(0);
    expect((await e.llamar('POST', '/despachos/traslado', cuerpo())).estado).toBe(409);
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.id] })).estado).toBe(400);
    expect((await e.llamar('POST', `/inventario/traslados/${t.id}/anular`, { motivo: 'No salió' })).cuerpo.codigo).toBe('con_guia');
    await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'No salió el camión' });
    expect(await e.stock(cerveza)).toBe(antes);
    await e.ok('POST', `/inventario/traslados/${t.id}/anular`, { motivo: 'No salió' });
    expect((await e.llamar('POST', '/despachos/traslado', cuerpo())).estado).toBe(409);
  });

  describe('al mes siguiente', () => {
    const anio = Number(hoyEnChile().slice(0, 4)) + 1;
    let x: Empresa;
    let cli: string;
    let prod: string;
    beforeAll(async () => {
      x = await preparar(ctx, { electronica: true });
      cli = await x.cliente();
      prod = await x.producto('Aceite', 11_900, 4000);
    });
    /** Entrega una unidad el día 20 de un mes del próximo año. */
    const entregar = async (mes: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      await x.viajar(`${anio}-${mes}-20`);
      const p = await x.confirmado(cli, [[prod, 1]]);
      return (await x.despachar(p.id, [[1, 1]])).id as string;
    };
    const intentar = (id: string, extra: Record<string, unknown> = {}) => x.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [id], ...extra });
    const emitida = () => falsa.documentos.at(-1)!.cuerpo.idDoc;

    it('hasta el día 10 lleva fecha del mes de la entrega, y su venta y su asiento también', async () => {
      const g = await entregar('03');
      await x.viajar(`${anio}-04-05`);
      expect((await x.ok('GET', '/despachos/por-facturar')).grupos).toMatchObject([{ mes: `${anio}-03`, plazo: { estado: 'mes_anterior', limite: `${anio}-04-10`, dias: 5, impedimento: null } }]);
      const v = (await intentar(g)).cuerpo;
      expect(emitida()).toMatchObject({ tipoDte: 33, fechaEmision: `${anio}-03-31`, formaPago: 2, fechaVencimiento: `${anio}-04-30` });
      expect(v.vencimiento).toBe(`${anio}-04-30`);
      const [a] = await x.sql(`SELECT fecha::text AS fecha FROM asientos WHERE origen = 'venta' AND origen_id = $1`, [v.id]);
      expect(a.fecha).toBe(`${anio}-03-31`);

      const g2 = await entregar('04');
      await x.viajar(`${anio}-05-10`);
      expect((await intentar(g2)).estado).toBe(201);
      expect(emitida().fechaEmision).toBe(`${anio}-04-30`);
    });

    it('pasado el día 10 solo con fecha de hoy, confirmando', async () => {
      const g = await entregar('05');
      await x.viajar(`${anio}-06-11`);
      expect(await ctx.db.tx(x.tenantId, (q) => alertasPedidos(q, hoyEnChile()))).toMatchObject([{ clave: 'guias_fuera_de_plazo', gravedad: 'alta' }]);
      expect(await intentar(g)).toMatchObject({ estado: 409, cuerpo: { codigo: 'fuera_de_plazo' } });
      expect((await intentar(g, { fecha: 'mes_entrega', fueraDePlazo: true })).estado).toBe(409);
      expect((await intentar(g, { fueraDePlazo: true })).estado).toBe(201);
      expect(emitida().fechaEmision).toBe(`${anio}-06-11`);
    });

    it('con el período cerrado o el F29 presentado, se ofrece la fecha de hoy', async () => {
      const g = await entregar('06');
      await x.viajar(`${anio}-07-05`);
      await x.sql(`INSERT INTO periodos (tenant_id, anio, mes, estado) VALUES ($1, $2, 6, 'cerrado') ON CONFLICT (tenant_id, anio, mes) DO UPDATE SET estado = 'cerrado'`, [x.tenantId, anio]);
      expect((await x.ok('GET', '/despachos/por-facturar')).grupos[0].plazo.impedimento).toMatch(/cerrada/);
      const r = await intentar(g);
      expect(r).toMatchObject({ estado: 409, cuerpo: { codigo: 'periodo_cerrado' } });
      expect(r.cuerpo.mensaje).toMatch(/fecha de hoy/);
      expect((await intentar(g, { fecha: 'hoy' })).estado).toBe(201);
      expect(emitida().fechaEmision).toBe(`${anio}-07-05`);

      const g2 = await entregar('07');
      await x.viajar(`${anio}-08-05`);
      await x.sql(`INSERT INTO declaraciones (tenant_id, formulario, periodo, estado, folio, presentada_en) VALUES ($1, 'F29', $2, 'presentada', 123, $3)`, [x.tenantId, `${anio}-07`, `${anio}-08-04`]);
      expect(await intentar(g2)).toMatchObject({ estado: 409, cuerpo: { codigo: 'f29_presentado' } });
      expect((await intentar(g2, { fecha: 'hoy' })).estado).toBe(201);
      expect(await x.saldo(POR_FACTURAR)).toBe(0);
      expect(await x.sinAsiento()).toBe(0);
    });
  });

  it('permisos y aislamiento entre empresas', async () => {
    const p = await e.confirmado(clienteId, [[cerveza, 1]]);
    const persona = async (rol: string) => (await invitar(ctx, e.token(), { rol })).tokens.accessToken;
    const [bodega, cajero, contador] = [await persona('Bodega'), await persona('Cajero'), await persona('Contador')];
    expect((await e.llamar('GET', `/pedidos/${p.id}`, undefined, contador)).estado).toBe(200);
    expect((await e.llamar('GET', '/pedidos', undefined, cajero)).estado).toBe(403);
    expect((await e.llamar('POST', '/pedidos', { id: randomUUID() }, bodega)).estado).toBe(403);
    const g = await e.llamar('POST', `/pedidos/${p.id}/despachar`, e.cuerpoDespacho([[1, 1]]), bodega);
    expect(g.estado).toBe(201);
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.cuerpo.id] }, bodega)).estado).toBe(403);

    const ajeno = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await e.llamar('GET', '/pedidos', undefined, ajeno)).cuerpo).toEqual({ datos: [], total: 0 });
    for (const ruta of [`/pedidos/${p.id}`, `/despachos/${g.cuerpo.id}`]) expect((await e.llamar('GET', ruta, undefined, ajeno)).estado).toBe(404);
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g.cuerpo.id] }, ajeno)).estado).toBe(404);
    expect((await e.llamar('POST', `/despachos/${g.cuerpo.id}/anular`, { motivo: 'Intruso' }, ajeno)).estado).toBe(404);
  });
});

describe('venta a empresas sin facturación electrónica', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx?.cerrar());

  it('una receta se entrega con nota interna, baja sus insumos, y anular o devolver los repone', async () => {
    const e = await preparar(ctx, { electronica: false, rubro: 'restaurante' });
    const clienteId = await e.cliente();
    const pan = await e.producto('Pan', 500, 100);
    const palta = await e.producto('Palta', 3000, 2000, { tipo: 'pesable', unidad: 'KG' });
    const completo = await e.producto('Completo', 3570, null);
    await e.ok('PUT', `/recetas/${completo}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: pan, cantidad: 1 }, { productoId: palta, cantidad: 0.1 }] });
    const p = await e.confirmado(clienteId, [[completo, 10]]);
    expect(p).toMatchObject({ electronica: false, lineas: [{ stock: null, falta: 0 }] });
    const g = await e.despachar(p.id, [[1, 10]]);
    expect(g).toMatchObject({ documento: null, transporte: {}, totales: { total: 35_700 } });
    expect([await e.stock(pan), await e.stock(palta)]).toEqual([90, 99]);
    // 10 × 100 + 1 × 2.000
    expect(await e.asiento('despacho', g.id)).toMatchObject({ [POR_FACTURAR]: 3000 });
    await e.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'Se suspendió el evento' });
    expect([await e.stock(pan), await e.stock(palta)]).toEqual([100, 100]);

    const g2 = await e.despachar(p.id, [[1, 10]]);
    const v = await e.facturar([g2.id]);
    expect(v).toMatchObject({ documento: null, totales: { neto: 30_000, iva: 5700, total: 35_700 } });
    await e.ok('POST', `/ventas/${v.id}/devoluciones`, { id: randomUUID(), motivo: 'Sobraron', medio: 'transferencia', lineas: [{ linea: 1, cantidad: 4 }] });
    expect([await e.stock(pan), await e.stock(palta)]).toEqual([94, 99.4]);
    expect(await e.saldo(POR_FACTURAR)).toBe(0);
    expect(await e.sinAsiento()).toBe(0);
    const [enLibro, ...otras] = (await e.ok('GET', `/despachos/libro?mes=${hoyEnChile().slice(0, 7)}`)).datos.filter((x: any) => x.estado === 'vigente');
    expect(otras).toEqual([]);
    expect(enLibro).toMatchObject({ folio: null, factura: { numero: v.numero, folio: null } });
  });

  it('con lotes: la guía saca lo que vence antes, y anularla o devolver después de facturar vuelve a esos lotes', async () => {
    const b = await empresaConBodegas(ctx);
    const leche = await b.producto('Leche', { precio: 1190 });
    await b.ingresar(leche, 10, [{ codigo: 'L2', vencimiento: dia(9), cantidad: 7 }, { codigo: 'L1', vencimiento: dia(5), cantidad: 3 }]);
    const { id: clienteId } = await b.ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Cafetería SpA', giro: 'Cafetería', direccion: 'Calle 2', comuna: 'Ñuñoa', ciudad: 'Santiago' });
    const { id } = await b.ok('POST', '/pedidos', { id: randomUUID(), sucursalId: b.a, clienteId, condicion: 'contado', lineas: [{ productoId: leche, cantidad: 5 }] });
    await b.ok('POST', `/pedidos/${id}/confirmar`, {});
    const despachar = () => b.ok('POST', `/pedidos/${id}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 5 }], destino: { direccion: 'Calle 2', comuna: 'Ñuñoa' } });
    const completo = { stock: 10, sinLote: 0, lotes: { L1: 3, L2: 7 } };
    const entregado = { stock: 5, sinLote: 0, lotes: { L2: 5 } };

    const g = await despachar();
    expect(await b.estante(leche)).toEqual(entregado);
    await b.ok('POST', `/despachos/${g.id}/anular`, { motivo: 'Local cerrado' });
    expect(await b.estante(leche)).toEqual(completo);

    const g2 = await despachar();
    expect(await b.estante(leche)).toEqual(entregado);
    const v = await b.ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [g2.id] });
    expect(await b.estante(leche)).toEqual(entregado);
    await b.devolver(v.id, 5);
    expect(await b.estante(leche)).toEqual(completo);
    await b.revisarLibro();
    expect(await b.sinAsiento()).toBe(0);
  });
});
