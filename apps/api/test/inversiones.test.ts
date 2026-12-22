import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('inversiones a valor razonable (hito C9.3)', () => {
  let ctx: Contexto;
  let t: string;
  let cuentas: Record<string, string>;
  let fondo: any;
  let acciones: any;
  const hoy = hoyEnChile();
  const inicio = `${hoy.slice(0, 7)}-01`;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const estado = async (metodo: string, ruta: string, cuerpo?: unknown) => (await ctx.http(metodo, ruta, { token: t, cuerpo })).estado;
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Inversiones del Sur SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    cuentas = Object.fromEntries(((await ok('GET', '/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    await ok('POST', '/contabilidad/asientos', {
      fecha: inicio, glosa: 'Compra de cuotas de fondo mutuo',
      lineas: [{ cuentaId: cuentas['1.1.01.006'], debe: 1_000_000, haber: 0 }, { cuentaId: cuentas['3.1.01.001'], debe: 0, haber: 1_000_000 }],
    });
  });

  afterAll(() => ctx?.cerrar());

  it('crea inversiones: el costo es el saldo IFRS de la cuenta si es la única; con otra en la cuenta se pide el costo', async () => {
    expect(await estado('POST', '/inversiones', { nombre: 'Malo', tipo: 'fondo_mutuo', cuentaId: cuentas['2.1.01.002'], nivel: 1 })).toBe(400);
    expect(await estado('POST', '/inversiones', { nombre: 'Malo', tipo: 'fondo_mutuo', cuentaId: cuentas['1.1.01.006'], nivel: 1, cambiosEn: 'ori' })).toBe(400);
    fondo = await ok('POST', '/inversiones', { nombre: 'Fondo mutuo Renta', tipo: 'fondo_mutuo', cuentaId: cuentas['1.1.01.006'], nivel: 1, tecnica: 'Valor cuota' });
    expect(fondo).toMatchObject({ costo: 1_000_000, valorLibros: 1_000_000, cambiosEn: 'resultado', estado: 'vigente', ultimaValorizacion: null, valorizaciones: [] });
    expect(await estado('POST', '/inversiones', { nombre: 'Acciones Andina', tipo: 'acciones', cuentaId: cuentas['1.1.01.006'], nivel: 1, cambiosEn: 'ori' })).toBe(400);
    acciones = await ok('POST', '/inversiones', { nombre: 'Acciones Andina', tipo: 'acciones', cuentaId: cuentas['1.1.01.006'], nivel: 1, cambiosEn: 'ori', costo: 400_000 });
    expect(acciones).toMatchObject({ costo: 400_000, cambiosEn: 'ori' });
    // El fondo queda sin costo en una cuenta con dos inversiones: se le pide.
    expect(await estado('POST', `/inversiones/${fondo.id}/valorizaciones`, { fecha: hoy, valorRazonable: 1_050_000 })).toBe(400);
    fondo = await ok('PUT', `/inversiones/${fondo.id}`, { costo: 1_000_000 });
    expect(fondo.costo).toBe(1_000_000);
  });

  it('valoriza contra resultado (ganancia y pérdida) y contra la reserva (ORI), solo en el libro IFRS', async () => {
    const sube = await ok('POST', `/inversiones/${fondo.id}/valorizaciones`, { fecha: hoy, valorRazonable: 1_050_000, fuente: 'Cartola de la AGF' });
    expect(sube).toMatchObject({ valorLibros: 1_050_000, ultimaValorizacion: { fecha: hoy, valorRazonable: 1_050_000 } });
    expect(sube.valorizaciones[0]).toMatchObject({ valorLibrosAntes: 1_000_000, ajuste: 50_000, anulable: true });
    const a = await ok('GET', `/contabilidad/asientos/${sube.valorizaciones[0].asiento.id}`);
    expect(a.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    expect(neto(a, '1.1.05.001')).toBe(50_000);
    expect(neto(a, '4.2.01.011')).toBe(-50_000);

    const baja = await ok('POST', `/inversiones/${fondo.id}/valorizaciones`, { fecha: hoy, valorRazonable: 1_020_000 });
    expect(baja.valorizaciones[0]).toMatchObject({ valorLibrosAntes: 1_050_000, ajuste: -30_000 });
    expect(neto(await ok('GET', `/contabilidad/asientos/${baja.valorizaciones[0].asiento.id}`), '6.1.03.010')).toBe(30_000);

    const ori = await ok('POST', `/inversiones/${acciones.id}/valorizaciones`, { fecha: hoy, valorRazonable: 350_000 });
    const b = await ok('GET', `/contabilidad/asientos/${ori.valorizaciones[0].asiento.id}`);
    expect(neto(b, '3.1.05.002')).toBe(50_000);
    expect(neto(b, '1.1.05.001')).toBe(-50_000);

    const lista = await ok('GET', '/inversiones');
    expect(lista.map((i: any) => [i.nombre, i.valorLibros])).toEqual(expect.arrayContaining([['Fondo mutuo Renta', 1_020_000], ['Acciones Andina', 350_000]]));
  });

  it('anula solo la última valorización y reversa su asiento', async () => {
    const det = await ok('GET', `/inversiones/${fondo.id}`);
    const [ultima, primera] = det.valorizaciones;
    expect(await estado('POST', `/inversiones/valorizaciones/${primera.id}/anular`)).toBe(409);
    const r = await ok('POST', `/inversiones/valorizaciones/${ultima.id}/anular`);
    expect(r).toMatchObject({ valorLibros: 1_050_000, ultimaValorizacion: { valorRazonable: 1_050_000 } });
    expect(r.valorizaciones.find((v: any) => v.id === ultima.id)).toMatchObject({ anulada: true, anulable: false });
    expect((await ok('GET', `/contabilidad/asientos/${ultima.asiento.id}`)).vigente).toBe(false);
    expect(await estado('POST', `/inversiones/valorizaciones/${ultima.id}/anular`)).toBe(409);
    // La nota de mediciones a valor razonable las agrupa por nivel.
    const nota = (await ok('GET', `/contabilidad/notas?hasta=${hoy}`)).notas.find((n: any) => n.clave === 'valor_razonable');
    expect(nota.datos.tablas[0].filas.map((f: any[]) => [f[0], f[6]])).toEqual([['Acciones Andina', 350_000], ['Fondo mutuo Renta', 1_050_000]]);
    expect(nota.datos.tablas[1].filas[0]).toEqual(['Nivel 1 (precios cotizados)', 1_400_000]);
  });

  it('una inversión vendida no se valoriza; sin permiso 403; otra empresa no la ve', async () => {
    const vendida = await ok('PUT', `/inversiones/${acciones.id}`, { estado: 'vendida' });
    expect(vendida.estado).toBe('vendida');
    expect(await estado('POST', `/inversiones/${acciones.id}/valorizaciones`, { fecha: hoy, valorRazonable: 1 })).toBe(409);
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await ctx.http('POST', '/inversiones', { token: encargado.tokens.accessToken, cuerpo: { nombre: 'X', tipo: 'otro', cuentaId: cuentas['1.1.01.006'], nivel: 3 } })).estado).toBe(403);
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA', rubro: 'ferreteria' });
    expect((await ctx.http('GET', `/inversiones/${fondo.id}`, { token: otra.tokens.accessToken })).estado).toBe(404);
    expect((await ctx.http('GET', '/inversiones', { token: otra.tokens.accessToken })).cuerpo).toEqual([]);
  });
});
