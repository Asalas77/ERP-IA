import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { PREGUNTAS_HECHOS } from '../src/ifrs/hechos-posteriores';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('hechos posteriores (hito C9.3)', () => {
  let ctx: Contexto;
  let t: string;
  let cuentas: Record<string, string>;
  const anio = Number(hoyEnChile().slice(0, 4)) - 1;
  const cierre = `${anio}-12-31`;
  const despues = (mmdd: string) => `${anio + 1}-${mmdd}`;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const estado = async (metodo: string, ruta: string, cuerpo?: unknown) => (await ctx.http(metodo, ruta, { token: t, cuerpo })).estado;
  const notaHechos = async () => (await ok('GET', `/contabilidad/notas?hasta=${cierre}`)).notas.find((n: any) => n.clave === 'hechos_posteriores');
  const asientoManual = async (fecha: string) =>
    (await ok('POST', '/contabilidad/asientos', {
      fecha, glosa: 'Provisión por juicio laboral',
      lineas: [{ cuentaId: cuentas['6.1.01.010'], debe: 300_000, haber: 0, centroCostoId: null }, { cuentaId: cuentas['2.1.03.003'], debe: 0, haber: 300_000 }],
    })).id as string;

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Hechos Posteriores SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    cuentas = Object.fromEntries(((await ok('GET', '/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
  });

  afterAll(() => ctx?.cerrar());

  it('sin revisión: las preguntas sin responder y la nota con el texto estándar', async () => {
    const r = await ok('GET', `/hechos-posteriores/${anio}`);
    expect(r).toMatchObject({ anio, completada: false, fechaAutorizacion: null, revisadoPor: null, hechos: [] });
    expect(r.preguntas).toHaveLength(PREGUNTAS_HECHOS.length);
    expect(r.preguntas[0]).toMatchObject({ clave: 'juicios', sueleSer: 'ajusta', respuesta: null, comentario: null });
    expect(r.advertencias.some((a: string) => /no está completa/.test(a))).toBe(true);
    const n = await notaHechos();
    expect(n).toMatchObject({ texto: 'No existen hechos posteriores que informar.', datos: { tablas: [] } });
  });

  it('una revisión incompleta queda advertida en la nota; completa, con la fecha de autorización', async () => {
    expect(await estado('PUT', `/hechos-posteriores/${anio}/revision`, { respuestas: [], fechaAutorizacion: `${anio}-06-30` })).toBe(400);
    const parcial = await ok('PUT', `/hechos-posteriores/${anio}/revision`, { respuestas: [{ clave: 'juicios', respuesta: 'si', comentario: 'Juicio laboral' }] });
    expect(parcial).toMatchObject({ completada: false, revisadoPor: expect.any(String) });
    expect((await notaHechos()).datos.tablas[0].titulo).toBe('Advertencia');
    const respuestas = PREGUNTAS_HECHOS.map((p) => ({ clave: p.clave, respuesta: p.clave === 'siniestros' || p.clave === 'juicios' ? 'si' : 'no' }));
    const completa = await ok('PUT', `/hechos-posteriores/${anio}/revision`, { respuestas, fechaAutorizacion: despues('03-15') });
    expect(completa).toMatchObject({ completada: true, fechaAutorizacion: despues('03-15') });
    expect(completa.preguntas.find((p: any) => p.clave === 'siniestros').respuesta).toBe('si');
    const n = await notaHechos();
    expect(n.datos.tablas).toEqual([]);
    expect(n.texto).toContain(`15-03-${anio + 1}`);
    expect(n.texto).toMatch(/no hay hechos posteriores/);
  });

  it('registra hechos: los que ajustan se enlazan con un asiento del año; los que no ajustan y se revelan van a la nota', async () => {
    const asiento = await asientoManual(cierre);
    expect(await estado('POST', `/hechos-posteriores/${anio}/hechos`, { fechaHecho: cierre, descripcion: 'Antes del cierre', tipo: 'no_ajusta' })).toBe(400);
    expect(await estado('POST', `/hechos-posteriores/${anio}/hechos`, { fechaHecho: despues('01-20'), descripcion: 'Con asiento', tipo: 'no_ajusta', asientoId: asiento })).toBe(400);
    const ajusta = await ok('POST', `/hechos-posteriores/${anio}/hechos`, {
      fechaHecho: despues('01-20'), descripcion: 'Sentencia del juicio laboral iniciado en el año', tipo: 'ajusta', efectoEstimado: -300_000, asientoId: asiento,
    });
    expect(ajusta.hechos[0]).toMatchObject({ tipo: 'ajusta', asiento: { id: asiento, anio, glosa: 'Provisión por juicio laboral' } });
    const r = await ok('POST', `/hechos-posteriores/${anio}/hechos`, {
      fechaHecho: despues('02-10'), descripcion: 'Incendio en la bodega de Talca', tipo: 'no_ajusta', efectoEstimado: -5_000_000,
    });
    expect(r.hechos).toHaveLength(2);
    const n = await notaHechos();
    expect(n.datos.tablas[0]).toMatchObject({ titulo: 'Hechos posteriores que no implican ajustes', filas: [[`10-02-${anio + 1}`, 'Incendio en la bodega de Talca', -5_000_000]] });
    expect(n.texto).toContain('Incendio en la bodega de Talca');
    expect(n.texto).not.toContain('Sentencia');

    const incendio = r.hechos.find((h: any) => h.tipo === 'no_ajusta');
    await ok('PUT', `/hechos-posteriores/hechos/${incendio.id}`, { revelar: false });
    expect((await notaHechos()).datos.tablas).toEqual([]);
    const borrado = await ok('DELETE', `/hechos-posteriores/hechos/${incendio.id}`);
    expect(borrado.hechos).toHaveLength(1);
    expect(await estado('DELETE', `/hechos-posteriores/hechos/${incendio.id}`)).toBe(404);
  });

  it('solo quien cierra registra; otra empresa no ve los hechos', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await ctx.http('PUT', `/hechos-posteriores/${anio}/revision`, { token: encargado.tokens.accessToken, cuerpo: { respuestas: [] } })).estado).toBe(403);
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA', rubro: 'ferreteria' });
    const r = await ctx.http('GET', `/hechos-posteriores/${anio}`, { token: otra.tokens.accessToken });
    expect(r.cuerpo).toMatchObject({ hechos: [], completada: false });
  });
});
