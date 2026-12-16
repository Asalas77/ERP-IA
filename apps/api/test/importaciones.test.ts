import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

describe('importaciones con DIN y costeo (hito C7.2)', () => {
  let ctx: Contexto;
  const hoy = hoyEnChile();
  const periodo = hoy.slice(0, 7);

  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  async function empresa(nombre: string) {
    const e = await registrarEmpresa(ctx, { razonSocial: nombre });
    const t = e.tokens.accessToken;
    const llamar = async (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: t, cuerpo });
    const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
      const r = await llamar(metodo, ruta, cuerpo);
      if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
      return r.cuerpo;
    };
    const sucursalId = (await ok('GET', '/sucursales'))[0].id as string;
    const categoria = (await ok('GET', '/categorias-gasto'))[0].id as string;
    const asientosDe = async (origen: string, origenId?: string) => {
      const lista = (await ok('GET', `/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
      const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
      return Promise.all(filtrados.map((a) => ok('GET', `/contabilidad/asientos/${a.id}`)));
    };
    await ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: hoy, valor: 950 }] });
    const proveedor = await ok('POST', '/proveedores', { extranjero: true, pais: 'US', identificadorFiscal: '98-7654321', razonSocial: 'ACME Inc.', moneda: 'USD' });
    const agente = await ok('POST', '/proveedores', { rut: '76.086.428-5', razonSocial: 'Agencia de Aduanas Sur Ltda.' });
    const a = await ok('POST', '/productos', { nombre: 'Taladro importado', precio: 99000 });
    const b = await ok('POST', '/productos', { nombre: 'Broca importada', precio: 9900 });
    return { ...e, t, llamar, ok, sucursalId, categoria, asientosDe, proveedor, agente, a, b };
  }
  type Empresa = Awaited<ReturnType<typeof empresa>>;
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);

  /** Factura del proveedor: 10 taladros a 50 USD, 20 brocas a 25 USD y 100 USD de flete cobrado por él. */
  const facturaProveedor = (e: Empresa, importacionId: string | undefined, folio: number) =>
    e.llamar('POST', '/compras', {
      proveedorId: e.proveedor.id, tipo: 'factura_extranjera', folio, fechaEmision: hoy, sucursalId: e.sucursalId, moneda: 'USD', ...(importacionId ? { importacionId } : {}),
      lineas: [
        { descripcion: 'Taladros', productoId: e.a.id, cantidad: 10, costoUnitario: 50 },
        { descripcion: 'Brocas', productoId: e.b.id, cantidad: 20, costoUnitario: 25 },
        { descripcion: 'Flete internacional', categoriaGastoId: e.categoria, cantidad: 1, costoUnitario: 100 },
      ],
    });
  const gastoAgente = (e: Empresa, importacionId: string, folio: number, monto = 100000) =>
    e.llamar('POST', '/compras', {
      proveedorId: e.agente.id, tipo: 'factura', folio, fechaEmision: hoy, sucursalId: e.sucursalId, importacionId,
      lineas: [{ descripcion: 'Honorarios de agente de aduanas', categoriaGastoId: e.categoria, cantidad: 1, costoUnitario: monto }],
    });

  it('factura del proveedor, gasto de internación y DIN se acumulan en tránsito; al costear entran al inventario', async () => {
    const e = await empresa('Importadora Andes SpA');
    // Solo proveedores extranjeros.
    expect((await e.llamar('POST', '/importaciones', { proveedorId: e.agente.id, referencia: 'Contenedor 1', sucursalId: e.sucursalId })).estado).toBe(400);
    const im = await e.ok('POST', '/importaciones', { proveedorId: e.proveedor.id, referencia: 'Contenedor MSCU 1234567', sucursalId: e.sucursalId });
    expect(im).toMatchObject({ numero: 1, estado: 'abierta', moneda: 'USD', criterio: 'valor', din: { derechosPorcentaje: 6, pago: null } });

    const f = await facturaProveedor(e, im.id, 501);
    expect(f.estado).toBe(201);
    expect(f.cuerpo).toMatchObject({ importacionId: im.id, total: 1045000 });
    await e.ok('POST', `/compras/${f.cuerpo.id}/aceptar`, {});
    // Aceptada dentro de una importación: no mueve stock y carga a mercaderías en tránsito.
    expect((await e.ok('GET', `/productos/${e.a.id}/kardex`)).datos).toHaveLength(0);
    const [af] = await e.asientosDe('compra', f.cuerpo.id);
    expect(neto(af, '1.1.04.004')).toBe(1045000);
    expect(neto(af, '2.1.01.001')).toBe(-1045000);
    expect(cuadra(af)).toBe(true);

    const g = await gastoAgente(e, im.id, 77);
    expect(g.estado).toBe(201);
    await e.ok('POST', `/compras/${g.cuerpo.id}/aceptar`, {});
    const [ag] = await e.asientosDe('compra', g.cuerpo.id);
    expect(neto(ag, '1.1.04.004')).toBe(100000);
    expect(neto(ag, '1.1.03.001')).toBe(19000);

    // Sin la DIN pagada no se costea.
    const antes = await e.llamar('POST', `/importaciones/${im.id}/costear`, {});
    expect(antes.estado).toBe(409);
    expect(antes.cuerpo.mensaje).toMatch(/Falta registrar el pago de la DIN/);

    const din = await e.ok('PATCH', `/importaciones/${im.id}`, { din: { numero: '2340012345', fechaAceptacion: hoy, tipoCambio: 950, fob: 1000, flete: 100, seguro: 0 } });
    expect(din.din).toMatchObject({ cif: 1100, cifPesos: 1045000, derechos: 62700, iva: 210463 });
    const pagada = await e.ok('POST', `/importaciones/${im.id}/pago-din`, { fecha: hoy });
    expect(pagada.din.pago).toMatchObject({ fecha: hoy, total: 273163 });
    const [ad] = await e.asientosDe('pago_din', im.id);
    expect(neto(ad, '1.1.04.004')).toBe(62700);
    expect(neto(ad, '1.1.03.001')).toBe(210463);
    expect(neto(ad, '1.1.01.003')).toBe(-273163);
    // Con la DIN pagada ya no se modifica.
    expect((await e.llamar('PATCH', `/importaciones/${im.id}`, { din: { derechosPorcentaje: 0 } })).estado).toBe(409);

    const detalle = await e.ok('GET', `/importaciones/${im.id}`);
    expect(detalle.pendientes).toEqual([]);
    expect(detalle.resumen).toMatchObject({ mercaderia: 950000, otrosCargos: 95000, gastos: 100000, derechos: 62700, total: 1207700, transitoContabilizado: 1207700, ivaImportacion: 210463 });
    expect(detalle.documentos.map((d: any) => [d.clase, d.transito])).toEqual([['mercaderia', 1045000], ['gasto', 100000]]);
    // Por valor: mitad y mitad (los dos productos valen 500 USD).
    expect(detalle.prorrateo.lineas.map((l: any) => [l.costoFob, l.fleteSeguro, l.derechos, l.gastos, l.costoTotal, l.costoUnitario])).toEqual([
      [475000, 47500, 31350, 50000, 603850, 60385],
      [475000, 47500, 31350, 50000, 603850, 30192.5],
    ]);
    expect(detalle.prorrateo.total).toBe(1207700);

    const costeada = await e.ok('POST', `/importaciones/${im.id}/costear`, {});
    expect(costeada).toMatchObject({ estado: 'costeada', costeo: { fecha: hoy, total: 1207700 }, resumen: { transitoContabilizado: 0 } });
    const kardex = (await e.ok('GET', `/productos/${e.a.id}/kardex`)).datos;
    expect(kardex.map((m: any) => [m.tipo, m.cantidad, m.costoUnitario])).toEqual([['ingreso', 10, 60385]]);
    const [ac] = await e.asientosDe('costeo_importacion', im.id);
    expect(neto(ac, '1.1.04.001')).toBe(1207700);
    expect(neto(ac, '1.1.04.004')).toBe(-1207700);

    // Un gasto que llega tarde ya no entra a la importación costeada.
    const tarde = await gastoAgente(e, im.id, 78, 5000);
    expect(tarde.estado).toBe(409);
    expect(tarde.cuerpo.mensaje).toMatch(/costeada/);
    expect((await e.llamar('POST', `/compras/${g.cuerpo.id}/anular`, { motivo: 'Error' })).estado).toBe(409);
    expect((await e.llamar('POST', `/importaciones/${im.id}/anular`, { motivo: 'Error' })).estado).toBe(409);

    // F29: el IVA de la DIN va al 535 y suma a los créditos.
    const f29 = await e.ok('POST', `/impuestos/f29/${periodo}/calcular`);
    const l535 = f29.lineas.find((l: any) => l.codigo === 535);
    expect(l535).toMatchObject({ monto: 210463, cantidad: 1, codigoCantidad: 534 });
    const m = (c: number) => f29.lineas.find((l: any) => l.codigo === c)?.monto ?? 0;
    expect(m(537)).toBe(m(520) + m(525) - m(528) + m(532) + m(504) + 210463);
    expect(m(520)).toBe(19000);
  });

  it('vincula y desvincula documentos, valida el peso y la anulación libera los documentos', async () => {
    const e = await empresa('Importadora Pacífico SpA');
    const im = await e.ok('POST', '/importaciones', { proveedorId: e.proveedor.id, referencia: 'Embarque aéreo 7', sucursalId: e.sucursalId, criterio: 'peso' });

    // Una factura por revisar se vincula después de registrada.
    const f = await facturaProveedor(e, undefined, 900);
    expect(f.cuerpo.importacionId).toBeNull();
    expect((await e.ok('GET', `/compras?sinImportacion=1`)).some((c: any) => c.id === f.cuerpo.id)).toBe(true);
    await e.ok('POST', `/importaciones/${im.id}/documentos`, { compraId: f.cuerpo.id });
    expect((await e.ok('GET', `/compras/${f.cuerpo.id}`)).importacion).toMatchObject({ id: im.id, numero: im.numero });
    // Otro proveedor extranjero no puede aportar a esta importación.
    const otro = await e.ok('POST', '/proveedores', { extranjero: true, pais: 'CN', identificadorFiscal: 'CN-1', razonSocial: 'Shenzhen Tools', moneda: 'USD' });
    const ajena = await e.llamar('POST', '/compras', {
      proveedorId: otro.id, tipo: 'factura_extranjera', folio: 1, fechaEmision: hoy, sucursalId: e.sucursalId, moneda: 'USD',
      lineas: [{ descripcion: 'x', productoId: e.a.id, cantidad: 1, costoUnitario: 1 }],
    });
    expect((await e.llamar('POST', `/importaciones/${im.id}/documentos`, { compraId: ajena.cuerpo.id })).estado).toBe(400);

    let d = await e.ok('GET', `/importaciones/${im.id}`);
    expect(d.pendientes).toEqual(expect.arrayContaining([expect.stringMatching(/no está aceptada/), 'Indica el peso de cada línea de producto para prorratear por peso']));
    d = await e.ok('PATCH', `/importaciones/${im.id}`, { pesos: [{ compraId: f.cuerpo.id, linea: 1, peso: 30 }, { compraId: f.cuerpo.id, linea: 2, peso: 10 }] });
    expect(d.pendientes).not.toContain('Indica el peso de cada línea de producto para prorratear por peso');
    // Por peso: 3/4 del flete al taladro.
    expect(d.prorrateo.lineas.map((l: any) => l.fleteSeguro)).toEqual([71250, 23750]);

    // Aceptada (sin mover stock) se puede desvincular: entra al stock como una compra normal y rehace su asiento.
    await e.ok('POST', `/compras/${f.cuerpo.id}/aceptar`, {});
    expect((await e.ok('GET', `/productos/${e.a.id}/kardex`)).datos).toHaveLength(0);
    await e.ok('DELETE', `/importaciones/${im.id}/documentos/${f.cuerpo.id}`);
    expect((await e.ok('GET', `/compras/${f.cuerpo.id}`)).importacion).toBeNull();
    expect((await e.ok('GET', `/productos/${e.a.id}/kardex`)).datos).toHaveLength(1);
    const [af] = await e.asientosDe('compra', f.cuerpo.id);
    expect(neto(af, '1.1.04.004')).toBe(0);
    expect(cuadra(af)).toBe(true);
    // Ya movió stock: no se vuelve a vincular.
    expect((await e.llamar('POST', `/importaciones/${im.id}/documentos`, { compraId: f.cuerpo.id })).estado).toBe(409);

    // Anular la importación libera sus documentos.
    const g = await gastoAgente(e, im.id, 12);
    const anulada = await e.ok('POST', `/importaciones/${im.id}/anular`, { motivo: 'El embarque se canceló' });
    expect(anulada).toMatchObject({ estado: 'anulada', anulacion: { motivo: 'El embarque se canceló' } });
    expect((await e.ok('GET', `/compras/${g.cuerpo.id}`)).importacion).toBeNull();
    expect((await e.ok('GET', '/importaciones?estado=anulada')).datos).toHaveLength(1);
  });

  it('pide permisos de compras', async () => {
    const e = await empresa('Importadora Permisos SpA');
    const sin = await ctx.http('GET', '/importaciones', {});
    expect(sin.estado).toBe(401);
    expect((await e.ok('GET', '/importaciones')).datos).toEqual([]);
  });
});
