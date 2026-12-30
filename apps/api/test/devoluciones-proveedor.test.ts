import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { contarSinAsiento, HECHOS_SQL } from '../src/contabilidad/automaticos';
import { calcularCreditos } from '../src/devoluciones-proveedor/creditos';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

const hoy = hoyEnChile();
const INVENTARIO = '1.1.04.001', DEVUELTA = '1.1.04.006', IVA_CREDITO = '1.1.03.001', PROVEEDORES = '2.1.01.001', MERMAS = '5.1.01.002', DIFERENCIA = '5.1.01.004';

describe('lo que acredita una nota de crédito (función pura)', () => {
  const linea = (n: number, cantidad: number, costo: number, acreditada = 0, costoAcreditado = 0) => ({ linea: n, productoId: `p${n}`, cantidad, costo, acreditada, costoAcreditado });

  it('por producto, hasta lo que falta', () => {
    expect(calcularCreditos([linea(1, 10, 1000), linea(2, 5, 500)], new Map([['p1', 4], ['otro', 9]]))).toEqual([{ linea: 1, cantidad: 4, costo: 400 }]);
    expect(calcularCreditos([linea(1, 10, 1000, 7, 700)], new Map([['p1', 50]]))).toEqual([{ linea: 1, cantidad: 3, costo: 300 }]);
    expect(calcularCreditos([linea(1, 10, 1000, 10, 1000), linea(2, 5, 500)], new Map([['p1', 1]]))).toEqual([]);
  });

  it('sin productos, todo lo que falta', () => {
    expect(calcularCreditos([linea(1, 10, 1000, 7, 700), linea(2, 5, 500)], new Map())).toEqual([{ linea: 1, cantidad: 3, costo: 300 }, { linea: 2, cantidad: 5, costo: 500 }]);
  });

  it('por partes suma exactamente el costo, sin pesos sueltos', () => {
    let acreditada = 0, costo = 0;
    for (let i = 0; i < 3; i++) {
      const [c] = calcularCreditos([linea(1, 3, 1000, acreditada, costo)], new Map([['p1', 1]]));
      acreditada += c.cantidad;
      costo += c.costo;
    }
    expect([acreditada, costo]).toEqual([3, 1000]);
  });
});

async function preparar(ctx: Contexto, electronica: boolean) {
  const e = await registrarEmpresa(ctx, { rubro: 'minimarket' });
  const t = e.tokens.accessToken;
  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  await ok('PATCH', '/empresa', { giro: 'Minimarket' });
  if (electronica) {
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [471100] });
    await ok('POST', '/facturacion/conectar');
  }
  const [su] = await ok('GET', '/sucursales');
  const sucursalId = su.id as string;
  const producto = async (nombre: string, extra: object = {}) => (await ok('POST', '/productos', { nombre, precio: 2000, ...extra })).id as string;
  const proveedor = async (razonSocial = 'Distribuidora Central S.A.', extra: object = { giro: 'Distribución', direccion: 'Camino Lo Boza 100', comuna: 'Pudahuel' }) =>
    ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial, ...extra });
  let folio = 500;
  /** Una factura aceptada que ingresa su mercadería al stock. */
  const comprar = async (proveedorId: string, lineas: { productoId: string; cantidad: number; costoUnitario: number; factor?: number; lotes?: object[] }[]) => {
    const c = await ok('POST', '/compras', { proveedorId, tipo: 'factura', folio: ++folio, fechaEmision: hoy, sucursalId, lineas: lineas.map((l) => ({ descripcion: 'Mercadería', ...l })) });
    return ok('POST', `/compras/${c.id}/aceptar`, {});
  };
  /** Una nota de crédito por revisar. */
  const notaDe = async (factura: { id: string; proveedor: { id: string } }, lineas: object[], extra: object = {}) =>
    ok('POST', '/compras', { proveedorId: factura.proveedor.id, tipo: 'nota_credito', folio: ++folio, referenciaId: factura.id, fechaEmision: hoy, sucursalId, lineas: lineas.map((l) => ({ descripcion: 'Devolución', ...l })), ...extra });
  const cuerpo = (proveedorId: string, lineas: object[], extra: object = {}) => ({ id: randomUUID(), proveedorId, sucursalId, motivo: 'Llegó vencida', lineas, emitirGuia: false, ...extra });
  const devolver = (proveedorId: string, lineas: object[], extra: object = {}) => ok('POST', '/devoluciones-proveedor', cuerpo(proveedorId, lineas, extra));
  const stock = async (productoId: string) => Number((await sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [productoId, sucursalId]))[0]?.cantidad ?? 0);
  const promedio = async (productoId: string) => Number((await sql(`SELECT costo_promedio FROM productos WHERE id = $1`, [productoId]))[0].costo_promedio);
  const asiento = async (origen: string, id: string) => {
    const filas = await sql<{ codigo: string; neto: string }>(
      `SELECT c.codigo, sum(l.debe - l.haber) AS neto FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND a.origen_id = $2 AND a.vigente AND a.tipo <> 'reversa' GROUP BY 1 ORDER BY 1`, [origen, id],
    );
    return filas.length ? Object.fromEntries(filas.map((f) => [f.codigo, Number(f.neto)])) : null;
  };
  const saldo = async (codigo: string) =>
    Number((await sql(`SELECT COALESCE(sum(l.debe - l.haber), 0) AS s FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE c.tenant_id = $1 AND c.codigo = $2`, [e.tenantId, codigo]))[0].s);
  /** Lo que falta acreditar de todas las devoluciones abiertas: debe ser igual a su cuenta. */
  const pendiente = async () => (await ok('GET', '/devoluciones-proveedor?limite=200')).datos.reduce((t: number, d: any) => t + d.pendiente, 0);
  const sinAsiento = () => ctx.db.tx(e.tenantId, (q) => contarSinAsiento(q, '2000-01-01', '2100-01-01'));
  return { ...e, t, llamar, ok, sql, sucursalId, producto, proveedor, comprar, notaDe, cuerpo, devolver, stock, promedio, asiento, saldo, pendiente, sinAsiento };
}
type Empresa = Awaited<ReturnType<typeof preparar>>;

