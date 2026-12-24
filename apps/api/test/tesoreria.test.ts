import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PARAMETROS_INICIALES } from '@erpia/dominio';
import { diasEntre, hoyEnChile, sumarDias } from '../src/comun/fechas';
import { diasHabiles, normalizarGlosa, proponer, rutsEnGlosa, CandidatosCalce } from '../src/tesoreria/calce';
import { huellas, parsearCartola, parsearFecha, parsearMonto } from '../src/tesoreria/cartola';
import { tablaFrancesa, vencimientoCuota } from '../src/tesoreria/operaciones.service';
import { Contexto, crearContexto, registrarEmpresa } from './harness';
import { TRIBUTARIOS } from './tributarios';

describe('cartola (funciones puras)', () => {
  it('montos chilenos', () => {
    expect(parsearMonto('$ 1.234.567')).toBe(1234567);
    expect(parsearMonto('-1.234')).toBe(-1234);
    expect(parsearMonto('(1.234)')).toBe(-1234);
    expect(parsearMonto('1234')).toBe(1234);
    expect(parsearMonto('$1.500,60')).toBe(1501);
    expect(parsearMonto('')).toBe(0);
    expect(parsearMonto('abc')).toBeNull();
  });

  it('fechas en todos los formatos y serial de Excel', () => {
    expect(parsearFecha('05/12/2026', 2026)).toBe('2026-12-05');
    expect(parsearFecha('05-12-2026', 2026)).toBe('2026-12-05');
    expect(parsearFecha('05/12/26', 2026)).toBe('2026-12-05');
    expect(parsearFecha('2026-12-05', 2020)).toBe('2026-12-05');
    expect(parsearFecha('05/12', 2025)).toBe('2025-12-05');
    const serial = Math.round((Date.UTC(2026, 11, 5) - Date.UTC(1899, 11, 30)) / 86_400_000);
    expect(parsearFecha(String(serial), 2026)).toBe('2026-12-05');
    expect(parsearFecha('31/02/2026', 2026)).toBeNull();
    expect(parsearFecha('mañana', 2026)).toBeNull();
  });

  it('BancoEstado: cargos y abonos en columnas separadas', () => {
    const r = parsearCartola(
      [
        ['BancoEstado'],
        ['Cartola cuenta corriente N° 123456'],
        [],
        ['Fecha', 'N° Documento', 'Descripción', 'Cargos', 'Abonos', 'Saldo'],
        ['01/12/2026', '0012', 'TRANSFERENCIA DE CLIENTE', '', '$ 150.000', '$ 1.150.000'],
        ['02/12/2026', '0013', 'PAGO PROVEEDOR', '45.990', '', '1.104.010'],
        ['Total', '', '', '45.990', '150.000', ''],
      ],
      { anio: 2026 },
    );
    expect(r.formato).toBe('bancoestado');
    expect(r.movimientos).toEqual([
      { fila: 5, fecha: '2026-12-01', glosa: 'TRANSFERENCIA DE CLIENTE', documento: '0012', monto: 150000, saldo: 1150000 },
      { fila: 6, fecha: '2026-12-02', glosa: 'PAGO PROVEEDOR', documento: '0013', monto: -45990, saldo: 1104010 },
    ]);
    expect(r.ignoradas).toEqual([{ fila: 7, motivo: 'La fecha "Total" no es válida' }]);
  });

  it('Banco de Chile: «Cargos (CLP)» y «Abonos (CLP)» con canal', () => {
    const r = parsearCartola(
      [
        ['Fecha', 'Descripción', 'Canal o Sucursal', 'Cargos (CLP)', 'Abonos (CLP)', 'Saldo (CLP)'],
        ['03/12', 'TRASPASO A:FERRETERIA SPA', 'Internet', '10.000', '', '90.000'],
        ['04/12', 'ABONO TRANSBANK', 'Central', '', '25.300', '115.300'],
      ],
      { anio: 2026 },
    );
    expect(r.formato).toBe('chile');
    expect(r.movimientos.map((m) => [m.fecha, m.monto, m.saldo])).toEqual([
      ['2026-12-03', -10000, 90000],
      ['2026-12-04', 25300, 115300],
    ]);
  });

  it('Santander: monto con signo y número de documento', () => {
    const r = parsearCartola(
      [
        ['Cartola Santander'],
        ['FECHA', 'DETALLE / GLOSA', 'N° DOCTO', 'MONTO', 'SALDO'],
        ['2026-12-05', 'PAGO EN LINEA', '991', '-12.345', '87.655'],
        ['2026-12-06', 'DEPOSITO', '', '(500)', '87.155'],
        [String(Math.round((Date.UTC(2026, 11, 7) - Date.UTC(1899, 11, 30)) / 86_400_000)), 'ABONO 76.086.428-5', '', '$ 1.000', '88.155'],
      ],
      { anio: 2026 },
    );
    expect(r.formato).toBe('santander');
    expect(r.movimientos.map((m) => [m.fecha, m.documento, m.monto])).toEqual([
      ['2026-12-05', '991', -12345],
      ['2026-12-06', null, -500],
      ['2026-12-07', null, 1000],
    ]);
  });

  it('sin encabezado reconocible, error claro', () => {
    expect(() => parsearCartola([['a', 'b'], ['1', '2']], { anio: 2026 })).toThrow(/encabezados/);
  });

  it('dos movimientos idénticos en un archivo tienen huellas distintas; reimportar da las mismas', () => {
    const m = { fecha: '2026-12-01', monto: -1000, glosa: 'COMISION', documento: null };
    const a = huellas('cuenta', [m, m, { ...m, monto: -2000 }]);
    expect(new Set(a).size).toBe(3);
    expect(huellas('cuenta', [m, m, { ...m, monto: -2000 }])).toEqual(a);
    expect(huellas('otra', [m])[0]).not.toBe(a[0]);
  });
});

