import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finDeMes } from '../src/activos/depreciacion';
import { acumuladoAl, ContratoArriendo, tablaArrendamiento } from '../src/ajustes/arrendamientos';
import { calcularTrabajador, SupuestosIndemnizacion, TrabajadorIndemnizacion } from '../src/ajustes/indemnizacion';
import { hoyEnChile } from '../src/comun/fechas';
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

/** Hito C9.3 (parte A): arrendamientos con derecho de uso e indemnización por años de servicio, por HTTP. */
describe('arrendamientos e indemnizaciones (hito C9.3)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let contratoId: string;
  let gastoId: string;
  let trabajadorId: string;
  const P1 = mesMenos(3);
  const P2 = mesMenos(2);
  const P3 = mesMenos(1);
  const UF: Record<string, number> = { [`${P1}-01`]: 38_900, [finDeMes(P1)]: 39_000, [finDeMes(P2)]: 39_100, [finDeMes(P3)]: 39_200 };
  const contrato: ContratoArriendo = {
    fechaInicio: `${P1}-01`, plazoMeses: 24, moneda: 'UF', cuota: 10, pagoAlInicio: false, tasaAnual: 12, costosDirectos: 100_000, fechaReconocimiento: `${P1}-01`,
  };
  const tabla = tablaArrendamiento(contrato, 38_900, (p) => UF[finDeMes(p)] ?? null);
  const acumulado = (periodo: string, c = contrato) => {
    const a = acumuladoAl(c, tabla, 38_900, periodo);
    if (!a.ok) throw new Error(a.falta);
    return a;
  };

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const ajuste = (r: any, tipo: string) => r.ajustes.find((a: any) => a.tipo === tipo);
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  /** Saldos deudores por código de cuenta en cada libro hasta una fecha. */
  const saldos = async (hasta: string) => {
    const r = await ctx.db.pg.query<{ codigo: string; ifrs: string; tributario: string }>(
      `SELECT k.codigo, COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'ifrs')), 0) AS ifrs,
              COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'tributario')), 0) AS tributario
         FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN cuentas k ON k.id = l.cuenta_id
        WHERE a.tenant_id = $1 AND a.fecha <= $2::date GROUP BY k.codigo`,
      [tenantId, hasta],
    );
    const m = new Map(r.rows.map((f) => [f.codigo, { ifrs: Number(f.ifrs), tributario: Number(f.tributario) }]));
    return (codigo: string, libro: 'ifrs' | 'tributario' = 'ifrs') => m.get(codigo)?.[libro] ?? 0;
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Arriendos y Beneficios SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    await ok('PUT', '/contabilidad/politicas', { vigenteDesde: `${Number(P1.slice(0, 4)) - 1}-01-01`, norma: 'niif_completas' });
    await ok('PUT', '/tipos-cambio', { valores: Object.entries(UF).map(([fecha, valor]) => ({ moneda: 'CLF', fecha, valor })) });
  });

  afterAll(async () => {
    await ctx?.cerrar();
  });

  const cuerpo = {
    descripcion: 'Local Av. Principal', tipo: 'local', fechaInicio: `${P1}-01`, plazoMeses: 24, moneda: 'UF', cuota: 10, pagoAlInicio: false, tasaAnual: 12,
    costosDirectos: 100_000,
  };

  it('simula la tabla sin guardar y crea el contrato con derecho de uso (NIIF completas) y la cuenta de arriendo por defecto', async () => {
    const sim = await ok('POST', '/arrendamientos/simular', cuerpo);
    expect(sim).toMatchObject({ pasivoInicial: 213.7323, pasivoInicialPesos: 8_314_186, derechoUsoInicial: 8_414_186, mesesReconocidos: 24 });
    expect(sim.filas[0]).toMatchObject({ periodo: P1, interes: 2.0281, saldoFinal: 205.7604, valorMoneda: 39_000 });
    expect(await get('/arrendamientos')).toEqual([]);

    const malo = await ctx.http('POST', '/arrendamientos', { token: t, cuerpo: { ...cuerpo, fechaInicio: `${P2}-01`, fechaReconocimiento: `${P1}-01` } });
    expect(malo.estado).toBe(400);

    const a = await ok('POST', '/arrendamientos', cuerpo);
    contratoId = a.id;
    expect(a).toMatchObject({
      codigo: 'AR-0001', tratamiento: 'derecho_uso', estado: 'vigente', conAsientos: false, fechaReconocimiento: `${P1}-01`, cuentaGasto: { codigo: '6.1.01.001' },
      tabla: { pasivoInicial: 213.7323 },
    });
    expect(a.advertencias).toContain('Reglas de arrendamientos por validar con el contador');

    // Un contrato de 12 meses queda como gasto (exención de corto plazo) y no genera asientos.
    const g = await ok('POST', '/arrendamientos', { ...cuerpo, descripcion: 'Bodega temporal', tipo: 'bodega', plazoMeses: 12, moneda: 'CLP', cuota: 300_000 });
    gastoId = g.id;
    expect(g).toMatchObject({ codigo: 'AR-0002', tratamiento: 'gasto', derechoUsoNeto: null, pasivo: null });
    expect(g.advertencias).toContain('Plazo de 12 meses o menos: exención de corto plazo (gasto)');
  });

  it('indemnización: supuestos, trabajadores con su cálculo y validaciones', async () => {
    const vacia = await get('/beneficios/indemnizaciones');
    expect(vacia).toMatchObject({ supuestos: { porDefecto: true, tasaDescuento: 5, rotacion: 10 }, trabajadores: [], total: 0, saldoContable: 0, norma: 'niif_completas' });
    await ok('PUT', '/beneficios/indemnizaciones/supuestos', { vigenteDesde: `${P1}-01`, tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65 });
    expect((await ctx.http('POST', '/beneficios/indemnizaciones/trabajadores', { token: t, cuerpo: { nombre: 'X', fechaIngreso: '2020-01-01', remuneracion: 1, tipo: 'legal' } })).estado).toBe(400);
    const malRut = await ctx.http('POST', '/beneficios/indemnizaciones/trabajadores', {
      token: t, cuerpo: { nombre: 'Pedro Pérez', rut: '11.111.111-2', fechaIngreso: '2020-01-01', remuneracion: 900_000, tipo: 'todo_evento' },
    });
    expect(malRut.estado).toBe(400);
    const tr = await ok('POST', '/beneficios/indemnizaciones/trabajadores', {
      nombre: 'María González', rut: '11111111-1', fechaIngreso: `${Number(P1.slice(0, 4)) - 5}-${P1.slice(5, 7)}-01`, remuneracion: 1_000_000, tipo: 'todo_evento',
    });
    trabajadorId = tr.id;
    expect(tr).toMatchObject({ rut: '11.111.111-1', probabilidad: 100, topeAnios: null, topeUf: 90, enAjusteRegistrado: false, calculo: { obligacion: expect.any(Number) } });
    const legal = await ok('POST', '/beneficios/indemnizaciones/trabajadores', {
      nombre: 'Juan Soto', fechaIngreso: `${P3}-01`, remuneracion: 800_000, tipo: 'legal', probabilidad: 30,
    });
    expect(legal).toMatchObject({ topeAnios: 11, probabilidad: 30 });
    // El que aún no entra en un ajuste se puede borrar.
    expect((await ctx.http('DELETE', `/beneficios/indemnizaciones/trabajadores/${legal.id}`, { token: t })).estado).toBe(204);
  });

  it('mes 1: inicio, depreciación, interés, reajuste de la UF y cuota fuera del gasto, solo en el libro IFRS; la indemnización se reconoce a gasto', async () => {
    const r = await get(`/contabilidad/ajustes/${P1}`);
    expect(r.ajustes.map((a: any) => a.tipo)).toEqual(['deterioro_deudores', 'vnr', 'vacaciones', 'ingresos_diferidos', 'arrendamientos', 'indemnizacion', 'impuestos_diferidos']);
    const arr = ajuste(r, 'arrendamientos');
    const a1 = acumulado(P1);
    const interes = Math.round(2.0281 * 39_000);
    expect(arr.estado).toBe('pendiente');
    expect(arr.detalle.contratos).toHaveLength(1);
    expect(arr.detalle.contratos[0]).toMatchObject({
      id: contratoId, codigo: 'AR-0001', inicio: 8_414_186, depreciacion: Math.round(8_414_186 / 24), interes, cuota: 390_000,
      reajuste: Math.round(205.7604 * 39_000) - 8_314_186 - interes + 390_000, termino: 0, reclasificacion: a1.montos.corriente, pasivoFinal: a1.pasivoFinal,
    });

    const ind = ajuste(r, 'indemnizacion');
    const s1: SupuestosIndemnizacion = { vigenteDesde: `${P1}-01`, tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: false };
    const trabajador: TrabajadorIndemnizacion = {
      id: trabajadorId, nombre: 'María González', fechaIngreso: `${Number(P1.slice(0, 4)) - 5}-${P1.slice(5, 7)}-01`, fechaNacimiento: null, remuneracion: 1_000_000,
      tipo: 'todo_evento', probabilidad: 100, topeAnios: null, topeUf: 90, fechaRetiro: null,
    };
    const o1 = calcularTrabajador(trabajador, s1, finDeMes(P1), 39_000)!.obligacion;
    expect(ind).toMatchObject({ estado: 'pendiente', objetivo: o1, saldoActual: 0, ajuste: o1 });
    expect(ind.detalle).toMatchObject({ obligacion: o1, saldoAnterior: 0, gasto: o1, actuarial: 0, actuarialEn: 'ori' });

    const reg = await ok('POST', `/contabilidad/ajustes/${P1}/registrar`, { tipos: ['arrendamientos', 'indemnizacion'] });
    expect(reg.registrados).toEqual(['arrendamientos', 'indemnizacion']);
    const asiento = await get(`/contabilidad/asientos/${ajuste(reg, 'arrendamientos').asientoId}`);
    expect(asiento.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    expect(neto(asiento, '1.2.04.001')).toBe(8_414_186);
    // Haber de la cuenta de arriendo: los costos directos (pagados como gasto) y la cuota del mes.
    expect(neto(asiento, '6.1.01.001')).toBe(-(100_000 + 390_000));
    expect(neto(asiento, '6.1.04.003')).toBe(Math.round(8_414_186 / 24));
    expect(neto(asiento, '1.2.04.002')).toBe(-Math.round(8_414_186 / 24));
    expect(neto(asiento, '6.1.03.002')).toBe(interes);
    expect(neto(asiento, '4.2.01.005')).toBe(a1.montos.reajuste);
    expect(neto(asiento, '2.1.04.003')).toBe(-a1.montos.corriente);
    expect(neto(asiento, '2.1.04.003') + neto(asiento, '2.2.02.001')).toBe(-a1.pasivoFinal);
    const ai = await get(`/contabilidad/asientos/${ajuste(reg, 'indemnizacion').asientoId}`);
    expect(neto(ai, '6.1.05.002')).toBe(o1);
    expect(neto(ai, '2.2.03.001')).toBe(-o1);

    const det = await get(`/arrendamientos/${contratoId}`);
    expect(det.conAsientos).toBe(true);
    expect(det.asientos).toHaveLength(1);
    const tr = (await get(`/beneficios/indemnizaciones?hasta=${finDeMes(P1)}`)).trabajadores[0];
    expect(tr).toMatchObject({ enAjusteRegistrado: true, calculo: { obligacion: o1 } });
  });

  it('con asientos, el contrato solo admite cambios de descripción, opciones, sucursal y centro de costo; no se borra', async () => {
    const r = await ctx.http('PUT', `/arrendamientos/${contratoId}`, { token: t, cuerpo: { cuota: 12 } });
    expect(r.estado).toBe(409);
    expect((await ok('PUT', `/arrendamientos/${contratoId}`, { descripcion: 'Local Av. Principal 123', opciones: 'Renovación por 2 años' })).descripcion).toBe('Local Av. Principal 123');
    expect((await ctx.http('DELETE', `/arrendamientos/${contratoId}`, { token: t })).estado).toBe(409);
    expect((await ctx.http('DELETE', `/beneficios/indemnizaciones/trabajadores/${trabajadorId}`, { token: t })).cuerpo.mensaje).toMatch(/marca su fecha de retiro/);
  });

  it('mes 2: el cambio de supuestos va a otros resultados integrales; el pasivo cuadra con la tabla; impuestos diferidos lo recoge; el tributario no cambia', async () => {
    await ok('PUT', '/beneficios/indemnizaciones/supuestos', { vigenteDesde: `${P2}-01`, tasaDescuento: 4, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65 });
    const r = await get(`/contabilidad/ajustes/${P2}`);
    const arr = ajuste(r, 'arrendamientos');
    const a1 = acumulado(P1);
    const a2 = acumulado(P2);
    expect(arr.detalle.contratos[0]).toMatchObject({
      inicio: 0, interes: a2.montos.interes - a1.montos.interes, cuota: 391_000, reclasificacion: a2.montos.corriente - a1.montos.corriente, pasivoFinal: a2.pasivoFinal,
    });

    const ind = ajuste(r, 'indemnizacion');
    const trabajador: TrabajadorIndemnizacion = {
      id: trabajadorId, nombre: 'María González', fechaIngreso: `${Number(P1.slice(0, 4)) - 5}-${P1.slice(5, 7)}-01`, fechaNacimiento: null, remuneracion: 1_000_000,
      tipo: 'todo_evento', probabilidad: 100, topeAnios: null, topeUf: 90, fechaRetiro: null,
    };
    const base: SupuestosIndemnizacion = { vigenteDesde: `${P1}-01`, tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: false };
    const o1 = calcularTrabajador(trabajador, base, finDeMes(P1), 39_000)!.obligacion;
    const nueva = calcularTrabajador(trabajador, { ...base, vigenteDesde: `${P2}-01`, tasaDescuento: 4 }, finDeMes(P2), 39_100)!.obligacion;
    const antigua = calcularTrabajador(trabajador, base, finDeMes(P2), 39_100)!.obligacion;
    expect(ind.detalle).toMatchObject({ obligacion: nueva, saldoAnterior: o1, actuarial: nueva - antigua, gasto: antigua - o1, actuarialEn: 'ori' });
    expect(nueva - antigua).toBeGreaterThan(0);

    const reg = await ok('POST', `/contabilidad/ajustes/${P2}/registrar`, { tipos: ['arrendamientos', 'indemnizacion', 'impuestos_diferidos'] });
    expect(reg.registrados).toEqual(['arrendamientos', 'indemnizacion', 'impuestos_diferidos']);
    const ai = await get(`/contabilidad/asientos/${ajuste(reg, 'indemnizacion').asientoId}`);
    expect(neto(ai, '3.1.06.001')).toBe(nueva - antigua);
    expect(neto(ai, '6.1.05.002')).toBe(antigua - o1);
    expect(neto(ai, '2.2.03.001')).toBe(-(nueva - o1));

    // Cuadratura del pasivo contra la tabla: corriente y no corriente suman el saldo del mes 2 a la UF del fin de mes.
    const s = await saldos(finDeMes(P2));
    expect(s('2.1.04.003') + s('2.2.02.001')).toBe(-Math.round(tabla.filas[1].saldoFinal * 39_100));
    expect(s('2.1.04.003')).toBe(-a2.montos.corriente);
    expect(s('1.2.04.001') + s('1.2.04.002')).toBe(8_414_186 - tabla.filas[0].depreciacion - tabla.filas[1].depreciacion);
    // El libro tributario no tiene nada de esto.
    for (const codigo of ['1.2.04.001', '1.2.04.002', '2.1.04.003', '2.2.02.001', '2.2.03.001', '3.1.06.001', '6.1.01.001', '6.1.04.003', '6.1.05.002']) {
      expect(s(codigo, 'tributario')).toBe(0);
    }
    // Impuestos diferidos recoge las diferencias del derecho de uso, del pasivo y de la provisión.
    const dif = ajuste(reg, 'impuestos_diferidos').detalle.diferencias.map((x: any) => x.cuenta.codigo);
    expect(dif).toEqual(expect.arrayContaining(['1.2.04.001', '1.2.04.002', '2.2.02.001', '2.2.03.001']));

    const lista = await get('/arrendamientos');
    expect(lista.find((x: any) => x.id === gastoId)).toMatchObject({ tratamiento: 'gasto', conAsientos: false });
  });

  it('término anticipado: en el mes de la fecha se dan de baja el derecho de uso neto y el pasivo; la diferencia va a resultado', async () => {
    expect((await ctx.http('POST', `/arrendamientos/${contratoId}/terminar`, { token: t, cuerpo: { fecha: `${P1}-20`, motivo: 'Cierre del local' } })).estado).toBe(409);
    const tm = await ok('POST', `/arrendamientos/${contratoId}/terminar`, { fecha: `${P3}-15`, motivo: 'Cierre del local' });
    expect(tm).toMatchObject({ estado: 'terminado', fechaTermino: `${P3}-15`, derechoUsoNeto: 0, pasivo: 0 });
    const c3 = { ...contrato, fechaTermino: `${P3}-15` };
    const a3 = acumulado(P3, c3);
    const a2 = acumulado(P2);
    const r = await ok('POST', `/contabilidad/ajustes/${P3}/registrar`, { tipos: ['arrendamientos'] });
    const arr = ajuste(r, 'arrendamientos');
    expect(arr.detalle.contratos[0]).toMatchObject({ termino: a3.montos.termino, pasivoFinal: 0, cuota: 392_000, reclasificacion: -a2.montos.corriente });
    const asiento = await get(`/contabilidad/asientos/${arr.asientoId}`);
    expect(neto(asiento, a3.montos.termino > 0 ? '6.1.02.020' : '4.2.01.020')).toBe(a3.montos.termino);
    const s = await saldos(finDeMes(P3));
    for (const codigo of ['1.2.04.001', '1.2.04.002', '2.1.04.003', '2.2.02.001']) expect(s(codigo)).toBe(0);
    // Después del término ya no hay movimientos.
    const siguiente = ajuste(await get(`/contabilidad/ajustes/${mesMenos(0)}`), 'arrendamientos');
    expect(siguiente.estado).toBe('sin_cambios');
  });

  it('retiro del trabajador: su provisión se libera contra el gasto', async () => {
    const tr = await ok('PUT', `/beneficios/indemnizaciones/trabajadores/${trabajadorId}`, { fechaRetiro: `${P3}-10` });
    expect(tr).toMatchObject({ fechaRetiro: `${P3}-10`, calculo: null });
    const ind = ajuste(await get(`/contabilidad/ajustes/${P3}`), 'indemnizacion');
    expect(ind.objetivo).toBe(0);
    expect(ind.detalle.trabajadores[0]).toMatchObject({ id: trabajadorId, obligacion: 0, retirado: true });
    expect(ind.detalle.gasto).toBe(-ind.saldoActual);
  });

  it('acceso: sin permiso responde 403; otra empresa no ve los contratos ni los trabajadores', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await ctx.http('GET', '/arrendamientos', { token: cajero.tokens.accessToken })).estado).toBe(403);
    expect((await ctx.http('POST', '/arrendamientos', { token: cajero.tokens.accessToken, cuerpo })).estado).toBe(403);
    expect((await ctx.http('GET', '/beneficios/indemnizaciones', { token: cajero.tokens.accessToken })).estado).toBe(403);
    const contador = await invitar(ctx, t, { rol: 'Contador' });
    expect((await ctx.http('GET', '/arrendamientos', { token: contador.tokens.accessToken })).estado).toBe(200);

    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA' });
    const to = otra.tokens.accessToken;
    expect((await ctx.http('GET', '/arrendamientos', { token: to })).cuerpo).toEqual([]);
    expect((await ctx.http('GET', `/arrendamientos/${contratoId}`, { token: to })).estado).toBe(404);
    expect((await ctx.http('GET', '/beneficios/indemnizaciones', { token: to })).cuerpo.trabajadores).toEqual([]);
    expect((await ctx.http('PUT', `/beneficios/indemnizaciones/trabajadores/${trabajadorId}`, { token: to, cuerpo: { nombre: 'Intruso' } })).estado).toBe(404);
  });
});
