import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

const HOY = hoyEnChile();
const PERIODO = HOY.slice(0, 7);

/** Cada compra dice para qué se usa: su IVA da todo el crédito, una proporción (uso común) o ninguno (ventas exentas). */
describe('uso del IVA de las compras', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let sucursalId: string;
  let categoriaGastoId: string;
  const proveedor: Record<string, string> = {};
  const compra: Record<string, string> = {};
  let folio = 100;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'GET', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await pedir(metodo, ruta, cuerpo);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
    return r.cuerpo;
  };
  const facturar = async (proveedorId: string, neto: number, extra: Record<string, unknown> = {}) => {
    const c = await ok('POST', '/compras', {
      proveedorId, tipo: 'factura', folio: folio++, fechaEmision: HOY, sucursalId, lineas: [{ descripcion: 'Servicio', categoriaGastoId, cantidad: 1, costoUnitario: neto }], ...extra,
    });
    await ok('POST', `/compras/${c.id}/aceptar`, {});
    return ok('GET', `/compras/${c.id}`);
  };
  /** Saldo por cuenta de todo lo registrado para un origen, con sus reversas. */
  const saldos = async (origen: string, id?: string) => {
    const { rows } = await ctx.db.pg.query<{ nombre: string; saldo: string }>(
      `SELECT c.nombre, sum(l.debe - l.haber) AS saldo FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
        WHERE a.origen = $1 AND ($2::text IS NULL OR a.origen_id = $2) GROUP BY c.nombre HAVING sum(l.debe - l.haber) <> 0`, [origen, id ?? null]);
    return Object.fromEntries(rows.map((f) => [f.nombre, Number(f.saldo)]));
  };
  const linea = (d: any, k: number | string) => d.lineas.find((l: any) => (typeof k === 'number' ? l.codigo === k : l.clave === k));
  const f29 = (accion: string, cuerpo: unknown = {}) => ok('POST', `/impuestos/f29/${PERIODO}/${accion}`, cuerpo);
  const usar = (id: string, uso: string) => pedir('PUT', `/compras/${id}/uso-iva`, { uso });

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    t = (await registrarEmpresa(ctx, { razonSocial: 'Librería y Bazar SpA', rubro: 'minimarket' })).tokens.accessToken;
    await ok('PATCH', '/empresa', { giro: 'Librería' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' });
    await ok('POST', '/facturacion/conectar');
    const [suc] = await ok('GET', '/sucursales');
    sucursalId = suc.id;
    categoriaGastoId = (await ok('GET', '/categorias-gasto'))[0].id;
    proveedor.luz = (await ok('POST', '/proveedores', { rut: '96.509.660-4', razonSocial: 'Eléctrica S.A.' })).id;
    proveedor.libros = (await ok('POST', '/proveedores', { rut: '77.111.222-6', razonSocial: 'Editorial Ltda.' })).id;
    await ok('POST', `/cajas/${suc.cajas[0].id}/turnos`, { fondoInicial: 0 });
    // Ventas: 10.000 netos afectos y 30.000 exentos (25 % afecto).
    for (const [nombre, precio, exento] of [['Cuaderno', 11900, false], ['Libro exento', 30000, true]] as const) {
      const p = await ok('POST', '/productos', { nombre, precio, exento });
      await ok('POST', '/ventas', { id: randomUUID(), cajaId: suc.cajas[0].id, lineas: [{ productoId: p.id, cantidad: 1 }], pagos: [{ medio: 'transferencia', monto: precio }] });
    }
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('una compra parte con todo el crédito y el F29 pide indicar su uso', async () => {
    const c = await facturar(proveedor.luz, 100000);
    compra.luz = c.id;
    expect(c).toMatchObject({ iva: 19000, ivaNoRecuperable: 0, usoIva: 'afecto' });
    const d = await f29('calcular');
    expect(linea(d, 520).monto).toBe(19000);
    expect(linea(d, 'uso_comun_porcentaje')).toBeUndefined();
    expect(d.advertencias.join()).toContain('uso común');
  });

  it('uso común: el F29 toma la proporción de las ventas afectas, y se puede ingresar a mano', async () => {
    expect((await usar(compra.luz, 'comun')).cuerpo).toMatchObject({ usoIva: 'comun', ivaNoRecuperable: 0 });
    let d = await f29('calcular');
    expect(linea(d, 'uso_comun_porcentaje')).toMatchObject({ monto: 25, origen: { tipo: 'calculo' } });
    expect(linea(d, 'uso_comun_sin_credito').monto).toBe(14250);
    expect(linea(d, 520).monto).toBe(4750);

    d = await ok('PUT', `/impuestos/f29/${PERIODO}/proporcion`, { porcentaje: 33.3 });
    expect(linea(d, 520).monto).toBe(6327);
    // Lo ingresado a mano se mantiene al recalcular; vacío vuelve al calculado.
    expect(linea(await f29('calcular'), 'uso_comun_porcentaje')).toMatchObject({ monto: 33.3, origen: { tipo: 'manual' } });
    expect(linea(await ok('PUT', `/impuestos/f29/${PERIODO}/proporcion`, { porcentaje: null }), 520).monto).toBe(4750);
    expect((await pedir('PUT', `/impuestos/f29/${PERIODO}/proporcion`, { porcentaje: 101 })).estado).toBe(400);
  });

  it('la siguiente compra al mismo proveedor toma el mismo uso', async () => {
    const c = await facturar(proveedor.luz, 10000);
    expect(c.usoIva).toBe('comun');
    await ok('POST', `/compras/${c.id}/anular`);
    const boleta = await facturar(proveedor.luz, 1190, { tipo: 'boleta', folio: undefined });
    expect(boleta).toMatchObject({ usoIva: null, ivaNoRecuperable: 190 });
    expect((await usar(boleta.id, 'comun')).estado).toBe(400);
  });

  it('para ventas exentas: el IVA no se recupera y su asiento se rehace al cambiar el uso', async () => {
    const c = await facturar(proveedor.libros, 50000, { usoIva: 'exento' });
    compra.libros = c.id;
    expect(c).toMatchObject({ usoIva: 'exento', iva: 9500, ivaNoRecuperable: 9500, total: 59500 });
    expect(await saldos('compra', c.id)).toMatchObject({ 'IVA no recuperable': 9500 });
    expect((await usar(c.id, 'afecto')).cuerpo).toMatchObject({ ivaNoRecuperable: 0 });
    const s = await saldos('compra', c.id);
    expect(s).toMatchObject({ 'IVA crédito fiscal': 9500 });
    expect(s['IVA no recuperable']).toBeUndefined();
    expect((await usar(c.id, 'exento')).estado).toBe(200);
    expect(linea(await f29('calcular'), 520).monto).toBe(4750);
    const uso = (await ok('GET', `/impuestos/f29/${PERIODO}/uso-iva`)).datos;
    expect(uso.map((x: any) => x.usoIva).sort()).toEqual(['comun', 'exento']);
  });

  it('el libro electrónico lleva el IVA de uso común con su factor', async () => {
    await ok('POST', '/impuestos/libros/compras/generar', { periodo: PERIODO });
    const cuerpo = falsa.libros.at(-1)!.cuerpo;
    expect(cuerpo.factorProporcionalidad).toBe(0.25);
    const de = (rut: string) => cuerpo.documentos.find((d: any) => d.rutProveedor === rut);
    expect(de('96509660-4')).toMatchObject({ montoIva: 0, ivaUsoComun: 19000 });
    expect(de('77111222-6')).toMatchObject({ montoIva: 0, ivaNoRecuperable: [{ codigo: 1, monto: 9500 }] });
    // Con el código real de API_SII al lado, el cuerpo pasa su esquema.
    const dto = path.join(process.env.API_SII_DIST ?? path.resolve(__dirname, '..', '..', '..', '..', 'API_SII', 'apps', 'api', 'dist'), 'libros', 'libros.dto.js');
    if (existsSync(dto)) {
      const { generarLibroComprasSchema } = await import(/* @vite-ignore */ pathToFileURL(dto).href);
      expect(generarLibroComprasSchema.validate(cuerpo).error).toBeUndefined();
    }
  });

  it('al presentar, lo que no da crédito pasa a gasto; rectificar lo corrige', async () => {
    await f29('presentar', { folio: '900', fecha: HOY });
    expect(await saldos('iva_proporcional')).toEqual({ 'IVA no recuperable': 14250, 'IVA crédito fiscal': -14250 });
    expect((await ok('GET', '/contabilidad/asientos?limite=5')).datos.length).toBeGreaterThan(0);
    expect((await usar(compra.luz, 'afecto')).cuerpo.mensaje).toContain('rectifícalo');

    await f29('rectificar');
    expect((await usar(compra.luz, 'afecto')).estado).toBe(200);
    expect(linea(await f29('calcular'), 520).monto).toBe(19000);
    await usar(compra.luz, 'comun');
    await ok('PUT', `/impuestos/f29/${PERIODO}/proporcion`, { porcentaje: 50 });
    await f29('presentar', { folio: '901', fecha: HOY });
    expect(await saldos('iva_proporcional')).toEqual({ 'IVA no recuperable': 9500, 'IVA crédito fiscal': -9500 });
  });
});
