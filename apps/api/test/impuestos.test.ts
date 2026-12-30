import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasaRetencion } from './tributarios';
import { hoyEnChile } from '../src/comun/fechas';
import { baseProporcion, calcularF29, EntradaF29, montoDe, porcentajeUsoComun } from '../src/impuestos/f29';
import { CODIGOS_POR_VALIDAR } from '../src/impuestos/f29-codigos';
import { parsearHonorarios } from '../src/impuestos/honorarios';
import { proximoDia1 } from '../src/impuestos/impuestos.service';
import { cuadrarRcv, parsearRcv } from '../src/impuestos/rcv';
import { crearApiSiiFalsa } from './api-sii-falsa';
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

const m = (lineas: any[], codigo: number) => montoDe(lineas, codigo);

describe('impuestos: funciones puras', () => {
  it('lee el RCV de compras del SII con sus encabezados reales', () => {
    const filas = [
      ['Nro', 'Tipo Doc', 'Tipo Compra', 'RUT Proveedor', 'Razon Social', 'Folio', 'Fecha Docto', 'Fecha Recepcion', 'Fecha Acuse', 'Monto Exento', 'Monto Neto',
        'Monto IVA Recuperable', 'Monto Iva No Recuperable', 'Codigo IVA No Rec.', 'Monto Total', 'Monto Neto Activo Fijo', 'IVA Activo Fijo'],
      ['1', '33', 'Del Giro', '96509660-4', 'DISTRIBUIDORA CENTRAL DE BEBIDAS S.A.', '18231', '05/11/2026', '05/11/2026 10:21:33', '', '0', '27000', '5130', '0', '', '32130', '', ''],
      ['2', '61', 'Del Giro', '96.509.660-4', 'DISTRIBUIDORA CENTRAL DE BEBIDAS S.A.', '1.204', '06/11/2026', '', '', '0', '3.000', '570', '0', '', '3.570', '', ''],
      ['', 'Totales', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ];
    const r = parsearRcv('compras', filas, { periodo: '2026-11' });
    expect(r.faltantes).toEqual([]);
    expect(r.documentos).toEqual([
      expect.objectContaining({ fila: 2, tipoDte: 33, rut: '96509660-4', folio: 18231, fecha: '2026-11-05', neto: 27000, iva: 5130, ivaNoRecuperable: 0, total: 32130, estadoSii: 'registro' }),
      expect.objectContaining({ fila: 3, tipoDte: 61, folio: 1204, neto: 3000, iva: 570, total: 3570 }),
    ]);
    expect(r.ignoradas).toEqual([{ fila: 4, motivo: 'El tipo de documento "Totales" no es válido' }]);
    // Faltan columnas: se avisan.
    expect(parsearRcv('compras', [['Tipo Doc', 'Folio', 'Monto Total'], ['33', '1', '100']], { periodo: '2026-11' }).faltantes).toContain('RUT Proveedor');
    expect(() => parsearRcv('compras', [['a', 'b']], { periodo: '2026-11' })).toThrow(/encabezados/);
  });

  it('lee el RCV de ventas con resumen de boletas y lo cuadra por totales', () => {
    const r = parsearRcv(
      'ventas',
      [
        ['Nro', 'Tipo Doc', 'Tipo Venta', 'Rut cliente', 'Razon Social', 'Folio', 'Fecha Docto', 'Monto Exento', 'Monto Neto', 'Monto IVA', 'Monto total', 'Total Documentos'],
        ['1', '39', '', '', '', '', '', '0', '30000', '5700', '35700', '2'],
      ],
      { periodo: '2026-11' },
    );
    expect(r.documentos[0]).toMatchObject({ tipoDte: 39, folio: null, cantidad: 2, total: 35700 });
    const c = cuadrarRcv('ventas', r.documentos, [], [
      { tipoDte: 39, fecha: '2026-11-03', iva: 1900, total: 11900 },
      { tipoDte: 39, fecha: '2026-11-04', iva: 3800, total: 23800 },
    ]);
    expect(c.boletas).toEqual([{ tipoDte: 39, dia: null, sii: { cantidad: 2, total: 35700 }, erp: { cantidad: 2, total: 35700 } }]);
  });

  it('lee el informe de honorarios recibidos por alias', () => {
    const r = parsearHonorarios(
      [
        ['Informe de boletas de honorarios electrónicas recibidas'],
        ['N° Boleta', 'Estado', 'Fecha', 'Rut Emisor', 'Nombre Emisor', 'Soc. Prof.', 'Brutos', 'Retenido', 'Pagado'],
        ['15', 'VIGENTE', '03/11/2026', '12.345.678-5', 'Juan Pérez', 'NO', '$ 200.000', '30.500', '169.500'],
        ['16', 'ANULADA', '04/11/2026', '12345678-5', 'Juan Pérez', 'NO', '100.000', '15.250', '84.750'],
        ['', '', '', '', '', '', '300.000', '', ''],
      ],
      { anio: 2026 },
    );
    expect(r.faltantes).toEqual([]);
    expect(r.boletas).toEqual([
      { fila: 3, folio: 15, estado: 'vigente', fecha: '2026-11-03', rut: '12345678-5', nombre: 'Juan Pérez', sociedadProfesional: false, bruto: 200000, retenido: 30500, pagado: 169500 },
      expect.objectContaining({ folio: 16, estado: 'anulada' }),
    ]);
    expect(r.ignoradas).toEqual([{ fila: 5, motivo: 'Sin número de boleta' }]);
  });

  it('calcula el F29 al peso desde documentos controlados', () => {
    const v = (tipoDte: any, neto: number, exento: number, iva: number, sinDocumento = false) => ({
      id: randomUUID(), tipo: sinDocumento ? ('venta' as const) : ('documento' as const), tipoDte, folio: 1, neto, exento, iva, total: neto + exento + iva, sinDocumento,
      documentoId: null, ventaId: null,
    });
    const c = (tipo: string, neto: number, iva: number, extra: Partial<{ exento: number; ivaNoRecuperable: number; retencion: number; ivaAnticipado: number }> = {}) => ({
      id: randomUUID(), tipo, tipoDte: null, folio: 1, neto, exento: extra.exento ?? 0, iva, ivaNoRecuperable: extra.ivaNoRecuperable ?? 0,
      retencion: extra.retencion ?? 0, total: neto + iva + (extra.exento ?? 0), activoFijo: false, ivaAnticipado: extra.ivaAnticipado ?? 0,
    });
    const e: EntradaF29 = {
      periodo: '2026-11', tasaPpm: 0.25, rubro: 'botilleria', facturasConIla: { cantidad: 2, neto: 60000 },
      ventas: [v(33, 100000, 0, 19000), v(39, 10000, 0, 1900), v(39, 20000, 0, 3800, true), v(41, 0, 5000, 0), v(56, 1000, 0, 190), v(61, 10000, 0, 1900)],
      compras: [
        c('factura', 50000, 9500), c('factura_compra', 20000, 3800, { retencion: 3800 }), c('nota_credito', 5000, 950), c('nota_debito', 2000, 380),
        c('boleta', 10000, 1900, { ivaNoRecuperable: 1900 }), c('boleta_honorarios', 0, 0, { exento: 100000, retencion: 15250 }),
        { ...c('factura', 526, 100), activoFijo: true },
      ],
      remanente: { anterior: { periodo: '2026-10', monto77: 10000 }, utmActual: 66660, utmAnterior: 66000, manual: null },
      anticipo: { monto573: 0, remanenteManual: null, devolucion: null },
    };
    const r = calcularF29(e);
    const esperado: Record<number, number> = {
      502: 19000, 111: 5700, 513: 190, 509: 1900, 538: 22990,
      520: 13300, 525: 100, 528: 950, 532: 380, 504: 10100, 537: 22930,
      89: 60, 77: 0, 563: 126000, 115: 0.25, 62: 315, 151: 15250, 39: 3800, 48: 0, 91: 19425,
    };
    for (const [codigo, monto] of Object.entries(esperado)) expect([codigo, m(r.lineas, Number(codigo))]).toEqual([codigo, monto]);
    expect(r.lineas.find((l) => l.codigo === 502)).toMatchObject({ cantidad: 1, codigoCantidad: 503 });
    expect(r.lineas.find((l) => l.codigo === 111)).toMatchObject({ cantidad: 2, codigoCantidad: 110 });
    expect(r.lineas.find((l) => l.codigo === 525)).toMatchObject({ cantidad: 1, codigoCantidad: 524 });
    expect(r.advertencias).not.toContain('Las compras de activo fijo aún no se separan');
    expect(r.lineas.find((l) => l.codigo === null)).toMatchObject({ glosa: 'IVA no recuperable (no da crédito)', monto: 1900 });
    expect(r.lineas.find((l) => l.codigo === 48)!.origen).toEqual({ tipo: 'calculo', detalle: 'Retenido en los sueldos del mes (Tesorería › Sueldos)' });
    expect(r.advertencias).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Hay 1 venta sin documento electrónico por \$23\.800/),
        'Hubo ventas exentas y afectas: indica qué compras son de uso común o para ventas exentas, porque su IVA no da todo el crédito',
        expect.stringMatching(/^Hay 2 facturas con bebidas afectas al impuesto adicional \(ILA\) por \$60\.000 neto/),
      ]),
    );
    // Una botillería que solo vende a consumidores finales no declara ILA: sin facturas de bebidas no hay advertencia.
    expect(calcularF29({ ...e, facturasConIla: { cantidad: 0, neto: 0 } }).advertencias.join()).not.toMatch(/ILA/);
    expect(CODIGOS_POR_VALIDAR).toEqual(expect.arrayContaining([39, 520]));
  });

  it('el IVA de uso común da crédito en la proporción de las ventas afectas', () => {
    const v = (tipoDte: any, neto: number, exento: number) => ({
      id: randomUUID(), tipo: 'documento' as const, tipoDte, folio: 1, neto, exento, iva: Math.round(neto * 0.19), total: 0, sinDocumento: false, documentoId: null, ventaId: null,
    });
    const c = (tipo: string, iva: number, usoIva: 'afecto' | 'comun' | 'exento', ivaNoRecuperable = 0) => ({
      id: randomUUID(), tipo, tipoDte: null, folio: 1, neto: 0, exento: 0, iva, ivaNoRecuperable, retencion: 0, total: 0, activoFijo: false, ivaAnticipado: 0, usoIva,
    });
    // La nota de crédito resta, y la exportación cuenta como afecta: 900 de 1.100.
    const ventas = [v(39, 800, 0), v(34, 0, 200), v(61, 100, 0), v(110, 0, 200)];
    expect(baseProporcion(ventas)).toEqual({ afectas: 900, total: 1100 });
    const e: EntradaF29 = {
      periodo: '2026-03', tasaPpm: 0, rubro: 'minimarket', ventas, compras: [c('factura', 10000, 'afecto'), c('factura', 1000, 'comun'), c('nota_credito', 100, 'comun'), c('factura', 500, 'exento', 500)],
      remanente: { anterior: null, utmActual: null, utmAnterior: null, manual: 0 }, anticipo: { monto573: 0, remanenteManual: null, devolucion: null },
      proporcion: { desde: '2026-01', ...baseProporcion(ventas), manual: null },
    };
    const clave = (r: any, k: string) => r.lineas.find((l: any) => l.clave === k);
    const r = calcularF29(e);
    // 81,8 %: 818 de 1.000 y 82 de 100.
    expect([520, 528, 537].map((k) => m(r.lineas, k))).toEqual([10818, 82, 10736]);
    expect(clave(r, 'uso_comun_porcentaje')).toMatchObject({ monto: 81.8, origen: { detalle: 'Ventas afectas $900 de $1.100 netos, 01-2026 a 03-2026' } });
    expect(clave(r, 'uso_comun_sin_credito')).toMatchObject({ monto: 164, cantidad: 2 });
    expect(m(calcularF29({ ...e, proporcion: { ...e.proporcion!, manual: 50 } }).lineas, 520)).toBe(10500);
    expect(porcentajeUsoComun({ desde: '', afectas: 0, total: 0, manual: null })).toBe(100);
    expect(porcentajeUsoComun({ desde: '', afectas: 0, total: 10, manual: null })).toBe(0);
  });

  it('el trabajo del F29 se programa para el día 1 a las 06:00 de Chile', () => {
    const d = proximoDia1(new Date('2026-12-09T15:00:00Z'));
    // Enero en Chile continental es horario de verano (UTC-3).
    expect(d.toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(proximoDia1(new Date('2026-07-01T05:00:00Z')).toISOString()).toBe('2026-07-01T10:00:00.000Z');
  });
});

