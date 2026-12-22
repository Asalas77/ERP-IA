import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { valorEnUso } from '../src/ifrs/revisiones';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** AAAA-MM de hace `n` meses. */
function mesMenos(n: number): string {
  const hoy = hoyEnChile();
  let anio = Number(hoy.slice(0, 4));
  let mes = Number(hoy.slice(5, 7)) - n;
  while (mes < 1) {
    mes += 12;
    anio--;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

describe('revisiones de activos fijos (hito C9.3)', () => {
  let ctx: Contexto;
  let t: string;
  let activo: any;
  let componenteId: string;
  const [mAlta, m3, m2, m1, m0] = [mesMenos(4), mesMenos(3), mesMenos(2), mesMenos(1), hoyEnChile().slice(0, 7)];

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const estado = async (metodo: string, ruta: string, cuerpo?: unknown) => (await ctx.http(metodo, ruta, { token: t, cuerpo })).estado;
  const asiento = (id: string) => get(`/contabilidad/asientos/${id}`);
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const dep = async (periodo: string) => {
    const ficha = await get(`/activos/${activo.id}`);
    const de = (libro: string) => ficha.depreciaciones.find((d: any) => d.periodo === periodo && d.libro === libro && !d.proyeccion)?.monto;
    return { ifrs: de('ifrs'), tributario: de('tributario') };
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Imprenta Revisiones SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    const sucursalId = (await get('/sucursales'))[0].id;
    const clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    const cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    activo = await ok('POST', '/activos', {
      descripcion: 'Impresora offset', claseId: clases.COMP.id, sucursalId, fechaAlta: `${mAlta}-10`, valorCompra: 720_000, contrapartida: { cuentaId: cuentas['3.1.01.001'] },
    });
    componenteId = activo.componentes[0].id;
    await ok('POST', '/activos/depreciar', { periodo: m3 });
  });

  afterAll(() => ctx?.cerrar());

  it('sin revisiones no cambia nada y pide generar la depreciación del mes antes de revisar', async () => {
    const r = await get(`/activos/${activo.id}/revisiones`);
    expect(r).toMatchObject({ activoId: activo.id, modeloPpe: 'costo', valorLibrosIfrs: 710_000, deterioroAcumulado: 0, superavit: 0, revisiones: [] });
    expect(r.indiciosSugeridos.length).toBeGreaterThan(5);
    const c = await ctx.http('POST', `/activos/${activo.id}/deterioro`, { token: t, cuerpo: { fecha: `${m2}-15`, valorRazonableMenosCostos: 100 } });
    expect(c.estado).toBe(409);
    expect(c.cuerpo.mensaje).toMatch(/Genera primero la depreciación/);
    expect(await estado('POST', `/activos/${activo.id}/deterioro`, { fecha: `${m2}-15` })).toBe(400);
  });

  it('deterioro con valor en uso por flujos descontados: pérdida a resultado, solo en el libro IFRS', async () => {
    await ok('POST', '/activos/depreciar', { periodo: m2 });
    const flujos = [{ anio: 1, monto: 300_000 }, { anio: 2, monto: 300_000 }];
    expect(valorEnUso(flujos, 10)).toBe(520_661);
    const r = await ok('POST', `/activos/${activo.id}/deterioro`, {
      fecha: `${m2}-03`, flujos, tasaDescuento: 10, valorRazonableMenosCostos: 500_000, indicios: ['El activo está ocioso o se usa bastante menos que antes'],
    });
    const rev = r.revisiones[0];
    expect(rev).toMatchObject({
      tipo: 'deterioro', valorLibrosAntes: 700_000, valorNuevo: 520_661, diferencia: -179_339, valorEnUso: 520_661, valorRazonableMenosCostos: 500_000, importeRecuperable: 520_661,
      aResultado: -179_339, aSuperavit: 0, anulable: true,
    });
    expect(rev.fecha.slice(0, 7)).toBe(m2);
    expect(rev.componentes[0]).toMatchObject({ componenteId, librosAntes: 700_000, valorNuevo: 520_661, mesesRestantes: 70, valorResidual: 0 });
    expect(r).toMatchObject({ deterioroAcumulado: 179_339, valorLibrosIfrs: 520_661 });
    const a = await asiento(rev.asiento.id);
    expect(a.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    expect(neto(a, '6.1.04.010')).toBe(179_339);
    expect(neto(a, '1.2.01.011')).toBe(-179_339);
  });

  it('la depreciación IFRS siguiente parte del valor deteriorado; la tributaria no cambia', async () => {
    await ok('POST', '/activos/depreciar', { periodo: m1 });
    expect(await dep(m1)).toEqual({ ifrs: Math.round(520_661 / 70), tributario: 10_000 });
    // Ya hay depreciación posterior a la revisión: no se anula.
    const r = await get(`/activos/${activo.id}/revisiones`);
    expect(r.revisiones[0].anulable).toBe(false);
    expect(await estado('POST', `/activos/revisiones/${r.revisiones[0].id}/anular`)).toBe(409);
    // Ni se revisa un mes anterior a esa depreciación.
    expect(await estado('POST', `/activos/${activo.id}/deterioro`, { fecha: `${m2}-28`, valorRazonableMenosCostos: 1 })).toBe(409);
  });

  it('reversión con tope en el deterioro neto de la depreciación que habría tenido; se anula', async () => {
    const libros = 520_661 - 7438;
    const r = await ok('POST', `/activos/${activo.id}/deterioro`, { fecha: `${m1}-01`, valorRazonableMenosCostos: 800_000 });
    const rev = r.revisiones[0];
    const tope = Math.round(179_339 * (69 / 70));
    expect(rev).toMatchObject({ tipo: 'reversion', valorLibrosAntes: libros, diferencia: tope, aResultado: tope, aSuperavit: 0 });
    const a = await asiento(rev.asiento.id);
    expect(neto(a, '1.2.01.011')).toBe(tope);
    expect(neto(a, '4.2.01.010')).toBe(-tope);
    const anulada = await ok('POST', `/activos/revisiones/${rev.id}/anular`);
    expect(anulada.revisiones[0]).toMatchObject({ id: rev.id, anulada: true, anulable: false });
    expect(anulada).toMatchObject({ deterioroAcumulado: 179_339, valorLibrosIfrs: libros });
    expect((await asiento(rev.asiento.id)).vigente).toBe(false);
  });

  it('con el modelo del costo la revaluación responde 400', async () => {
    expect(await estado('POST', `/activos/${activo.id}/revaluacion`, { fecha: `${m1}-01`, valorRazonable: 600_000, nivel: 2, fuente: 'Tasación' })).toBe(400);
  });

  it('revaluación: el aumento revierte primero la pérdida en resultado; la disminución va primero contra el superávit', async () => {
    await ok('PUT', '/contabilidad/politicas', { vigenteDesde: `${mAlta}-01`, modeloPpe: 'revaluacion' });
    const libros = 520_661 - 7438;
    const sube1 = (await ok('POST', `/activos/${activo.id}/revaluacion`, { fecha: `${m1}-20`, valorRazonable: 600_000, nivel: 2, fuente: 'Tasación Pérez' })).revisiones[0];
    expect(sube1).toMatchObject({ tipo: 'revaluacion', valorLibrosAntes: libros, diferencia: 600_000 - libros, aResultado: 600_000 - libros, aSuperavit: 0, nivelValorRazonable: 2 });
    // Quedan 179.339 − 86.777 = 92.562 de pérdida en resultado por revertir: el resto del aumento va al superávit.
    const sube2 = await ok('POST', `/activos/${activo.id}/revaluacion`, { fecha: `${m1}-20`, valorRazonable: 700_000, nivel: 2, fuente: 'Tasación Pérez' });
    expect(sube2.revisiones[0]).toMatchObject({ diferencia: 100_000, aResultado: 179_339 - (600_000 - libros), aSuperavit: 100_000 - (179_339 - (600_000 - libros)) });
    const superavit = sube2.superavit;
    expect(superavit).toBe(7438);
    const a = await asiento(sube2.revisiones[0].asiento.id);
    expect(neto(a, '1.2.01.010')).toBe(100_000);
    expect(neto(a, '3.1.05.001')).toBe(-superavit);
    const baja = (await ok('POST', `/activos/${activo.id}/revaluacion`, { fecha: `${m1}-20`, valorRazonable: 650_000, nivel: 3, fuente: 'Flujos' })).revisiones[0];
    expect(baja).toMatchObject({ diferencia: -50_000, aSuperavit: -superavit, aResultado: -(50_000 - superavit) });
    const b = await asiento(baja.asiento.id);
    expect(neto(b, '3.1.05.001')).toBe(superavit);
    expect(neto(b, '6.1.04.010')).toBe(50_000 - superavit);
    expect(neto(b, '1.2.01.010')).toBe(-50_000);
  });

  it('revisión de vida útil: sin asiento, cambia la depreciación desde el mes siguiente', async () => {
    const r = await ok('POST', `/activos/${activo.id}/vida-util`, { fecha: `${m1}-20`, componentes: [{ componenteId, mesesRestantes: 12, valorResidual: 50_000 }] });
    expect(r.revisiones[0]).toMatchObject({ tipo: 'vida_util', diferencia: 0, asiento: null, valorNuevo: 650_000 });
    expect(r.revisiones[0].componentes[0]).toMatchObject({ mesesRestantes: 12, valorResidual: 50_000 });
    expect(await estado('POST', `/activos/${activo.id}/vida-util`, { fecha: `${m1}-20`, componentes: [{ componenteId, mesesRestantes: 12, valorResidual: 9_000_000 }] })).toBe(400);
    await ok('POST', '/activos/depreciar', { periodo: m0 });
    expect(await dep(m0)).toEqual({ ifrs: 50_000, tributario: 10_000 });
    const ficha = await get(`/activos/${activo.id}`);
    expect(ficha).toMatchObject({ depreciacionTributaria: 40_000, valorLibroTributario: 680_000 });
    // 720.000 − depreciación IFRS (10.000 + 10.000 + 7.438 + 50.000) − 179.339 + 86.777 + 100.000 − 50.000.
    expect(ficha.valorLibroIfrs).toBe(600_000);
    expect((await get(`/activos/${activo.id}/revisiones`)).valorLibrosIfrs).toBe(600_000);
    // Nota de PPE: deterioro y revaluación por clase, y el modelo; nota de valor razonable con el activo revaluado.
    const notas = (await get(`/contabilidad/notas?hasta=${hoyEnChile()}`)).notas;
    const ppe = notas.find((n: any) => n.clave === 'ppe');
    expect(ppe.datos.tablas[1].titulo).toBe('Deterioro y revaluación');
    expect(ppe.datos.tablas[1].total.at(-1)).toBe(600_000);
    expect(ppe.texto).toMatch(/modelo de revaluación/);
    const vr = notas.find((n: any) => n.clave === 'valor_razonable');
    expect(vr.datos.tablas[0]).toMatchObject({ titulo: 'Activos fijos revaluados', filas: [[expect.stringContaining('Impresora offset'), 'Equipos computacionales', 3, expect.any(String), 650_000, 'Flujos']] });
  });

  it('la baja usa el valor libros IFRS con el deterioro', async () => {
    const sucursalId = (await get('/sucursales'))[0].id;
    const clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    const cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    const otro = await ok('POST', '/activos', {
      descripcion: 'Guillotina', claseId: clases.MAQ.id, sucursalId, fechaAlta: `${m0}-01`, valorCompra: 300_000, contrapartida: { cuentaId: cuentas['3.1.01.001'] },
    });
    await ok('POST', `/activos/${otro.id}/deterioro`, { fecha: `${m0}-01`, valorRazonableMenosCostos: 200_000 });
    const baja = await ok('POST', `/activos/${otro.id}/baja`, { fecha: hoyEnChile(), motivo: 'Siniestro' });
    const a = await asiento(baja.asientoBajaId);
    const ifrs = (codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo && l.libro !== 'tributario').reduce((s: number, l: any) => s + l.debe - l.haber, 0);
    const trib = (codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo && l.libro !== 'ifrs').reduce((s: number, l: any) => s + l.debe - l.haber, 0);
    expect(ifrs('1.2.01.011')).toBe(100_000);
    expect(ifrs('6.1.04.002')).toBe(200_000);
    expect(trib('6.1.04.002')).toBe(300_000);
    expect(trib('1.2.01.011')).toBe(0);
  });

  it('el libro tributario no tiene movimientos de las revisiones', async () => {
    const libro = await get(`/contabilidad/asientos?origen=revision_activo&limite=200`);
    expect(libro.datos.length).toBeGreaterThanOrEqual(5);
    for (const x of libro.datos) {
      const a = await asiento(x.id);
      expect(a.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    }
  });

  it('solo quien gestiona activos registra revisiones; otra empresa no las ve', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const r = await ctx.http('POST', `/activos/${activo.id}/deterioro`, { token: encargado.tokens.accessToken, cuerpo: { fecha: `${m0}-01`, valorRazonableMenosCostos: 1 } });
    expect(r.estado).toBe(403);
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA', rubro: 'ferreteria' });
    expect((await ctx.http('GET', `/activos/${activo.id}/revisiones`, { token: otra.tokens.accessToken })).estado).toBe(404);
  });
});
