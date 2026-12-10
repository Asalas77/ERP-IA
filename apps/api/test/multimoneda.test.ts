import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { finDeMes } from '../src/activos/depreciacion';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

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

describe('multimoneda (hito C7.1)', () => {
  let ctx: Contexto;
  const hoy = hoyEnChile();
  const P1 = mesMenos(1);
  const P2 = mesMenos(2);
  const P3 = mesMenos(3);

  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.CMF_API_KEY;
  });

  /** Una empresa nueva con sus atajos. */
  async function empresa(nombre: string) {
    const e = await registrarEmpresa(ctx, { razonSocial: nombre });
    const t = e.tokens.accessToken;
    const llamar = async (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: t, cuerpo });
    const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
      const r = await llamar(metodo, ruta, cuerpo);
      if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
      return r.cuerpo;
    };
    const sucursalId = (await ok('GET', '/sucursales'))[0].id as string;
    const categoria = (await ok('GET', '/categorias-gasto'))[0].id as string;
    const asientosDe = async (origen: string, origenId?: string) => {
      const lista = (await ok('GET', `/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
      const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
      return Promise.all(filtrados.map((a) => ok('GET', `/contabilidad/asientos/${a.id}`)));
    };
    const banco = (await ok('GET', '/tesoreria/cuentas')).datos[0];
    return { ...e, t, llamar, ok, sucursalId, categoria, asientosDe, banco };
  }
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);

  type Empresa = Awaited<ReturnType<typeof empresa>>;
  const proveedorExtranjero = (e: Empresa, identificador = '98-7654321') =>
    e.ok('POST', '/proveedores', { extranjero: true, pais: 'us', identificadorFiscal: identificador, razonSocial: 'ACME Inc.', moneda: 'USD' });
  const facturaUsd = (e: Empresa, proveedorId: string, folio: number, fechaEmision: string, extra: Record<string, unknown> = {}) =>
    e.llamar('POST', '/compras', {
      proveedorId, tipo: 'factura_extranjera', folio, fechaEmision, sucursalId: e.sucursalId, moneda: 'USD',
      lineas: [{ descripcion: 'Repuestos importados', categoriaGastoId: e.categoria, cantidad: 2, costoUnitario: 500 }], ...extra,
    });

  it('proveedor extranjero sin RUT, factura en dólares y pago con diferencia de cambio realizada', async () => {
    const e = await empresa('Importadora Uno SpA');
    // Sin RUT solo si es extranjero; el extranjero no lleva RUT y necesita país.
    expect((await e.llamar('POST', '/proveedores', { razonSocial: 'Sin RUT Ltda.' })).estado).toBe(400);
    expect((await e.llamar('POST', '/proveedores', { extranjero: true, razonSocial: 'Sin país' })).estado).toBe(400);
    expect((await e.llamar('POST', '/proveedores', { extranjero: true, pais: 'US', rut: '11.111.111-1', razonSocial: 'Con RUT' })).estado).toBe(400);
    const prov = await proveedorExtranjero(e);
    expect(prov).toMatchObject({ rut: null, extranjero: true, pais: 'US', identificadorFiscal: '98-7654321', moneda: 'USD' });
    expect((await e.llamar('POST', '/proveedores', { extranjero: true, pais: 'US', identificadorFiscal: '98-7654321', razonSocial: 'Otro' })).estado).toBe(409);

    // Sin tipo de cambio a la fecha: 400 con el mensaje claro.
    const sinValor = await facturaUsd(e, prov.id, 11, `${P3}-15`);
    expect(sinValor.estado).toBe(400);
    expect(sinValor.cuerpo.mensaje).toMatch(/^Falta el tipo de cambio del USD al \d{2}-\d{2}-\d{4}: ingrésalo en Monedas$/);

    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: `${P2}-01`, valor: 950 }] });
    // Un proveedor extranjero no emite DTE chilenos, y un DTE no va en dólares.
    expect((await e.llamar('POST', '/compras', { proveedorId: prov.id, tipo: 'factura', folio: 1, fechaEmision: `${P2}-10`, sucursalId: e.sucursalId, lineas: [{ descripcion: 'x', categoriaGastoId: e.categoria, cantidad: 1, costoUnitario: 1 }] })).estado).toBe(400);

    const r = await facturaUsd(e, prov.id, 12, `${P2}-10`);
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ moneda: 'USD', tipoCambio: 950, totalOrigen: 1000, exentoOrigen: 1000, total: 950000, exento: 950000, iva: 0 });
    const compra = await e.ok('POST', `/compras/${r.cuerpo.id}/aceptar`, {});
    expect(compra).toMatchObject({ saldo: 950000, saldoOrigen: 1000 });
    const detalle = await e.ok('GET', `/compras/${r.cuerpo.id}`);
    expect(detalle.lineas[0]).toMatchObject({ costoUnitarioOrigen: 500, totalOrigen: 1000, total: 950000 });

    const [ac] = await e.asientosDe('compra', r.cuerpo.id);
    const lineaProveedor = ac.lineas.find((l: any) => l.cuenta.codigo === '2.1.01.001');
    expect(lineaProveedor).toMatchObject({ haber: 950000, moneda: 'USD', montoOrigen: -1000, tipoCambio: 950 });
    expect(cuadra(ac)).toBe(true);

    // Un pago en euros de un documento en dólares no se acepta.
    const enEuros = await e.llamar('POST', '/pagos-proveedores', {
      proveedorId: prov.id, fecha: hoy, medio: 'transferencia', moneda: 'EUR', tipoCambio: 1000, aplicaciones: [{ compraId: r.cuerpo.id, montoOrigen: 1000 }],
    });
    expect(enEuros.estado).toBe(400);
    expect(enEuros.cuerpo.mensaje).toMatch(/está en USD y el pago en EUR/);

    // Pago a 970 desde el banco en pesos: proveedores 950.000, banco 970.000, pérdida 20.000.
    const pago = await e.ok('POST', '/pagos-proveedores', {
      proveedorId: prov.id, fecha: hoy, medio: 'transferencia', moneda: 'USD', tipoCambio: 970, aplicaciones: [{ compraId: r.cuerpo.id, montoOrigen: 1000 }],
    });
    expect(pago).toMatchObject({ moneda: 'USD', montoOrigen: 1000, tipoCambio: 970, monto: 970000, montoRebajado: 950000, diferenciaCambio: 20000 });
    const [ap] = await e.asientosDe('pago_proveedor', pago.id);
    expect(neto(ap, '2.1.01.001')).toBe(950000);
    expect(neto(ap, '1.1.01.003')).toBe(-970000);
    expect(neto(ap, '6.1.06.001')).toBe(20000);
    expect(cuadra(ap)).toBe(true);
    expect(await e.ok('GET', `/compras/${r.cuerpo.id}`)).toMatchObject({ saldo: 0, saldoOrigen: 0 });

    // Nunca entra al libro de compras del SII.
    const libro = await e.ok('GET', `/impuestos/libros/compras?periodo=${P2}`);
    expect(libro.secciones.flatMap((s: any) => s.documentos).some((d: any) => d.id === r.cuerpo.id)).toBe(false);
  });

  it('ajuste mensual de un documento: registrar dos veces deja un solo efecto y el pago realiza solo lo que falta', async () => {
    const e = await empresa('Importadora Dos SpA');
    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: `${P1}-01`, valor: 950 }, { moneda: 'USD', fecha: finDeMes(P1), valor: 960 }] });
    const prov = await proveedorExtranjero(e);
    const r = await facturaUsd(e, prov.id, 7, `${P1}-10`);
    await e.ok('POST', `/compras/${r.cuerpo.id}/aceptar`, {});

    const antes = await e.ok('GET', `/contabilidad/diferencias-cambio/${P1}`);
    expect(antes).toMatchObject({ periodo: P1, fecha: finDeMes(P1), estado: 'pendiente', total: -10000, asientoId: null });
    expect(antes.partidas).toEqual([
      expect.objectContaining({ tipo: 'proveedor', referencia: r.cuerpo.id, moneda: 'USD', saldoOrigen: 1000, saldoPesos: 950000, tipoCambio: 960, objetivoPesos: 960000, ajuste: 10000, resultado: -10000 }),
    ]);
    const [anio, mes] = P1.split('-').map(Number);
    const cierre = await e.ok('GET', `/contabilidad/cierre/${anio}/${mes}`);
    expect(cierre.verificaciones.find((v: any) => v.clave === 'tipo_cambio')).toMatchObject({ titulo: 'Diferencias de cambio registradas', estado: 'advertencia', bloquea: false });

    const reg = await e.ok('POST', `/contabilidad/diferencias-cambio/${P1}/registrar`);
    expect(reg).toMatchObject({ registrado: true, estado: 'registrado', total: -10000 });
    const [aj] = await e.asientosDe('diferencia_cambio', P1);
    expect(aj.fecha).toBe(finDeMes(P1));
    expect(neto(aj, '2.1.01.001')).toBe(-10000);
    expect(neto(aj, '6.1.06.001')).toBe(10000);
    expect(aj.lineas.find((l: any) => l.cuenta.codigo === '2.1.01.001')).toMatchObject({ moneda: 'USD', montoOrigen: 0, tipoCambio: 960 });

    // Registrar de nuevo reversa el anterior: un solo asiento vigente y el mismo efecto.
    const otra = await e.ok('POST', `/contabilidad/diferencias-cambio/${P1}/registrar`);
    expect(otra).toMatchObject({ estado: 'registrado', total: -10000 });
    expect(otra.asientoId).not.toBe(reg.asientoId);
    expect(await e.asientosDe('diferencia_cambio', P1)).toHaveLength(1);
    expect((await e.ok('GET', `/contabilidad/cierre/${anio}/${mes}`)).verificaciones.find((v: any) => v.clave === 'tipo_cambio').estado).toBe('ok');
    // Rehacer un período anterior a uno registrado no se permite.
    expect((await e.llamar('POST', `/contabilidad/diferencias-cambio/${P2}/registrar`)).estado).toBe(409);

    expect(await e.ok('GET', `/compras/${r.cuerpo.id}`)).toMatchObject({ saldo: 960000, saldoOrigen: 1000 });
    const pago = await e.ok('POST', '/pagos-proveedores', {
      proveedorId: prov.id, fecha: hoy, medio: 'transferencia', moneda: 'USD', tipoCambio: 970, aplicaciones: [{ compraId: r.cuerpo.id, montoOrigen: 1000 }],
    });
    expect(pago).toMatchObject({ monto: 970000, montoRebajado: 960000, diferenciaCambio: 10000 });
    const [ap] = await e.asientosDe('pago_proveedor', pago.id);
    expect(neto(ap, '6.1.06.001')).toBe(10000);
    // El pago es posterior al cierre del mes: el ajuste registrado sigue cuadrando.
    expect((await e.ok('GET', `/contabilidad/diferencias-cambio/${P1}`)).estado).toBe('registrado');
  });

  it('cuenta en dólares: traspasos con diferencia realizada, ajuste del saldo y mayor en origen', async () => {
    const e = await empresa('Exportadora Tres SpA');
    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: `${P1}-01`, valor: 950 }, { moneda: 'USD', fecha: finDeMes(P1), valor: 940 }] });
    expect((await e.llamar('POST', '/tesoreria/cuentas', { tipo: 'caja_chica', nombre: 'Caja en euros', moneda: 'EUR' })).estado).toBe(400);
    const usd = await e.ok('POST', '/tesoreria/cuentas', { tipo: 'banco', nombre: 'Banco en dólares', banco: 'chile', moneda: 'USD' });
    expect(usd).toMatchObject({ moneda: 'USD', saldoOrigen: 0 });
    expect(usd.cuenta.codigo).not.toBe(e.banco.cuenta.codigo);

    const compra = await e.ok('POST', '/tesoreria/traspasos', { cuentaOrigenId: e.banco.id, cuentaDestinoId: usd.id, fecha: `${P1}-05`, montoSalida: 475000 });
    expect(compra).toMatchObject({ salida: { moneda: 'CLP', monto: 475000, pesos: 475000 }, entrada: { moneda: 'USD', monto: 500, pesos: 475000, tipoCambio: 950 }, diferenciaCambio: 0 });
    let cuenta = (await e.ok('GET', '/tesoreria/cuentas')).datos.find((c: any) => c.id === usd.id);
    expect(cuenta).toMatchObject({ saldoOrigen: 500, saldoContable: 475000 });

    const dif = await e.ok('GET', `/contabilidad/diferencias-cambio/${P1}`);
    expect(dif.partidas).toEqual([expect.objectContaining({ tipo: 'tesoreria', referencia: usd.id, saldoOrigen: 500, saldoPesos: 475000, objetivoPesos: 470000, ajuste: -5000, resultado: -5000 })]);
    await e.ok('POST', `/contabilidad/diferencias-cambio/${P1}/registrar`);
    const [aj] = await e.asientosDe('diferencia_cambio', P1);
    expect(neto(aj, usd.cuenta.codigo)).toBe(-5000);
    expect(neto(aj, '6.1.06.001')).toBe(5000);
    cuenta = (await e.ok('GET', '/tesoreria/cuentas')).datos.find((c: any) => c.id === usd.id);
    expect(cuenta).toMatchObject({ saldoOrigen: 500, saldoContable: 470000 });

    // Venta de 100 dólares: el banco da 95.000 a un tipo de 960 (96.000): pérdida de 1.000.
    const venta = await e.ok('POST', '/tesoreria/traspasos', { cuentaOrigenId: usd.id, cuentaDestinoId: e.banco.id, fecha: hoy, montoSalida: 100, montoEntrada: 95000, tipoCambio: 960 });
    expect(venta).toMatchObject({ salida: { monto: 100, pesos: 96000 }, entrada: { monto: 95000, pesos: 95000 }, diferenciaCambio: -1000 });
    const [av] = await e.asientosDe('traspaso', venta.id);
    expect(neto(av, '6.1.06.001')).toBe(1000);
    expect(av.lineas.find((l: any) => l.cuenta.codigo === usd.cuenta.codigo)).toMatchObject({ moneda: 'USD', montoOrigen: -100, tipoCambio: 960 });
    // Compra de 100 dólares pagando 100.000 cuando valen 98.000: pérdida de 2.000; al revés sería ganancia.
    const otra = await e.ok('POST', '/tesoreria/traspasos', { cuentaOrigenId: e.banco.id, cuentaDestinoId: usd.id, fecha: hoy, montoSalida: 100000, montoEntrada: 100, tipoCambio: 980 });
    expect(otra.diferenciaCambio).toBe(-2000);
    const ganancia = await e.ok('POST', '/tesoreria/traspasos', { cuentaOrigenId: e.banco.id, cuentaDestinoId: usd.id, fecha: hoy, montoSalida: 9000, montoEntrada: 10, tipoCambio: 980 });
    const [ag] = await e.asientosDe('traspaso', ganancia.id);
    expect(neto(ag, '4.2.01.004')).toBe(-800);
    expect((await e.ok('GET', `/tesoreria/traspasos?cuentaId=${usd.id}`)).datos).toHaveLength(4);

    // Mayor en origen de la cuenta en dólares.
    const mayor = await e.ok('GET', `/contabilidad/mayor?cuentaId=${usd.cuenta.id}&desde=${P1}-01&hasta=${hoy}&enOrigen=1`);
    expect(mayor.monedas).toEqual(['USD']);
    expect(mayor.origen).toMatchObject({ moneda: 'USD', saldoInicial: 0, saldoFinal: 510, totalDebe: 610, totalHaber: 100 });
    expect(mayor.movimientos.at(-1).saldoOrigen).toBe(510);

    // La cartola no se importa en una cuenta en dólares; el movimiento manual va en dólares.
    expect((await e.llamar('POST', `/tesoreria/cuentas/${usd.id}/cartolas`, { nombreArchivo: 'x.csv', filas: [['Fecha', 'Glosa', 'Monto']] })).estado).toBe(400);
    const mov = await e.ok('POST', `/tesoreria/cuentas/${usd.id}/movimientos`, { fecha: hoy, glosa: 'Comisión', montoOrigen: -10, tipoCambio: 960 });
    expect(mov).toMatchObject({ monto: -9600, montoOrigen: -10, tipoCambio: 960 });
  });

  it('crédito en UF: tabla en UF, ajuste mensual y reajuste al pagar la cuota', async () => {
    const e = await empresa('Inmobiliaria Cuatro SpA');
    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'CLF', fecha: `${P1}-01`, valor: 38000 }, { moneda: 'CLF', fecha: finDeMes(P1), valor: 38100 }] });
    const c = await e.ok('POST', '/tesoreria/creditos', {
      cuentaTesoreriaId: e.banco.id, banco: 'BancoEstado', numero: 'UF-1', capital: 100, moneda: 'CLF', tasaMensual: 0, cuotas: 2, fechaInicio: `${P1}-01`, diaPago: 5,
    });
    expect(c).toMatchObject({ moneda: 'CLF', capital: 3_800_000, capitalOrigen: 100, tipoCambio: 38000, saldoCapital: 3_800_000, saldoCapitalOrigen: 100 });
    expect(c.cuotas.map((x: any) => x.capitalOrigen)).toEqual([50, 50]);
    const [des] = await e.asientosDe('credito_bancario', c.id);
    expect(des.lineas.find((l: any) => l.cuenta.codigo === '2.1.04.001')).toMatchObject({ haber: 3_800_000, moneda: 'CLF', montoOrigen: -100, tipoCambio: 38000 });

    const dif = await e.ok('POST', `/contabilidad/diferencias-cambio/${P1}/registrar`);
    expect(dif.partidas).toEqual([expect.objectContaining({ tipo: 'credito', referencia: c.id, moneda: 'CLF', saldoOrigen: 100, ajuste: 10000, resultado: -10000 })]);
    const [aj] = await e.asientosDe('diferencia_cambio', P1);
    expect(neto(aj, '2.1.04.001')).toBe(-10000);
    expect(neto(aj, '4.2.01.005')).toBe(10000);

    const pagado = await e.ok('POST', `/tesoreria/creditos/${c.id}/cuotas/1/pagar`, { fecha: hoy, tipoCambio: 38200 });
    expect(pagado.cuotas[0]).toMatchObject({ capital: 1_905_000, interes: 0, reajuste: 5000, cuota: 1_910_000, tipoCambio: 38200 });
    expect(pagado).toMatchObject({ saldoCapital: 1_905_000, saldoCapitalOrigen: 50 });
    const [cuota] = await e.asientosDe('cuota_credito', `${c.id}:1`);
    expect(neto(cuota, '2.1.04.001')).toBe(1_905_000);
    expect(neto(cuota, '4.2.01.005')).toBe(5000);
    expect(neto(cuota, '1.1.01.003')).toBe(-1_910_000);
    expect(cuadra(cuota)).toBe(true);
  });

  it('tipos de cambio: descarga de la CMF sin red, respeta lo manual, 409 sin clave y aislados por empresa', async () => {
    const e = await empresa('Contadora Cinco SpA');
    const mes = hoy.slice(0, 7);
    expect((await e.llamar('POST', '/tipos-cambio/actualizar', { monedas: ['USD'] })).estado).toBe(409);

    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: `${mes}-01`, valor: 999 }] });
    process.env.CMF_API_KEY = 'clave-falsa';
    const original = globalThis.fetch;
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada: any, init?: any) => {
      const url = String(entrada instanceof Request ? entrada.url : entrada);
      if (!url.includes('cmfchile')) return original(entrada, init);
      urls.push(url);
      return new Response(JSON.stringify({ Dolares: [{ Fecha: `${mes}-01`, Valor: '950,10' }, { Fecha: `${mes}-02`, Valor: '951,20' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    });
    const r = await e.ok('POST', '/tipos-cambio/actualizar', { monedas: ['USD'], periodo: mes });
    expect(urls).toHaveLength(1);
    expect(urls[0]).not.toContain('erpia');
    expect(JSON.stringify(r)).toContain('"respetados":1');
    const lista = await e.ok('GET', `/tipos-cambio?moneda=USD&desde=${mes}-01&hasta=${mes}-28`);
    expect(lista.datos.map((x: any) => [x.fecha, x.valor, x.fuente])).toEqual([[`${mes}-01`, 999, 'manual'], [`${mes}-02`, 951.2, 'cmf']]);

    const vista = await e.ok('POST', '/tipos-cambio/importar', { moneda: 'CLF', texto: 'Fecha;Valor\n01-01-2026;39.727,1300\nmalo;1' });
    expect(vista).toMatchObject({ validos: [expect.objectContaining({ fecha: '2026-01-01', valor: 39727.13 })], errores: [expect.objectContaining({ linea: 3 })], guardados: 0 });

    const otra = await empresa('Empresa Ajena SpA');
    expect((await otra.ok('GET', `/tipos-cambio?moneda=USD&desde=${mes}-01&hasta=${mes}-28`)).datos).toEqual([]);
    expect((await otra.llamar('GET', `/tipos-cambio/vigente?moneda=USD&fecha=${mes}-05`)).estado).toBe(400);
  });
});