describe('impuestos mensuales (hito C4)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let usuarioId: string;
  let sucursalId: string;
  let cajaId: string;
  let afecto: string;
  let exento: string;
  let clienteId: string;
  let categoria: string;
  const A = mesMenos(2);
  const P = mesMenos(1);
  const dia = (periodo: string, d: number) => `${periodo}-${String(d).padStart(2, '0')}`;
  const ids: Record<string, string> = {};

  const http = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await http(metodo, ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const vender = (lineas: { productoId: string; cantidad: number }[], extra: Record<string, unknown> = {}) =>
    ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas, pagos: [{ medio: 'transferencia', monto: extra.monto }], ...extra, monto: undefined });
  const documentoDe = async (ventaId: string) =>
    (await ctx.db.pg.query<{ id: string }>(`SELECT id FROM documentos WHERE venta_id = $1`, [ventaId])).rows[0].id;
  const compra = async (d: { tipo: string; folio?: number; fecha: string; neto: number; proveedorId: string; referenciaId?: string; aceptar?: boolean }) => {
    const c = await ok('POST', '/compras', {
      proveedorId: d.proveedorId, tipo: d.tipo, folio: d.folio, fechaEmision: d.fecha, sucursalId, referenciaId: d.referenciaId,
      lineas: [{ descripcion: 'Servicio', categoriaGastoId: categoria, cantidad: 1, costoUnitario: d.neto }],
    });
    if (d.aceptar !== false) await ok('POST', `/compras/${c.id}/aceptar`, {});
    return c.id as string;
  };

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket Impuestos SpA', rubro: 'minimarket' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    usuarioId = d.yo.usuario.id;
    const sucursales = (await http('GET', '/sucursales')).cuerpo;
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    afecto = (await ok('POST', '/productos', { nombre: 'Vino reserva', precio: 11900 })).id;
    exento = (await ok('POST', '/productos', { nombre: 'Libro', precio: 5000, exento: true })).id;
    categoria = ((await ok('GET', '/categorias-gasto')) as any[]).find((c) => c.nombre === 'Otros gastos').id;
    clienteId = (await ok('POST', '/clientes', { rut: '76.086.428-5', razonSocial: 'Cliente Empresa SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).id;
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });

    // Una venta con boleta antes de conectar la facturación: queda sin documento electrónico.
    const sinDoc = await vender([{ productoId: afecto, cantidad: 1 }], { monto: 11900 });
    await ctx.db.pg.query(`UPDATE ventas SET creada_en = $2::date + interval '15 hours' WHERE id = $1`, [sinDoc.id, dia(P, 20)]);

    await http('PATCH', '/empresa', { giro: 'Minimarket' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-01-01' });
    await ok('POST', '/facturacion/conectar');

    // Ventas con documento del período P (las fechas de emisión se mueven a P).
    const b1 = await vender([{ productoId: afecto, cantidad: 1 }], { monto: 11900 });
    const b2 = await vender([{ productoId: afecto, cantidad: 2 }], { monto: 23800 });
    const b3 = await vender([{ productoId: exento, cantidad: 1 }], { monto: 5000 });
    const anulada = await vender([{ productoId: afecto, cantidad: 1 }], { monto: 11900 });
    const factura = await vender([{ productoId: afecto, cantidad: 20 }], { monto: 238000, tipoDocumento: 'factura', clienteId });
    ids.b1 = await documentoDe(b1.id);
    ids.b2 = await documentoDe(b2.id);
    ids.b3 = await documentoDe(b3.id);
    ids.factura = await documentoDe(factura.id);
    ids.facturaVenta = factura.id;
    const anuladaDoc = await documentoDe(anulada.id);
    const dev = await ok('POST', `/ventas/${factura.id}/devoluciones`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Producto dañado', medio: 'transferencia' });
    ids.nc = dev.documento.id;
    const fechas: [string, string][] = [[ids.b1, dia(P, 3)], [ids.b2, dia(P, 4)], [ids.b3, dia(P, 4)], [anuladaDoc, dia(P, 4)], [ids.factura, dia(P, 5)], [ids.nc, dia(P, 6)]];
    for (const [id, f] of fechas) await ctx.db.pg.query(`UPDATE documentos SET fecha_emision = $2, estado = 'aceptado' WHERE id = $1`, [id, f]);
    await ctx.db.pg.query(`UPDATE documentos SET estado = 'anulado' WHERE id = $1`, [anuladaDoc]);
    // Nota de débito por intereses (56): neto 1.000, IVA 190.
    const nd = randomUUID();
    await ctx.db.pg.query(
      `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, vendedor_id, tipo_documento, neto, exento, iva, total, cliente_id, condicion, saldo, estado_cobro, venta_referencia_id, creada_en)
       VALUES ($1,$2,9001,$3,$4,'nota_debito',1000,0,190,1190,$5,'credito',1190,'pendiente',$7,$6::date + interval '12 hours')`,
      [nd, tenantId, sucursalId, usuarioId, clienteId, dia(P, 10), factura.id],
    );
    ids.nd = randomUUID();
    await ctx.db.pg.query(
      `INSERT INTO documentos (id, tenant_id, venta_id, tipo_dte, folio, fecha_emision, monto_total, estado) VALUES ($1,$2,$3,56,1,$4,1190,'aceptado')`,
      [ids.nd, tenantId, nd, dia(P, 10)],
    );

    // Compras.
    const prov = (await ok('POST', '/proveedores', { rut: '96.509.660-4', razonSocial: 'Distribuidora Central S.A.' })).id;
    const prov2 = (await ok('POST', '/proveedores', { rut: '77.111.222-6', razonSocial: 'Ferretería Sur Ltda.' })).id;
    const profesional = (await ok('POST', '/proveedores', { rut: '12.345.678-5', razonSocial: 'Juan Pérez' })).id;
    ids.prov = prov;
    await compra({ tipo: 'factura', folio: 500, fecha: dia(A, 10), neto: 50000, proveedorId: prov });
    ids.cFactura = await compra({ tipo: 'factura', folio: 1000, fecha: dia(P, 2), neto: 100000, proveedorId: prov });
    ids.cNc = await compra({ tipo: 'nota_credito', folio: 50, fecha: dia(P, 8), neto: 10000, proveedorId: prov, referenciaId: ids.cFactura });
    ids.cNd = await compra({ tipo: 'nota_debito', folio: 60, fecha: dia(P, 9), neto: 5000, proveedorId: prov });
    ids.c46 = await compra({ tipo: 'factura_compra', folio: 70, fecha: dia(P, 11), neto: 20000, proveedorId: prov2 });
    ids.cHon = await compra({ tipo: 'boleta_honorarios', folio: 55, fecha: dia(P, 12), neto: 100000, proveedorId: profesional });
    ids.cBoleta = await compra({ tipo: 'boleta', fecha: dia(P, 13), neto: 11900, proveedorId: prov2 });
    ids.cPorRevisar = await compra({ tipo: 'factura', folio: 1001, fecha: dia(P, 14), neto: 30000, proveedorId: prov, aceptar: false });
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  it('libro de ventas: facturas, boletas por día, notas con signo, ventas sin documento y anulados aparte', async () => {
    const l = await ok('GET', `/impuestos/libros/ventas?periodo=${P}`);
    const sec = (clave: string) => l.secciones.find((s: any) => s.clave === clave);
    expect(sec('facturas').documentos).toEqual([
      expect.objectContaining({ id: ids.factura, documentoId: ids.factura, ventaId: ids.facturaVenta, tipoDte: 33, rut: '76086428-5', neto: 200000, iva: 38000, total: 238000 }),
    ]);
    expect(sec('boletas').documentos).toEqual([
      expect.objectContaining({ tipoDte: 39, fecha: dia(P, 3), cantidad: 1, neto: 10000, iva: 1900, total: 11900, folioDesde: expect.any(Number) }),
      expect.objectContaining({ tipoDte: 39, fecha: dia(P, 4), cantidad: 1, neto: 20000, iva: 3800, total: 23800 }),
      expect.objectContaining({ tipoDte: 41, fecha: dia(P, 4), cantidad: 1, exento: 5000, iva: 0, total: 5000 }),
    ]);
    expect(sec('notasCredito').documentos).toEqual([expect.objectContaining({ tipoDte: 61, neto: -10000, iva: -1900, total: -11900 })]);
    expect(sec('notasDebito').documentos).toEqual([expect.objectContaining({ tipoDte: 56, neto: 1000, iva: 190, total: 1190 })]);
    expect(sec('sinDocumento').documentos).toEqual([expect.objectContaining({ tipoDte: 39, folio: null, neto: 10000, iva: 1900, total: 11900, documentoId: null })]);
    expect(sec('excluidos').documentos).toEqual([expect.objectContaining({ tipoDte: 39, estado: 'anulado' })]);
    expect(l.advertencias).toEqual([expect.stringMatching(/^Hay 1 venta sin documento electrónico por \$11\.900/), expect.stringMatching(/anulado/)]);
    // Los totales no cuentan los anulados: 238.000 + 11.900 + 23.800 + 5.000 − 11.900 + 1.190 + 11.900.
    expect(l.totales).toMatchObject({ total: 279890, iva: 43890 });

    const res = await fetch(`${await ctx.app.getUrl()}/api/impuestos/libros/ventas?periodo=${P}&formato=csv`, { headers: { authorization: `Bearer ${t}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/csv/);
    const csv = await res.text();
    expect(csv.replace(/^\uFEFF/, '').split('\r\n')[0]).toBe(
      'Sección;Tipo DTE;Folio;Fecha;RUT;Razón social;Exento;Neto;IVA;IVA no recuperable;Otros impuestos;Retención;Total;Cantidad;Folio desde;Folio hasta',
    );
    expect(csv).toContain('Ventas sin documento electrónico;39;');
  });

  it('libro de compras: solo las aceptadas, por sección, con el IVA no recuperable aparte', async () => {
    const l = await ok('GET', `/impuestos/libros/compras?periodo=${P}`);
    const sec = (clave: string) => l.secciones.find((s: any) => s.clave === clave);
    expect(l.secciones.map((s: any) => s.clave)).toEqual(['facturas', 'facturasCompra', 'honorarios', 'sinCredito']);
    expect(sec('facturas').documentos.map((d: any) => [d.tipoDte, d.folio, d.iva, d.credito])).toEqual([
      [33, 1000, 19000, true], [61, 50, -1900, true], [56, 60, 950, true],
    ]);
    expect(sec('facturas').documentos.some((d: any) => d.id === ids.cPorRevisar)).toBe(false);
    expect(sec('facturasCompra').documentos).toEqual([expect.objectContaining({ tipoDte: 46, iva: 3800, retencion: 3800, credito: true, enlace: `/compras/${ids.c46}` })]);
    expect(sec('honorarios').documentos).toEqual([expect.objectContaining({ folio: 55, exento: 100000, retencion: Math.round(100000 * tasaRetencion(dia(P, 12)) / 100) })]);
    expect(sec('sinCredito').documentos).toEqual([expect.objectContaining({ iva: 0, ivaNoRecuperable: 1900, credito: false })]);
    expect(l.totales.ivaNoRecuperable).toBe(1900);
  });

  describe('F29', () => {
    const retencion = () => Math.round(100000 * tasaRetencion(dia(P, 12)) / 100);
    let f29: any;

    it('el mes anterior deja remanente; sin UTM pasa al 504 sin reajuste y con advertencia', async () => {
      const a = await ok('POST', `/impuestos/f29/${A}/calcular`);
      expect(a).toMatchObject({ periodo: A, estado: 'borrador' });
      expect([m(a.lineas, 537), m(a.lineas, 538), m(a.lineas, 77), m(a.lineas, 89)]).toEqual([9500, 0, 9500, 0]);
      expect(a.advertencias).toContain('Si tenías remanente del mes anterior, ingrésalo');

      const p = await ok('POST', `/impuestos/f29/${P}/calcular`);
      expect(m(p.lineas, 504)).toBe(9500);
      expect(p.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/^Falta la UTM/)]));
    });

    it('con la UTM, el remanente se reajusta y todos los códigos cuadran al peso', async () => {
      await ok('PUT', '/impuestos/utm', { periodo: A, valor: 66000 });
      await ok('PUT', '/impuestos/utm', { periodo: P, valor: 66660 });
      expect((await ok('GET', '/impuestos/utm')).datos).toEqual([{ periodo: P, valor: 66660, fuente: 'manual' }, { periodo: A, valor: 66000, fuente: 'manual' }]);
      f29 = await ok('POST', `/impuestos/f29/${P}/calcular`);
      const l = f29.lineas;
      const esperado: Record<number, number> = {
        // Débitos: factura 38.000; boletas 1.900 + 3.800 + 1.900 (sin documento); ND 190; NC 1.900.
        502: 38000, 111: 7600, 513: 190, 509: 1900, 538: 43890,
        // Créditos: factura 19.000 + factura de compra 3.800; NC 1.900; ND 950; remanente 9.500 × 66.660 / 66.000.
        520: 22800, 525: 0, 528: 1900, 532: 950, 504: 9595, 537: 31445,
        89: 12445, 77: 0,
        // PPM: 200.000 + 10.000 + 20.000 + 5.000 + 10.000 (sin documento) + 1.000 − 10.000.
        563: 236000, 115: 0.25, 62: 590,
        151: retencion(), 39: 3800, 48: 0,
      };
      for (const [codigo, monto] of Object.entries(esperado)) expect([codigo, m(l, Number(codigo))]).toEqual([codigo, monto]);
      expect(m(l, 91)).toBe(12445 + 590 + retencion() + 3800);
      expect(l.find((x: any) => x.codigo === 111)).toMatchObject({ cantidad: 3, codigoCantidad: 110 });
      expect(l.find((x: any) => x.codigo === 520)).toMatchObject({ cantidad: 2, codigoCantidad: 519 });
      expect(l.find((x: any) => x.codigo === null)).toMatchObject({ monto: 1900 });
      expect(f29.advertencias.every((a: unknown) => typeof a === 'string')).toBe(true);
      expect(f29.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/^Hay 1 venta sin documento/), expect.stringMatching(/^Hubo ventas exentas y afectas/)]));
      expect(f29.advertencias.some((a: string) => a.startsWith('Falta la UTM'))).toBe(false);

      // El detalle de una línea trae sus documentos con enlace.
      const det = await ok('GET', `/impuestos/f29/${P}/lineas/502`);
      expect(det.documentos).toEqual([expect.objectContaining({ id: ids.factura, documentoId: ids.factura, tipoDte: 33, monto: 38000, enlace: `/documentos?documento=${ids.factura}` })]);
      const lista = (await ok('GET', '/impuestos/f29')).datos;
      expect(lista).toHaveLength(24);
      expect(lista.find((x: any) => x.periodo === P)).toMatchObject({ estado: 'borrador', ivaDeterminado: 12445, remanente: 0, totalAPagar: m(l, 91) });
      expect(lista.find((x: any) => x.periodo === mesMenos(5))).toMatchObject({ estado: null, totalAPagar: null });
    });

    it('remanente manual: se guarda como línea manual y se mantiene al recalcular', async () => {
      const periodo = mesMenos(3);
      const r = await ok('PUT', `/impuestos/f29/${periodo}/remanente`, { monto: 5000 });
      expect(r.lineas.find((x: any) => x.codigo === 504)).toMatchObject({ monto: 5000, origen: { tipo: 'manual' } });
      expect(m(r.lineas, 77)).toBe(5000);
      expect(r.advertencias).not.toContain('Si tenías remanente del mes anterior, ingrésalo');
      const otra = await ok('POST', `/impuestos/f29/${periodo}/calcular`);
      expect(otra.lineas.find((x: any) => x.codigo === 504)).toMatchObject({ monto: 5000, origen: { tipo: 'manual' } });
    });

    it('presentar congela; no se recalcula (409); el pago crea el asiento cuadrado con la diferencia en multas', async () => {
      const presentada = await ok('POST', `/impuestos/f29/${P}/presentar`, { folio: '123456789', fecha: hoyEnChile() });
      expect(presentada).toMatchObject({ estado: 'presentada', folio: 123456789, presentadaEn: hoyEnChile(), presentadaPor: 'Dueño de Prueba' });
      expect((await http('POST', `/impuestos/f29/${P}/calcular`)).estado).toBe(409);
      expect((await http('POST', `/impuestos/f29/${P}/presentar`, { folio: 1, fecha: hoyEnChile() })).estado).toBe(409);

      const [banco] = (await ok('GET', '/tesoreria/cuentas')).datos;
      const total = m(f29.lineas, 91);
      const pagada = await ok('POST', `/impuestos/f29/${P}/pagar`, { fecha: hoyEnChile(), monto: total + 1000, cuentaTesoreriaId: banco.id });
      expect(pagada).toMatchObject({ estado: 'pagada', montoPagado: total + 1000, asientoId: expect.any(String) });
      const a = await ok('GET', `/contabilidad/asientos/${pagada.asientoId}`);
      const neto = (codigo: string) => a.lineas.filter((x: any) => x.cuenta.codigo === codigo).reduce((s: number, x: any) => s + x.debe - x.haber, 0);
      expect(a).toMatchObject({ origen: 'pago_f29', enlace: { ruta: `/impuestos/f29/${P}` } });
      expect(a.lineas.reduce((s: number, x: any) => s + x.debe - x.haber, 0)).toBe(0);
      expect(neto('2.1.02.001')).toBe(43890);
      expect(neto('1.1.03.001')).toBe(-(43890 - 12445));
      expect(neto('2.1.02.003')).toBe(retencion());
      expect(neto('2.1.02.002')).toBe(3800);
      expect(neto('1.1.03.002')).toBe(590);
      expect(neto('6.1.03.004')).toBe(1000);
      expect(neto('1.1.01.003')).toBe(-(total + 1000));
      expect((await http('POST', `/impuestos/f29/${P}/pagar`, { fecha: hoyEnChile(), monto: total, cuentaTesoreriaId: banco.id })).estado).toBe(409);
    });

    it('rectificar crea un borrador que deja la original rectificada al presentarse', async () => {
      const r = await http('POST', `/impuestos/f29/${P}/rectificar`);
      expect(r.estado).toBe(201);
      expect(r.cuerpo).toMatchObject({ estado: 'borrador', rectificaId: expect.any(String) });
      expect((await http('POST', `/impuestos/f29/${P}/rectificar`)).estado).toBe(409);
      expect((await http('POST', `/impuestos/f29/${P}/calcular`)).estado).toBe(200);
      const nueva = await ok('POST', `/impuestos/f29/${P}/presentar`, { folio: 987654, fecha: hoyEnChile() });
      expect(nueva).toMatchObject({ estado: 'presentada', folio: 987654, rectificaId: r.cuerpo.rectificaId });
      const [original] = (await ctx.db.pg.query<{ estado: string }>(`SELECT estado FROM declaraciones WHERE id = $1`, [r.cuerpo.rectificaId])).rows;
      expect(original.estado).toBe('rectificada');

      // Sin cambios en los montos, el pago de la rectificatoria solo contabiliza lo pagado de más (multas e intereses).
      const [banco] = (await ok('GET', '/tesoreria/cuentas')).datos;
      const pagada = await ok('POST', `/impuestos/f29/${P}/pagar`, { fecha: hoyEnChile(), monto: 2500, cuentaTesoreriaId: banco.id });
      const a = await ok('GET', `/contabilidad/asientos/${pagada.asientoId}`);
      const lineas = a.lineas.map((x: any) => [x.cuenta.codigo, x.debe, x.haber]).sort();
      expect(lineas).toEqual([['1.1.01.003', 0, 2500], ['6.1.03.004', 2500, 0]]);
    });

    it('el banco reconoce el pago del F29, también el de uno rectificado', async () => {
      const [banco] = (await ok('GET', '/tesoreria/cuentas')).datos.filter((c: any) => c.tipo === 'banco');
      const { rows } = await ctx.db.pg.query<{ monto_pagado: string; pagada_en: string }>(`SELECT monto_pagado, pagada_en::text AS pagada_en FROM declaraciones WHERE periodo = $1 AND pagada_en IS NOT NULL AND monto_pagado > 0`, [P]);
      expect(rows).toHaveLength(2);
      for (const p of rows) await ok('POST', `/tesoreria/cuentas/${banco.id}/movimientos`, { fecha: p.pagada_en, glosa: 'PAGO TGR', monto: -Number(p.monto_pagado) });
      await ok('POST', `/tesoreria/cuentas/${banco.id}/calzar`);
      const movs = (await ok('GET', `/tesoreria/cuentas/${banco.id}/movimientos`)).datos.filter((m: any) => m.glosa === 'PAGO TGR');
      for (const m of movs) expect(m.conciliacion).toMatchObject({ regla: 'exacta', referencia: { tipo: 'pago_f29' } });
      expect(new Set(movs.map((m: any) => m.conciliacion.referencia.id)).size).toBe(2);
      expect(movs.map((m: any) => m.conciliacion.referencia.texto).join()).toMatch(/Pago del F29 de .*rectificatorio|rectificatorio.*Pago del F29 de/);
      await ok('POST', '/tesoreria/conciliaciones/confirmar', { ids: movs.map((m: any) => m.conciliacion.id) });
      const informe = await ok('GET', `/tesoreria/cuentas/${banco.id}/conciliacion`);
      expect(informe.libroNoConciliado.filter((x: any) => x.tipo === 'pago_f29')).toEqual([]);
    });

    it('cerrar un período con el F29 sin presentar avisa sin bloquear', async () => {
      const [anio, mes] = A.split('-').map(Number);
      const r = await ok('POST', `/contabilidad/periodos/${anio}/${mes}/cerrar`);
      expect(r.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/no está presentado/)]));
      await ok('POST', `/contabilidad/periodos/${anio}/${mes}/reabrir`, { motivo: 'Prueba de impuestos' });
    });
  });

  describe('RCV', () => {
    const encabezado = ['Nro', 'Tipo Doc', 'Tipo Compra', 'RUT Proveedor', 'Razon Social', 'Folio', 'Fecha Docto', 'Fecha Recepcion', 'Fecha Acuse', 'Monto Exento',
      'Monto Neto', 'Monto IVA Recuperable', 'Monto Iva No Recuperable', 'Codigo IVA No Rec.', 'Monto Total'];
    const fila = (n: number, tipo: number, rut: string, folio: number, neto: number, iva: number) =>
      [String(n), String(tipo), 'Del Giro', rut, 'PROVEEDOR', String(folio), `02/${P.slice(5)}/${P.slice(0, 4)}`, '', '', '0', String(neto), String(iva), '0', '', String(neto + iva)];

    it('cuadra las compras: coincidentes, solo SII, solo ERP, montos distintos y una por revisar', async () => {
      const r = await http('POST', '/impuestos/rcv/compras', {
        periodo: P, nombreArchivo: 'RCV_COMPRA_REGISTRO.csv',
        filas: [
          encabezado,
          fila(1, 33, '96509660-4', 1000, 100000, 19000),
          fila(2, 61, '96509660-4', 50, 11000, 2090),
          fila(3, 33, '96509660-4', 1001, 30000, 5700),
          fila(4, 33, '77111222-6', 999, 40000, 7600),
        ],
      });
      expect(r.estado).toBe(201);
      expect(r.cuerpo).toMatchObject({ filas: 5, documentos: 4, faltantes: [], advertencias: [] });
      const c = r.cuerpo.cuadratura;
      expect(c.resumen).toMatchObject({ coinciden: 1, soloSii: 1, soloErp: 2, distintos: 2 });
      expect(c.soloSii).toEqual([expect.objectContaining({ folio: 999, mensaje: expect.stringMatching(/^Factura que el SII tiene y tú no registraste/) })]);
      expect(c.soloErp.map((d: any) => d.tipoDte).sort()).toEqual([46, 56]);
      const nc = c.distintos.find((d: any) => d.erp.tipoDte === 61);
      expect(nc.diferencias).toEqual(expect.arrayContaining([{ campo: 'neto', sii: 11000, erp: 10000 }]));
      const porRevisar = c.distintos.find((d: any) => d.erp.id === ids.cPorRevisar);
      expect(porRevisar).toMatchObject({ mensaje: 'Acéptala o recházala antes de 8 días desde su recepción', diferencias: [{ campo: 'estado', sii: 'registro', erp: 'por_revisar' }] });

      const ultima = await ok('GET', `/impuestos/rcv/compras?periodo=${P}`);
      expect(ultima).toMatchObject({ importacion: { nombreArchivo: 'RCV_COMPRA_REGISTRO.csv', filas: 4 }, resultado: { resumen: { coinciden: 1 } } });
    });

    it('reimportar reemplaza, y recuadrar ve los cambios de ERP-IA', async () => {
      await ok('POST', '/impuestos/rcv/compras', { periodo: P, nombreArchivo: 'RCV_2.csv', filas: [encabezado, fila(1, 33, '96509660-4', 1000, 100000, 19000)] });
      const [{ n }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM rcv_documentos WHERE tenant_id = $1 AND tipo = 'compras' AND periodo = $2`, [tenantId, P])).rows;
      expect(n).toBe(1);
      const antes = await ok('GET', `/impuestos/rcv/compras?periodo=${P}`);
      expect(antes.resultado.resumen).toMatchObject({ coinciden: 1, soloSii: 0, soloErp: 4 });
      const r = await http('POST', `/impuestos/rcv/compras/cuadrar?periodo=${P}`);
      expect(r.estado).toBe(200);
      expect((await http('POST', `/impuestos/rcv/compras/cuadrar?periodo=${mesMenos(6)}`)).estado).toBe(409);
      expect((await http('GET', `/impuestos/rcv/ventas?periodo=${mesMenos(6)}`)).cuerpo ?? null).toBeNull();
    });

    it('cuadra las ventas con el resumen de boletas del RCV', async () => {
      const r = await ok('POST', '/impuestos/rcv/ventas', {
        periodo: P, nombreArchivo: 'RCV_VENTA.csv',
        filas: [
          ['Nro', 'Tipo Doc', 'Tipo Venta', 'Rut cliente', 'Razon Social', 'Folio', 'Fecha Docto', 'Monto Exento', 'Monto Neto', 'Monto IVA', 'Monto total', 'Total Documentos'],
          ['1', '33', 'Del Giro', '76086428-5', 'CLIENTE EMPRESA SPA', String((await ctx.db.pg.query<{ folio: number }>(`SELECT folio FROM documentos WHERE id = $1`, [ids.factura])).rows[0].folio), `05/${P.slice(5)}/${P.slice(0, 4)}`, '0', '200000', '38000', '238000', ''],
          ['2', '39', '', '', '', '', '', '0', '30000', '5700', '35700', '2'],
          ['3', '41', '', '', '', '', '', '5000', '0', '0', '5000', '1'],
        ],
      });
      const c = r.cuadratura;
      expect(c.resumen).toMatchObject({ coinciden: 1, soloSii: 0 });
      expect(c.soloErp.map((d: any) => d.tipoDte).sort()).toEqual([56, 61]);
      expect(c.boletas).toEqual([
        { tipoDte: 39, dia: null, sii: { cantidad: 2, total: 35700 }, erp: { cantidad: 2, total: 35700 } },
        { tipoDte: 41, dia: null, sii: { cantidad: 1, total: 5000 }, erp: { cantidad: 1, total: 5000 } },
      ]);
    });
  });

  describe('honorarios recibidos', () => {
    const H = mesMenos(4);
    const encabezado = ['N° Boleta', 'Estado', 'Fecha', 'Rut Emisor', 'Nombre Emisor', 'Soc. Prof.', 'Brutos', 'Retenido', 'Pagado'];
    const f = `10/${H.slice(5)}/${H.slice(0, 4)}`;

    it('crea la compra aceptada con la retención del archivo y su asiento, sin duplicar al reimportar', async () => {
      const ret = Math.round(200000 * tasaRetencion(`${H}-10`) / 100);
      const r = await http('POST', '/impuestos/honorarios', {
        nombreArchivo: 'honorarios.xlsx',
        filas: [
          ['Boletas de honorarios electrónicas recibidas'],
          encabezado,
          ['101', 'VIGENTE', f, '15.555.555-6', 'Ana Contreras', 'NO', '200.000', String(ret), String(200000 - ret)],
          ['102', 'VIGENTE', f, '15555555-6', 'Ana Contreras', 'SI', '50.000', '0', '50.000'],
        ],
      });
      expect(r.estado).toBe(201);
      expect(r.cuerpo).toMatchObject({ filas: 2, nuevas: 2, existentes: 0, distintas: [], anuladas: [], ignoradas: [] });
      const lista = (await ok('GET', `/impuestos/honorarios?periodo=${H}`)).datos;
      expect(lista.map((x: any) => [x.folio, x.bruto, x.retencion, x.estado])).toEqual([[101, 200000, ret, 'aceptada'], [102, 50000, 0, 'aceptada']]);
      const asientos = (await ok('GET', '/contabilidad/asientos?origen=compra&limite=200')).datos as any[];
      for (const h of lista) expect(asientos.some((a) => a.origenId === h.id && a.vigente)).toBe(true);

      const otra = await ok('POST', '/impuestos/honorarios', {
        nombreArchivo: 'honorarios-2.xlsx',
        filas: [
          encabezado,
          ['101', 'VIGENTE', f, '15555555-6', 'Ana Contreras', 'NO', '200.000', String(ret), String(200000 - ret)],
          ['102', 'ANULADA', f, '15555555-6', 'Ana Contreras', 'SI', '50.000', '0', '50.000'],
          ['55', 'VIGENTE', `12/${P.slice(5)}/${P.slice(0, 4)}`, '12345678-5', 'Juan Pérez', 'NO', '100.000', '1', '99.999'],
        ],
      });
      expect(otra).toMatchObject({ filas: 3, nuevas: 0, existentes: 2 });
      expect(otra.anuladas).toEqual([expect.objectContaining({ folio: 102, nombre: 'Ana Contreras', compraId: lista[1].id, mensaje: 'Está anulada en el SII; anúlala en Compras' })]);
      expect(otra.distintas).toEqual([
        expect.objectContaining({ folio: 55, compraId: ids.cHon, mensaje: expect.any(String), diferencias: [{ campo: 'retencion', archivo: 1, erp: Math.round(100000 * tasaRetencion(dia(P, 12)) / 100) }] }),
      ]);
      expect((await ok('GET', `/impuestos/honorarios?periodo=${H}`)).datos).toHaveLength(2);
    });
  });

  it('libro electrónico: la generación llama a la API_SII falsa con el período', async () => {
    const v = await http('POST', '/impuestos/libros/ventas/generar', { periodo: P });
    expect(v.estado).toBe(201);
    expect(v.cuerpo).toEqual({ libroId: expect.any(String), estado: 'generado' });
    const c = await ok('POST', '/impuestos/libros/compras/generar', { periodo: P, enviar: true });
    expect(c.estado).toBe('REC');
    const [lv, lc] = falsa.libros.slice(-2);
    expect(lv).toMatchObject({ id: v.cuerpo.libroId, tipoOperacion: 'VENTA', periodo: P });
    expect(lc).toMatchObject({ tipoOperacion: 'COMPRA', periodo: P });
    expect(lc.cuerpo.documentos.map((d: any) => d.tipoDoc).sort()).toEqual([33, 46, 56, 61]);
    expect(lc.cuerpo.documentos.find((d: any) => d.tipoDoc === 46)).toMatchObject({ montoNeto: 20000, montoIva: 3800, ivaRetenidoTotal: 3800, rutProveedor: '77111222-6' });
  });

  describe('otra empresa', () => {
    let otra: Awaited<ReturnType<typeof registrarEmpresa>>;
    beforeAll(async () => {
      otra = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Sin Facturación SpA', rubro: 'ferreteria' });
    });

    it('sin facturación activa, el libro electrónico responde 409', async () => {
      const r = await http('POST', '/impuestos/libros/ventas/generar', { periodo: P }, otra.tokens.accessToken);
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toMatch(/facturación electrónica no está activa/);
    });

    it('el trabajo del día 1 crea el borrador del mes anterior de una empresa con compras', async () => {
      const ot = otra.tokens.accessToken;
      const suc = (await http('GET', '/sucursales', undefined, ot)).cuerpo[0].id;
      const cat = (await http('GET', '/categorias-gasto', undefined, ot)).cuerpo.find((c: any) => c.nombre === 'Otros gastos').id;
      const prov = (await http('POST', '/proveedores', { rut: '96.509.660-4', razonSocial: 'Distribuidora' }, ot)).cuerpo.id;
      const c = await http('POST', '/compras', {
        proveedorId: prov, tipo: 'factura', folio: 1, fechaEmision: dia(P, 5), sucursalId: suc, lineas: [{ descripcion: 'X', categoriaGastoId: cat, cantidad: 1, costoUnitario: 10000 }],
      }, ot);
      await http('POST', `/compras/${c.cuerpo.id}/aceptar`, {}, ot);
      expect((await http('PUT', '/impuestos/configuracion', { regimenTributario: 'pro_pyme_transparente', tasaPpm: 0.125 }, ot)).cuerpo).toEqual({
        regimenTributario: 'pro_pyme_transparente', tasaPpm: 0.125,
      });
      expect((await http('GET', `/impuestos/f29/${P}`, undefined, ot)).estado).toBe(404);
      const [job] = (await ctx.db.pg.query<{ id: string; ejecutar_en: Date }>(`SELECT id, ejecutar_en FROM jobs WHERE tenant_id = $1 AND tipo = 'impuestos.f29' AND estado = 'pendiente'`, [otra.tenantId])).rows;
      expect(job.ejecutar_en.toISOString()).toBe(proximoDia1().toISOString());
      await ctx.db.pg.query(`UPDATE jobs SET estado = 'hecho' WHERE estado = 'pendiente' AND id <> $1`, [job.id]);
      await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() - interval '1 second' WHERE id = $1`, [job.id]);
      await ctx.worker.procesarPendientes();
      const f = await http('GET', `/impuestos/f29/${P}`, undefined, ot);
      expect(f.estado).toBe(200);
      expect(f.cuerpo).toMatchObject({ estado: 'borrador' });
      expect(m(f.cuerpo.lineas, 520)).toBe(1900);
      expect(m(f.cuerpo.lineas, 115)).toBe(0.125);
      // Queda programado para el próximo día 1.
      const [despues] = (await ctx.db.pg.query<{ estado: string; ejecutar_en: Date }>(`SELECT estado, ejecutar_en FROM jobs WHERE id = $1`, [job.id])).rows;
      expect(despues.estado).toBe('pendiente');
      expect(despues.ejecutar_en.getTime()).toBeGreaterThan(Date.now());
    });

    it('la RLS aísla las declaraciones y el RCV', async () => {
      const contar = (tenant: string, tabla: string) => ctx.db.tx(tenant, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla}`)).then((r) => r[0].n);
      expect(await contar(otra.tenantId, 'rcv_documentos')).toBe(0);
      expect(await contar(tenantId, 'rcv_documentos')).toBeGreaterThan(0);
      const propias = await contar(otra.tenantId, 'declaraciones');
      const [{ n: total }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM declaraciones`)).rows;
      expect(propias).toBe(1);
      expect(total).toBeGreaterThan(propias);
      await expect(
        ctx.db.tx(otra.tenantId, (q) => q(`INSERT INTO rcv_importaciones (tenant_id, tipo, periodo, nombre_archivo, filas) VALUES ($1,'compras',$2,'x',0)`, [tenantId, P])),
      ).rejects.toThrow(/row-level security/);
      expect((await http('GET', `/impuestos/rcv/compras?periodo=${P}`, undefined, otra.tokens.accessToken)).cuerpo ?? null).toBeNull();
    });
  });

  it('permisos: sin impuestos.ver, 403; el contador gestiona y el encargado solo ve', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await http('GET', '/impuestos/f29', undefined, cajero.tokens.accessToken)).estado).toBe(403);
    expect((await http('GET', `/impuestos/libros/ventas?periodo=${P}`, undefined, cajero.tokens.accessToken)).estado).toBe(403);
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    expect((await http('GET', '/impuestos/f29', undefined, encargado.tokens.accessToken)).estado).toBe(200);
    expect((await http('POST', `/impuestos/f29/${mesMenos(7)}/calcular`, undefined, encargado.tokens.accessToken)).estado).toBe(403);
    const contador = await invitar(ctx, t, { rol: 'Contador' });
    expect((await http('POST', `/impuestos/f29/${mesMenos(7)}/calcular`, undefined, contador.tokens.accessToken)).estado).toBe(200);
  });
});
