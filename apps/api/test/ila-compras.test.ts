import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

/** El impuesto adicional a las bebidas (ILA) de las compras es parte del costo de quien vende al consumidor final. */
describe('ILA de las compras', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let rut: string;
  let sucursalId: string;
  let pisco: string;
  let bebida: string;
  let vaso: string;
  let gasto: string;
  const get = async (ruta: string) => (await ctx.http('GET', ruta, { token: t })).cuerpo;
  const post = (ruta: string, cuerpo: unknown = {}) => ctx.http('POST', ruta, { token: t, cuerpo });
  const costo = async (id: string) => Number((await get(`/productos/${id}`)).costoPromedio);
  const recibir = async (folio: number, lineas: any[], otrosImpuestos: any[], extra: object = {}) => {
    falsa.recibir({ empresa: rut, folio, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora de Licores S.A.', lineas, otrosImpuestos, ...extra });
    const s = await post('/compras/sincronizar');
    expect(s.estado).toBe(200);
    expect(s.cuerpo).toMatchObject({ nuevos: 1 });
    const [c] = await get(`/compras?buscar=${folio}`);
    return get(`/compras/${c.id}`);
  };
  const sql = async <T>(consulta: string, p: unknown[]) => (await ctx.db.pg.query<T>(consulta, p)).rows;
  /** Debe menos haber por cuenta del asiento vigente de un documento. */
  const asiento = async (tipo: string, id: string) => {
    const filas = await sql<{ clave: string; saldo: string }>(
      `SELECT c.nombre AS clave, sum(l.debe - l.haber) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND a.origen_id = $2 AND a.vigente GROUP BY c.nombre`, [tipo, id]);
    return Object.fromEntries(filas.map((f) => [f.clave, Number(f.saldo)]));
  };

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Botillería del Costo SpA', rubro: 'botilleria' });
    t = d.tokens.accessToken;
    rut = d.yo.empresa.rut;
    sucursalId = (await get('/sucursales'))[0].id;
    const crear = async (cuerpo: object) => (await post('/productos', cuerpo)).cuerpo.id as string;
    pisco = await crear({ nombre: 'Pisco 35° 750 cc', sku: 'PISCO', precio: 6990, codigoImpuestoAdicional: 24, esAlcohol: true });
    bebida = await crear({ nombre: 'Bebida cola 3 L', sku: 'COLA', precio: 2990, codigoImpuestoAdicional: 271 });
    vaso = await crear({ nombre: 'Vasos x 10', sku: 'VASOS', precio: 990 });
    gasto = (await get('/categorias-gasto'))[0].id;
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Botillería' } });
    await ctx.http('PUT', '/facturacion/datos', {
      token: t, cuerpo: { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' },
    });
    expect((await post('/facturacion/conectar')).estado).toBe(200);
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  it('una factura del SII con ILA se sincroniza y su impuesto queda en el costo de cada bebida', async () => {
    const c = await recibir(
      501,
      [
        { nombre: 'VASOS', codigo: 'VASOS', cantidad: 10, precio: 500 },
        { nombre: 'PISCO', codigo: 'PISCO', cantidad: 12, precio: 3000, impuesto: 24 },
        { nombre: 'COLA', codigo: 'COLA', cantidad: 6, precio: 1000, impuesto: 271 },
      ],
      [{ codigo: 24, tasa: 31.5, monto: 11340 }, { codigo: 271, tasa: 18, monto: 1080 }],
    );
    expect(c).toMatchObject({ neto: 47000, iva: 8930, otrosImpuestos: 12420, impuestoCosto: 12420, total: 68350 });
    expect(c.lineas.map((l: any) => l.impuesto)).toEqual([0, 11340, 1080]);
    expect((await post(`/compras/${c.id}/aceptar`)).estado).toBe(200);
    expect(await costo(vaso)).toBe(500);
    expect(await costo(pisco)).toBe(3945);
    expect(await costo(bebida)).toBe(1180);
    // El kardex y la contabilidad llevan el mismo valor.
    const [{ valor }] = await sql<{ valor: string }>(`SELECT sum(cantidad * costo_unitario) AS valor FROM movimientos_stock WHERE origen_id = $1`, [c.id]);
    expect(Number(valor)).toBe(59420);
    const a = await asiento('compra', c.id);
    expect(Object.values(a)).toContain(59420);
    expect(Object.values(a)).toContain(8930);
    expect(Object.values(a)).toContain(-68350);
  });

  it('sin el código en las líneas reparte con el impuesto de cada producto, y lo que no es de bebidas no entra al costo', async () => {
    const antes = await costo(vaso);
    const c = await recibir(
      502,
      [{ nombre: 'VASOS', codigo: 'VASOS', cantidad: 10, precio: 500 }, { nombre: 'PISCO', codigo: 'PISCO', cantidad: 12, precio: 3000 }],
      [{ codigo: 24, tasa: 31.5, monto: 11340 }, { codigo: 19, tasa: 12, monto: 600 }],
    );
    expect(c).toMatchObject({ otrosImpuestos: 11940, impuestoCosto: 11340 });
    expect(c.lineas.map((l: any) => l.impuesto)).toEqual([0, 11340]);
    expect((await post(`/compras/${c.id}/aceptar`)).estado).toBe(200);
    expect(await costo(vaso)).toBe(antes);
    expect(await costo(pisco)).toBe(3945);
  });

  it('un documento sin otros impuestos entra igual que siempre', async () => {
    const c = await recibir(503, [{ nombre: 'VASOS', codigo: 'VASOS', cantidad: 1, precio: 500 }], []);
    expect(c).toMatchObject({ otrosImpuestos: 0, impuestoCosto: 0, total: 595 });
  });

  it('una factura a mano suma el impuesto al total, lo conserva al clasificarla y se rechaza en una boleta', async () => {
    const [prov] = await get('/proveedores?buscar=Licores');
    const base = {
      proveedorId: prov.id, fechaEmision: '2026-12-10', sucursalId, impuestoCosto: 1890,
      lineas: [{ descripcion: 'Pisco', productoId: pisco, cantidad: 2, costoUnitario: 3000 }, { descripcion: 'Despacho', categoriaGastoId: gasto, cantidad: 1, costoUnitario: 1000 }],
    };
    expect((await post('/compras', { ...base, tipo: 'boleta', folio: 9 })).estado).toBe(400);
    const c = await post('/compras', { ...base, tipo: 'factura', folio: 600 });
    expect(c.cuerpo).toMatchObject({ neto: 7000, iva: 1330, impuestoCosto: 1890, total: 10220 });
    expect(c.cuerpo.lineas.map((l: any) => l.impuesto)).toEqual([1890, 0]);
    const p = await ctx.http('PATCH', `/compras/${c.cuerpo.id}`, { token: t, cuerpo: { lineas: base.lineas } });
    expect(p.cuerpo).toMatchObject({ impuestoCosto: 1890, total: 10220 });
    const r = await post(`/compras/${c.cuerpo.id}/aceptar`);
    expect(r.cuerpo).toMatchObject({ estado: 'aceptada', saldo: 10220 });
    expect(await costo(pisco)).toBe(3945);
  });

  it('la recepción de una orden entra al costo con impuesto, la factura la salda exacta y la próxima orden sugiere el neto', async () => {
    const [prov] = await get('/proveedores?buscar=Licores');
    const oc = await post('/ordenes-compra', { proveedorId: prov.id, sucursalId, lineas: [{ productoId: pisco, cantidad: 10, costoUnitario: 3000 }] });
    expect(oc.cuerpo).toMatchObject({ neto: 30000, impuestoCosto: 9450 });
    if (oc.cuerpo.estado === 'por_aprobar') await post(`/ordenes-compra/${oc.cuerpo.id}/aprobar`);
    expect((await post(`/ordenes-compra/${oc.cuerpo.id}/recepciones`, { lineas: [{ productoId: pisco, cantidad: 10 }] })).estado).toBe(200);
    expect(await costo(pisco)).toBe(3945);
    const c = await recibir(504, [{ nombre: 'PISCO', codigo: 'PISCO', cantidad: 10, precio: 3000, impuesto: 24 }], [{ codigo: 24, tasa: 31.5, monto: 9450 }]);
    await ctx.http('PATCH', `/compras/${c.id}`, { token: t, cuerpo: { lineas: c.lineas, ordenCompraId: oc.cuerpo.id } });
    expect((await post(`/compras/${c.id}/aceptar`)).cuerpo.cruce.cuadra).toBe(true);
    // Recepción por facturar 39.450 + IVA 5.700 contra el proveedor, sin diferencia de precio.
    expect(Object.values(await asiento('compra', c.id)).sort((x, y) => x - y)).toEqual([-45150, 5700, 39450]);
    await ctx.http('PATCH', `/productos/${pisco}`, { token: t, cuerpo: { stockMinimo: 500 } });
    const sug = await get(`/produccion/compras-sugeridas?sucursalId=${sucursalId}&dias=14&historico=28`);
    const fila = JSON.stringify(sug).match(new RegExp(`"id":"${pisco}".*?"costoUnitario":([0-9.]+)`));
    expect(Number(fila![1])).toBe(3000);
  });

  it('el F29 solo advierte del ILA si hay facturas de bebidas sin él', async () => {
    const periodo = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()).slice(0, 7);
    const avisos = async () => ((await post(`/impuestos/f29/${periodo}/calcular`)).cuerpo.advertencias as string[]).filter((a) => a.includes('ILA'));
    const cajaId = (await get('/sucursales'))[0].cajas[0].id;
    await post(`/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
    const vender = async (extra: object, monto: number) => {
      const r = await post('/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: pisco, cantidad: 1 }], pagos: [{ medio: 'transferencia', monto }], ...extra });
      expect(r.estado).toBe(201);
    };
    await vender({}, 6990);
    expect(await avisos()).toEqual([]);
    const cliente = (await post('/clientes', { rut: '76.086.428-5', razonSocial: 'Restobar SpA', giro: 'Restaurante', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).cuerpo.id;
    await vender({ tipoDocumento: 'factura', clienteId: cliente }, 6990);
    expect(await avisos()).toEqual([expect.stringMatching(/^Hay 1 factura con bebidas afectas al impuesto adicional \(ILA\) por \$5\.874 neto en que no se cobró/)]);
  });
});