describe('calce automático (función pura)', () => {
  const vacio = (): CandidatosCalce => ({ documentos: [], tarjetas: [], deudores: [], reglas: [], iva: TRIBUTARIOS.iva, limites: PARAMETROS_INICIALES });
  const mov = (monto: number, glosa = 'MOVIMIENTO', fecha = '2026-12-10', documento: string | null = null) => ({ id: 'm', fecha, glosa, documento, monto });

  it('exacta: mismo monto y signo dentro de la ventana; la glosa con el número sube la confianza; varios bajan a 0.7', () => {
    const c = vacio();
    c.documentos = [{ tipo: 'pago_proveedor', id: 'p1', fecha: '2026-12-09', monto: -50000, texto: 'Pago', claves: ['777'] }];
    expect(proponer(mov(-50000), c)).toEqual({ regla: 'exacta', confianza: 0.95, referencia: { tipo: 'pago_proveedor', id: 'p1' } });
    expect(proponer(mov(-50000, 'PAGO DOC 777'), c)?.confianza).toBe(0.99);
    expect(proponer(mov(50000), c)).toBeNull();
    expect(proponer(mov(-50000, 'X', '2026-12-20'), c)).toBeNull();
    c.documentos.push({ tipo: 'pago_proveedor', id: 'p2', fecha: '2026-12-10', monto: -50000, texto: 'Pago', claves: [] });
    expect(proponer(mov(-50000), c)).toMatchObject({ confianza: 0.7, referencia: { id: 'p2' } });
    // Un retiro de caja solo calza con un depósito de 0 a 5 días después.
    const r = vacio();
    r.documentos = [{ tipo: 'movimiento_caja', id: '9', fecha: '2026-12-11', monto: 30000, texto: 'Retiro', claves: [] }];
    expect(proponer(mov(30000), r)).toBeNull();
    expect(proponer(mov(30000, 'DEP', '2026-12-12'), r)).toMatchObject({ referencia: { tipo: 'movimiento_caja', id: '9' } });
  });

  it('Transbank: ventas de 1 a 4 días hábiles antes, con comisión entre 0 y 4 %', () => {
    const c = vacio();
    // Viernes 4: ventas; el abono llega el martes 8 (2 días hábiles).
    c.tarjetas = [{ fecha: '2026-12-04', debito: 60000, credito: 40000 }];
    const p = proponer(mov(97620, 'ABONO TRANSBANK', '2026-12-08'), c);
    expect(p).toEqual({
      regla: 'transbank', confianza: 0.9,
      detalle: { fechaVentas: '2026-12-04', debito: 60000, credito: 40000, comision: 2380, comisionNeta: 2000, iva: 380 },
    });
    expect(proponer(mov(90000, 'ABONO TRANSBANK', '2026-12-08'), c)).toBeNull();
    expect(proponer(mov(97620, 'ABONO VARIOS', '2026-12-08'), c)).toBeNull();
    expect(diasHabiles('2026-12-04', '2026-12-08')).toBe(2);
  });

  it('RUT en la glosa y regla aprendida', () => {
    expect(rutsEnGlosa('TRANSF DE 76.086.428-5 Y 9650966O')).toEqual([76086428]);
    const c = vacio();
    c.deudores = [{ clienteId: 'c1', rut: 76086428, nombre: 'Cliente', ventas: [{ ventaId: 'v1', saldo: 10000 }, { ventaId: 'v2', saldo: 5000 }] }];
    expect(proponer(mov(15000, 'TRANSF 760864285'), c)).toEqual({
      regla: 'rut_en_glosa', confianza: 0.8, detalle: { clienteId: 'c1', aplicaciones: [{ ventaId: 'v1', monto: 10000 }, { ventaId: 'v2', monto: 5000 }] },
    });
    expect(proponer(mov(12000, 'TRANSF 76086428-5'), c)).toMatchObject({ confianza: 0.6, detalle: { aplicaciones: [{ ventaId: 'v1', monto: 10000 }, { ventaId: 'v2', monto: 2000 }] } });
    expect(proponer(mov(99000, 'TRANSF 76086428-5'), c)).toBeNull();

    const r = vacio();
    r.reglas = [{ id: 'r1', patron: normalizarGlosa('COMISION MANTENCION 0012'), cuentaId: 'k', veces: 3 }];
    expect(proponer(mov(-3500, 'COMISION MANTENCION 0099'), r)).toEqual({ regla: 'regla', confianza: 0.8, detalle: { reglaId: 'r1', cuentaId: 'k' } });
    r.reglas[0].veces = 9;
    expect(proponer(mov(-3500, 'COMISION MANTENCION 0099'), r)?.confianza).toBe(0.9);
  });
});

describe('crédito bancario (función pura)', () => {
  it('la tabla francesa suma el capital exacto y la cuota es fija salvo la última', () => {
    const tabla = tablaFrancesa(1_000_000, 1.5, 12);
    expect(tabla).toHaveLength(12);
    expect(tabla.reduce((t, c) => t + c.capital, 0)).toBe(1_000_000);
    expect(new Set(tabla.slice(0, 11).map((c) => c.cuota)).size).toBe(1);
    expect(tabla[0]).toEqual({ numero: 1, capital: 76680, interes: 15000, cuota: 91680 });
    expect(Math.abs(tabla[11].cuota - tabla[0].cuota)).toBeLessThanOrEqual(12);
    expect(tablaFrancesa(100, 0, 3).map((c) => c.capital)).toEqual([33, 33, 34]);
    expect(vencimientoCuota('2026-11-15', 5, 1)).toBe('2026-12-05');
    expect(vencimientoCuota('2026-11-15', 5, 2)).toBe('2027-01-05');
  });
});

