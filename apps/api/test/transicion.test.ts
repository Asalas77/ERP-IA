import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';
import { tasaEn } from '@erpia/dominio';
import { TRIBUTARIOS } from './tributarios';

/** Impuesto diferido de las diferencias del ejemplo ($10.000 y $400.000), con la tasa de renta de hoy. */
const DIFERIDO = 4_100 * tasaEn(TRIBUTARIOS.rentaProPyme, hoyEnChile());

describe('transición a IFRS (hito C5.2)', () => {
  let ctx: Contexto;
  let t: string;
  const hoy = hoyEnChile();
  const anio = Number(hoy.slice(0, 4));

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Transición SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    const sucursalId = (await get('/sucursales'))[0].id;
    // Una pala que costó $12.000 y se vende a $10.000 neto: VNR menor que el costo.
    const pala = (await ok('POST', '/productos', { nombre: 'Pala punta', precio: 11900 })).id;
    await ok('POST', '/stock/movimientos', { productoId: pala, sucursalId, tipo: 'ingreso', cantidad: 5, costoUnitario: 12000 });
    await ok('PUT', `/contabilidad/ajustes/vacaciones/${hoy.slice(0, 7)}`, { montoTotal: 400_000, nota: 'Saldo de vacaciones al día de hoy' });
  });

  afterAll(() => ctx?.cerrar());

  it('por defecto propone el inicio del ejercicio anterior y lista las exenciones', async () => {
    const r = await get('/contabilidad/transicion');
    expect(r).toMatchObject({ estado: 'borrador', porDefecto: true, fechaTransicion: `${anio - 1}-01-01`, asientoId: null, conciliacion: null });
    expect(r.exenciones.map((e: any) => e.clave)).toEqual(['costo_atribuido_ppe', 'combinaciones_negocios', 'arrendamientos', 'diferencias_conversion', 'estimaciones']);
    expect(r.exenciones.every((e: any) => !e.elegida)).toBe(true);
    expect(r.propuesta.conciliacion.cuadra).toBe(true);
  });

  it('a la fecha de hoy la propuesta y la conciliación cuadran', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await ctx.http('PUT', '/contabilidad/transicion', { token: encargado.tokens.accessToken, cuerpo: { fechaTransicion: hoy, exenciones: [] } })).estado).toBe(403);
    expect((await ctx.http('PUT', '/contabilidad/transicion', { token: t, cuerpo: { fechaTransicion: `${anio + 1}-01-01`, exenciones: [] } })).estado).toBe(400);

    const r = await ok('PUT', '/contabilidad/transicion', { fechaTransicion: hoy, exenciones: ['costo_atribuido_ppe', 'estimaciones'] });
    expect(r).toMatchObject({ estado: 'borrador', porDefecto: false, fechaTransicion: hoy });
    expect(r.exenciones.filter((e: any) => e.elegida).map((e: any) => e.clave)).toEqual(['costo_atribuido_ppe', 'estimaciones']);
    const efecto = (tipo: string) => r.propuesta.ajustes.find((a: any) => a.tipo === tipo).efectoPatrimonio;
    expect(efecto('vnr')).toBe(-10_000);
    expect(efecto('vacaciones')).toBe(-400_000);
    expect(efecto('deterioro_deudores')).toBe(0);
    // Activo diferido por la estimación de VNR y la provisión de vacaciones (solo IFRS).
    expect(efecto('impuestos_diferidos')).toBe(DIFERIDO);

    const c = r.propuesta.conciliacion;
    expect(c.cuadra).toBe(true);
    expect(c.patrimonioTributario + c.diferenciasPrevias + -10_000 + -400_000 + DIFERIDO).toBe(c.patrimonioIfrs);
    expect(c.filas.at(-1)).toMatchObject({ monto: c.patrimonioIfrs });
    const lineas = r.propuesta.lineas;
    expect(lineas.reduce((s: number, l: any) => s + l.debe - l.haber, 0)).toBe(0);
    const acumulados = lineas.filter((l: any) => l.cuenta.codigo.startsWith('3.')).reduce((s: number, l: any) => s + l.haber - l.debe, 0);
    expect(acumulados).toBe(-10_000 - 400_000 + DIFERIDO);
  });

  it('aplicar registra un asiento solo en el libro IFRS; aplicar dos veces o modificarla responde 409', async () => {
    const tribAntes = await get(`/contabilidad/balance?libro=tributario&hasta=${hoy}`);
    const r = await ok('POST', '/contabilidad/transicion/aplicar', {});
    expect(r).toMatchObject({ estado: 'aplicada', propuesta: null, asientoId: expect.any(String), aplicadaEn: expect.any(String), conciliacion: { cuadra: true } });
    const a = await get(`/contabilidad/asientos/${r.asientoId}`);
    expect(a).toMatchObject({ tipo: 'ajuste', origen: 'transicion_ifrs', fecha: hoy, enlace: { ruta: '/contabilidad/transicion' } });
    expect(a.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    expect(await get(`/contabilidad/balance?libro=tributario&hasta=${hoy}`)).toEqual(tribAntes);

    const ifrs = await get(`/contabilidad/estados?libro=ifrs&hasta=${hoy}`);
    expect(ifrs.situacion.totalActivos.actual).toBe(ifrs.situacion.totalPasivosPatrimonio.actual);

    expect((await ctx.http('POST', '/contabilidad/transicion/aplicar', { token: t, cuerpo: {} })).estado).toBe(409);
    expect((await ctx.http('PUT', '/contabilidad/transicion', { token: t, cuerpo: { fechaTransicion: hoy, exenciones: [] } })).estado).toBe(409);
    expect(await get('/contabilidad/transicion')).toMatchObject({ estado: 'aplicada', asientoId: r.asientoId });

    // La nota de bases menciona la transición con su conciliación.
    const notas = await get(`/contabilidad/notas?hasta=${hoy}`);
    const bases = notas.notas.find((n: any) => n.clave === 'bases');
    expect(bases.texto).toMatch(/fecha de transición/);
    expect(bases.datos.tablas).toHaveLength(2);
  });
});
