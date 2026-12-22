import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('notas a los estados financieros (hito C5.2)', () => {
  let ctx: Contexto;
  let t: string;
  const hoy = hoyEnChile();

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const nota = (r: any, clave: string) => r.notas.find((n: any) => n.clave === clave);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Notas SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    const sucursalId = (await get('/sucursales'))[0].id;
    const cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    const clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    const pala = (await ok('POST', '/productos', { nombre: 'Pala punta', precio: 11900 })).id;
    await ok('POST', '/stock/movimientos', { productoId: pala, sucursalId, tipo: 'ingreso', cantidad: 4, costoUnitario: 5000 });
    await ok('POST', '/activos', {
      descripcion: 'Notebook aportado', claseId: clases.COMP.id, sucursalId, fechaAlta: hoy, valorCompra: 720_000, contrapartida: { cuentaId: cuentas['3.1.01.001'] },
    });
  });

  afterAll(() => ctx?.cerrar());

  it('el GET genera las once notas desde la contabilidad, sin guardarlas', async () => {
    const r = await get(`/contabilidad/notas?hasta=${hoy}`);
    expect(r).toMatchObject({ hasta: hoy, estado: 'sin_guardar', emitidaEn: null });
    expect(r.notas.map((n: any) => n.clave)).toEqual([
      'entidad', 'bases', 'politicas', 'efectivo', 'deudores', 'inventarios', 'ppe', 'arrendamientos', 'provisiones', 'impuestos', 'valor_razonable', 'patrimonio',
      'hechos_posteriores',
    ]);
    expect(r.notas.map((n: any) => n.orden)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(nota(r, 'entidad').texto).toMatch(/Ferretería Notas SpA/);
    expect(nota(r, 'bases').texto).toMatch(/NIIF para las PYMES/);
    expect(nota(r, 'bases').texto).toMatch(/primeros estados financieros/);
    const ppe = nota(r, 'ppe').datos.tablas[0];
    expect(ppe.filas).toEqual([['Equipos computacionales', 0, 720_000, 0, 720_000, 0, 0, 0, 0, 720_000]]);
    expect(nota(r, 'inventarios').datos.tablas[0].filas[0]).toEqual(['Inventario al costo', 20_000, 0]);
    expect(nota(r, 'patrimonio').datos.tablas[0].filas.at(-1)).toEqual(expect.arrayContaining(['Saldo final']));
    for (const n of r.notas) expect(n).toMatchObject({ estado: 'borrador', guardada: false, editada: false });
  });

  it('editar el texto se conserva; emitir congela y un PUT después responde 409; reabrir lo permite de nuevo', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await ctx.http('PUT', '/contabilidad/notas/entidad', { token: encargado.tokens.accessToken, cuerpo: { hasta: hoy, texto: 'x' } })).estado).toBe(403);
    expect((await ctx.http('PUT', '/contabilidad/notas/otra', { token: t, cuerpo: { hasta: hoy, texto: 'x' } })).estado).toBe(404);

    const editada = await ok('PUT', '/contabilidad/notas/hechos_posteriores', { hasta: hoy, texto: 'El 5 de enero se abrió una nueva sucursal en Talca.' });
    expect(editada.estado).toBe('borrador');
    expect(nota(editada, 'hechos_posteriores')).toMatchObject({ texto: 'El 5 de enero se abrió una nueva sucursal en Talca.', textoSugerido: 'No existen hechos posteriores que informar.', guardada: true, editada: true });
    expect(nota(await get(`/contabilidad/notas?hasta=${hoy}`), 'hechos_posteriores').texto).toBe('El 5 de enero se abrió una nueva sucursal en Talca.');

    const emitida = await ok('POST', '/contabilidad/notas/emitir', { hasta: hoy });
    expect(emitida).toMatchObject({ estado: 'emitida', emitidaEn: expect.any(String), emitidaPor: expect.any(String) });
    const ppeAntes = nota(emitida, 'ppe').datos;

    // Lo que pasa después no cambia las notas emitidas.
    const sucursalId = (await get('/sucursales'))[0].id;
    const clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    const cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    await ok('POST', '/activos', { descripcion: 'Silla', claseId: clases.MUE.id, sucursalId, fechaAlta: hoy, valorCompra: 100_000, contrapartida: { cuentaId: cuentas['3.1.01.001'] } });
    const despues = await get(`/contabilidad/notas?hasta=${hoy}`);
    expect(despues.estado).toBe('emitida');
    expect(nota(despues, 'ppe').datos).toEqual(ppeAntes);

    const put = await ctx.http('PUT', '/contabilidad/notas/entidad', { token: t, cuerpo: { hasta: hoy, texto: 'Otro texto' } });
    expect(put.estado).toBe(409);
    expect((await ctx.http('POST', '/contabilidad/notas/emitir', { token: t, cuerpo: { hasta: hoy } })).estado).toBe(409);

    expect((await ctx.http('POST', '/contabilidad/notas/reabrir', { token: t, cuerpo: { hasta: hoy, motivo: 'no' } })).estado).toBe(400);
    const reabierta = await ok('POST', '/contabilidad/notas/reabrir', { hasta: hoy, motivo: 'Falta la silla nueva' });
    expect(reabierta.estado).toBe('borrador');
    expect(nota(reabierta, 'ppe').datos.tablas[0].total[2]).toBe(820_000);
    expect(nota(reabierta, 'hechos_posteriores').texto).toBe('El 5 de enero se abrió una nueva sucursal en Talca.');
    expect((await ctx.http('POST', '/contabilidad/notas/reabrir', { token: t, cuerpo: { hasta: hoy, motivo: 'Otra vez' } })).estado).toBe(409);

    const auditoria = await get('/auditoria?entidad=notas_eeff');
    const acciones = (auditoria.datos ?? auditoria).map((a: any) => a.accion);
    expect(acciones).toEqual(expect.arrayContaining(['emitir', 'reabrir']));
  });
});
