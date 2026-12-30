import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enHorarioDeAviso, proximoEnvio, redactarAviso } from '../src/cobranza/avisos';
import { AvisosService } from '../src/cobranza/avisos.service';
import { deudaCliente } from '../src/cobranza/credito';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { ErrorEntrega } from '../src/correo/correo.service';
import { correoFalso, pedirArchivo, textoPdf } from './correos-apoyo';
import { type Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

const hoy = hoyEnChile();
const hace = (dias: number) => sumarDias(hoy, -dias);

describe('días y horas de los avisos (funciones puras)', () => {
  it('salen de lunes a viernes, de 8 a 20 horas de Chile', () => {
    // 18 de enero de 2027 es lunes; en verano Chile está 3 horas detrás de UTC.
    const casos: [string, boolean][] = [
      ['2027-01-18T10:59:00Z', false], ['2027-01-18T11:00:00Z', true], ['2027-01-18T22:59:00Z', true], ['2027-01-18T23:00:00Z', false],
      ['2027-01-16T15:00:00Z', false], ['2027-01-17T15:00:00Z', false],
      // En Chile todavía es viernes a las 19:30, aunque en UTC ya va terminando el día.
      ['2027-01-15T22:30:00Z', true],
      // En invierno, 4 horas.
      ['2027-07-05T11:59:00Z', false], ['2027-07-05T12:00:00Z', true], ['2027-07-05T23:59:00Z', true],
    ];
    for (const [cuando, sale] of casos) expect(enHorarioDeAviso(new Date(cuando)), cuando).toBe(sale);
  });

  it('el próximo envío salta el fin de semana y mantiene la hora local con el cambio de hora', () => {
    const proximo = (hora: number, desde: string) => proximoEnvio(hora, new Date(desde)).toISOString();
    expect(proximo(10, '2027-01-18T12:00:00Z')).toBe('2027-01-18T13:00:00.000Z');
    expect(proximo(10, '2027-01-18T13:00:00Z')).toBe('2027-01-19T13:00:00.000Z');
    expect(proximo(10, '2027-01-15T13:00:00Z')).toBe('2027-01-18T13:00:00.000Z');
    // Termina el horario de verano la noche del sábado 3 de abril: las 10 pasan de las 13 a las 14 UTC.
    expect(proximo(10, '2027-04-01T20:00:00Z')).toBe('2027-04-02T13:00:00.000Z');
    expect(proximo(10, '2027-04-02T13:00:00Z')).toBe('2027-04-05T14:00:00.000Z');
    // Y empieza la noche del sábado 4 de septiembre: vuelven a las 13.
    expect(proximo(10, '2027-09-02T20:00:00Z')).toBe('2027-09-03T14:00:00.000Z');
    expect(proximo(10, '2027-09-03T14:00:00Z')).toBe('2027-09-06T13:00:00.000Z');
    for (const desde of ['2027-04-02T13:00:00Z', '2027-09-03T14:00:00Z']) for (const hora of [8, 19]) expect(enHorarioDeAviso(proximoEnvio(hora, new Date(desde)))).toBe(true);
  });

  it('el aviso escapa los datos en el HTML y arma la tabla en los dos formatos', () => {
    const f = { ventaId: 'v', numero: 5, folio: 77, vence: '2027-01-10', saldo: 1000, diasAtraso: 5 };
    const r = redactarAviso({ asunto: '{facturas} de {empresa}\r\nBcc: x@y.cl', mensaje: '{cliente} <b>\n{facturas}\n{saldo} {vencido} {dias}', dias: 5 }, { cliente: '<i>Ana</i> & {saldo}', empresa: 'Perno', facturas: [f], todas: [f, { ...f, saldo: 500, diasAtraso: -2 }], aFavor: 200 });
    expect(r.asunto).toBe('1 factura de Perno Bcc: x@y.cl');
    expect(r.mensaje).toBe('<i>Ana</i> & {saldo} <b>\n- Factura N° 77: $1.000, venció el 10-01-2027\nTotal: $1.000\nTienes $200 a tu favor, que todavía no están descontados.\n$1.500 $1.000 5');
    expect(r.html).toContain('&lt;i&gt;Ana&lt;/i&gt; &amp; {saldo} &lt;b&gt;<br><table');
    expect(r.html).toContain('<td style="padding:6px 10px;border-bottom:1px solid #e4e4e7;text-align:right;white-space:nowrap;">$1.000</td>');
  });
});

/** Una empresa que vende a crédito, con lo necesario para mover la deuda de sus clientes. */
async function preparar(ctx: Contexto) {
  const e = await registrarEmpresa(ctx, { rubro: 'ferreteria', razonSocial: 'Ferretería El Perno SpA' });
  const t = e.tokens.accessToken;
  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const cajaId = (await ok('GET', '/sucursales'))[0].cajas[0].id as string;
  await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
  const taladro = (await ok('POST', '/productos', { nombre: 'Taladro', precio: 11_900 })).id as string;
  let n = 0;
  const cliente = async (razonSocial: string, email: string | null = `cliente${++n}@prueba.test`) => {
    const { id } = await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial, giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca', ...(email ? { email } : {}) });
    await ok('PUT', `/cobranza/clientes/${id}/credito`, { limiteCredito: 10_000_000, diasCredito: 30, bloqueado: false });
    return id as string;
  };
  /** Venta a crédito de $11.900 por unidad, emitida 30 días antes de vencer y con esos días de atraso (negativo: por vencer). */
  const vender = async (clienteId: string, atraso: number, cantidad = 1, pagos: object[] = []) => {
    const { id } = await ok('POST', '/ventas', { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad }], pagos });
    await sql(`UPDATE ventas SET vencimiento = $2, creada_en = LEAST(now(), ($2::date - 30) + interval '15 hours') WHERE id = $1`, [id, hace(atraso)]);
    return id as string;
  };
  const cobrar = (clienteId: string, monto: number, extra: object = {}) => ok('POST', '/cobros', { clienteId, fecha: hoy, medio: 'transferencia', monto, ...extra });
  return { ...e, t, llamar, ok, sql, cliente, vender, cobrar };
}

