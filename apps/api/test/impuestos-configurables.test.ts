import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

const HOY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const PERIODO = HOY.slice(0, 7);

/** Las tasas son de cada empresa y se cambian desde la app; el IVA anticipado de harina y carne se descuenta en el F29. */
describe('impuestos configurables e IVA anticipado', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let rut: string;
  let sucursalId: string;
  let cajaId: string;
  let harina: string;
  let vaso: string;
  let proveedorId: string;
  const pedir = (token: string) => (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'GET', ruta, { token, cuerpo });
  const get = async (ruta: string) => (await pedir(t)('GET', ruta)).cuerpo;
  const post = (ruta: string, cuerpo: unknown = {}) => pedir(t)('POST', ruta, cuerpo);
  const put = (ruta: string, cuerpo: unknown) => pedir(t)('PUT', ruta, cuerpo);
  const costo = async (id: string) => Number((await get(`/productos/${id}`)).costoPromedio);
  const asiento = async (origen: string, id: string) => {
    const { rows } = await ctx.db.pg.query<{ nombre: string; saldo: string }>(
      `SELECT c.nombre, sum(l.debe - l.haber) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND a.origen_id = $2 AND a.vigente GROUP BY c.nombre`, [origen, id]);
    return Object.fromEntries(rows.map((f) => [f.nombre, Number(f.saldo)]));
  };
  const lineas = (d: any) => Object.fromEntries(d.lineas.filter((l: any) => l.codigo).map((l: any) => [l.codigo, l.monto])) as Record<number, number>;
  const calcular = async () => (await post(`/impuestos/f29/${PERIODO}/calcular`)).cuerpo;
  const vender = async (precio: number) => {
    const r = await post('/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: vaso, cantidad: 1 }], pagos: [{ medio: 'transferencia', monto: precio }] });
    expect(r.estado).toBe(201);
    return r.cuerpo;
  };

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Panadería La Espiga SpA', rubro: 'minimarket' });
    t = d.tokens.accessToken;
    rut = d.yo.empresa.rut;
    const [suc] = await get('/sucursales');
    sucursalId = suc.id;
    cajaId = suc.cajas[0].id;
    harina = (await post('/productos', { nombre: 'Harina 25 kg', sku: 'HARINA', precio: 30000, codigoImpuestoAdicional: 19 })).cuerpo.id;
    vaso = (await post('/productos', { nombre: 'Vasos x 10', sku: 'VASOS', precio: 11900 })).cuerpo.id;
    await pedir(t)('PATCH', '/empresa', { giro: 'Panadería' });
    await put('/facturacion/datos', { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' });
    expect((await post('/facturacion/conectar')).estado).toBe(200);
    expect((await post(`/cajas/${cajaId}/turnos`, { fondoInicial: 0 })).estado).toBe(201);
    proveedorId = (await post('/proveedores', { rut: '96.509.660-4', razonSocial: 'Molino S.A.' })).cuerpo.id;
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  describe('IVA anticipado', () => {
    it('una factura de harina sincronizada separa el anticipo: no va al costo y queda en su cuenta', async () => {
      falsa.recibir({
        empresa: rut, folio: 71, rutEmisor: '96509660-4', razonSocialEmisor: 'Molino S.A.', lineas: [{ nombre: 'HARINA', codigo: 'HARINA', cantidad: 10, precio: 10000, impuesto: 19 }],
        otrosImpuestos: [{ codigo: 19, tasa: 12, monto: 12000 }, { codigo: 15, tasa: 19, monto: 999 }],
      });
      expect((await post('/compras/sincronizar')).cuerpo).toMatchObject({ nuevos: 1 });
      const [c] = await get('/compras?buscar=71');
      const detalle = await get(`/compras/${c.id}`);
      expect(detalle).toMatchObject({ neto: 100000, iva: 19000, otrosImpuestos: 12000, impuestoCosto: 0, ivaAnticipado: 12000, total: 131000 });
      expect((await post(`/compras/${c.id}/aceptar`)).estado).toBe(200);
      expect(await costo(harina)).toBe(10000);
      const a = await asiento('compra', c.id);
      expect(a['IVA anticipado por cambio de sujeto']).toBe(12000);
      expect(Object.values(a).sort((x, y) => x - y)).toEqual([-131000, 12000, 19000, 100000]);
    });

    it('a mano también, y una orden de compra lo anuncia sin sumarlo al costo', async () => {
      const r = await post('/compras', {
        tipo: 'factura', folio: 72, proveedorId, fechaEmision: HOY, sucursalId, ivaAnticipado: 1200, lineas: [{ descripcion: 'Harina', productoId: harina, cantidad: 1, costoUnitario: 10000 }],
      });
      expect(r.cuerpo).toMatchObject({ ivaAnticipado: 1200, impuestoCosto: 0, total: 13100 });
      expect((await post(`/compras/${r.cuerpo.id}/aceptar`)).estado).toBe(200);
      const oc = await post('/ordenes-compra', { proveedorId, sucursalId, lineas: [{ productoId: harina, cantidad: 10, costoUnitario: 10000 }] });
      expect(oc.cuerpo).toMatchObject({ neto: 100000, impuestoCosto: 0, ivaAnticipado: 12000 });
    });

    it('sin IVA que pagar el anticipo queda entero como remanente', async () => {
      const l = lineas(await calcular());
      expect(l).toMatchObject({ 556: 13200, 557: 0, 558: 0, 543: 13200, 598: 0, 573: 13200, 89: 0 });
    });

    it('con IVA que pagar se descuenta hasta donde alcanza, y el pago lo saca de su cuenta', async () => {
      const [{ iva }] = (await ctx.db.pg.query<{ iva: string }>(`SELECT sum(iva) AS iva FROM compras`)).rows;
      await pedir(t)('PATCH', `/productos/${vaso}`, { precio: 178500 });
      await vender(178500); // IVA 28.500
      const determinado = 28500 - Number(iva);
      const l = lineas(await calcular());
      expect(l).toMatchObject({ 89: determinado, 598: determinado, 573: 13200 - determinado });
      expect(l[91]).toBe(l[62]);

      const conRemanente = (await put(`/impuestos/f29/${PERIODO}/anticipo`, { remanente: 5000, devolucion: 1000 })).cuerpo;
      expect(lineas(conRemanente)).toMatchObject({ 557: 5000, 558: 1000, 543: 17200 });
      // Se conserva al recalcular y al cambiar el otro remanente, y se quita con null.
      expect(lineas(await calcular())).toMatchObject({ 557: 5000, 558: 1000 });
      expect(lineas((await put(`/impuestos/f29/${PERIODO}/remanente`, { monto: 0 })).cuerpo)).toMatchObject({ 557: 5000, 558: 1000 });
      expect(lineas((await put(`/impuestos/f29/${PERIODO}/anticipo`, { remanente: null, devolucion: null })).cuerpo)).toMatchObject({ 557: 0, 558: 0, 543: 13200 });

      const d = await get(`/impuestos/f29/${PERIODO}`);
      expect((await post(`/impuestos/f29/${PERIODO}/presentar`, { folio: '123456', fecha: HOY })).estado).toBe(200);
      const [banco] = (await get('/tesoreria/cuentas')).datos;
      const pago = await post(`/impuestos/f29/${PERIODO}/pagar`, { fecha: HOY, monto: lineas(d)[91], cuentaTesoreriaId: banco.id });
      expect(pago.estado).toBe(200);
      const { rows } = await ctx.db.pg.query<{ saldo: string }>(
        `SELECT sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id JOIN asientos a ON a.id = l.asiento_id
          WHERE c.nombre = 'IVA anticipado por cambio de sujeto' AND a.vigente`);
      expect(Number(rows[0].saldo)).toBe(lineas(d)[573]);
    });

    it('el reembolso del SII entra al banco, baja la cuenta del anticipo y calza con la cartola', async () => {
      const ruta = `/impuestos/f29/${PERIODO}/reembolsos`;
      const [banco] = (await get('/tesoreria/cuentas')).datos;
      const cuerpo = (monto: number, extra = {}) => ({ id: randomUUID(), fecha: HOY, monto, cuentaTesoreriaId: banco.id, ...extra });
      const devolucion = async () => (await get(`/impuestos/f29/${PERIODO}`)).devolucionAnticipo;
      expect(await devolucion()).toBeNull();
      expect((await post(ruta, cuerpo(100))).estado).toBe(409);

      // Se pide la devolución al rectificar; cuenta desde que se presenta.
      expect((await post(`/impuestos/f29/${PERIODO}/rectificar`)).estado).toBe(201);
      await put(`/impuestos/f29/${PERIODO}/anticipo`, { remanente: null, devolucion: 1000 });
      expect((await post(ruta, cuerpo(100))).estado).toBe(409);
      expect((await post(`/impuestos/f29/${PERIODO}/presentar`, { folio: '123457', fecha: HOY })).estado).toBe(200);
      expect(await devolucion()).toEqual({ solicitada: 1000, recibida: 0, pendiente: 1000, reembolsos: [] });

      expect((await post(ruta, cuerpo(1200, { reajuste: 100 }))).estado).toBe(400);
      expect((await post(ruta, cuerpo(400, { reajuste: 400 }))).estado).toBe(400);
      expect((await post(ruta, cuerpo(400, { fecha: '2020-01-01' }))).estado).toBe(400);
      const parte = cuerpo(400);
      expect((await post(ruta, parte)).cuerpo).toMatchObject({ recibida: 400, pendiente: 600 });
      // El mismo id reenviado no lo repite.
      expect((await post(ruta, parte)).cuerpo).toMatchObject({ recibida: 400, reembolsos: [{ id: parte.id }] });

      const resto = cuerpo(650);
      const completa = (await post(ruta, resto)).cuerpo;
      expect(completa).toMatchObject({ recibida: 1000, pendiente: 0 });
      expect(completa.reembolsos.find((r: any) => r.id === resto.id)).toMatchObject({ monto: 650, reajuste: 50, asientoId: expect.any(String) });
      const a = await asiento('reembolso_anticipo', resto.id);
      expect(a).toMatchObject({ 'IVA anticipado por cambio de sujeto': -600, 'Resultado por unidades de reajuste': -50 });
      expect(Object.values(a).reduce((x, y) => x + y, 0)).toBe(0);
      expect((await post(ruta, cuerpo(10))).estado).toBe(409);

      const cartola = await post(`/tesoreria/cuentas/${banco.id}/cartolas`, {
        nombreArchivo: 'cartola.xlsx',
        filas: [['BancoEstado'], ['Fecha', 'N° Documento', 'Descripción', 'Cargos', 'Abonos', 'Saldo'], [HOY.split('-').reverse().join('/'), '', 'TESORERIA GENERAL', '', '$650', '$650']],
      });
      expect(cartola.cuerpo).toMatchObject({ nuevas: 1, propuestas: 1 });
      const [m] = (await get(`/tesoreria/cuentas/${banco.id}/movimientos`)).datos;
      expect(m.conciliacion).toMatchObject({ regla: 'exacta', referencia: { tipo: 'reembolso_anticipo', id: resto.id } });
      expect((await post('/tesoreria/conciliaciones/confirmar', { ids: [m.conciliacion.id] })).estado).toBe(200);
      const anular = (id: string) => post(`/impuestos/reembolsos-anticipo/${id}/anular`, { motivo: 'Mal registrado' });
      expect((await anular(resto.id)).estado).toBe(409);
      expect((await anular(parte.id)).cuerpo).toMatchObject({ recibida: 600, pendiente: 400 });
      // Lo último que queda es la reversa: sale del banco y vuelve al anticipo.
      expect(await asiento('reembolso_anticipo', parte.id)).toMatchObject({ 'IVA anticipado por cambio de sujeto': 400 });
      expect((await anular(parte.id)).estado).toBe(409);

      // Una rectificatoria no puede pedir menos de lo que ya llegó.
      await post(`/impuestos/f29/${PERIODO}/rectificar`);
      await put(`/impuestos/f29/${PERIODO}/anticipo`, { remanente: null, devolucion: 500 });
      expect((await post(`/impuestos/f29/${PERIODO}/presentar`, { folio: '123458', fecha: HOY })).cuerpo.mensaje).toContain('558');
      await put(`/impuestos/f29/${PERIODO}/anticipo`, { remanente: null, devolucion: 600 });
      expect((await post(`/impuestos/f29/${PERIODO}/presentar`, { folio: '123458', fecha: HOY })).estado).toBe(200);
      expect(await devolucion()).toMatchObject({ solicitada: 600, recibida: 600, pendiente: 0 });
    });
  });

  describe('configuración', () => {
    it('la sesión trae los impuestos con su vigencia', async () => {
      const yo = await get('/auth/yo');
      expect(yo.impuestos.iva).toEqual([{ desde: '2003-10-01', tasa: 19 }]);
      expect(yo.impuestos.retencionHonorarios).toContainEqual({ desde: '2027-01-01', tasa: 16 });
      expect(yo.impuestos.adicionales.find((i: any) => i.codigo === 24)).toEqual({ codigo: 24, nombre: 'Licores, pisco y destilados', tratamiento: 'costo', activo: true, f29: { debito: 577, compras: 575, credito: 576 }, tasas: [{ desde: '2014-10-01', tasa: 31.5 }] });
      expect(await get('/impuestos/parametros')).toEqual(yo.impuestos);
    });

    it('una tasa nueva rige desde su fecha y no toca lo ya vendido', async () => {
      const antes = await vender(178500);
      expect((await put('/impuestos/tasas', { impuesto: 'iva', desde: HOY, tasa: 20.5 })).cuerpo.iva).toHaveLength(2);
      const despues = await vender(178500);
      const [a, b] = await Promise.all([antes, despues].map((v) => get(`/ventas/${v.id}`)));
      expect([a.totales?.iva ?? a.iva, b.totales?.iva ?? b.iva]).toEqual([28500, 30367]);
      const compra = (fecha: string, folio: number) =>
        post('/compras', { tipo: 'factura', folio, proveedorId, fechaEmision: fecha, sucursalId, lineas: [{ descripcion: 'Vasos', productoId: vaso, cantidad: 1, costoUnitario: 10000 }] });
      expect((await compra(HOY, 81)).cuerpo.iva).toBe(2050);
      expect((await compra('2026-01-15', 82)).cuerpo.iva).toBe(1900);
      expect((await post('/impuestos/tasas/quitar', { impuesto: 'iva', desde: HOY })).cuerpo.iva).toEqual([{ desde: '2003-10-01', tasa: 19 }]);
      expect((await post('/impuestos/tasas/quitar', { impuesto: 'iva', desde: '2003-10-01' })).estado).toBe(400);
      expect((await post('/impuestos/tasas/quitar', { impuesto: 'iva', desde: '2020-01-01' })).estado).toBe(404);
    });

    it('se crea un impuesto propio, se elige qué hacer con él y un producto solo usa los activos', async () => {
      const nuevo = { nombre: 'Impuesto al lujo', tratamiento: 'costo' };
      expect((await put('/impuestos/adicionales/23', nuevo)).estado).toBe(400);
      const r = await put('/impuestos/adicionales/23', { ...nuevo, tasa: 15, desde: '2020-01-01' });
      expect(r.cuerpo.adicionales).toContainEqual({ codigo: 23, ...nuevo, activo: true, f29: null, tasas: [{ desde: '2020-01-01', tasa: 15 }] });
      expect((await put('/impuestos/tasas', { impuesto: '23', desde: '2026-01-01', tasa: 16 })).estado).toBe(200);
      const joya = await post('/productos', { nombre: 'Joya', precio: 100000, codigoImpuestoAdicional: 23 });
      expect(joya.estado).toBe(201);
      const oc = () => post('/ordenes-compra', { proveedorId, sucursalId, lineas: [{ productoId: joya.cuerpo.id, cantidad: 1, costoUnitario: 10000 }] });
      expect((await oc()).cuerpo).toMatchObject({ impuestoCosto: 1600, ivaAnticipado: 0 });
      await put('/impuestos/adicionales/23', { nombre: 'Impuesto al lujo', tratamiento: 'anticipo', activo: false });
      expect((await oc()).cuerpo).toMatchObject({ impuestoCosto: 0, ivaAnticipado: 1600 });
      expect((await post('/productos', { nombre: 'Otra joya', precio: 1, codigoImpuestoAdicional: 23 })).estado).toBe(400);
      expect((await post('/productos', { nombre: 'Otra más', precio: 1, codigoImpuestoAdicional: 777 })).estado).toBe(400);
      // El producto que ya lo tenía se puede seguir editando.
      expect((await pedir(t)('PATCH', `/productos/${joya.cuerpo.id}`, { nombre: 'Joya fina', codigoImpuestoAdicional: 23 })).estado).toBe(200);
    });

    it('rechaza tasas imposibles e impuestos que no existen, y otra empresa no ve los cambios', async () => {
      for (const d of [{ impuesto: 'iva', desde: HOY, tasa: 101 }, { impuesto: 'iva', desde: '2026-02-30', tasa: 10 }, { impuesto: 'otro', desde: HOY, tasa: 10 }, { impuesto: 'iva', desde: HOY, tasa: 1.2345 }]) {
        expect((await put('/impuestos/tasas', d)).estado).toBe(400);
      }
      expect((await put('/impuestos/tasas', { impuesto: '888', desde: HOY, tasa: 10 })).estado).toBe(404);
      const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra SpA', rubro: 'ferreteria', rut: '76.543.210-3', email: `otra-${randomUUID()}@prueba.cl` } as never);
      const suyos = (await pedir(otra.tokens.accessToken)('GET', '/impuestos/parametros')).cuerpo;
      expect(suyos.adicionales.some((i: any) => i.codigo === 23)).toBe(false);
    });
  });
});