describe('tesorería (hito C3)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  let taladro: string;
  let banco: any;
  let cuentas: Record<string, string>;
  let categoriasGasto: { id: string; nombre: string }[];
  let pagoId: string;
  let cobroId: string;
  let deudorId: string;
  let deudaVentaId: string;
  const hoy = hoyEnChile();
  const conciliaciones: Record<string, any> = {};

  const get = async (ruta: string, token = t) => {
    const r = await ctx.http('GET', ruta, { token });
    if (r.estado !== 200) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const post = async (ruta: string, cuerpo: unknown = {}, esperado = 201, token = t) => {
    const r = await ctx.http('POST', ruta, { token, cuerpo });
    if (r.estado !== esperado) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const asientosDe = async (origen: string, origenId?: string, token = t) => {
    const lista = (await get(`/contabilidad/asientos?origen=${origen}&limite=200`, token)).datos as any[];
    const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
    return Promise.all(filtrados.map((a) => get(`/contabilidad/asientos/${a.id}`, token)));
  };
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);
  const pesos = (n: number) => `$ ${n.toLocaleString('es-CL')}`;

  /** Compra con factura aceptada por `neto` + IVA. */
  const compra = async (proveedorId: string, neto: number, folio: number, extra: Record<string, unknown> = {}, token = t) => {
    const c = await post('/compras', {
      proveedorId, tipo: 'factura', folio, fechaEmision: hoy, sucursalId, ...extra,
      lineas: [{ descripcion: 'Insumos', categoriaGastoId: categoriasGasto[0].id, cantidad: 1, costoUnitario: neto }],
    }, 201, token);
    await post(`/compras/${c.id}/aceptar`, {}, 200, token);
    return c.id as string;
  };
  const cliente = async (rut: string, razonSocial: string) => {
    const c = await post('/clientes', { rut, razonSocial, giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' });
    await ctx.http('PUT', `/cobranza/clientes/${c.id}/credito`, { token: t, cuerpo: { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false } });
    return c.id as string;
  };
  const vender = (cuerpo: Record<string, unknown>) => post('/ventas', { id: randomUUID(), cajaId, ...cuerpo });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Tesorera SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = await get('/sucursales');
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    taladro = (await post('/productos', { nombre: 'Taladro', precio: 11900 })).id;
    categoriasGasto = await get('/categorias-gasto');
    cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));

    // Pago a proveedor por transferencia ($11.900).
    const prov = await post('/proveedores', { rut: '96.509.660-4', razonSocial: 'Ferretería Proveedora Ltda.' });
    const compraId = await compra(prov.id, 10000, 101);
    pagoId = (await post('/pagos-proveedores', { proveedorId: prov.id, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId, monto: 11900 }] })).id;

    // Turno: ventas a crédito, ventas con tarjeta y un retiro de efectivo para depositar.
    await post(`/cajas/${cajaId}/turnos`, { fondoInicial: 50000 });
    const turnoId = (await get(`/cajas/${cajaId}/turno`)).turno.id;
    const pagador = await cliente('76.086.428-5', 'Constructora Pagadora SpA');
    await vender({ tipoDocumento: 'factura', clienteId: pagador, condicion: 'credito', lineas: [{ productoId: taladro, cantidad: 2 }], pagos: [] });
    cobroId = (await post('/cobros', { clienteId: pagador, fecha: hoy, medio: 'transferencia', monto: 20000 })).id;
    deudorId = await cliente('77.777.777-7', 'Deudor con RUT SpA');
    deudaVentaId = (await vender({ tipoDocumento: 'factura', clienteId: deudorId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad: 1 }], pagos: [] })).id;
    const v1 = await vender({ lineas: [{ productoId: taladro, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 11900 }] });
    const v2 = await vender({ lineas: [{ productoId: taladro, cantidad: 2 }], pagos: [{ medio: 'credito', monto: 23800 }] });
    await post(`/turnos/${turnoId}/movimientos`, { tipo: 'retiro', monto: 5000, motivo: 'Depósito en el banco' });
    const informe = await get(`/turnos/${turnoId}/informe`);
    await post(`/turnos/${turnoId}/cerrar`, { declarado: Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado])) }, 200);
    // Las ventas con tarjeta fueron 2 días hábiles antes del abono de Transbank (hoy).
    let dia = sumarDias(hoy, -1);
    while (diasHabiles(dia, hoy) !== 2) dia = sumarDias(dia, -1);
    await ctx.db.pg.query(`UPDATE ventas SET creada_en = creada_en - make_interval(days => $2) WHERE id = ANY($1::uuid[])`, [[v1.id, v2.id], diasEntre(dia, hoy)]);
  });
  afterAll(() => ctx.cerrar());

  it('toda empresa tiene su «Banco principal» con la cuenta contable del banco', async () => {
    const lista = (await get('/tesoreria/cuentas')).datos;
    expect(lista).toHaveLength(1);
    banco = lista[0];
    expect(banco).toMatchObject({
      tipo: 'banco', nombre: 'Banco principal', cuenta: { codigo: '1.1.01.003' }, activa: true, pendientes: 0, saldoCartola: null,
      // Pago de 11.900 y cobro de 20.000.
      saldoContable: 8100,
    });
  });

  it('importa la cartola, calza lo registrado y no duplica al reimportar', async () => {
    const filas = [
      ['BancoEstado'],
      ['Fecha', 'N° Documento', 'Descripción', 'Cargos', 'Abonos', 'Saldo'],
      [hoy, '', 'ABONO TRANSBANK REDCOMPRA', '', pesos(34986), pesos(34986)],
      [hoy, '', 'DEPOSITO EFECTIVO SUCURSAL', '', pesos(5000), pesos(39986)],
      [hoy, '', 'TRANSF DE CONSTRUCTORA', '', pesos(20000), pesos(59986)],
      [hoy, '', 'TRANSF 77777777-7 PAGO FACTURAS', '', pesos(11900), pesos(71886)],
      [hoy, '', 'TRANSF A FERRETERIA PROVEEDORA', pesos(11900), '', pesos(59986)],
      [hoy, '', 'COMISION MANTENCION CTA CTE', pesos(3500), '', pesos(56486)],
    ];
    const r = await post(`/tesoreria/cuentas/${banco.id}/cartolas`, { nombreArchivo: 'cartola.xlsx', filas });
    expect(r).toMatchObject({ formato: 'bancoestado', filas: 6, nuevas: 6, repetidas: 0, ignoradas: [], propuestas: 5 });
    expect(r.importacionId).toBeTruthy();

    const otra = await post(`/tesoreria/cuentas/${banco.id}/cartolas`, { nombreArchivo: 'cartola.xlsx', filas });
    expect(otra).toMatchObject({ nuevas: 0, repetidas: 6, propuestas: 0 });

    const movs = (await get(`/tesoreria/cuentas/${banco.id}/movimientos`)).datos as any[];
    expect(movs).toHaveLength(6);
    const por = (glosa: string) => movs.find((m) => m.glosa === glosa);
    for (const m of movs) if (m.conciliacion) conciliaciones[m.glosa] = m;
    expect(por('ABONO TRANSBANK REDCOMPRA').conciliacion).toMatchObject({ regla: 'transbank', confianza: 0.9, estado: 'propuesta', referencia: { tipo: 'transbank' } });
    expect(por('DEPOSITO EFECTIVO SUCURSAL').conciliacion).toMatchObject({ regla: 'deposito', confianza: 0.95, referencia: { tipo: 'movimiento_caja' } });
    expect(por('TRANSF DE CONSTRUCTORA').conciliacion).toMatchObject({ regla: 'exacta', confianza: 0.95, referencia: { tipo: 'cobro', id: cobroId } });
    expect(por('TRANSF 77777777-7 PAGO FACTURAS').conciliacion).toMatchObject({ regla: 'rut_en_glosa', confianza: 0.8 });
    expect(por('TRANSF A FERRETERIA PROVEEDORA').conciliacion).toMatchObject({ regla: 'exacta', referencia: { tipo: 'pago_proveedor', id: pagoId, texto: expect.stringMatching(/Pago N° 1/) } });
    expect(por('COMISION MANTENCION CTA CTE')).toMatchObject({ estado: 'pendiente', conciliacion: null });
    expect(por('TRANSF A FERRETERIA PROVEEDORA')).toMatchObject({ estado: 'propuesto', monto: -11900, saldo: 59986, fecha: hoy });
  });

  it('confirma en bloque: Transbank con comisión e IVA, depósito del retiro, cobro y pago; el RUT en la glosa crea el cobro', async () => {
    const altas = Object.values(conciliaciones).filter((m) => m.conciliacion.confianza >= 0.9).map((m) => m.conciliacion.id);
    expect(altas).toHaveLength(4);
    const r = await post('/tesoreria/conciliaciones/confirmar', { ids: altas }, 200);
    expect(r.confirmadas).toBe(4);
    expect(r.datos.every((m: any) => m.estado === 'conciliado' && m.conciliacion.estado === 'confirmada')).toBe(true);

    const tbk = conciliaciones['ABONO TRANSBANK REDCOMPRA'].conciliacion.id;
    const [a] = await asientosDe('conciliacion', tbk);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.01.003')).toBe(34986);
    // Comisión 714: neta 600 e IVA 114.
    expect(neto(a, '6.1.03.001')).toBe(600);
    expect(neto(a, '1.1.03.001')).toBe(114);
    expect(neto(a, '1.1.02.002')).toBe(-11900);
    expect(neto(a, '1.1.02.003')).toBe(-23800);

    const [dep] = await asientosDe('conciliacion', conciliaciones['DEPOSITO EFECTIVO SUCURSAL'].conciliacion.id);
    expect(neto(dep, '1.1.01.003')).toBe(5000);
    expect(neto(dep, '1.1.01.004')).toBe(-5000);
    // Pago y cobro exactos no crean asiento nuevo.
    expect(await asientosDe('conciliacion', conciliaciones['TRANSF DE CONSTRUCTORA'].conciliacion.id)).toHaveLength(0);

    const rut = conciliaciones['TRANSF 77777777-7 PAGO FACTURAS'].conciliacion.id;
    const m = await post('/tesoreria/conciliaciones/confirmar', { ids: [rut] }, 200);
    expect(m.datos[0].conciliacion).toMatchObject({ estado: 'confirmada', referencia: { tipo: 'cobro' } });
    const cobro = await get(`/cobros/${m.datos[0].conciliacion.referencia.id}`);
    expect(cobro).toMatchObject({ medio: 'transferencia', monto: 11900, cliente: { id: deudorId }, aplicaciones: [expect.objectContaining({ ventaId: deudaVentaId, monto: 11900 })] });
    expect((await get(`/ventas/${deudaVentaId}`)).estadoCobro).toBe('pagada');

    // Una confirmada no se vuelve a confirmar.
    expect((await ctx.http('POST', '/tesoreria/conciliaciones/confirmar', { token: t, cuerpo: { ids: [rut] } })).estado).toBe(409);
  });

  it('conciliación manual contra una cuenta aprende la regla; la siguiente cartola la propone y deshacer reversa', async () => {
    const movs = (await get(`/tesoreria/cuentas/${banco.id}/movimientos?estado=pendiente`)).datos as any[];
    expect(movs).toHaveLength(1);
    const cand = (await get(`/tesoreria/movimientos/${movs[0].id}/candidatos`)).datos;
    expect(cand).toEqual([]);
    const manual = await post(`/tesoreria/movimientos/${movs[0].id}/conciliar`, { cuentaId: cuentas['6.1.03.001'], glosa: 'Comisión de mantención', aprender: true }, 200);
    expect(manual).toMatchObject({ estado: 'conciliado', conciliacion: { regla: 'manual', estado: 'confirmada', asientoId: expect.any(String) } });
    const [a] = await asientosDe('conciliacion', manual.conciliacion.id);
    expect(neto(a, '6.1.03.001')).toBe(3500);
    expect(neto(a, '1.1.01.003')).toBe(-3500);

    const r = await post(`/tesoreria/cuentas/${banco.id}/cartolas`, {
      nombreArchivo: 'cartola-2.csv',
      filas: [
        ['Fecha', 'N° Documento', 'Descripción', 'Cargos', 'Abonos', 'Saldo'],
        [hoy, '778', 'COMISION MANTENCION CTA CTE', '3.500', '', '52.986'],
      ],
    });
    expect(r).toMatchObject({ nuevas: 1, propuestas: 1 });
    const [nuevo] = (await get(`/tesoreria/cuentas/${banco.id}/movimientos?estado=propuesto`)).datos;
    expect(nuevo.conciliacion).toMatchObject({ regla: 'regla', confianza: 0.6 });
    const conf = await post('/tesoreria/conciliaciones/confirmar', { ids: [nuevo.conciliacion.id] }, 200);
    expect(conf.datos[0].conciliacion.asientoId).toBeTruthy();
    expect(await asientosDe('conciliacion', nuevo.conciliacion.id)).toHaveLength(1);

    const deshecho = await post(`/tesoreria/conciliaciones/${nuevo.conciliacion.id}/deshacer`, {}, 200);
    expect(deshecho).toMatchObject({ estado: 'pendiente', conciliacion: null });
    expect(await asientosDe('conciliacion', nuevo.conciliacion.id)).toHaveLength(0);
    // Lo descartado no se vuelve a proponer.
    expect((await post(`/tesoreria/cuentas/${banco.id}/calzar`, {}, 200)).propuestas).toBe(0);

    // Dos movimientos idénticos en un archivo son dos filas.
    const dup = await post(`/tesoreria/cuentas/${banco.id}/cartolas`, {
      nombreArchivo: 'cartola-3.csv',
      filas: [
        ['Fecha', 'Descripción', 'Cargos', 'Abonos', 'Saldo'],
        [hoy, 'CARGO PRUEBA', '100', '', '52.886'],
        [hoy, 'CARGO PRUEBA', '100', '', '52.786'],
      ],
    });
    expect(dup).toMatchObject({ formato: 'generico', nuevas: 2 });
    const ign = await post(`/tesoreria/movimientos/${deshecho.id}/ignorar`, { motivo: 'Lo revisa el contador' }, 200);
    expect(ign).toMatchObject({ estado: 'ignorado', motivoIgnorado: 'Lo revisa el contador' });
  });

  it('informe de conciliación: la diferencia es 0 en el escenario completo', async () => {
    const inf = await get(`/tesoreria/cuentas/${banco.id}/conciliacion?hasta=${hoy}`);
    expect(inf.saldoCartola).toBe(52786);
    // 8.100 + 34.986 + 5.000 + 11.900 - 3.500
    expect(inf.saldoContable).toBe(56486);
    expect(inf.bancoNoConciliado.map((m: any) => m.monto).sort()).toEqual([-100, -100, -3500]);
    expect(inf.libroNoConciliado).toEqual([]);
    expect(inf.diferencia).toBe(0);
    const [cuenta] = (await get('/tesoreria/cuentas')).datos;
    expect(cuenta).toMatchObject({ saldoCartola: 52786, saldoContable: 56486, pendientes: 2 });

    // Un pago nuevo sin movimiento aparece como partida contable sin conciliar, con su signo de banco.
    const prov = await post('/proveedores', { rut: '11.111.111-1', razonSocial: 'Otro Proveedor SpA' });
    const compraId = await compra(prov.id, 1000, 900);
    const p = await post('/pagos-proveedores', { proveedorId: prov.id, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId, monto: 1190 }] });
    const inf2 = await get(`/tesoreria/cuentas/${banco.id}/conciliacion?hasta=${hoy}`);
    expect(inf2.libroNoConciliado).toEqual([expect.objectContaining({ tipo: 'pago_proveedor', id: p.id, monto: -1190 })]);
    expect(inf2.diferencia).toBe(0);
  });

  it('caja chica: fondo, rendición con factura y boleta, y reposición', async () => {
    const caja = await post('/tesoreria/cuentas', { tipo: 'caja_chica', nombre: 'Caja chica local', montoFondo: 100000, sucursalId });
    expect(caja).toMatchObject({ tipo: 'caja_chica', montoFondo: 100000, disponible: 100000, saldoContable: 100000, cuenta: { codigo: '1.1.01.002' } });
    const [fondo] = await asientosDe('traspaso');
    expect(neto(fondo, '1.1.01.002')).toBe(100000);
    expect(neto(fondo, '1.1.01.003')).toBe(-100000);

    const r = await post('/tesoreria/rendiciones', { tipo: 'caja_chica', cuentaTesoreriaId: caja.id });
    expect(r).toMatchObject({ tipo: 'caja_chica', estado: 'abierta', cuentaTesoreria: { id: caja.id, nombre: 'Caja chica local' }, totalGastos: 0, gastos: [] });
    const cat = categoriasGasto[0];
    await post(`/tesoreria/rendiciones/${r.id}/gastos`, { fecha: hoy, descripcion: 'Artículos de aseo', categoriaGastoId: cat.id, tipoDocumento: 'factura', folio: 55, neto: 10000, iva: 1900 });
    const conBoleta = await post(`/tesoreria/rendiciones/${r.id}/gastos`, { fecha: hoy, descripcion: 'Locomoción', categoriaGastoId: cat.id, tipoDocumento: 'boleta', neto: 5000 });
    expect(conBoleta.totalGastos).toBe(16900);
    expect(conBoleta.gastos.find((g: any) => g.descripcion === 'Artículos de aseo')).toMatchObject({ categoria: { id: cat.id, nombre: cat.nombre }, centroCosto: null, neto: 10000, iva: 1900, total: 11900 });
    const conIva = await ctx.http('POST', `/tesoreria/rendiciones/${r.id}/gastos`, { token: t, cuerpo: { fecha: hoy, descripcion: 'Mal', categoriaGastoId: cat.id, tipoDocumento: 'boleta', neto: 100, iva: 19 } });
    expect(conIva.estado).toBe(400);
    const tercero = await post(`/tesoreria/rendiciones/${r.id}/gastos`, { fecha: hoy, descripcion: 'Error', categoriaGastoId: cat.id, tipoDocumento: 'sin_documento', neto: 999 });
    const quitado = await ctx.http('DELETE', `/tesoreria/rendiciones/${r.id}/gastos/${tercero.gastos.find((g: any) => g.descripcion === 'Error').id}`, { token: t });
    expect(quitado.cuerpo.gastos).toHaveLength(2);

    const rendida = await post(`/tesoreria/rendiciones/${r.id}/rendir`, {}, 200);
    expect(rendida.estado).toBe('rendida');
    const [a] = await asientosDe('rendicion', r.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.03.001')).toBe(1900);
    expect(neto(a, '1.1.01.002')).toBe(-16900);
    expect(a.lineas.filter((l: any) => l.debe > 0).reduce((s: number, l: any) => s + l.debe, 0)).toBe(16900);
    expect((await ctx.http('POST', `/tesoreria/rendiciones/${r.id}/gastos`, { token: t, cuerpo: { fecha: hoy, descripcion: 'Tarde', categoriaGastoId: cat.id, tipoDocumento: 'boleta', neto: 1 } })).estado).toBe(409);
    expect((await get('/tesoreria/cuentas')).datos.find((c: any) => c.id === caja.id).disponible).toBe(83100);

    const cerrada = await post(`/tesoreria/rendiciones/${r.id}/cerrar`, {}, 200);
    expect(cerrada.estado).toBe('cerrada');
    const repos = (await asientosDe('traspaso')).find((x) => x.glosa.startsWith('Reposición'));
    expect(neto(repos, '1.1.01.002')).toBe(16900);
    expect(neto(repos, '1.1.01.003')).toBe(-16900);
    expect((await get('/tesoreria/cuentas')).datos.find((c: any) => c.id === caja.id)).toMatchObject({ disponible: 100000, saldoContable: 100000 });
  });

  it('fondo por rendir: entrega, rendición y devolución de lo que sobró', async () => {
    const r = await post('/tesoreria/rendiciones', { tipo: 'fondo_por_rendir', responsableNombre: 'Juan Pérez', cuentaTesoreriaId: banco.id, monto: 50000 });
    expect(r).toMatchObject({ montoEntregado: 50000, responsableNombre: 'Juan Pérez', saldo: 50000 });
    const entrega = (await asientosDe('traspaso')).find((x) => x.glosa.includes('Juan Pérez'));
    expect(neto(entrega, '1.1.02.004')).toBe(50000);
    expect(neto(entrega, '1.1.01.003')).toBe(-50000);
    await post(`/tesoreria/rendiciones/${r.id}/gastos`, { fecha: hoy, descripcion: 'Materiales', categoriaGastoId: categoriasGasto[1].id, tipoDocumento: 'boleta', neto: 30000 });
    await post(`/tesoreria/rendiciones/${r.id}/rendir`, {}, 200);
    const [a] = await asientosDe('rendicion', r.id);
    expect(neto(a, '1.1.02.004')).toBe(-30000);
    const cerrada = await post(`/tesoreria/rendiciones/${r.id}/cerrar`, { cuentaTesoreriaId: banco.id }, 200);
    expect(cerrada).toMatchObject({ estado: 'cerrada', saldo: 20000 });
    const dev = (await asientosDe('traspaso')).find((x) => x.glosa.startsWith('Devolución'));
    expect(neto(dev, '1.1.01.003')).toBe(20000);
    expect(neto(dev, '1.1.02.004')).toBe(-20000);
    expect((await get('/tesoreria/rendiciones')).datos.length).toBe(2);
  });

  it('crédito bancario: desembolso, tabla y pago de una cuota', async () => {
    const c = await post('/tesoreria/creditos', { cuentaTesoreriaId: banco.id, banco: 'Banco Estado', numero: 'CR-1', capital: 1_000_000, tasaMensual: 1.5, cuotas: 12, fechaInicio: hoy, diaPago: 5 });
    expect(c).toMatchObject({ estado: 'vigente', numeroCuotas: 12, cuotasPagadas: 0, saldoCapital: 1_000_000, cuentaTesoreria: { id: banco.id } });
    expect(c.cuotas).toHaveLength(12);
    expect(c.cuotas.reduce((s: number, x: any) => s + x.capital, 0)).toBe(1_000_000);
    const [des] = await asientosDe('credito_bancario', c.id);
    expect(neto(des, '1.1.01.003')).toBe(1_000_000);
    expect(neto(des, '2.1.04.001')).toBe(-1_000_000);

    const pagado = await post(`/tesoreria/creditos/${c.id}/cuotas/1/pagar`, { fecha: hoy }, 200);
    expect(pagado).toMatchObject({ cuotasPagadas: 1, saldoCapital: 1_000_000 - 76680 });
    expect(pagado.cuotas[0]).toMatchObject({ pagadaEn: hoy, asientoId: expect.any(String) });
    const [a] = await asientosDe('cuota_credito', `${c.id}:1`);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '2.1.04.001')).toBe(76680);
    expect(neto(a, '6.1.03.002')).toBe(15000);
    expect(neto(a, '1.1.01.003')).toBe(-91680);
    expect((await ctx.http('POST', `/tesoreria/creditos/${c.id}/cuotas/1/pagar`, { token: t, cuerpo: {} })).estado).toBe(409);
    const lista = (await get('/tesoreria/creditos')).datos;
    expect(lista[0]).toMatchObject({ id: c.id, cuotasPagadas: 1, cuentaTesoreria: { nombre: 'Banco principal' } });
    expect(lista[0].cuotas).toBeUndefined();
  });

  it('inversión: alta y rescate con interés', async () => {
    const i = await post('/tesoreria/inversiones', { cuentaTesoreriaId: banco.id, tipo: 'deposito_plazo', institucion: 'Banco Estado', monto: 500000, tasaPeriodo: 2, fechaInicio: hoy, fechaVencimiento: sumarDias(hoy, 30) });
    expect(i).toMatchObject({ estado: 'vigente', montoAlVencer: 510000, cuentaTesoreria: { id: banco.id, nombre: 'Banco principal' } });
    const [alta] = await asientosDe('inversion', i.id);
    expect(neto(alta, '1.1.01.006')).toBe(500000);
    const r = await post(`/tesoreria/inversiones/${i.id}/rescatar`, { fecha: hoy, montoRecibido: 510000 }, 200);
    expect(r).toMatchObject({ estado: 'rescatada', montoRecibido: 510000 });
    const [a] = await asientosDe('rescate_inversion', i.id);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.1.01.003')).toBe(510000);
    expect(neto(a, '1.1.01.006')).toBe(-500000);
    expect(neto(a, '4.2.01.002')).toBe(-10000);
    expect((await get('/tesoreria/inversiones')).datos).toHaveLength(1);
  });

  it('nómina de pagos: aprobar crea un pago por proveedor y el CSV tiene las columnas documentadas', async () => {
    const conBanco = await post('/proveedores', {
      rut: '22.222.222-2', razonSocial: 'Proveedor Bancarizado SpA', banco: 'Banco de Chile', tipoCuenta: 'corriente', numeroCuenta: '00-123-45678-09', emailPagos: 'pagos@proveedor.cl',
    });
    const sinBanco = await post('/proveedores', { rut: '33.333.333-3', razonSocial: 'Proveedor Sin Banco Ltda.' });
    const c1 = await compra(conBanco.id, 20000, 1);
    const c2 = await compra(conBanco.id, 30000, 2);
    const c3 = await compra(sinBanco.id, 5000, 3);
    const n = await post('/nominas', { cuentaTesoreriaId: banco.id, compraIds: [c1, c2, c3] });
    expect(n).toMatchObject({ estado: 'borrador', total: 23800 + 35700 + 5950, proveedores: 2 });
    expect(n.lineas.find((l: any) => l.compraId === c3)).toMatchObject({ sinDatosBancarios: true, proveedor: { razonSocial: 'Proveedor Sin Banco Ltda.' }, compra: { tipo: 'factura', folio: 3 }, pagoProveedorId: null });
    expect(n.advertencias).toHaveLength(1);
    expect((await ctx.http('POST', '/nominas', { token: t, cuerpo: { cuentaTesoreriaId: banco.id, compraIds: [c1] } })).estado).toBe(409);

    const aprobada = await post(`/nominas/${n.id}/aprobar`, {}, 200);
    expect(aprobada.estado).toBe('aprobada');
    expect(aprobada.lineas.every((l: any) => l.pagoProveedorId)).toBe(true);
    const pagos = new Set(aprobada.lineas.map((l: any) => l.pagoProveedorId));
    expect(pagos.size).toBe(2);
    const pago = await get(`/pagos-proveedores/${aprobada.lineas.find((l: any) => l.compraId === c1).pagoProveedorId}`);
    expect(pago).toMatchObject({ medio: 'transferencia', monto: 59500 });
    expect((await ctx.http('POST', `/nominas/${n.id}/anular`, { token: t, cuerpo: {} })).estado).toBe(409);

    const res = await fetch(`${await ctx.app.getUrl()}/api/nominas/${n.id}/archivo`, { headers: { authorization: `Bearer ${t}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/csv/);
    const lineas = (await res.text()).trim().split('\r\n');
    expect(lineas[0]).toBe('RUT proveedor,Nombre,Banco,Tipo de cuenta,Número de cuenta,Monto,Correo,Glosa');
    expect(lineas).toHaveLength(3);
    expect(lineas).toContain(`22222222-2,Proveedor Bancarizado SpA,Banco de Chile,corriente,00-123-45678-09,59500,pagos@proveedor.cl,Pago nómina ${n.numero} docs 1 2`);
  });

  it('pago con cheque: queda el cheque girado y se cobra al conciliar el cargo', async () => {
    const prov = await post('/proveedores', { rut: '44.444.444-4', razonSocial: 'Proveedor Cheque SpA' });
    const compraId = await compra(prov.id, 10000, 7);
    const p = await post('/pagos-proveedores', { proveedorId: prov.id, fecha: hoy, medio: 'cheque', cheque: { numero: '5501' }, aplicaciones: [{ compraId, monto: 11900 }] });
    const girados = (await get('/tesoreria/cheques?tipo=girado')).datos as any[];
    expect(girados.find((c) => c.pagoProveedorId === p.id)).toMatchObject({ numero: '5501', estado: 'en_cartera', contraparte: 'Proveedor Cheque SpA', cuentaTesoreria: { id: banco.id } });
    const r = await post(`/tesoreria/cuentas/${banco.id}/movimientos`, { fecha: hoy, glosa: 'CHEQUE COBRADO 5501', monto: -11900, documento: '5501' });
    expect(r.conciliacion).toMatchObject({ regla: 'cheque', confianza: 0.99 });
    await post('/tesoreria/conciliaciones/confirmar', { ids: [r.conciliacion.id] }, 200);
    expect((await get('/tesoreria/cheques?tipo=girado&estado=cobrado')).datos.map((c: any) => c.pagoProveedorId)).toContain(p.id);
    // Conciliado, el pago no se anula.
    expect((await ctx.http('POST', `/pagos-proveedores/${p.id}/anular`, { token: t, cuerpo: { motivo: 'Error' } })).estado).toBe(409);
  });

  it('contabilidad: los asientos nuevos cuadran y la recontabilización encuentra los hechos nuevos', async () => {
    const origenes = ['cobro', 'traspaso', 'rendicion', 'credito_bancario', 'cuota_credito', 'inversion', 'rescate_inversion', 'conciliacion'];
    for (const o of origenes) {
      const lista = await asientosDe(o);
      expect(lista.length, o).toBeGreaterThan(0);
      expect(lista.every(cuadra), o).toBe(true);
    }
    expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(0);
    const [cuota] = await asientosDe('cuota_credito');
    const [traspaso] = await asientosDe('traspaso');
    for (const a of [cuota, traspaso]) await post(`/contabilidad/asientos/${a.id}/reversar`, { motivo: 'Prueba' });
    expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(2);
    const r = await post('/contabilidad/recontabilizar', { desde: sumarDias(hoy, -30), hasta: hoy }, 200);
    expect(r).toMatchObject({ creados: 2, errores: [] });
    expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(0);
    const rehecho = await post('/contabilidad/recontabilizar', { desde: sumarDias(hoy, -30), hasta: hoy, rehacer: true }, 200);
    expect(rehecho.errores).toEqual([]);
    expect(rehecho.rehechos).toBeGreaterThan(10);
    const inf = await get(`/tesoreria/cuentas/${banco.id}/conciliacion?hasta=${hoy}`);
    expect(inf.diferencia).toBe(0);
  });

  it('una empresa anterior a tesorería recibe las claves nuevas del plan', async () => {
    const vieja = await registrarEmpresa(ctx, { razonSocial: 'Empresa Antigua SpA' });
    const nuevas = ['cheques_cartera', 'inversiones', 'fondos_por_rendir', 'cheques_protestados', 'creditos_bancarios', 'factoring_por_pagar', 'intereses_ganados', 'comisiones_tarjetas', 'intereses_pagados', 'gastos_factoring', 'deudores_incobrables', 'multas_intereses_fiscales'];
    const codigos = ['1.1.01.005', '1.1.01.006', '1.1.02.004', '1.1.02.005', '2.1.04.001', '2.1.04.002', '2.1.04', '4.2.01.002', '6.1.02.003', '6.1.03.001', '6.1.03.002', '6.1.03.003', '6.1.03.004', '6.1.03'];
    await ctx.http('GET', '/contabilidad/cuentas', { token: vieja.tokens.accessToken });
    await ctx.db.pg.query(`DELETE FROM determinacion_cuentas WHERE tenant_id = $1 AND (clave = ANY($2::text[]) OR clave = 'fondo_fijo')`, [vieja.tenantId, nuevas]);
    // Las hijas que hitos posteriores agregaron bajo esos padres también son «nuevas» para una empresa antigua.
    const hijas = `SELECT id FROM cuentas WHERE tenant_id = $1 AND (codigo LIKE '2.1.04.%' OR codigo LIKE '6.1.03.%')`;
    await ctx.db.pg.query(`DELETE FROM determinacion_cuentas WHERE tenant_id = $1 AND cuenta_id IN (${hijas})`, [vieja.tenantId]);
    await ctx.db.pg.query(`DELETE FROM cuentas WHERE tenant_id = $1 AND (codigo = ANY($2::text[]) OR codigo LIKE '2.1.04.%' OR codigo LIKE '6.1.03.%') AND codigo LIKE '%.%.%.%'`, [vieja.tenantId, codigos]);
    await ctx.db.pg.query(`DELETE FROM cuentas WHERE tenant_id = $1 AND codigo = ANY($2::text[])`, [vieja.tenantId, codigos]);
    const antes = (await ctx.db.pg.query(`SELECT count(*)::int AS n FROM determinacion_cuentas WHERE tenant_id = $1 AND clave = 'cheques_cartera'`, [vieja.tenantId])).rows[0] as any;
    expect(antes.n).toBe(0);
    const det = (await get('/contabilidad/determinacion', vieja.tokens.accessToken)) as any[];
    for (const clave of nuevas) expect(det.find((f) => f.clave === clave && !f.referencia)?.cuenta, clave).toBeTruthy();
    expect(det.find((f) => f.clave === 'cheques_cartera' && !f.referencia).cuenta.codigo).toBe('1.1.01.005');
    // Y su banco nace al entrar a tesorería.
    expect((await get('/tesoreria/cuentas', vieja.tokens.accessToken)).datos).toEqual([expect.objectContaining({ nombre: 'Banco principal' })]);
  });

  it('flujo de caja proyectado en un escenario controlado', async () => {
    const e = await registrarEmpresa(ctx, { razonSocial: 'Flujo Controlado SpA', rubro: 'ferreteria' });
    const tf = e.tokens.accessToken;
    const g = async (ruta: string) => get(ruta, tf);
    const p = (ruta: string, cuerpo: unknown, esperado = 201) => post(ruta, cuerpo, esperado, tf);
    const suc = (await g('/sucursales'))[0];
    const prod = (await p('/productos', { nombre: 'Taladro', precio: 11900 })).id;
    await p(`/cajas/${suc.cajas[0].id}/turnos`, { fondoInicial: 0 });
    const cli = (await p('/clientes', { rut: '76.086.428-5', razonSocial: 'Cliente Flujo SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).id;
    await ctx.http('PUT', `/cobranza/clientes/${cli}/credito`, { token: tf, cuerpo: { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false } });
    const venta = () => p('/ventas', { id: randomUUID(), cajaId: suc.cajas[0].id, tipoDocumento: 'factura', clienteId: cli, condicion: 'credito', lineas: [{ productoId: prod, cantidad: 1 }], pagos: [] });
    await venta();
    const vencida = await venta();
    await ctx.db.pg.query(`UPDATE ventas SET vencimiento = $2 WHERE id = $1`, [vencida.id, sumarDias(hoy, -5)]);
    const prov = await p('/proveedores', { rut: '96.509.660-4', razonSocial: 'Proveedor Flujo' });
    const cats = await g('/categorias-gasto');
    const c = await p('/compras', { proveedorId: prov.id, tipo: 'factura', folio: 1, fechaEmision: hoy, fechaVencimiento: sumarDias(hoy, 10), sucursalId: suc.id, lineas: [{ descripcion: 'x', categoriaGastoId: cats[0].id, cantidad: 1, costoUnitario: 10000 }] });
    await p(`/compras/${c.id}/aceptar`, {}, 200);
    const bancoF = (await g('/tesoreria/cuentas')).datos[0];
    await p('/tesoreria/creditos', { cuentaTesoreriaId: bancoF.id, banco: 'BCI', capital: 120000, tasaMensual: 0, cuotas: 2, fechaInicio: hoy, diaPago: 28 });
    await p('/tesoreria/inversiones', { cuentaTesoreriaId: bancoF.id, tipo: 'deposito_plazo', institucion: 'BCI', monto: 50000, tasaPeriodo: 2, fechaInicio: hoy, fechaVencimiento: sumarDias(hoy, 15) });

    const f = await g('/tesoreria/flujo?dias=60');
    expect(f.saldoInicial).toBe(70000);
    expect(f.semanas).toHaveLength(9);
    expect(f.semanas[0]).toMatchObject({ desde: hoy, hasta: sumarDias(hoy, 6), vencidoPorCobrar: 11900, crm: 0 });
    expect(f.semanas[4].cobros).toBe(11900);
    expect(f.semanas[1].pagos).toBe(11900);
    expect(f.semanas[2].inversiones).toBe(51000);
    const semana = (fecha: string) => Math.floor(diasEntre(hoy, fecha) / 7);
    const cuotas = [1, 2].map((n) => vencimientoCuota(hoy, 28, n)).filter((v) => diasEntre(hoy, v) < 60);
    const esperadas = Array(9).fill(0);
    for (const v of cuotas) esperadas[semana(v)] += 60000;
    expect(f.semanas.map((w: any) => w.cuotas)).toEqual(esperadas);
    const total = f.semanas.reduce((s: number, w: any) => s + w.neto, 0);
    expect(total).toBe(11900 + 11900 + 51000 - 11900 - 60000 * cuotas.length);
    expect(f.semanas[8].saldo).toBe(70000 + total);
    expect((await ctx.http('GET', '/tesoreria/flujo?dias=45', { token: tf })).estado).toBe(400);
  });

  it('la RLS separa las cuentas de tesorería de dos empresas', async () => {
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Empresa Ajena SpA' });
    const ot = otra.tokens.accessToken;
    const suyas = (await get('/tesoreria/cuentas', ot)).datos as any[];
    expect(suyas).toHaveLength(1);
    expect(suyas[0].id).not.toBe(banco.id);
    expect((await ctx.http('GET', `/tesoreria/cuentas/${banco.id}/movimientos`, { token: ot })).estado).toBe(404);
    expect((await get('/tesoreria/cheques', ot)).datos).toHaveLength(0);
    expect((await get('/nominas', ot)).datos).toHaveLength(0);
    const [{ n }] = (await ctx.db.tx(otra.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM movimientos_banco`))) as any[];
    expect(n).toBe(0);
    void tenantId;
  });
});
