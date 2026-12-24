import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finDeMes } from '../src/activos/depreciacion';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';
import { tasaEn } from '@erpia/dominio';
import { TRIBUTARIOS } from './tributarios';

/** AAAA-MM de hace `n` meses. */
function mesMenos(n: number): string {
  const hoy = hoyEnChile();
  let anio = Number(hoy.slice(0, 4));
  let mes = Number(hoy.slice(5, 7)) - n;
  while (mes < 1) {
    mes += 12;
    anio--;
  }
  while (mes > 12) {
    mes -= 12;
    anio++;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

describe('ajustes IFRS del mes (hito C5.2)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let cajaId: string;
  let sucursalId: string;
  let taladro: string;
  let pala: string;
  let clienteId: string;
  let cuentas: Record<string, any>;
  let ingresoId: string;
  const hoy = hoyEnChile();
  const periodo = hoy.slice(0, 7);
  const tasaPct = tasaEn(TRIBUTARIOS.rentaProPyme, `${periodo}-01`);
  const [anio, mes] = periodo.split('-').map(Number);
  const mAnterior = mesMenos(1);
  /** Los ajustes se fechan el último día del mes. */
  const fin = finDeMes(periodo);

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const ajuste = (r: any, tipo: string) => r.ajustes.find((a: any) => a.tipo === tipo);
  const neto = (a: any, codigo: string, libro?: string) =>
    a.lineas.filter((l: any) => l.cuenta.codigo === codigo && (!libro || l.libro === 'ambos' || l.libro === libro)).reduce((s: number, l: any) => s + l.debe - l.haber, 0);

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Ajustes SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = await get('/sucursales');
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c]));
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Venta de artículos de ferretería' } });
    await ctx.http('PUT', '/facturacion/datos', {
      token: t, cuerpo: { direccion: 'Av. Prueba 123', comuna: 'Santiago', ciudad: 'Santiago', actecos: [475201], resolucionNumero: 0, resolucionFecha: '2026-12-01' },
    });
    await ok('POST', '/facturacion/conectar', {});
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
    clienteId = (await ok('POST', '/clientes', { rut: '76.086.428-5', razonSocial: 'Constructora Sur SpA', giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).id;
    await ok('PUT', `/cobranza/clientes/${clienteId}/credito`, { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false });

    // Deudores: una factura a crédito de $119.000 vencida hace 100 días.
    taladro = (await ok('POST', '/productos', { nombre: 'Taladro percutor', precio: 11900 })).id;
    const venta = await ok('POST', '/ventas', {
      id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad: 10 }], pagos: [],
    });
    await ctx.db.pg.query(`UPDATE ventas SET vencimiento = $2 WHERE id = $1`, [venta.id, sumarDias(hoy, -100)]);

    // VNR: una pala que costó $12.000 y se vende a $11.900 con IVA ($10.000 neto).
    pala = (await ok('POST', '/productos', { nombre: 'Pala punta', precio: 11900 })).id;
    await ok('POST', '/stock/movimientos', { productoId: pala, sucursalId, tipo: 'ingreso', cantidad: 5, costoUnitario: 12000 });

    // Impuestos diferidos: un activo aportado el mes anterior con depreciación instantánea en el tributario.
    const clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    await ok('POST', '/activos', {
      descripcion: 'Escritorio aportado', claseId: clases.MUE.id, sucursalId, fechaAlta: `${mAnterior}-05`, valorCompra: 840_000, metodoTributario: 'instantanea',
      contrapartida: { cuentaId: cuentas['3.1.01.001'].id },
    });
    await ok('POST', '/activos/depreciar', { periodo: mAnterior });
  });

  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  it('ingresos diferidos: valida las cuentas, registra el cobro en los dos libros y uno lineal a 3 meses reconoce un tercio por mes', async () => {
    const banco = Object.values(cuentas).find((c: any) => c.imputable && c.tipo === 'activo' && /banco/i.test(c.nombre));
    const ventas = Object.values(cuentas).find((c: any) => c.imputable && c.tipo === 'ingreso');
    const base = { descripcion: 'Anticipo obra Talca', tipo: 'anticipo_cliente', clienteId, monto: 300_000, fecha: hoy, reconocimiento: { tipo: 'lineal', desde: periodo, meses: 3 } };
    const malo = await ctx.http('POST', '/contabilidad/ingresos-diferidos', { token: t, cuerpo: { ...base, cuentaCobroId: banco.id, cuentaIngresoId: banco.id } });
    expect(malo.estado).toBe(400);
    expect(malo.cuerpo.mensaje).toMatch(/no es de ingresos/);
    const antes = await ctx.http('POST', '/contabilidad/ingresos-diferidos', {
      token: t, cuerpo: { ...base, cuentaCobroId: banco.id, cuentaIngresoId: ventas.id, reconocimiento: { tipo: 'lineal', desde: mAnterior, meses: 3 } },
    });
    expect(antes.estado).toBe(400);

    const i = await ok('POST', '/contabilidad/ingresos-diferidos', { ...base, cuentaCobroId: banco.id, cuentaIngresoId: ventas.id });
    ingresoId = i.id;
    expect(i).toMatchObject({ monto: 300_000, reconocido: 0, pendiente: 300_000, estado: 'vigente', asientoId: expect.any(String) });
    const a = await get(`/contabilidad/asientos/${i.asientoId}`);
    expect(a).toMatchObject({ origen: 'ingreso_diferido', origenId: i.id });
    expect(neto(a, banco.codigo, 'tributario')).toBe(300_000);
    expect(neto(a, '2.1.03.005', 'ifrs')).toBe(-300_000);

    const r = await get(`/contabilidad/ajustes/${periodo}`);
    const ing = ajuste(r, 'ingresos_diferidos');
    expect(ing).toMatchObject({ estado: 'pendiente', objetivo: 200_000, saldoActual: 300_000, ajuste: -100_000 });
    expect(ing.detalle.ingresos[0]).toMatchObject({ id: i.id, reconocerEnPeriodo: 100_000, reconocerHasta: 100_000 });
  });

  it('deterioro: una factura vencida hace 100 días se estima con la tasa del tramo; VNR: la pala con costo mayor que su precio neto da ajuste', async () => {
    const r = await get(`/contabilidad/ajustes/${periodo}`);
    expect(r).toMatchObject({ periodo, periodoCerrado: false });
    expect(r.ajustes.map((a: any) => a.tipo)).toEqual(['deterioro_deudores', 'vnr', 'vacaciones', 'ingresos_diferidos', 'arrendamientos', 'indemnizacion', 'impuestos_diferidos']);

    const det = ajuste(r, 'deterioro_deudores');
    const tramo = det.detalle.tramos.find((x: any) => x.tramo === 'mas_90');
    expect(det.detalle.historiaMeses).toBeLessThan(6);
    expect(tramo).toMatchObject({ nombre: '91 a 180 días', saldo: 119_000, tasaPct: 40, origen: 'defecto', estimacion: 47_600 });
    expect(det).toMatchObject({ estado: 'pendiente', objetivo: 47_600, saldoActual: 0, ajuste: 47_600 });
    expect(det.advertencias).toContain('Tasas por defecto: valídalas con tu contador');

    const vnr = ajuste(r, 'vnr');
    const p = vnr.detalle.productos.find((x: any) => x.productoId === pala);
    expect(p).toMatchObject({ stock: 5, costo: 12000, precioNeto: 10000, vnr: 10000, sinRotacion: false, ajuste: 10_000 });
    expect(vnr).toMatchObject({ estado: 'pendiente', objetivo: 10_000, ajuste: 10_000 });

    // Sin base de vacaciones no hay provisión.
    expect(ajuste(r, 'vacaciones')).toMatchObject({ estado: 'sin_cambios', objetivo: 0, ajuste: 0 });
  });

  it('impuestos diferidos: el activo con depreciación instantánea da un pasivo diferido igual a la diferencia por la tasa de renta', async () => {
    const r = await get(`/contabilidad/ajustes/${periodo}`);
    const id = ajuste(r, 'impuestos_diferidos');
    expect(id.detalle.tasa).toBe(tasaPct);
    const pasivo = id.detalle.diferencias.filter((d: any) => d.activoPasivo === 'pasivo');
    expect(pasivo).toEqual([expect.objectContaining({ diferencia: 840_000, monto: 8_400 * tasaPct })]);
    // El deterioro y el VNR pendientes se simulan: sus estimaciones solo IFRS dan activo diferido.
    expect(id.detalle.incluyePendientes).toBe(true);
    expect(id.detalle.objetivoActivo).toBe(Math.round(476 * tasaPct) + Math.round(100 * tasaPct));
    expect(id.detalle.objetivoPasivo).toBe(8_400 * tasaPct);
    expect(r.tasaEfectiva).toMatchObject({ tasaLegalPct: tasaPct, impuestoCorriente: null });
  });

  it('solo el contador o el dueño registran; registrar el deterioro solo cambia el libro IFRS y repetirlo lo omite', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await ctx.http('POST', `/contabilidad/ajustes/${periodo}/registrar`, { token: encargado.tokens.accessToken, cuerpo: {} })).estado).toBe(403);
    const cierre = await get(`/contabilidad/cierre/${anio}/${mes}`);
    expect(cierre.verificaciones.find((v: any) => v.clave === 'ajustes_ifrs')).toMatchObject({
      estado: 'advertencia', bloquea: false, enlace: `/contabilidad/ajustes?periodo=${periodo}`, detalle: expect.stringMatching(/Falta registrar/),
    });

    const tribAntes = await get(`/contabilidad/balance?libro=tributario&hasta=${fin}`);
    const ifrsAntes = await get(`/contabilidad/balance?libro=ifrs&hasta=${fin}`);
    const r = await ok('POST', `/contabilidad/ajustes/${periodo}/registrar`, { tipos: ['deterioro_deudores'] });
    expect(r.registrados).toEqual(['deterioro_deudores']);
    const det = ajuste(r, 'deterioro_deudores');
    expect(det).toMatchObject({ estado: 'registrado', saldoActual: 47_600, ajuste: 0, asiento: { id: det.asientoId } });
    const a = await get(`/contabilidad/asientos/${det.asientoId}`);
    expect(a).toMatchObject({ origen: 'ajuste_ifrs', origenId: `deterioro_deudores:${periodo}`, enlace: { ruta: `/contabilidad/ajustes?periodo=${periodo}` } });
    expect(a.lineas.every((l: any) => l.libro === 'ifrs')).toBe(true);
    expect(neto(a, '1.1.02.006')).toBe(-47_600);
    expect(neto(a, '6.1.02.005')).toBe(47_600);
    expect(await get(`/contabilidad/balance?libro=tributario&hasta=${fin}`)).toEqual(tribAntes);
    expect(await get(`/contabilidad/balance?libro=ifrs&hasta=${fin}`)).not.toEqual(ifrsAntes);

    const otra = await ok('POST', `/contabilidad/ajustes/${periodo}/registrar`, { tipos: ['deterioro_deudores'] });
    expect(otra.registrados).toEqual([]);
    // La tasa usada no es histórica: la matriz no guarda nada.
    expect((await get('/contabilidad/ajustes/matriz-deterioro')).tramos.find((x: any) => x.tramo === 'mas_90')).toMatchObject({ origen: 'defecto', actualizadaEn: null });
  });

  it('registrar los pendientes deja todo registrado, el ingreso diferido reconoce un tercio y la verificación del cierre queda ok', async () => {
    const r = await ok('POST', `/contabilidad/ajustes/${periodo}/registrar`, {});
    expect(r.registrados).toEqual(['vnr', 'ingresos_diferidos', 'impuestos_diferidos']);
    for (const a of r.ajustes) expect(['registrado', 'sin_cambios']).toContain(a.estado);
    expect(ajuste(r, 'impuestos_diferidos')).toMatchObject({ estado: 'registrado', ajuste: 0 });
    expect(ajuste(r, 'impuestos_diferidos').detalle).toMatchObject({ saldoPasivo: 8_400 * tasaPct, saldoActivo: Math.round(476 * tasaPct) + Math.round(100 * tasaPct) });

    const [i] = (await get('/contabilidad/ingresos-diferidos')) as any[];
    expect(i).toMatchObject({ id: ingresoId, reconocido: 100_000, pendiente: 200_000, estado: 'vigente' });
    const anular = await ctx.http('POST', `/contabilidad/ingresos-diferidos/${ingresoId}/anular`, { token: t });
    expect(anular.estado).toBe(409);

    const cierre = await get(`/contabilidad/cierre/${anio}/${mes}`);
    expect(cierre.verificaciones.find((v: any) => v.clave === 'ajustes_ifrs')).toMatchObject({ estado: 'ok' });
    // La tasa efectiva cuenta el gasto por impuesto diferido registrado.
    expect(r.tasaEfectiva.impuestoDiferido).toBe(8_400 * tasaPct - Math.round(476 * tasaPct) - Math.round(100 * tasaPct));
  });

  it('un ingreso diferido sin reconocer se anula con la reversa de su asiento', async () => {
    const banco = Object.values(cuentas).find((c: any) => c.imputable && c.tipo === 'activo' && /banco/i.test(c.nombre));
    const ventas = Object.values(cuentas).find((c: any) => c.imputable && c.tipo === 'ingreso');
    const i = await ok('POST', '/contabilidad/ingresos-diferidos', {
      descripcion: 'Gift card', tipo: 'tarjeta_regalo', monto: 20_000, fecha: hoy, cuentaCobroId: banco.id, cuentaIngresoId: ventas.id,
      reconocimiento: { tipo: 'fecha', fecha: sumarDias(hoy, 90) },
    });
    const anulado = await ok('POST', `/contabilidad/ingresos-diferidos/${i.id}/anular`, {});
    expect(anulado).toMatchObject({ estado: 'anulado', reconocido: 0 });
    expect((await ctx.http('POST', `/contabilidad/ingresos-diferidos/${i.id}/anular`, { token: t })).estado).toBe(409);
  });

  it('los estados cuadran después de los ajustes y el aporte en especie va a transacciones sin efectivo, no a la inversión', async () => {
    for (const libro of ['ifrs', 'tributario']) {
      const e = await get(`/contabilidad/estados?libro=${libro}&hasta=${fin}`);
      expect(e.situacion.totalActivos.actual).toBe(e.situacion.totalPasivosPatrimonio.actual);
      expect(e.advertencias.filter((x: string) => /no cuadra/.test(x))).toEqual([]);
      expect(e.flujo.diferencia).toBe(0);
      const ppe = e.flujo.inversion.find((i: any) => i.concepto === 'Compras de propiedades, planta y equipo');
      expect(ppe?.actual ?? 0).toBe(0);
      expect(e.flujo.sinEfectivo).toEqual([expect.objectContaining({ monto: 840_000 })]);
    }
    const ifrs = await get(`/contabilidad/estados?libro=ifrs&hasta=${fin}`);
    const lineas = ifrs.situacion.secciones.flatMap((s: any) => s.lineas);
    expect(lineas.find((l: any) => l.codigo === 'sf_impuestos_diferidos_pasivo').actual).toBe(8_400 * tasaPct);
    expect(lineas.find((l: any) => l.codigo === 'sf_impuestos_diferidos_activo').actual).toBe(Math.round(476 * tasaPct) + Math.round(100 * tasaPct));
  });

  it('matriz, parámetros, VNR manual y base de vacaciones', async () => {
    const m = await ok('PUT', '/contabilidad/ajustes/matriz-deterioro', { tramo: 'mas_90', tasaPct: 50 });
    expect(m.tramos.find((x: any) => x.tramo === 'mas_90')).toMatchObject({ tasaPct: 50, origen: 'manual', actualizadaEn: expect.any(String) });
    const siguiente = mesMenos(-1);
    expect(ajuste(await get(`/contabilidad/ajustes/${periodo}`), 'deterioro_deudores')).toMatchObject({ estado: 'registrado' });
    const vuelta = await ok('PUT', '/contabilidad/ajustes/matriz-deterioro', { tramo: 'mas_90', tasaPct: null });
    expect(vuelta.tramos.find((x: any) => x.tramo === 'mas_90')).toMatchObject({ tasaPct: 40, origen: 'defecto' });

    expect(await get('/contabilidad/ajustes/parametros')).toEqual({ gastoVentaPct: 0, diasSinRotacion: 180, porDefecto: true });
    expect(await ok('PUT', '/contabilidad/ajustes/parametros', { gastoVentaPct: 10, diasSinRotacion: 90 })).toEqual({ gastoVentaPct: 10, diasSinRotacion: 90, porDefecto: false });

    expect((await ctx.http('PUT', `/contabilidad/ajustes/vnr-manual/${pala}`, { token: t, cuerpo: { monto: 5000 } })).estado).toBe(400);
    expect(await ok('PUT', `/contabilidad/ajustes/vnr-manual/${pala}`, { monto: 5000, motivo: 'Mango dañado' })).toEqual({ productoId: pala, monto: 5000, motivo: 'Mango dañado' });

    const sinBase = await get(`/contabilidad/ajustes/vacaciones/${siguiente}`);
    expect(sinBase).toMatchObject({ base: null, usada: null, objetivo: 0 });
    const v = await ok('PUT', `/contabilidad/ajustes/vacaciones/${periodo}`, { trabajadores: [{ nombre: 'Ana', diasPendientes: 10, remuneracionDiaria: 30_000 }] });
    expect(v).toMatchObject({ periodo, objetivo: 300_000, base: { periodo }, usada: { periodo } });
    expect((await ctx.http('PUT', `/contabilidad/ajustes/vacaciones/${periodo}`, { token: t, cuerpo: { trabajadores: [], montoTotal: 5 } })).estado).toBe(400);
    const otroMes = await get(`/contabilidad/ajustes/vacaciones/${siguiente}`);
    expect(otroMes).toMatchObject({ base: null, usada: { periodo }, objetivo: 300_000 });
    expect(otroMes.advertencias.length).toBeGreaterThan(0);

    // Lo nuevo queda pendiente en el mes ya ajustado.
    const r = await get(`/contabilidad/ajustes/${periodo}`);
    expect(ajuste(r, 'vacaciones')).toMatchObject({ estado: 'pendiente', ajuste: 300_000 });
    expect(ajuste(r, 'vnr')).toMatchObject({ estado: 'registrado' });
  });

  it('un período cerrado responde 409 al registrar y uno futuro 400', async () => {
    expect((await ctx.http('POST', `/contabilidad/ajustes/${mesMenos(-1)}/registrar`, { token: t, cuerpo: {} })).estado).toBe(400);
    expect((await ctx.http('GET', '/contabilidad/ajustes/2026-13', { token: t })).estado).toBe(400);
    const [a, m] = mAnterior.split('-').map(Number);
    await ctx.db.pg.query(
      `INSERT INTO periodos (tenant_id, anio, mes, estado, cerrado_en) VALUES ($1,$2,$3,'cerrado', now())
       ON CONFLICT (tenant_id, anio, mes) DO UPDATE SET estado = 'cerrado', cerrado_en = now()`,
      [tenantId, a, m],
    );
    const r = await ctx.http('POST', `/contabilidad/ajustes/${mAnterior}/registrar`, { token: t, cuerpo: {} });
    expect(r.estado).toBe(409);
    expect(r.cuerpo.mensaje).toMatch(/está cerrado/);
    expect((await get(`/contabilidad/ajustes/${mAnterior}`)).periodoCerrado).toBe(true);
  });
});
