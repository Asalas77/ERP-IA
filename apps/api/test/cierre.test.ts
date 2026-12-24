import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';
import { tasaEn } from '@erpia/dominio';
import { TRIBUTARIOS } from './tributarios';

describe('cierre mensual, cierre anual, mapeo, políticas y estados (hito C5.1)', () => {
  let ctx: Contexto;
  let t: string;
  let cajaId: string;
  let centroId: string;
  let cuentas: Record<string, string>;
  const hoy = hoyEnChile();
  const anioActual = Number(hoy.slice(0, 4));
  const mesActual = Number(hoy.slice(5, 7));
  // El año de prueba del cierre anual: el anterior al actual.
  const A = anioActual - 1;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const linea = (cuenta: string, debe: number, haber: number, extra: Record<string, unknown> = {}) => ({ cuentaId: cuentas[cuenta], debe, haber, ...extra });
  const neto = (a: any, codigo: string, libro: 'ifrs' | 'tributario') =>
    a.lineas.filter((l: any) => l.cuenta.codigo === codigo && (l.libro === 'ambos' || l.libro === libro)).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) =>
    (['ifrs', 'tributario'] as const).every((libro) => a.lineas.filter((l: any) => l.libro === 'ambos' || l.libro === libro).reduce((s: number, l: any) => s + l.debe - l.haber, 0) === 0);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Botillería Cierre SpA', rubro: 'botilleria' });
    t = d.tokens.accessToken;
    cajaId = (await get('/sucursales'))[0].cajas[0].id;
    cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    centroId = (await get('/contabilidad/centros-costo'))[0].id;
  });

  afterAll(() => ctx?.cerrar());

  describe('cierre mensual', () => {
    // El mes anterior al actual: el mes en curso no se puede cerrar hasta que termine.
    const anioPrevio = mesActual === 1 ? anioActual - 1 : anioActual;
    const mesPrevio = mesActual === 1 ? 12 : mesActual - 1;

    it('el mes en curso no se puede cerrar hasta que termine', async () => {
      expect((await get(`/contabilidad/cierre/${anioActual}/${mesActual}`)).puedeCerrar).toBe(false);
      const r = await ctx.http('POST', `/contabilidad/periodos/${anioActual}/${mesActual}/cerrar`, { token: t });
      expect(r.estado).toBe(400);
      expect(r.cuerpo.mensaje).toBe('El mes en curso no se puede cerrar hasta que termine');
      const futuro = mesActual === 12 ? [anioActual + 1, 1] : [anioActual, mesActual + 1];
      const r2 = await ctx.http('POST', `/contabilidad/periodos/${futuro[0]}/${futuro[1]}/cerrar`, { token: t });
      expect(r2.estado).toBe(400);
      expect(r2.cuerpo.mensaje).toMatch(/todavía no empieza/);
    });

    it('con un turno abierto la verificación queda pendiente y cerrar responde 409; al cerrar el turno, el mes se cierra', async () => {
      await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
      const turnoId = (await get(`/cajas/${cajaId}/turno`)).turno.id;
      // El turno se abrió en el mes anterior (se ajusta la fecha directo en la base).
      await ctx.db.pg.query(`UPDATE turnos_caja SET abierto_en = $2::date + time '10:00' AT TIME ZONE 'America/Santiago' WHERE id = $1`, [
        turnoId, `${anioPrevio}-${String(mesPrevio).padStart(2, '0')}-15`,
      ]);
      const estado = await get(`/contabilidad/cierre/${anioPrevio}/${mesPrevio}`);
      expect(estado).toMatchObject({ anio: anioPrevio, mes: mesPrevio, estado: 'abierto', puedeCerrar: false });
      expect(estado.verificaciones.find((v: any) => v.clave === 'turnos')).toMatchObject({ estado: 'pendiente', bloquea: true, enlace: '/turnos' });
      expect(estado.verificaciones.find((v: any) => v.clave === 'remuneraciones')).toMatchObject({ estado: 'no_aplica', detalle: 'Llega con la integración de RRHH (C6)' });
      expect(estado.verificaciones.find((v: any) => v.clave === 'f29')).toMatchObject({ estado: 'advertencia', bloquea: false });

      const r = await ctx.http('POST', `/contabilidad/periodos/${anioPrevio}/${mesPrevio}/cerrar`, { token: t });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toMatch(/turno sigue abierto/);
      expect(r.cuerpo.verificaciones).toHaveLength(10);

      await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: { efectivo: 0, debito: 0, credito: 0, transferencia: 0 } });
      expect((await get(`/contabilidad/cierre/${anioPrevio}/${mesPrevio}`)).puedeCerrar).toBe(true);
      const cerrado = await ok('POST', `/contabilidad/periodos/${anioPrevio}/${mesPrevio}/cerrar`);
      expect(cerrado.estado).toBe('cerrado');
      expect(cerrado.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/no está presentado/)]));
      expect((await get(`/contabilidad/cierre/${anioPrevio}/${mesPrevio}`)).puedeCerrar).toBe(false);
      await ok('POST', `/contabilidad/periodos/${anioPrevio}/${mesPrevio}/reabrir`, { motivo: 'Sigue la prueba' });
    });
  });

  describe('cierre anual', () => {
    let cerrado: any;

    beforeAll(async () => {
      // Año de prueba: aporte de capital, una venta, un gasto y un ajuste solo tributario.
      await ok('POST', '/contabilidad/asientos', { fecha: `${A}-03-01`, glosa: 'Aporte de capital', lineas: [linea('1.1.01.001', 1_000_000, 0), linea('3.1.01.001', 0, 1_000_000)] });
      await ok('POST', '/contabilidad/asientos', { fecha: `${A}-03-10`, glosa: 'Venta', lineas: [linea('1.1.01.001', 500_000, 0), linea('4.1.01.001', 0, 500_000, { centroCostoId: centroId })] });
      await ok('POST', '/contabilidad/asientos', { fecha: `${A}-03-20`, glosa: 'Arriendo', lineas: [linea('6.1.01.001', 200_000, 0, { centroCostoId: centroId }), linea('1.1.01.001', 0, 200_000)] });
      await ok('POST', '/contabilidad/asientos', {
        fecha: `${A}-03-25`, glosa: 'Ajuste tributario', tipo: 'ajuste',
        lineas: [linea('6.1.01.001', 50_000, 0, { libro: 'tributario', centroCostoId: centroId }), linea('1.1.01.001', 0, 50_000, { libro: 'tributario' })],
      });
    });

    it('exige los meses con asientos cerrados; los demás se cierran en el mismo acto', async () => {
      const r = await ctx.http('POST', `/contabilidad/ejercicios/${A}/cerrar`, { token: t });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toMatch(new RegExp(`03-${A}`));
      expect((await ctx.http('POST', `/contabilidad/ejercicios/${anioActual}/cerrar`, { token: t })).estado).toBe(400);
      await ok('POST', `/contabilidad/periodos/${A}/3/cerrar`);
    });

    it('genera el cierre y la apertura cuadrados, con los libros separados donde difieren', async () => {
      cerrado = await ok('POST', `/contabilidad/ejercicios/${A}/cerrar`);
      expect(cerrado).toMatchObject({ anio: A, estado: 'cerrado', resultadoIfrs: 300_000, resultadoTributario: 250_000, cuentas: 6 });
      expect(cerrado.totales).toEqual({ resultadoIfrs: 300_000, resultadoTributario: 250_000, cuentas: 6 });

      const cierre = await get(`/contabilidad/asientos/${cerrado.asientoCierreId}`);
      expect(cierre).toMatchObject({ tipo: 'cierre', origen: 'cierre_anual', origenId: String(A), enlace: { ruta: '/contabilidad/cierre' } });
      expect(cierre.fecha.slice(0, 10)).toBe(`${A}-12-31`);
      expect(cuadra(cierre)).toBe(true);
      expect(neto(cierre, '4.1.01.001', 'ifrs')).toBe(500_000);
      expect(neto(cierre, '6.1.01.001', 'ifrs')).toBe(-200_000);
      expect(neto(cierre, '6.1.01.001', 'tributario')).toBe(-250_000);
      expect(neto(cierre, '3.1.02.002', 'ifrs')).toBe(-300_000);
      expect(neto(cierre, '3.1.02.002', 'tributario')).toBe(-250_000);
      // La venta se cerró con su centro de costo.
      expect(cierre.lineas.find((l: any) => l.cuenta.codigo === '4.1.01.001').centroCosto).toMatchObject({ id: centroId });

      const apertura = await get(`/contabilidad/asientos/${cerrado.asientoAperturaId}`);
      expect(apertura).toMatchObject({ tipo: 'apertura', origen: 'apertura_anual', origenId: String(A + 1) });
      expect(apertura.fecha.slice(0, 10)).toBe(`${A + 1}-01-01`);
      expect(cuadra(apertura)).toBe(true);
      expect(neto(apertura, '1.1.01.001', 'ifrs')).toBe(1_300_000);
      expect(neto(apertura, '1.1.01.001', 'tributario')).toBe(1_250_000);
      expect(apertura.lineas.filter((l: any) => l.cuenta.codigo === '1.1.01.001').map((l: any) => l.libro).sort()).toEqual(['ifrs', 'tributario']);
      expect(apertura.lineas.find((l: any) => l.cuenta.codigo === '3.1.01.001').libro).toBe('ambos');
      expect(neto(apertura, '3.1.02.001', 'ifrs')).toBe(-300_000);
      expect(neto(apertura, '3.1.02.001', 'tributario')).toBe(-250_000);
      expect(apertura.lineas.some((l: any) => l.cuenta.codigo === '3.1.02.002')).toBe(false);

      const periodos = await get(`/contabilidad/periodos?anio=${A}`);
      expect(periodos.every((p: any) => p.estado === 'cerrado')).toBe(true);
      const ejercicios = await get('/contabilidad/ejercicios');
      expect(ejercicios.find((e: any) => e.anio === A)).toMatchObject({
        estado: 'cerrado', asientoCierreId: cerrado.asientoCierreId, asientoAperturaId: cerrado.asientoAperturaId, cerradoPor: expect.any(String), cerradoEn: expect.any(String),
      });
    });

    it('el balance del año cerrado sigue mostrando el resultado; el del año siguiente parte con la apertura', async () => {
      for (const [libro, resultado] of [['ifrs', 300_000], ['tributario', 250_000]] as const) {
        const b = await get(`/contabilidad/balance?libro=${libro}&hasta=${A}-12-31`);
        expect(b.resultado).toBe(resultado);
        expect(b.cuadra).toBe(true);
      }
      const siguiente = await get(`/contabilidad/balance?libro=ifrs&hasta=${A + 1}-01-31`);
      expect(siguiente.resultado).toBe(0);
      expect(siguiente.filas.find((f: any) => f.cuenta.codigo === '3.1.02.001')).toMatchObject({ pasivo: 300_000 });
    });

    it('los estados no se duplican con la apertura y cuadran en los dos libros', async () => {
      for (const libro of ['ifrs', 'tributario']) {
        const e = await get(`/contabilidad/estados?libro=${libro}&hasta=${A + 1}-01-31`);
        expect(e.situacion.totalActivos.actual).toBe(e.situacion.totalPasivosPatrimonio.actual);
        expect(e.situacion.totalActivos.actual).toBe(libro === 'ifrs' ? 1_300_000 : 1_250_000);
        expect(e.situacion.totalActivos.anterior).toBe(e.situacion.totalPasivosPatrimonio.anterior);
        expect(e.flujo.diferencia).toBe(0);
      }
      const e = await get(`/contabilidad/estados?libro=ifrs&hasta=${A}-12-31`);
      expect(e.resultados.lineas.find((l: any) => l.codigo === 'rf_resultado').actual).toBe(300_000);
      expect(e.situacion.totalActivos.actual).toBe(1_300_000);
    });

    it('un mes de un ejercicio cerrado no se reabre', async () => {
      const r = await ctx.http('POST', `/contabilidad/periodos/${A}/3/reabrir`, { token: t, cuerpo: { motivo: 'Corrección' } });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toBe(`Reabre primero el ejercicio ${A}`);
    });

    it('reabrir el ejercicio exige enero siguiente abierto y reversa los dos asientos', async () => {
      await ok('POST', `/contabilidad/periodos/${A + 1}/1/cerrar`);
      expect((await ctx.http('POST', `/contabilidad/ejercicios/${A}/reabrir`, { token: t, cuerpo: { motivo: 'Falta un ajuste' } })).estado).toBe(409);
      await ok('POST', `/contabilidad/periodos/${A + 1}/1/reabrir`, { motivo: 'Para reabrir el ejercicio' });
      expect((await ctx.http('POST', `/contabilidad/ejercicios/${A}/reabrir`, { token: t, cuerpo: { motivo: 'no' } })).estado).toBe(400);

      const r = await ok('POST', `/contabilidad/ejercicios/${A}/reabrir`, { motivo: 'Falta un ajuste' });
      expect(r).toMatchObject({ anio: A, estado: 'abierto', asientoCierreId: null, asientoAperturaId: null });
      expect(r.reversas).toHaveLength(2);
      for (const id of [cerrado.asientoCierreId, cerrado.asientoAperturaId]) expect((await get(`/contabilidad/asientos/${id}`)).vigente).toBe(false);
      const [cierreRev] = (await get('/contabilidad/asientos?origen=cierre_anual')).datos.filter((a: any) => a.tipo === 'reversa');
      expect(cierreRev.fecha.slice(0, 10)).toBe(`${A}-12-31`);
      // Los meses siguen cerrados; el balance del año no cambia.
      expect((await get(`/contabilidad/periodos?anio=${A}`)).every((p: any) => p.estado === 'cerrado')).toBe(true);
      expect((await get(`/contabilidad/balance?libro=ifrs&hasta=${A}-12-31`)).resultado).toBe(300_000);
      // Se puede volver a cerrar.
      const otra = await ok('POST', `/contabilidad/ejercicios/${A}/cerrar`);
      expect(otra.resultadoIfrs).toBe(300_000);
      await ok('POST', `/contabilidad/ejercicios/${A}/reabrir`, { motivo: 'Prueba de la apertura manual' });
    });

    it('con una apertura manual en el año siguiente, el cierre responde 409', async () => {
      await ok('POST', '/contabilidad/apertura', { fecha: `${A + 1}-01-01`, lineas: [{ cuentaCodigo: '1.1.01.001', debe: 1000 }, { cuentaCodigo: '3.1.01.001', haber: 1000 }] });
      const r = await ctx.http('POST', `/contabilidad/ejercicios/${A}/cerrar`, { token: t });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toMatch(/no viene de un cierre anual/);
    });

    it('cerrar y reabrir el ejercicio exigen sus permisos', async () => {
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      expect((await ctx.http('POST', `/contabilidad/ejercicios/${A}/cerrar`, { token: encargado.tokens.accessToken })).estado).toBe(403);
      const contador = await invitar(ctx, t, { rol: 'Contador' });
      expect((await ctx.http('POST', `/contabilidad/ejercicios/${A}/reabrir`, { token: contador.tokens.accessToken, cuerpo: { motivo: 'Sin permiso' } })).estado).toBe(403);
    });
  });

  describe('mapeo y políticas', () => {
    it('personalizar mueve la cuenta de línea; una línea incompatible responde 400; null vuelve a la por defecto', async () => {
      const mapeo = await get('/contabilidad/mapeo-eeff');
      expect(mapeo.lineas.length).toBeGreaterThan(20);
      const arriendo = mapeo.cuentas.find((c: any) => c.codigo === '6.1.01.001');
      expect(arriendo).toMatchObject({ situacion: null, funcion: { linea: 'rf_administracion', personalizada: false }, naturaleza: { linea: 'rn_otros_gastos', personalizada: false } });
      const caja = mapeo.cuentas.find((c: any) => c.codigo === '1.1.01.001');
      expect(caja).toMatchObject({ situacion: { linea: 'sf_efectivo' }, funcion: null, saldoIfrs: 1_301_000 });

      const r = await ok('PUT', `/contabilidad/mapeo-eeff/${cuentas['6.1.01.001']}`, { lineaFuncion: 'rf_distribucion' });
      expect(r.funcion).toMatchObject({ linea: 'rf_distribucion', personalizada: true });
      const e = await get(`/contabilidad/estados?hasta=${A}-12-31`);
      expect(e.resultados.lineas.find((l: any) => l.codigo === 'rf_distribucion').actual).toBe(-200_000);
      expect(e.resultados.lineas.find((l: any) => l.codigo === 'rf_administracion')?.actual ?? 0).toBe(0);

      expect((await ctx.http('PUT', `/contabilidad/mapeo-eeff/${cuentas['1.1.01.001']}`, { token: t, cuerpo: { lineaSituacion: 'sf_capital' } })).estado).toBe(400);
      expect((await ctx.http('PUT', `/contabilidad/mapeo-eeff/${cuentas['6.1.01.001']}`, { token: t, cuerpo: { lineaFuncion: 'rn_otros_gastos' } })).estado).toBe(400);
      expect((await ctx.http('PUT', `/contabilidad/mapeo-eeff/${cuentas['6.1.01']}`, { token: t, cuerpo: { lineaFuncion: 'rf_distribucion' } })).estado).toBe(400);

      const vuelta = await ok('PUT', `/contabilidad/mapeo-eeff/${cuentas['6.1.01.001']}`, { lineaFuncion: null });
      expect(vuelta.funcion).toMatchObject({ linea: 'rf_administracion', personalizada: false });
    });

    it('políticas: la por defecto según el régimen, el historial y la vigente por fecha', async () => {
      const inicial = await get('/contabilidad/politicas');
      expect(inicial).toMatchObject({ porDefecto: true, historial: [], vigente: { porDefecto: true, tasaImpuestoRenta: tasaEn(TRIBUTARIOS.rentaProPyme, hoyEnChile()), presentacionGastos: 'funcion', metodoFlujo: 'indirecto' } });
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      expect((await ctx.http('PUT', '/contabilidad/politicas', { token: encargado.tokens.accessToken, cuerpo: { vigenteDesde: `${A}-01-01` } })).estado).toBe(403);

      const p1 = await ok('PUT', '/contabilidad/politicas', { vigenteDesde: `${A}-01-01`, presentacionGastos: 'naturaleza' });
      expect(p1).toMatchObject({ presentacionGastos: 'naturaleza', tasaImpuestoRenta: tasaEn(TRIBUTARIOS.rentaProPyme, `${A}-01-01`), porDefecto: false, advertencias: [] });
      const p2 = await ok('PUT', '/contabilidad/politicas', { vigenteDesde: `${anioActual}-01-01`, metodoFlujo: 'directo', tasaImpuestoRenta: 27 });
      expect(p2.advertencias).toEqual(['Aún no implementado: los estados usan el método indirecto']);

      const hoyP = await get('/contabilidad/politicas');
      expect(hoyP.historial).toHaveLength(2);
      expect(hoyP.vigente).toMatchObject({ metodoFlujo: 'directo', presentacionGastos: 'funcion', tasaImpuestoRenta: 27 });
      const antes = await get(`/contabilidad/politicas?fecha=${A}-06-30`);
      expect(antes.vigente).toMatchObject({ presentacionGastos: 'naturaleza', vigenteDesde: `${A}-01-01` });

      // Con la presentación por naturaleza cambian las líneas del estado de resultados.
      const e = await get(`/contabilidad/estados?hasta=${A}-12-31`);
      expect(e.resultados.presentacion).toBe('naturaleza');
      expect(e.resultados.lineas.map((l: any) => l.codigo)).toContain('rn_otros_gastos');
      expect(e.resultados.lineas.find((l: any) => l.codigo === 'rn_resultado').actual).toBe(300_000);
      expect(e.resultados.lineas.some((l: any) => l.codigo.startsWith('rf_'))).toBe(false);
    });
  });
});