describe('devolución de mercadería a proveedores', () => {
  let ctx: Contexto;
  let e: Empresa;
  let prov: any;
  beforeAll(async () => {
    ctx = await crearContexto();
    e = await preparar(ctx, false);
    prov = await e.proveedor();
  });
  afterAll(() => ctx.cerrar());

  it('sale del stock al costo promedio y queda por acreditar; reenviarla no la duplica', async () => {
    const leche = await e.producto('Leche');
    await e.comprar(prov.id, [{ productoId: leche, cantidad: 10, costoUnitario: 900 }]);
    await e.comprar(prov.id, [{ productoId: leche, cantidad: 10, costoUnitario: 1101 }]);
    const cuerpo = e.cuerpo(prov.id, [{ productoId: leche, cantidad: 3 }], { nota: 'Retira el chofer' });
    const [d, repetida] = await Promise.all([e.ok('POST', '/devoluciones-proveedor', cuerpo), e.ok('POST', '/devoluciones-proveedor', cuerpo)]);
    expect(repetida.numero).toBe(d.numero);
    // Promedio 1.000,5: tres unidades son 3.001,5 y se redondean a pesos.
    expect(d).toMatchObject({
      estado: 'emitida', fecha: hoy, motivo: 'Llegó vencida', proveedor: { id: prov.id, rut: prov.rut, razonSocial: prov.razonSocial }, sucursal: { id: e.sucursalId }, compra: null, costo: 3002, pendiente: 3002,
      dias: 0, guia: null, nota: 'Retira el chofer', motivoCierre: null, notasCredito: [],
      lineas: [{ linea: 1, producto: { id: leche, nombre: 'Leche', unidad: 'UN' }, cantidad: 3, costoUnitario: 1000.5, costo: 3002, acreditada: 0, lotes: [], series: [] }],
    });
    expect(await e.stock(leche)).toBe(17);
    expect(await e.promedio(leche)).toBe(1000.5);
    expect(await e.asiento('devolucion_proveedor', d.id)).toEqual({ [INVENTARIO]: -3002, [DEVUELTA]: 3002 });
    const [k] = (await e.ok('GET', `/productos/${leche}/kardex`)).datos;
    expect(k).toMatchObject({ tipo: 'devolucion_proveedor', cantidad: -3, saldo: 17, costoUnitario: 1000.5, motivo: `Devolución N° ${d.numero}: Llegó vencida` });

    expect(await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: leche, cantidad: 18 }]))).toMatchObject({ estado: 409, cuerpo: { codigo: 'sin_stock', faltantes: [{ pedida: 18, stock: 17 }] } });
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: leche, cantidad: 1.5 }]))).cuerpo.mensaje).toContain('entero');
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: leche, cantidad: 1 }, { productoId: leche, cantidad: 1 }]))).estado).toBe(400);
    const caja = await e.producto('Caja de leche', { tipo: 'pack', packDe: leche, packCantidad: 12 });
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: caja, cantidad: 1 }]))).cuerpo.mensaje).toContain('devuelve Leche');
    const flete = await e.producto('Flete', { tipo: 'servicio' });
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: flete, cantidad: 1 }]))).estado).toBe(400);
    expect(await e.stock(leche)).toBe(17);
  });

  it('con compra de origen no se devuelve más de lo que trajo, tampoco con dos a la vez', async () => {
    const jugo = await e.producto('Jugo'), pack = await e.producto('Pack de jugo', { tipo: 'pack', packDe: jugo, packCantidad: 6 }), otro = await e.producto('Otro');
    await e.ok('POST', '/stock/movimientos', { productoId: jugo, sucursalId: e.sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: 500 });
    await e.ok('POST', '/stock/movimientos', { productoId: otro, sucursalId: e.sucursalId, tipo: 'ingreso', cantidad: 5, costoUnitario: 500 });
    // Dos packs y una caja de 3 unidades: 15 jugos.
    const f = await e.comprar(prov.id, [{ productoId: pack, cantidad: 2, costoUnitario: 3000 }, { productoId: jugo, cantidad: 1, factor: 3, costoUnitario: 1500 }]);
    expect(await e.ok('GET', `/compras/${f.id}/devolvible`)).toEqual({
      compra: { id: f.id, tipo: 'factura', folio: f.folio, sucursalId: e.sucursalId }, proveedor: { id: prov.id, rut: prov.rut, razonSocial: prov.razonSocial },
      lineas: [{ producto: { id: jugo, sku: expect.any(String), nombre: 'Jugo', unidad: 'UN', controlLotes: false, controlSeries: false }, comprada: 15, devuelta: 0, disponible: 15, stock: 115 }],
    });
    const de = (cantidad: number, extra: object = {}) => e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: jugo, cantidad }], { compraId: f.id, ...extra }));
    expect((await de(16)).cuerpo).toMatchObject({ codigo: 'supera_compra', disponible: 15 });
    const rs = await Promise.all([de(10), de(10)]);
    expect(rs.map((r) => r.estado).sort()).toEqual([201, 409]);
    const d = rs.find((r) => r.estado === 201)!.cuerpo;
    expect(d.compra).toEqual({ id: f.id, tipo: 'factura', folio: f.folio });
    expect((await e.ok('GET', `/compras/${f.id}/devolvible`)).lineas[0]).toMatchObject({ devuelta: 10, disponible: 5, stock: 105 });
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: otro, cantidad: 1 }], { compraId: f.id }))).cuerpo.mensaje).toContain('no viene en esa compra');
    const ajeno = await e.proveedor('Ajeno Ltda.');
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(ajeno.id, [{ productoId: jugo, cantidad: 1 }], { compraId: f.id }))).cuerpo.mensaje).toContain('otro proveedor');
    // Su factura no se anula mientras la devolución siga en pie; anulada, lo devuelto vuelve a estar disponible.
    expect((await e.llamar('POST', `/compras/${f.id}/anular`)).cuerpo.mensaje).toContain(`N° ${d.numero}`);
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'No se la llevaron' });
    expect((await de(15)).estado).toBe(201);

    const porRevisar = await e.ok('POST', '/compras', { proveedorId: prov.id, tipo: 'factura', folio: 9001, fechaEmision: hoy, sucursalId: e.sucursalId, lineas: [{ descripcion: 'Jugo', productoId: jugo, cantidad: 1, costoUnitario: 500 }] });
    expect((await e.llamar('GET', `/compras/${porRevisar.id}/devolvible`)).estado).toBe(409);
  });

  it('la nota de crédito acredita lo que trae: su costo sale de la mercadería devuelta y la diferencia va a precio', async () => {
    const prov = await e.proveedor('Cafetalera del Sur');
    const cafe = await e.producto('Café'), te = await e.producto('Té');
    const f = await e.comprar(prov.id, [{ productoId: cafe, cantidad: 10, costoUnitario: 1000 }, { productoId: te, cantidad: 10, costoUnitario: 400 }]);
    const d = await e.devolver(prov.id, [{ productoId: cafe, cantidad: 6 }, { productoId: te, cantidad: 5 }], { compraId: f.id });
    expect(d.costo).toBe(8000);

    // 4 cafés a $1.100: el proveedor reconoce más que el costo.
    const nota = await e.notaDe(f, [{ productoId: cafe, cantidad: 2, factor: 2, costoUnitario: 2200 }], { devolucionProveedorId: d.id });
    expect(nota).toMatchObject({ devolucionProveedor: { id: d.id, numero: d.numero }, devolucionesPorAcreditar: [expect.objectContaining({ id: d.id, pendiente: 8000 })] });
    const aceptada = await e.ok('POST', `/compras/${nota.id}/aceptar`, {});
    expect(aceptada).toMatchObject({ estado: 'aceptada', devolucionProveedor: { id: d.id }, devolucionesPorAcreditar: [] });
    expect(await e.asiento('compra', nota.id)).toEqual({ [DEVUELTA]: -4000, [DIFERENCIA]: -400, [IVA_CREDITO]: -836, [PROVEEDORES]: 5236 });
    let x = await e.ok('GET', `/devoluciones-proveedor/${d.id}`);
    expect(x).toMatchObject({ estado: 'emitida', costo: 8000, pendiente: 4000, lineas: [{ acreditada: 4 }, { acreditada: 0 }], notasCredito: [{ id: nota.id, folio: nota.folio, total: 5236, estado: 'aceptada' }] });
    expect((await e.llamar('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'Ya no' })).cuerpo.mensaje).toContain('nota de crédito');

    // La segunda viene como un solo monto, menor que el costo: acredita todo lo que falta.
    const gasto = (await e.ok('GET', '/categorias-gasto'))[0].id;
    const resto = await e.notaDe(f, [{ categoriaGastoId: gasto, cantidad: 1, costoUnitario: 3500 }]);
    expect(resto.devolucionProveedor).toBeNull();
    await e.ok('POST', `/compras/${resto.id}/aceptar`, { devolucionProveedorId: d.id });
    expect(await e.asiento('compra', resto.id)).toEqual({ [DEVUELTA]: -4000, [DIFERENCIA]: 500, [IVA_CREDITO]: -665, [PROVEEDORES]: 4165 });
    x = await e.ok('GET', `/devoluciones-proveedor/${d.id}`);
    expect(x).toMatchObject({ estado: 'acreditada', pendiente: 0, lineas: [{ acreditada: 6 }, { acreditada: 5 }] });
    expect(await e.saldo(DEVUELTA)).toBe(await e.pendiente());

    // Una tercera ya no tiene qué acreditar, y anular la segunda la vuelve a abrir.
    const tarde = await e.notaDe(f, [{ productoId: cafe, cantidad: 1, costoUnitario: 1000 }]);
    expect((await e.llamar('POST', `/compras/${tarde.id}/aceptar`, { devolucionProveedorId: d.id })).cuerpo.mensaje).toContain('ya está acreditada');
    await e.ok('POST', `/compras/${resto.id}/anular`);
    expect(await e.ok('GET', `/devoluciones-proveedor/${d.id}`)).toMatchObject({ estado: 'emitida', pendiente: 4000, lineas: [{ acreditada: 4 }, { acreditada: 0 }] });
    expect(await e.saldo(DEVUELTA)).toBe(await e.pendiente());
    // El café que falta son 2: de una nota por 5 acredita 2, y el té sigue pendiente.
    const cinco = await e.notaDe(f, [{ productoId: cafe, cantidad: 5, costoUnitario: 1000 }]);
    await e.ok('POST', `/compras/${cinco.id}/aceptar`, { devolucionProveedorId: d.id });
    expect(await e.asiento('compra', cinco.id)).toEqual({ [DEVUELTA]: -2000, [DIFERENCIA]: -3000, [IVA_CREDITO]: -950, [PROVEEDORES]: 5950 });
    // Otra de café no tiene nada que acreditar: se acepta sin unirla, y su asiento es el de siempre.
    expect((await e.llamar('POST', `/compras/${tarde.id}/aceptar`, { devolucionProveedorId: d.id })).cuerpo.mensaje).toContain('acéptala sin unirla');
    await e.ok('POST', `/compras/${tarde.id}/aceptar`, {});
    expect(await e.asiento('compra', tarde.id)).toEqual({ [DIFERENCIA]: -1000, [IVA_CREDITO]: -190, [PROVEEDORES]: 1190 });
    const g = await e.ok('GET', '/buscar?texto=devolucion ' + d.numero);
    expect(g).toEqual([expect.objectContaining({ tipo: 'devolucion_proveedor', id: d.id, numero: d.numero, nombre: prov.razonSocial })]);

    // Compra → devolución → nota de crédito.
    const cadena = (await e.ok('GET', `/relacionados/${d.id}?tipo=devolucion_proveedor`)).documentos;
    expect(cadena.find((y: any) => y.id === d.id)).toMatchObject({ tipo: 'devolucion_proveedor', numero: d.numero, desde: [f.id] });
    expect(cadena.find((y: any) => y.id === nota.id).desde).toEqual(expect.arrayContaining([d.id]));
  });

  it('solo una nota de crédito del mismo proveedor acredita, y la que se registró para una devolución anulada queda suelta', async () => {
    const pan = await e.producto('Pan');
    const f = await e.comprar(prov.id, [{ productoId: pan, cantidad: 10, costoUnitario: 100 }]);
    const d = await e.devolver(prov.id, [{ productoId: pan, cantidad: 2 }]);
    const otro = await e.proveedor('Otro Panadero');
    const ajena = await e.comprar(otro.id, [{ productoId: pan, cantidad: 1, costoUnitario: 100 }]);
    const deOtro = await e.notaDe(ajena, [{ productoId: pan, cantidad: 1, costoUnitario: 100 }]);
    expect((await e.llamar('POST', `/compras/${deOtro.id}/aceptar`, { devolucionProveedorId: d.id })).estado).toBe(400);
    const factura = await e.ok('POST', '/compras', { proveedorId: prov.id, tipo: 'factura', folio: 9100, fechaEmision: hoy, sucursalId: e.sucursalId, lineas: [{ descripcion: 'Pan', productoId: pan, cantidad: 1, costoUnitario: 100 }] });
    expect((await e.llamar('POST', `/compras/${factura.id}/aceptar`, { devolucionProveedorId: d.id })).cuerpo.mensaje).toContain('Solo una nota de crédito');
    const nota = await e.notaDe(f, [{ productoId: pan, cantidad: 2, costoUnitario: 100 }], { devolucionProveedorId: d.id });
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'Se quedó aquí' });
    expect((await e.ok('GET', `/compras/${nota.id}`)).devolucionProveedor).toBeNull();
    await e.ok('POST', `/compras/${nota.id}/aceptar`, {});
    expect(await e.asiento('compra', nota.id)).toEqual({ [DIFERENCIA]: -200, [IVA_CREDITO]: -38, [PROVEEDORES]: 238 });
  });

  it('cerrarla sin nota de crédito manda a mermas lo que falta, y anular su nota la reabre completa', async () => {
    const queso = await e.producto('Queso', { tipo: 'pesable', unidad: 'KG' });
    const f = await e.comprar(prov.id, [{ productoId: queso, cantidad: 10, costoUnitario: 7000 }]);
    const d = await e.devolver(prov.id, [{ productoId: queso, cantidad: 2.5 }]);
    const nota = await e.notaDe(f, [{ productoId: queso, cantidad: 1.5, costoUnitario: 7000 }]);
    await e.ok('POST', `/compras/${nota.id}/aceptar`, { devolucionProveedorId: d.id });
    const encargado = (await invitar(ctx, e.t, { rol: 'Encargado' })).tokens.accessToken;
    expect((await e.llamar('POST', `/devoluciones-proveedor/${d.id}/cerrar`, { motivo: 'No responden' }, encargado)).estado).toBe(403);
    const cerrada = await e.ok('POST', `/devoluciones-proveedor/${d.id}/cerrar`, { motivo: 'No responden' });
    expect(cerrada).toMatchObject({ estado: 'cerrada', costo: 17_500, pendiente: 0, motivoCierre: 'No responden' });
    expect(await e.asiento('cierre_devolucion_proveedor', d.id)).toEqual({ [DEVUELTA]: -7000, [MERMAS]: 7000 });
    expect(await e.saldo(DEVUELTA)).toBe(await e.pendiente());
    expect((await e.llamar('POST', `/devoluciones-proveedor/${d.id}/cerrar`, { motivo: 'Otra vez' })).estado).toBe(409);
    expect((await e.llamar('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'Ya no' })).estado).toBe(409);

    await e.ok('POST', `/compras/${nota.id}/anular`);
    expect(await e.ok('GET', `/devoluciones-proveedor/${d.id}`)).toMatchObject({ estado: 'emitida', pendiente: 17_500, motivoCierre: null });
    expect(await e.asiento('cierre_devolucion_proveedor', d.id)).toBeNull();
    expect(await e.saldo(DEVUELTA)).toBe(await e.pendiente());
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/cerrar`, { motivo: 'Definitivo' });
    expect(await e.asiento('cierre_devolucion_proveedor', d.id)).toEqual({ [DEVUELTA]: -17_500, [MERMAS]: 17_500 });
  });

  it('anularla devuelve el stock a sus lotes, al costo con que salió, y reversa el asiento', async () => {
    const yogur = await e.producto('Yogur', { controlLotes: true });
    await e.comprar(prov.id, [{ productoId: yogur, cantidad: 10, costoUnitario: 200, lotes: [{ codigo: 'A1', vencimiento: sumarDias(hoy, 5), cantidad: 4 }, { codigo: 'B2', vencimiento: sumarDias(hoy, 30), cantidad: 6 }] }]);
    const lotes = async () => Object.fromEntries((await e.ok('GET', `/inventario/lotes?productoId=${yogur}`)).sucursales[0].lotes.map((l: any) => [l.codigo, l.cantidad]));
    // Sin indicarlos, sale lo que vence primero; indicado, ese.
    const d = await e.devolver(prov.id, [{ productoId: yogur, cantidad: 5, lotes: [{ codigo: 'B2', cantidad: 3 }] }]);
    expect(d.lineas[0].lotes).toEqual([{ numero: 'A1', cantidad: 2 }, { numero: 'B2', cantidad: 3 }]);
    expect(await lotes()).toEqual({ A1: 2, B2: 3 });
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: yogur, cantidad: 4, lotes: [{ codigo: 'B2', cantidad: 4 }] }]))).cuerpo.codigo).toBe('lote_sin_stock');
    const [lote] = await e.sql(`SELECT id FROM lotes WHERE producto_id = $1 AND codigo = 'B2'`, [yogur]);
    expect((await e.ok('GET', `/inventario/lotes/${lote.id}`)).movimientos[0]).toMatchObject({ tipo: 'devolucion_proveedor', cantidad: -3, proveedor: { nombre: prov.razonSocial }, origen: { tipo: 'devolucion_proveedor', id: d.id } });

    // Entremedio entra más caro: lo que vuelve entra al costo con que salió, y el inventario cuadra con su cuenta.
    await e.comprar(prov.id, [{ productoId: yogur, cantidad: 5, costoUnitario: 400 }]);
    expect(await e.promedio(yogur)).toBe(300);
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'El camión no pasó' });
    expect(await e.ok('GET', `/devoluciones-proveedor/${d.id}`)).toMatchObject({ estado: 'anulada', pendiente: 0, asientoId: null });
    expect(await e.stock(yogur)).toBe(15);
    expect(await lotes()).toEqual({ A1: 4, B2: 6 });
    expect(await e.promedio(yogur)).toBe(266.6667);
    expect(await e.asiento('devolucion_proveedor', d.id)).toBeNull();
    expect((await e.llamar('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'Otra vez' })).estado).toBe(409);
  });

  it('los números de serie se piden, salen de baja con su historia y vuelven al anular', async () => {
    const equipo = await e.producto('Balanza', { controlSeries: true });
    await e.comprar(prov.id, [{ productoId: equipo, cantidad: 3, costoUnitario: 50_000 }]);
    await e.ok('POST', '/inventario/series', { productoId: equipo, sucursalId: e.sucursalId, numeros: ['S1', 'S2', 'S3'] });
    const de = (series?: string[]) => e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: equipo, cantidad: 2, series }]));
    expect((await de()).cuerpo).toMatchObject({ codigo: 'faltan_series', productos: [{ productoId: equipo, minimo: 2 }] });
    expect((await de(['S1', 'NO'])).estado).toBe(400);
    const d = (await de(['S1', 'S3'])).cuerpo;
    expect(d.lineas[0].series).toEqual(['S1', 'S3']);
    const [s1] = await e.sql(`SELECT id, estado FROM series WHERE producto_id = $1 AND numero = 'S1'`, [equipo]);
    expect(s1.estado).toBe('baja');
    expect((await e.ok('GET', `/inventario/series/${s1.id}`)).historia[0]).toMatchObject({ tipo: 'devolucion_proveedor', motivo: `Devolución N° ${d.numero}: Llegó vencida` });
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'La repararon aquí' });
    const estados = await e.sql(`SELECT estado, count(*)::int AS n FROM series WHERE producto_id = $1 GROUP BY 1`, [equipo]);
    expect(estados).toEqual([{ estado: 'disponible', n: 3 }]);
    const cable = await e.producto('Cable');
    await e.comprar(prov.id, [{ productoId: cable, cantidad: 1, costoUnitario: 100 }]);
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, [{ productoId: cable, cantidad: 1, series: ['X'] }]))).cuerpo.mensaje).toContain('no lleva números de serie');
  });

  it('no cuenta como consumo en las compras sugeridas, y los reportes la nombran', async () => {
    const aceite = await e.producto('Aceite', { stockMinimo: 5 });
    await e.comprar(prov.id, [{ productoId: aceite, cantidad: 50, costoUnitario: 1000 }]);
    await e.devolver(prov.id, [{ productoId: aceite, cantidad: 47 }]);
    // Queda bajo su mínimo, así que se sugiere comprar; pero lo devuelto no es demanda.
    const s = (await e.ok('GET', '/produccion/compras-sugeridas')).grupos.flatMap((g: any) => g.filas).find((f: any) => f.producto.id === aceite);
    expect(s).toMatchObject({ stock: 3, consumoDiario: 0, sugerido: 2 });
    const r = await e.ok('POST', '/reportes/medida/ejecutar', { conjunto: 'movimientos', medidas: ['salidas'], dimensiones: ['tipo'], filtros: [{ campo: 'producto', operador: 'igual', valor: 'Aceite' }], periodo: { tipo: 'hoy' } });
    expect(r.filas).toContainEqual({ tipo: 'Devolución a proveedor', salidas: 47 });
  });

  it('avisa en Inicio las que pasan el plazo sin nota de crédito', async () => {
    const alerta = async () => (await e.ok('GET', '/reportes/panel')).alertas.find((a: any) => a.clave === 'devoluciones_sin_nota');
    const harina = await e.producto('Harina');
    await e.comprar(prov.id, [{ productoId: harina, cantidad: 5, costoUnitario: 1000 }]);
    const d = await e.devolver(prov.id, [{ productoId: harina, cantidad: 5 }]);
    expect(await alerta()).toBeUndefined();
    await e.sql(`UPDATE devoluciones_proveedor SET fecha = $2 WHERE id = $1`, [d.id, sumarDias(hoy, -31)]);
    expect(await alerta()).toMatchObject({ gravedad: 'media', texto: '1 devolución a proveedor lleva más de 30 días sin nota de crédito, por $5.000' });
    expect((await e.ok('GET', '/devoluciones-proveedor?estado=emitida&buscar=' + d.numero)).datos.find((x: any) => x.id === d.id).dias).toBe(31);
    await e.ok('PUT', '/parametros', { valores: { devolucionProveedorDias: 45 } });
    expect(await alerta()).toBeUndefined();
    expect((await e.llamar('PUT', '/parametros', { valores: { devolucionProveedorDias: 0 } })).estado).toBe(400);
  });

  it('todo quedó contabilizado, y la cuenta puente es lo que falta acreditar', async () => {
    expect(await e.sinAsiento()).toBe(0);
    expect(await e.saldo(DEVUELTA)).toBe(await e.pendiente());
    expect(await e.saldo(DEVUELTA)).toBeGreaterThan(0);
    const hechos = await ctx.db.tx(e.tenantId, (q) => q<{ origen: string; n: number }>(`SELECT h.origen, count(*)::int AS n FROM (${HECHOS_SQL}) h WHERE h.origen LIKE '%devolucion_proveedor' GROUP BY 1 ORDER BY 1`));
    expect(hechos).toEqual([{ origen: 'cierre_devolucion_proveedor', n: 1 }, { origen: 'devolucion_proveedor', n: expect.any(Number) }]);
    const estados = await e.ok('GET', '/contabilidad/estados?comparativo=no');
    expect(estados.flujo.diferencia).toBe(0);
    const inventarios = estados.situacion.secciones.flatMap((s: any) => s.lineas).find((l: any) => l.codigo === 'sf_inventarios');
    expect(inventarios.cuentas.some((c: any) => c.codigo === DEVUELTA)).toBe(true);
  });

  it('permisos y aislamiento entre empresas', async () => {
    const sal = await e.producto('Sal');
    const f = await e.comprar(prov.id, [{ productoId: sal, cantidad: 5, costoUnitario: 100 }]);
    const cuerpo = e.cuerpo(prov.id, [{ productoId: sal, cantidad: 1 }]);
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken, cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await e.llamar('POST', '/devoluciones-proveedor', cuerpo, bodega)).estado).toBe(403);
    expect((await e.llamar('GET', '/devoluciones-proveedor', undefined, bodega)).estado).toBe(200);
    expect((await e.llamar('GET', '/devoluciones-proveedor', undefined, cajero)).estado).toBe(403);
    const d = await e.ok('POST', '/devoluciones-proveedor', cuerpo);

    const otra = await preparar(ctx, false);
    expect(await otra.ok('GET', '/devoluciones-proveedor')).toEqual({ datos: [], total: 0 });
    for (const [metodo, ruta, datos] of [['GET', `/devoluciones-proveedor/${d.id}`], ['GET', `/compras/${f.id}/devolvible`], ['POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'No es mía' }], ['POST', `/devoluciones-proveedor/${d.id}/cerrar`, { motivo: 'No es mía' }]] as const) {
      expect((await otra.llamar(metodo, ruta, datos)).estado, ruta).toBe(404);
    }
    const suProveedor = await otra.proveedor();
    expect((await otra.llamar('POST', '/devoluciones-proveedor', otra.cuerpo(suProveedor.id, [{ productoId: sal, cantidad: 1 }]))).estado).toBe(400);
    expect((await otra.llamar('POST', '/devoluciones-proveedor', { ...otra.cuerpo(suProveedor.id, [{ productoId: sal, cantidad: 1 }]), id: d.id })).estado).toBe(400);
    expect((await e.ok('GET', `/devoluciones-proveedor/${d.id}`)).estado).toBe('emitida');
  });
});

describe('devolución con guía de despacho electrónica y nota de crédito del SII', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let e: Empresa;
  let prov: any;
  let vino: string;
  const transporte = () => ({ categoria: 'autogestionado', transportista: { rut: '76.086.428-5' }, chofer: { rut: '12.345.678-5', nombre: 'Juan Pérez' }, patente: 'BCDF12', fechaSalida: hoy });
  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    e = await preparar(ctx, true);
    prov = await e.proveedor();
    vino = await e.producto('Vino', { codigosBarra: ['7800001'] });
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  it('la guía va a nombre del proveedor, con indicador 7, sin precios y con el motivo', async () => {
    const f = await e.comprar(prov.id, [{ productoId: vino, cantidad: 20, costoUnitario: 2500 }]);
    const lineas = [{ productoId: vino, cantidad: 4 }];
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(prov.id, lineas, { emitirGuia: true }))).cuerpo.mensaje).toContain('cómo viaja la mercadería');
    expect(await e.stock(vino)).toBe(20);
    const sinDatos = await e.proveedor('Sin Datos SpA', {});
    expect((await e.llamar('POST', '/devoluciones-proveedor', e.cuerpo(sinDatos.id, lineas, { emitirGuia: true, transporte: transporte(), destino: { direccion: 'Calle 9', comuna: 'Renca' } }))).cuerpo.mensaje).toContain('giro, dirección y comuna');

    const d = await e.devolver(prov.id, lineas, { compraId: f.id, emitirGuia: true, transporte: transporte() });
    expect(d.guia).toEqual({ despachoId: expect.any(String), numero: 1, folio: 1, estado: 'emitido' });
    const { cuerpo } = falsa.documentos.at(-1)!;
    expect(cuerpo).toMatchObject({
      idDoc: { tipoDte: 52, fechaEmision: hoy, indTraslado: 7 }, receptor: { rut: prov.rut, razonSocial: prov.razonSocial, giro: 'Distribución', direccion: 'Camino Lo Boza 100', comuna: 'Pudahuel' },
      traslado: { categoria: 'autogestionado', destino: { direccion: 'Camino Lo Boza 100', comuna: 'Pudahuel' }, motivoSinPrecio: 'Devolución de mercadería al proveedor: Llegó vencida' },
      referencias: [{ tipoDocRef: '33', folioRef: f.folio, fechaRef: hoy, rutOtroContribuyente: prov.rut }], origen: { sistema: 'erp-ia', despachoId: d.guia.despachoId },
    });
    expect(cuerpo.detalle).toEqual([{ nombre: 'Vino', codigoItem: expect.any(String), unidad: 'UN', cantidad: 4 }]);
    expect(await e.asiento('despacho', d.guia.despachoId)).toBeNull();
    expect(await e.asiento('devolucion_proveedor', d.id)).toEqual({ [INVENTARIO]: -10_000, [DEVUELTA]: 10_000 });

    // Va en el libro de guías, no está por facturar y no se factura.
    const libro = await e.ok('GET', `/despachos/libro?mes=${hoy.slice(0, 7)}`);
    expect(libro.datos).toEqual([expect.objectContaining({ folio: 1, tipo: 'devolucion', cliente: prov.razonSocial, rut: prov.rut, total: 0, estado: 'vigente' })]);
    expect((await e.ok('GET', '/despachos/por-facturar')).grupos).toEqual([]);
    expect((await e.llamar('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [d.guia.despachoId] })).cuerpo.mensaje).toContain('devolución a proveedor');
    expect((await e.ok('GET', '/despachos?tipo=devolucion')).datos).toEqual([expect.objectContaining({ cliente: null, devolucionProveedor: { id: d.id, numero: d.numero, proveedor: { id: prov.id, rut: prov.rut, razonSocial: prov.razonSocial } } })]);
    expect((await e.ok('GET', '/documentos?tipoDte=52')).datos[0].cliente).toBe(prov.razonSocial);
    const cadena = (await e.ok('GET', `/relacionados/${d.id}?tipo=devolucion_proveedor`)).documentos;
    expect(cadena.find((x: any) => x.tipo === 'despacho')).toMatchObject({ id: d.guia.despachoId, clase: 'devolucion', desde: [d.id], dte: { tipo: 52, folio: 1 } });

    // La guía no se anula sola: se anula con la devolución, y como ya tenía folio queda anulada en el libro.
    expect((await e.llamar('POST', `/despachos/${d.guia.despachoId}/anular`, { motivo: 'Error' })).cuerpo).toMatchObject({ codigo: 'de_devolucion', devolucionProveedorId: d.id });
    const anulada = await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'No la recibieron' });
    expect(anulada).toMatchObject({ estado: 'anulada', guia: { folio: 1, estado: 'anulado' } });
    expect((await e.ok('GET', `/despachos/libro?mes=${hoy.slice(0, 7)}`)).datos[0].estado).toBe('anulada');
    expect(await e.stock(vino)).toBe(20);
  });

  it('una guía que no alcanzó a tener folio no se emite si la devolución se anula', async () => {
    falsa.fallarProximas(1);
    const d = await e.devolver(prov.id, [{ productoId: vino, cantidad: 1 }], { emitirGuia: true, transporte: transporte(), destino: { direccion: 'Otra bodega 5', comuna: 'Quilicura' } });
    expect(d.guia).toMatchObject({ folio: null, estado: 'emitido' });
    await e.ok('POST', `/devoluciones-proveedor/${d.id}/anular`, { motivo: 'No salió' });
    const emitidas = falsa.documentos.length;
    const [doc] = await e.sql(`SELECT id, estado FROM documentos WHERE despacho_id = $1`, [d.guia.despachoId]);
    expect(doc.estado).toBe('anulado');
    await e.llamar('POST', `/documentos/${doc.id}/reintentar`);
    expect(falsa.documentos).toHaveLength(emitidas);
  });

  it('la nota que llega del SII se une al aceptarla; si no corresponde, al SII no se le avisa nada', async () => {
    const rut = e.yo.empresa.rut;
    const f = await e.comprar(prov.id, [{ productoId: vino, cantidad: 10, costoUnitario: 2500 }]);
    const d = await e.devolver(prov.id, [{ productoId: vino, cantidad: 3 }], { compraId: f.id });
    const anulada = await e.devolver(prov.id, [{ productoId: vino, cantidad: 1 }]);
    await e.ok('POST', `/devoluciones-proveedor/${anulada.id}/anular`, { motivo: 'No salió' });
    const recibida = falsa.recibir({ empresa: rut, tipoDte: 61, folio: 7001, rutEmisor: prov.rut, razonSocialEmisor: prov.razonSocial, lineas: [{ nombre: 'VINO TINTO', codigo: '7800001', cantidad: 3, precio: 2500 }], referencia: { tipoDte: 33, folio: f.folio } });
    await e.ok('POST', '/compras/sincronizar');
    const nota = (await e.ok('GET', '/compras?estado=por_revisar')).find((c: any) => c.folio === 7001);
    expect((await e.ok('GET', `/compras/${nota.id}`)).devolucionesPorAcreditar.map((x: any) => x.id)).toEqual([d.id]);
    expect((await e.llamar('POST', `/compras/${nota.id}/aceptar`, { devolucionProveedorId: anulada.id })).estado).toBe(409);
    expect(recibida.estadoComercial).toBe('pendiente');
    await e.ok('POST', `/compras/${nota.id}/aceptar`, { devolucionProveedorId: d.id });
    expect(recibida.estadoComercial).toBe('aceptado');
    expect(await e.asiento('compra', nota.id)).toEqual({ [DEVUELTA]: -7500, [IVA_CREDITO]: -1425, [PROVEEDORES]: 8925 });
    expect(await e.ok('GET', `/devoluciones-proveedor/${d.id}`)).toMatchObject({ estado: 'acreditada', pendiente: 0 });
    expect(await e.saldo(DEVUELTA)).toBe(0);
    expect(await e.sinAsiento()).toBe(0);
  });
});