describe('estado de cuenta', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof preparar>>;
  let otra: string;
  beforeAll(async () => {
    ctx = await crearContexto();
    e = await preparar(ctx);
    otra = (await registrarEmpresa(ctx)).tokens.accessToken;
  });
  afterAll(() => ctx.cerrar());

  const cuenta = (clienteId: string, rango = '') => e.ok('GET', `/cobranza/clientes/${clienteId}/estado-cuenta${rango}`);
  /** Lo que siempre debe cumplirse: el saldo es la deuda de la cobranza y sale de sumar los movimientos. */
  const calza = async (clienteId: string) => {
    const c = await cuenta(clienteId);
    expect(c.saldoFinal).toBe(await ctx.db.tx(e.tenantId, (q) => deudaCliente(q, clienteId)));
    expect(c.saldoFinal).toBe((await e.ok('GET', `/cobranza/clientes/${clienteId}`)).deuda);
    expect(c.saldoInicial + c.movimientos.reduce((t: number, m: any) => t + m.cargo - m.abono, 0)).toBe(c.saldoFinal);
    expect(c.movimientos.at(-1)?.saldo ?? c.saldoInicial).toBe(c.saldoFinal);
    expect(c.vencido + c.porVencer).toBe(c.saldoFinal);
    expect(c.movimientos.filter((m: any) => m.tipo === 'otro')).toEqual([]);
    return c;
  };

  it('ventas, pagos, saldo a favor, notas de crédito, cheques, castigos y factoring: siempre calza con la deuda', async () => {
    const c = await e.cliente('Constructora Sur');
    expect(await calza(c)).toMatchObject({ desde: hace(90), hasta: hoy, saldoInicial: 0, saldoFinal: 0, movimientos: [], pendientes: [], saldoAFavor: 0, cliente: { id: c, razonSocial: 'Constructora Sur' } });

    // Pagó una parte al comprar.
    const v1 = await e.vender(c, 10, 2, [{ medio: 'transferencia', monto: 3800 }]);
    const v2 = await e.vender(c, -5);
    let r = await calza(c);
    expect(r).toMatchObject({ saldoFinal: 31_900, vencido: 20_000, porVencer: 11_900 });
    expect(r.pendientes).toEqual([
      expect.objectContaining({ ventaId: v1, total: 23_800, saldo: 20_000, diasAtraso: 10, vence: hace(10), folio: null }), expect.objectContaining({ ventaId: v2, saldo: 11_900, diasAtraso: -5 }),
    ]);
    expect(r.movimientos.map((m: any) => [m.tipo, m.cargo, m.abono, m.saldo])).toEqual([['factura', 23_800, 0, 23_800], ['cobro', 0, 3800, 20_000], ['factura', 11_900, 0, 31_900]]);

    // Un cobro que paga dos facturas es un solo movimiento, y lo que sobra queda a favor, aparte.
    const cobro = await e.cobrar(c, 40_000, { saldoAFavor: true });
    r = await calza(c);
    expect(r).toMatchObject({ saldoFinal: 0, saldoAFavor: 8100, pendientes: [] });
    expect(r.movimientos.at(-1)).toMatchObject({ tipo: 'cobro', numero: cobro.numero, abono: 31_900, detalle: expect.stringMatching(/^Transferencia, paga la venta N° \d+, la venta N° \d+$/) });

    // El uso del saldo a favor es un abono.
    const v3 = await e.vender(c, 0);
    await e.ok('POST', '/cobros/anticipos/aplicar', { clienteId: c, fecha: hoy, aplicaciones: [{ ventaId: v3, monto: 5000 }] });
    r = await calza(c);
    expect(r).toMatchObject({ saldoFinal: 6900, saldoAFavor: 3100 });
    expect(r.movimientos.find((m: any) => m.tipo === 'uso_anticipo')).toMatchObject({ abono: 5000, numero: 1 });

    // Una devolución rebaja lo que debe.
    const v4 = await e.vender(c, 0, 3);
    await e.ok('POST', `/ventas/${v4}/devoluciones`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Falló', medio: 'transferencia' });
    r = await calza(c);
    expect(r.movimientos.find((m: any) => m.tipo === 'nota_credito')).toMatchObject({ abono: 11_900, detalle: expect.stringContaining('Falló') });

    // Un cheque protestado vuelve a ser deuda vencida, y pagarlo la rebaja.
    const conCheque = await e.cobrar(c, 6900, { medio: 'cheque', cheque: { banco: 'Banco de Chile', numero: '4455', fechaCobro: hoy }, aplicaciones: [{ ventaId: v3, monto: 6900 }] });
    await calza(c);
    await e.ok('POST', `/tesoreria/cheques/${conCheque.cheque.id}/protestar`, { fecha: hoy, motivo: 'Falta de fondos' });
    r = await calza(c);
    expect(r.movimientos.find((m: any) => m.tipo === 'cheque_protestado')).toMatchObject({ cargo: 6900, detalle: 'Cheque N° 4455 de Banco de Chile: Falta de fondos' });
    expect(r.vencido).toBe(6900);
    const parcial = await e.cobrar(c, 900, { aplicaciones: [{ chequeId: conCheque.cheque.id, monto: 900 }] });
    expect((await calza(c)).vencido).toBe(6000);
    // Un cobro anulado desaparece de la cuenta.
    await e.ok('POST', `/cobros/${parcial.id}/anular`, { motivo: 'Error' });
    expect((await calza(c)).vencido).toBe(6900);

    // Castigo y cesiones al factoring; con responsabilidad se debe hasta que el cliente le paga al factoring, aunque haya abonado antes.
    const vieja = await e.vender(c, 200);
    await e.ok('POST', `/cobranza/ventas/${vieja}/castigar`, { motivo: 'Incobrable' });
    r = await calza(c);
    expect(r.movimientos.find((m: any) => m.tipo === 'castigo')).toMatchObject({ abono: 11_900 });
    const ceder = async (ventaId: string, conResponsabilidad: boolean) => e.ok('POST', `/cobranza/ventas/${ventaId}/ceder`, { factoringNombre: 'Factoring Uno', factoringRut: '96.509.660-4', fecha: hoy, montoAnticipado: 10_000, costo: 500, conResponsabilidad });
    await ceder(await e.vender(c, 3), false);
    await calza(c);
    const cedida = await e.vender(c, 2);
    const cesion = await ceder(cedida, true);
    const antes = (await calza(c)).saldoFinal;
    await e.cobrar(c, 1900, { aplicaciones: [{ ventaId: cedida, monto: 1900 }] });
    await e.ok('POST', `/cobranza/cesiones/${cesion.id}/pagada-por-deudor`, {});
    r = await calza(c);
    expect(r.saldoFinal).toBe(antes - 11_900);
    expect(r.movimientos.filter((m: any) => m.tipo === 'cesion').map((m: any) => m.abono).sort()).toEqual([10_000, 11_900].sort());
  });

  it('en una fecha pasada muestra lo que se debía ese día', async () => {
    const c = await e.cliente('Con historia');
    const v = await e.vender(c, 20, 2);
    await e.cobrar(c, 3800, { fecha: hace(10) });
    await e.cobrar(c, 30_000, { fecha: hace(5), saldoAFavor: true });
    const al = (dias: number) => cuenta(c, `?desde=${hace(80)}&hasta=${hace(dias)}`);
    expect(await al(25)).toMatchObject({ saldoFinal: 23_800, vencido: 0, porVencer: 23_800, saldoAFavor: 0, pendientes: [{ ventaId: v, diasAtraso: -5 }] });
    expect(await al(15)).toMatchObject({ saldoFinal: 23_800, vencido: 23_800, pendientes: [{ saldo: 23_800, diasAtraso: 5 }] });
    expect(await al(7)).toMatchObject({ saldoFinal: 20_000, saldoAFavor: 0 });
    expect(await al(5)).toMatchObject({ saldoFinal: 0, saldoAFavor: 10_000, pendientes: [] });
    // Lo anterior al período va en el saldo inicial.
    expect(await cuenta(c, `?desde=${hace(12)}`)).toMatchObject({ saldoInicial: 23_800, saldoFinal: 0, movimientos: [{ abono: 3800, saldo: 20_000 }, { abono: 20_000, saldo: 0 }] });
    expect((await e.llamar('GET', `/cobranza/clientes/${c}/estado-cuenta?desde=${hoy}&hasta=${hace(1)}`)).estado).toBe(400);
  });

  it('una factura en dólares va en su valor en pesos registrado', async () => {
    const c = await e.cliente('Exterior');
    const v = await e.vender(c, 0);
    // Como la deja una exportación: US$ 100,55 a $950,37, con dos cobros a otro tipo de cambio.
    await e.sql(`UPDATE ventas SET tipo_documento = 'factura_exportacion', moneda = 'USD', tipo_cambio = 950.37, total_origen = 100.55, saldo_origen = 100.55, total = 95560, saldo = 95560 WHERE id = $1`, [v]);
    const dolares = (montoOrigen: number, tipoCambio: number) => e.ok('POST', '/cobros', { clienteId: c, fecha: hoy, medio: 'transferencia', moneda: 'USD', tipoCambio, montoOrigen });
    await dolares(33.33, 990);
    expect((await calza(c)).saldoFinal).toBeGreaterThan(0);
    await dolares(33.33, 900);
    await calza(c);
    await dolares(33.89, 970);
    expect((await calza(c)).saldoFinal).toBe(0);
  });

  it('el PDF, los permisos y el aislamiento', async () => {
    const c = await e.cliente('Peñablanca Ltda.');
    await e.vender(c, 10);
    const r = await pedirArchivo(ctx, `/cobranza/clientes/${c}/estado-cuenta.pdf?desde=${hace(60)}&hasta=${hoy}`, e.t);
    expect(r).toMatchObject({ estado: 200, tipo: 'application/pdf', nombre: `inline; filename="Estado-de-cuenta-${hoy}.pdf"` });
    const hoja = textoPdf(r.contenido).join('\n');
    for (const texto of ['ESTADO DE CUENTA', 'Peñablanca Ltda.', '$11.900', '10 días de atraso', 'Saldo anterior']) expect(hoja).toContain(texto);
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    for (const ruta of [`/cobranza/clientes/${c}/estado-cuenta`, `/cobranza/clientes/${c}/estado-cuenta.pdf`]) {
      expect((await pedirArchivo(ctx, ruta, bodega)).estado).toBe(403);
      expect((await pedirArchivo(ctx, ruta, otra)).estado).toBe(404);
    }
  });
});

describe('avisos de cobranza', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof preparar>>;
  let correo: ReturnType<typeof correoFalso>;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());
  beforeEach(async () => {
    // Una empresa por prueba: la propuesta es de toda la empresa.
    e = await preparar(ctx);
    correo = correoFalso(ctx);
  });
  afterEach(async () => {
    await e.sql(`DELETE FROM jobs WHERE tipo IN ('correos.enviar', 'cobranza.avisos')`);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const propuesta = async () => (await e.ok('GET', '/cobranza/avisos/propuesta')).datos as any[];
  const enviar = (clienteIds: string[], extra: object = {}) => e.ok('POST', '/cobranza/avisos/enviar', { clienteIds, ...extra });
  const avisos = async (filtro = '') => e.ok('GET', `/cobranza/avisos${filtro}`);
  const configurar = async (cambio: object) => {
    const { disponible: _d, variables: _v, ...c } = await e.ok('GET', '/cobranza/avisos/configuracion');
    return e.llamar('PUT', '/cobranza/avisos/configuracion', { ...c, ...cambio });
  };
  /** Un lunes a las 10 de la mañana en Chile. Solo se cambia la hora que mira la app, no la de la base. */
  const LUNES = new Date('2027-01-18T13:00:00Z');
  /** Corre lo automático como si fuera un día hábil a las 10. */
  const automatico = () => ctx.app.get(AvisosService).correr(e.tenantId, LUNES);

  it('un correo por cliente, con el nivel más alto que le corresponde y sus facturas vencidas', async () => {
    const [a, b, c] = [await e.cliente('Alfa'), await e.cliente('Beta'), await e.cliente('Gama')];
    const [a1, a2, a3] = [await e.vender(a, 20), await e.vender(a, 6), await e.vender(a, -2)];
    const b1 = await e.vender(b, -2);
    await e.vender(b, -10);
    await e.vender(c, 2);
    const p = await propuesta();
    // Gama lleva 2 días de atraso: ya no está «por vencer», y el primer aviso de atraso sale al quinto.
    expect(p.map((x) => [x.cliente.razonSocial, x.nivel.nombre, x.facturas.map((f: any) => f.ventaId), x.total, x.impedimento, x.ultimoAviso])).toEqual([
      ['Alfa', 'Segundo aviso', [a1, a2], 23_800, null, null], ['Beta', 'Por vencer', [b1], 11_900, null, null],
    ]);
    expect(p[0].facturas[0]).toEqual({ ventaId: a1, numero: expect.any(Number), folio: null, vence: hace(20), saldo: 11_900, diasAtraso: 20 });
    expect(p[1].facturas[0].diasAtraso).toBe(-2);

    expect(await enviar([a, b])).toEqual({ encolados: 2, omitidos: [] });
    await correo.correr();
    // La cola no promete un orden entre dos correos.
    expect(correo.enviados.map((x) => [x.para, x.asunto]).sort()).toEqual([[['cliente1@prueba.test'], 'Segundo aviso: facturas vencidas con Ferretería El Perno SpA'], [['cliente2@prueba.test'], 'Tus facturas con Ferretería El Perno SpA están por vencer']]);
    const deA = correo.enviados.find((x) => x.para[0] === 'cliente1@prueba.test')!;
    expect(deA.texto).toContain('El total vencido es $23.800 y la más antigua lleva 20 días de atraso');
    expect(deA.html).toContain('<table');
    expect(deA.adjuntos.map((x) => x.nombre)).toEqual([`Estado-de-cuenta-${hoy}.pdf`]);
    // El estado de cuenta trae todo, también lo que falta por vencer.
    expect(textoPdf(deA.adjuntos[0].contenido).join('\n')).toContain('$35.700');
    expect(a3).toBeDefined();

    const h = await avisos();
    expect(h.total).toBe(2);
    expect(h.datos.find((x: any) => x.cliente.id === a)).toEqual({
      id: expect.any(String), fecha: expect.any(String), cliente: { id: a, razonSocial: 'Alfa' }, nivel: { id: p[0].nivel.id, nombre: 'Segundo aviso' }, total: 23_800, facturas: 2, automatico: false,
      correo: expect.objectContaining({ tipo: 'aviso_cobranza', estado: 'enviado', creadoPor: 'Dueño de Prueba' }),
    });
    expect((await avisos(`?clienteId=${b}`)).total).toBe(1);
  });

  it('una factura no se avisa dos veces en su nivel, ni dos personas a la vez la avisan doble', async () => {
    const a = await e.cliente('Alfa');
    const v = await e.vender(a, 6);
    const dos = await Promise.all([enviar([a]), enviar([a])]);
    expect(dos.map((r) => r.encolados).sort()).toEqual([0, 1]);
    expect(await propuesta()).toEqual([]);
    await correo.correr();
    expect(correo.enviados).toHaveLength(1);
    // Sube de nivel: vuelve a tocarle, pero se le acaba de avisar.
    await e.sql(`UPDATE ventas SET vencimiento = $2 WHERE id = $1`, [v, hace(15)]);
    const [p] = await propuesta();
    expect(p).toMatchObject({ nivel: { nombre: 'Segundo aviso' }, impedimento: 'Se le avisó hoy: deben pasar al menos 7' });
    expect(p.ultimoAviso).toEqual(expect.any(String));
    expect(await enviar([a])).toEqual({ encolados: 0, omitidos: [{ clienteId: a, motivo: 'Se le avisó hoy: deben pasar al menos 7' }] });
    expect(await enviar([a], { confirmarSeguidos: true })).toEqual({ encolados: 1, omitidos: [] });
    // Pasados los días que fija la empresa, ya no hace falta confirmar.
    await e.vender(a, 31);
    await e.ok('PUT', '/parametros', { valores: { cobranzaDiasEntreAvisos: 3 } });
    await correo.correr();
    await e.sql(`UPDATE correos_enviados SET enviado_en = enviado_en - interval '3 days' WHERE cliente_id = $1`, [a]);
    expect(await enviar([a])).toEqual({ encolados: 1, omitidos: [] });
  });

  it('no avisa lo cedido, castigado, anulado ni lo que cubre el saldo a favor', async () => {
    const [cedida, castigada, cubierto, parcial, pagado] = [await e.cliente('Cedida'), await e.cliente('Castigada'), await e.cliente('Cubierto'), await e.cliente('Parcial'), await e.cliente('Pagado')];
    const ceder = (id: string, conResponsabilidad: boolean) => e.ok('POST', `/cobranza/ventas/${id}/ceder`, { factoringNombre: 'Factoring', factoringRut: '96.509.660-4', fecha: hoy, montoAnticipado: 1000, costo: 0, conResponsabilidad });
    await ceder(await e.vender(cedida, 10), true);
    await ceder(await e.vender(cedida, 10), false);
    await e.ok('POST', `/cobranza/ventas/${await e.vender(castigada, 200)}/castigar`, { motivo: 'Incobrable' });
    const anulada = await e.vender(castigada, 10);
    await e.sql(`UPDATE ventas SET estado = 'anulada', saldo = 0 WHERE id = $1`, [anulada]);
    const aFavor = (clienteId: string, monto: number) => e.cobrar(clienteId, monto, { aplicaciones: [], saldoAFavor: true });
    await e.vender(cubierto, 10);
    await aFavor(cubierto, 11_900);
    // Alcanza para la que vence primero; la otra se avisa.
    await e.vender(parcial, 12);
    const sigue = await e.vender(parcial, 8);
    await aFavor(parcial, 15_000);
    await e.vender(pagado, 10);
    await e.cobrar(pagado, 11_900);
    const p = await propuesta();
    expect(p.map((x) => [x.cliente.razonSocial, x.facturas.map((f: any) => f.ventaId)])).toEqual([['Parcial', [sigue]]]);
    await enviar([parcial]);
    await correo.correr();
    expect(correo.enviados[0].texto).toContain('Tienes $3.100 a tu favor');
  });

  it('si pagó mientras el correo esperaba, no sale; si pagó una parte, sale con lo que queda', async () => {
    const [todo, parte, abono] = [await e.cliente('Todo'), await e.cliente('Parte'), await e.cliente('Abono')];
    await e.vender(todo, 6);
    const [p1, p2] = [await e.vender(parte, 7), await e.vender(parte, 6)];
    await e.vender(abono, 6, 2);
    expect((await enviar([todo, parte, abono])).encolados).toBe(3);
    await e.cobrar(todo, 11_900);
    await e.cobrar(parte, 11_900, { aplicaciones: [{ ventaId: p1, monto: 11_900 }] });
    await e.cobrar(abono, 3800);
    await correo.correr();
    expect(correo.enviados.map((x) => x.para[0]).sort()).toEqual(['cliente2@prueba.test', 'cliente3@prueba.test']);
    const de = async (id: string) => (await avisos(`?clienteId=${id}`)).datos[0];
    expect((await de(todo)).correo).toMatchObject({ estado: 'fallido', error: 'No se envió: lo que se avisaba ya no está pendiente', enviadoEn: null });
    expect(await de(parte)).toMatchObject({ total: 11_900, facturas: 1, correo: { estado: 'enviado' } });
    expect((await e.sql(`SELECT f.venta_id FROM cobranza_aviso_facturas f JOIN cobranza_avisos a ON a.id = f.aviso_id WHERE a.cliente_id = $1`, [parte])).map((f) => f.venta_id)).toEqual([p2]);
    const texto = correo.enviados.find((x) => x.para[0] === 'cliente3@prueba.test')!.texto;
    expect(texto).toContain('$20.000');
    expect(texto).not.toContain('$23.800');
    // Lo que no salió no cuenta como avisado: si vuelve a deber, se le puede avisar.
    await e.vender(todo, 5);
    expect((await propuesta()).find((x) => x.cliente.id === todo)).toMatchObject({ impedimento: null, ultimoAviso: null });
    // Reintentar un aviso ya pagado tampoco lo envía.
    await e.cobrar(todo, 11_900);
    await e.ok('POST', `/correos/${(await de(todo)).correo.id}/reintentar`);
    await correo.correr();
    expect(correo.enviados).toHaveLength(2);
  });

  it('el correo de cobranza y «no recibir avisos» de cada cliente', async () => {
    const [a, sinCorreo] = [await e.cliente('Alfa'), await e.cliente('Sin correo', null)];
    await e.vender(a, 6);
    await e.vender(sinCorreo, 6);
    expect((await e.ok('GET', `/cobranza/clientes/${a}`)).cliente).toMatchObject({ correoCobranza: null, sinAvisos: false });
    expect(await e.ok('PATCH', `/cobranza/clientes/${a}/avisos`, { correoCobranza: 'pagos@alfa.cl' })).toEqual({ correoCobranza: 'pagos@alfa.cl', sinAvisos: false });
    expect(await e.ok('PATCH', `/cobranza/clientes/${a}/avisos`, { sinAvisos: true })).toEqual({ correoCobranza: 'pagos@alfa.cl', sinAvisos: true });
    expect((await e.ok('GET', `/cobranza/clientes/${a}`)).cliente).toMatchObject({ correoCobranza: 'pagos@alfa.cl', sinAvisos: true });
    expect((await e.llamar('PATCH', `/cobranza/clientes/${a}/avisos`, { correoCobranza: 'malo' })).estado).toBe(400);
    expect((await propuesta()).map((x) => [x.cliente.email, x.impedimento]).sort()).toEqual([[null, 'No tiene un correo en su ficha'], ['pagos@alfa.cl', 'Pidió no recibir avisos']]);
    // Ni confirmando: el mínimo de días es lo único que se puede saltar.
    expect((await enviar([a, sinCorreo], { confirmarSeguidos: true })).encolados).toBe(0);
    await e.ok('PATCH', `/cobranza/clientes/${a}/avisos`, { sinAvisos: false });
    await enviar([a]);
    // Lo marca mientras el correo espera.
    await e.ok('PATCH', `/cobranza/clientes/${a}/avisos`, { sinAvisos: true });
    await correo.correr();
    expect(correo.enviados).toEqual([]);
    // El estado de cuenta también va al correo de cobranza.
    expect((await e.ok('GET', `/correos/borrador?tipo=estado_cuenta&id=${a}`)).para).toEqual(['pagos@alfa.cl']);
  });

  it('los automáticos: apagados al partir, de lunes a viernes en horario, una vez y sin insistir a un correo malo', async () => {
    const [a, b] = [await e.cliente('Alfa'), await e.cliente('Beta')];
    await e.vender(a, 6);
    await e.vender(b, 6);
    const trabajos = () => e.sql(`SELECT ejecutar_en FROM jobs WHERE tenant_id = $1 AND tipo = 'cobranza.avisos' AND estado = 'pendiente'`, [e.tenantId]);
    expect(await automatico()).toBeNull();
    expect(await trabajos()).toEqual([]);

    expect((await configurar({ automatica: true, hora: 9 })).cuerpo).toMatchObject({ automatica: true, hora: 9 });
    expect((await configurar({ hora: 11 })).estado).toBe(200);
    const [j, ...mas] = await trabajos();
    expect(mas).toEqual([]);
    expect(new Date(j.ejecutar_en).toISOString()).toBe(proximoEnvio(11).toISOString());

    // Fuera de horario o en fin de semana no deja nada en la cola.
    const correr = (cuando: string) => ctx.app.get(AvisosService).correr(e.tenantId, new Date(cuando));
    expect((await correr('2027-01-16T15:00:00Z'))!.toISOString()).toBe('2027-01-18T14:00:00.000Z');
    expect((await correr('2027-01-19T00:30:00Z'))!.toISOString()).toBe('2027-01-19T14:00:00.000Z');
    expect((await avisos()).total).toBe(0);

    expect((await automatico())!.toISOString()).toBe('2027-01-18T14:00:00.000Z');
    await automatico();
    const h = await avisos();
    expect([h.total, h.datos.every((x: any) => x.automatico && x.correo.creadoPor === null)]).toEqual([2, true]);

    // En la cola, pero ya no es hora de escribirle a nadie: espera al próximo día hábil sin gastar un intento.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-16T15:00:00Z') });
    const procesar = async () => {
      await e.sql(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'correos.enviar' AND estado = 'pendiente'`);
      await ctx.worker.procesarPendientes(10);
    };
    await procesar();
    expect(correo.enviados).toEqual([]);
    expect((await e.sql(`SELECT DISTINCT intentos, estado FROM correos_enviados WHERE tenant_id = $1`, [e.tenantId]))).toEqual([{ intentos: 0, estado: 'pendiente' }]);
    vi.setSystemTime(LUNES);
    correo.entregar.mockImplementation(async (x) => {
      if (x.para[0].startsWith('cliente2')) throw new ErrorEntrega('No existe', 'definitivo', '550');
      correo.enviados.push(x);
      return { rechazados: [] };
    });
    await procesar();
    vi.useRealTimers();
    expect(correo.enviados.map((x) => [x.para[0], x.automatico])).toEqual([['cliente1@prueba.test', true]]);

    // Al día siguiente no insiste con la misma dirección; si la corrigen, sí.
    await automatico();
    expect((await avisos()).total).toBe(2);
    await e.ok('PATCH', `/cobranza/clientes/${b}/avisos`, { correoCobranza: 'nuevo@beta.cl' });
    await automatico();
    expect((await avisos(`?clienteId=${b}`)).datos[0].correo.para).toEqual(['nuevo@beta.cl']);

    await configurar({ automatica: false });
    expect(await automatico()).toBeNull();
  });

  it('el trabajo de cada día se repite solo', async () => {
    await configurar({ automatica: true, hora: 10 });
    await e.sql(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'cobranza.avisos'`);
    await ctx.worker.procesarPendientes(10);
    const [j] = await e.sql(`SELECT estado, ejecutar_en FROM jobs WHERE tenant_id = $1 AND tipo = 'cobranza.avisos'`, [e.tenantId]);
    expect(j.estado).toBe('pendiente');
    expect(Math.abs(new Date(j.ejecutar_en).getTime() - proximoEnvio(10).getTime())).toBeLessThan(5000);
  });

  it('al tope diario, avisa a quienes alcanza y omite al resto; sin cupo, responde 429', async () => {
    const ids = [await e.cliente('Uno'), await e.cliente('Dos'), await e.cliente('Tres')];
    for (const id of ids) await e.vender(id, 6);
    await e.ok('PUT', '/parametros', { valores: { correosDia: 2 } });
    const r = await enviar(ids);
    expect([r.encolados, r.omitidos.length, r.omitidos[0].motivo]).toEqual([2, 1, expect.stringMatching(/tope de 2 correos/)]);
    expect((await e.llamar('POST', '/cobranza/avisos/enviar', { clienteIds: ids })).estado).toBe(429);
  });

  it('los niveles: se reemplazan completos, conservan su id y se validan', async () => {
    const c = await e.ok('GET', '/cobranza/avisos/configuracion');
    expect(c).toMatchObject({ disponible: true, automatica: false, hora: 10, variables: ['cliente', 'empresa', 'facturas', 'saldo', 'vencido', 'dias'] });
    expect(c.niveles.map((n: any) => [n.orden, n.nombre, n.dias, n.activo])).toEqual([[1, 'Por vencer', -3, true], [2, 'Recordatorio', 5, true], [3, 'Segundo aviso', 15, true], [4, 'Último aviso', 30, true]]);
    const [porVencer, recordatorio, segundo] = c.niveles;
    const a = await e.cliente('Alfa');
    const v = await e.vender(a, 16);
    await enviar([a]);

    const nuevo = { id: randomUUID(), nombre: 'Al vencer', dias: 0, asunto: 'Vence hoy', mensaje: '{facturas}', activo: true };
    const r = (await configurar({ niveles: [{ ...segundo, nombre: 'Tercero', dias: 20 }, nuevo, { ...recordatorio, activo: false }] })).cuerpo;
    expect(r.niveles.map((n: any) => [n.id, n.orden, n.nombre, n.dias, n.activo])).toEqual([[nuevo.id, 1, 'Al vencer', 0, true], [recordatorio.id, 2, 'Recordatorio', 5, false], [segundo.id, 3, 'Tercero', 20, true]]);
    // Con 16 días corresponde el nivel activo más alto que ya pasó.
    expect((await propuesta())).toEqual([]);
    const b = await e.cliente('Beta');
    await e.vender(b, 0);
    expect((await propuesta())[0]).toMatchObject({ nivel: { id: nuevo.id, nombre: 'Al vencer' }, facturas: [{ diasAtraso: 0 }] });
    // El historial guarda el nombre con que se avisó, y deja de apuntar a un nivel que se quitó.
    expect((await avisos()).datos[0].nivel).toEqual({ id: segundo.id, nombre: 'Segundo aviso' });
    await configurar({ niveles: [nuevo] });
    expect((await avisos()).datos[0].nivel).toEqual({ id: null, nombre: 'Segundo aviso' });
    expect(v).toBeDefined();
    // Volver a mandar uno quitado lo recupera.
    expect((await configurar({ niveles: [nuevo, segundo] })).cuerpo.niveles.map((n: any) => n.id)).toEqual([nuevo.id, segundo.id]);

    const mal = async (niveles: object[], texto: RegExp) => expect(await configurar({ niveles })).toMatchObject({ estado: 400, cuerpo: { mensaje: expect.stringMatching(texto) } });
    await mal([nuevo, { ...nuevo, id: randomUUID() }], /mismos días/);
    await mal([{ ...nuevo, mensaje: 'Hola {numero}' }], /No existe \{numero\}/);
    for (const niveles of [[], Array.from({ length: 9 }, (_, i) => ({ ...nuevo, id: randomUUID(), dias: i })), [{ ...nuevo, dias: 366 }], [{ ...nuevo, dias: -31 }]]) expect((await configurar({ niveles })).estado).toBe(400);
    for (const hora of [7, 20]) expect((await configurar({ hora })).estado).toBe(400);
    // El id de un nivel de otra empresa se rechaza sin decir que existe.
    const ajena = await preparar(ctx);
    const suyo = (await ajena.ok('GET', '/cobranza/avisos/configuracion')).niveles[0];
    const robo = await configurar({ niveles: [{ ...porVencer, id: suyo.id, nombre: 'Robado' }] });
    expect(robo).toMatchObject({ estado: 400, cuerpo: { mensaje: 'No se pudo guardar el nivel «Robado»: quítalo y agrégalo de nuevo' } });
    expect((await ajena.ok('GET', '/cobranza/avisos/configuracion')).niveles[0]).toEqual(suyo);
  });

  it('permisos y aislamiento entre empresas', async () => {
    const a = await e.cliente('Alfa');
    await e.vender(a, 6);
    const [cajero, bodega] = await Promise.all(['Cajero', 'Bodega'].map(async (rol) => (await invitar(ctx, e.t, { rol })).tokens.accessToken));
    // El cajero ve la cobranza y edita clientes, pero no cobra ni configura.
    expect((await e.llamar('GET', '/cobranza/avisos/propuesta', undefined, cajero)).cuerpo.datos).toHaveLength(1);
    expect((await e.llamar('PATCH', `/cobranza/clientes/${a}/avisos`, { sinAvisos: false }, cajero)).estado).toBe(200);
    expect((await e.llamar('POST', '/cobranza/avisos/enviar', { clienteIds: [a] }, cajero)).estado).toBe(403);
    expect((await e.llamar('PUT', '/cobranza/avisos/configuracion', {}, cajero)).estado).toBe(403);
    for (const ruta of ['', '/propuesta', '/configuracion']) expect((await e.llamar('GET', `/cobranza/avisos${ruta}`, undefined, bodega)).estado).toBe(403);
    await enviar([a]);

    const otra = await preparar(ctx);
    expect((await otra.ok('GET', '/cobranza/avisos/propuesta')).datos).toEqual([]);
    expect((await otra.ok('GET', '/cobranza/avisos')).total).toBe(0);
    expect(await otra.ok('POST', '/cobranza/avisos/enviar', { clienteIds: [a] })).toEqual({ encolados: 0, omitidos: [{ clienteId: a, motivo: 'No tiene facturas por avisar' }] });
    expect((await otra.llamar('PATCH', `/cobranza/clientes/${a}/avisos`, { sinAvisos: true })).estado).toBe(404);

    vi.stubEnv('SMTP_URL', '');
    expect((await e.ok('GET', '/cobranza/avisos/configuracion')).disponible).toBe(false);
    expect((await e.llamar('POST', '/cobranza/avisos/enviar', { clienteIds: [a] })).estado).toBe(409);
    expect((await configurar({ automatica: true })).estado).toBe(409);
  });
});
