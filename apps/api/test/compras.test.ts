import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leerDetalleDte } from '../src/compras/dte-xml';
import { totalesCompra } from '../src/compras/compras.service';
import { tasaRetencion, TRIBUTARIOS } from './tributarios';
import { crearApiSiiFalsa, xmlRecibido } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('compras y proveedores (hito C1)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let rutEmpresa: string;
  let sucursalId: string;
  let bebida: string;
  let agua: string;
  let categorias: { id: string; nombre: string }[];
  const stockDe = async (productoId: string) => {
    const r = await ctx.http('GET', `/productos/${productoId}`, { token: t });
    return r.cuerpo;
  };

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket Compras SpA', rubro: 'minimarket' });
    t = d.tokens.accessToken;
    rutEmpresa = d.yo.empresa.rut;
    sucursalId = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo[0].id;
    bebida = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Bebida cola 1,5 L', precio: 1990, codigosBarra: ['7801610001196'] } })).cuerpo.id;
    agua = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Agua mineral 1,6 L', precio: 990 } })).cuerpo.id;
    categorias = (await ctx.http('GET', '/categorias-gasto', { token: t })).cuerpo;
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Minimarket' } });
    await ctx.http('PUT', '/facturacion/datos', {
      token: t,
      cuerpo: { direccion: 'Calle 1', comuna: 'Curicó', ciudad: 'Curicó', actecos: [471100], resolucionNumero: 0, resolucionFecha: '2026-12-01' },
    });
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  it('calcula los totales de cada tipo de documento', () => {
    expect(totalesCompra('factura', '2026-12-01', [{ cantidad: 2, costoUnitario: 1000, exento: false }, { cantidad: 1, costoUnitario: 500, exento: true }], TRIBUTARIOS)).toMatchObject({
      neto: 2000, exento: 500, iva: 380, total: 2880, retencion: 0,
    });
    // Boleta: el IVA va incluido y no da crédito fiscal.
    expect(totalesCompra('boleta', '2026-12-01', [{ cantidad: 1, costoUnitario: 11900, exento: false }], TRIBUTARIOS)).toMatchObject({ neto: 10000, iva: 1900, ivaNoRecuperable: 1900, total: 11900 });
    // Honorarios 2026: retención de 15,25 % sobre el bruto.
    expect(tasaRetencion('2026-05-01')).toBe(15.25);
    expect(tasaRetencion('2027-01-15')).toBe(16);
    expect(totalesCompra('boleta_honorarios', '2026-12-01', [{ cantidad: 1, costoUnitario: 100000, exento: false }], TRIBUTARIOS)).toMatchObject({ exento: 100000, retencion: 15250, total: 100000 });
    // Factura de compra (46): el comprador retiene el IVA completo.
    expect(totalesCompra('factura_compra', '2026-12-01', [{ cantidad: 10, costoUnitario: 1000, exento: false }], TRIBUTARIOS)).toMatchObject({ iva: 1900, retencion: 1900 });
  });

  it('lee el detalle del XML del SII sin aceptar DTD ni entidades externas', () => {
    const xml = xmlRecibido({
      id: 'x', empresa: '1-9', tipoDte: 61, folio: 7, rutEmisor: '1-9', razonSocialEmisor: 'A & B', fechaEmision: '2026-12-01', montoNeto: 0, montoExento: 0, iva: 0,
      montoTotal: 0, estadoComercial: 'pendiente', plazoReclamoHasta: '2026-12-09', acuseReciboMercaderias: false, glosa: null,
      lineas: [{ nombre: 'Jabón "Suave" & <grande>', codigo: 'J-1', cantidad: 3, precio: 1250.5 }], referencia: { tipoDte: 33, folio: 99 },
    });
    expect(leerDetalleDte(xml)).toEqual({
      lineas: [{ descripcion: 'Jabón "Suave" & <grande>', codigo: 'J-1', cantidad: 3, precio: 1250.5, monto: 3752, exento: false, codigoImpuesto: null, unidad: null }],
      vencimiento: null,
      referencias: [{ tipoDte: 33, folio: 99 }],
    });
    expect(() => leerDetalleDte('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><Documento>&a;</Documento>')).toThrow(/DTD/);
  });

  it('registra proveedores con RUT validado y sin duplicarlos', async () => {
    const malo = await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '12.345.678-9', razonSocial: 'Mal RUT' } });
    expect(malo.estado).toBe(400);
    const r = await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '76.086.428-5', razonSocial: 'Fletes del Sur Ltda.', diasCredito: 15 } });
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ rut: '76086428-5', diasCredito: 15, activo: true });
    expect((await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '76086428-5', razonSocial: 'Otra' } })).estado).toBe(409);
  });

  it('trae del SII las facturas de proveedores, crea al proveedor y reconoce los productos por su código', async () => {
    falsa.recibir({
      empresa: rutEmpresa, folio: 18231, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.',
      lineas: [
        { nombre: 'BEBIDA COLA 1,5 LT X 6', codigo: '7801610001196', cantidad: 4, precio: 5400 },
        { nombre: 'AGUA MINERAL 1,6 LT X 6', codigo: 'AGM16', cantidad: 2, precio: 2700 },
      ],
    });
    const s = await ctx.http('POST', '/compras/sincronizar', { token: t });
    expect(s.estado).toBe(200);
    expect(s.cuerpo).toMatchObject({ nuevos: 1 });
    // Sincronizar de nuevo no duplica.
    expect((await ctx.http('POST', '/compras/sincronizar', { token: t })).cuerpo).toMatchObject({ nuevos: 0 });

    const lista = await ctx.http('GET', '/compras?estado=por_revisar', { token: t });
    expect(lista.cuerpo).toHaveLength(1);
    const doc = (await ctx.http('GET', `/compras/${lista.cuerpo[0].id}`, { token: t })).cuerpo;
    expect(doc).toMatchObject({ tipo: 'factura', folio: 18231, neto: 27000, iva: 5130, total: 32130, origen: 'api_sii', estadoSii: 'pendiente', proveedor: { rut: '96509660-4' } });
    expect(doc.lineas[0]).toMatchObject({ codigo: '7801610001196', productoId: bebida, cantidad: 4 });
    expect(doc.lineas[1]).toMatchObject({ codigo: 'AGM16', productoId: null });

    // Sin clasificar todas las líneas no se puede aceptar.
    expect((await ctx.http('POST', `/compras/${doc.id}/aceptar`, { token: t, cuerpo: {} })).estado).toBe(400);
  });

  it('clasifica, aprende el código del proveedor y al aceptar ingresa el stock con su costo y avisa al SII', async () => {
    const [doc] = (await ctx.http('GET', '/compras?estado=por_revisar', { token: t })).cuerpo;
    const detalle = (await ctx.http('GET', `/compras/${doc.id}`, { token: t })).cuerpo;
    // Cada línea es un pack de 6: el factor convierte a unidades del producto.
    const lineas = detalle.lineas.map((l: any, i: number) => ({
      descripcion: l.descripcion, productoId: i === 0 ? bebida : agua, cantidad: l.cantidad, factor: 6, costoUnitario: l.costoUnitario, exento: l.exento,
    }));
    const clasificado = await ctx.http('PATCH', `/compras/${doc.id}`, { token: t, cuerpo: { lineas } });
    expect(clasificado.estado).toBe(200);
    // Un documento del SII no cambia sus montos.
    expect(clasificado.cuerpo.total).toBe(32130);

    const aceptado = await ctx.http('POST', `/compras/${doc.id}/aceptar`, { token: t, cuerpo: {} });
    expect(aceptado.estado).toBe(200);
    expect(aceptado.cuerpo).toMatchObject({ estado: 'aceptada', estadoSii: 'aceptado', saldo: 32130 });
    expect(falsa.recibidos.find((r) => r.folio === 18231)!.estadoComercial).toBe('aceptado');

    const b = await stockDe(bebida);
    expect(b.stock).toBe(24);
    // 4 packs a $5.400 neto = $900 la unidad.
    expect(Number(b.costoPromedio)).toBe(900);

    // La próxima factura del mismo proveedor reconoce el agua por lo aprendido.
    falsa.recibir({ empresa: rutEmpresa, folio: 18300, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.', lineas: [{ nombre: 'AGUA', codigo: 'AGM16', cantidad: 1, precio: 2700 }] });
    await ctx.http('POST', '/compras/sincronizar', { token: t });
    const nueva = (await ctx.http('GET', '/compras?buscar=18300', { token: t })).cuerpo[0];
    const nd = (await ctx.http('GET', `/compras/${nueva.id}`, { token: t })).cuerpo;
    expect(nd.lineas[0]).toMatchObject({ productoId: agua, factor: 6 });
  });

  it('una nota de crédito del SII se asocia a su factura y rebaja el saldo', async () => {
    falsa.recibir({
      empresa: rutEmpresa, tipoDte: 61, folio: 1204, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.',
      lineas: [{ nombre: 'Descuento por volumen', cantidad: 1, precio: 3000 }], referencia: { tipoDte: 33, folio: 18231 },
    });
    await ctx.http('POST', '/compras/sincronizar', { token: t });
    const nc = (await ctx.http('GET', '/compras?buscar=1204', { token: t })).cuerpo[0];
    expect(nc).toMatchObject({ tipo: 'nota_credito', total: 3570 });
    const gasto = categorias.find((c) => c.nombre === 'Otros gastos')!.id;
    const det = (await ctx.http('GET', `/compras/${nc.id}`, { token: t })).cuerpo;
    expect(det.referencia).toMatchObject({ folio: 18231 });
    await ctx.http('PATCH', `/compras/${nc.id}`, { token: t, cuerpo: { lineas: det.lineas.map((l: any) => ({ ...l, productoId: null, categoriaGastoId: gasto })) } });
    expect((await ctx.http('POST', `/compras/${nc.id}/aceptar`, { token: t, cuerpo: {} })).estado).toBe(200);
    const factura = (await ctx.http('GET', '/compras?buscar=18231', { token: t })).cuerpo.find((c: any) => c.tipo === 'factura');
    expect(factura.saldo).toBe(32130 - 3570);
  });

  it('reclama un documento dentro del plazo y no después', async () => {
    falsa.recibir({ empresa: rutEmpresa, folio: 900, rutEmisor: '76086428-5', razonSocialEmisor: 'Fletes del Sur Ltda.', lineas: [{ nombre: 'Flete no solicitado', cantidad: 1, precio: 50000 }] });
    falsa.recibir({ empresa: rutEmpresa, folio: 901, rutEmisor: '76086428-5', razonSocialEmisor: 'Fletes del Sur Ltda.', diasPlazo: -1, lineas: [{ nombre: 'Flete antiguo', cantidad: 1, precio: 40000 }] });
    await ctx.http('POST', '/compras/sincronizar', { token: t });
    const [d900] = (await ctx.http('GET', '/compras?buscar=900', { token: t })).cuerpo;
    const r = await ctx.http('POST', `/compras/${d900.id}/reclamar`, { token: t, cuerpo: { glosa: 'No solicitamos este servicio' } });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toMatchObject({ estado: 'reclamada', estadoSii: 'rechazado', saldo: 0 });
    expect(falsa.recibidos.find((x) => x.folio === 900)!.estadoComercial).toBe('rechazado');

    const [d901] = (await ctx.http('GET', '/compras?buscar=901', { token: t })).cuerpo;
    const tarde = await ctx.http('POST', `/compras/${d901.id}/reclamar`, { token: t, cuerpo: { glosa: 'Muy tarde' } });
    expect(tarde.estado).toBe(409);
    // Vencido el plazo, aceptarlo no avisa al SII (ya está aceptado tácitamente). Sin líneas clasificadas se indica la categoría.
    const fletes = categorias.find((c) => c.nombre === 'Transporte y fletes')!.id;
    const det = (await ctx.http('GET', `/compras/${d901.id}`, { token: t })).cuerpo;
    await ctx.http('PATCH', `/compras/${d901.id}`, { token: t, cuerpo: { lineas: det.lineas.map((l: any) => ({ ...l, categoriaGastoId: fletes })) } });
    const ok = await ctx.http('POST', `/compras/${d901.id}/aceptar`, { token: t, cuerpo: {} });
    expect(ok.cuerpo).toMatchObject({ estado: 'aceptada', estadoSii: 'pendiente' });
  });

  it('registra a mano una boleta de honorarios con su retención: al proveedor se le debe el líquido', async () => {
    const prov = await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '11.111.111-1', razonSocial: 'Contadora Independiente' } });
    const honorarios = categorias.find((c) => c.nombre === 'Honorarios')!.id;
    const r = await ctx.http('POST', '/compras', {
      token: t,
      cuerpo: {
        proveedorId: prov.cuerpo.id, tipo: 'boleta_honorarios', folio: 45, fechaEmision: '2026-12-01', sucursalId,
        lineas: [{ descripcion: 'Asesoría contable noviembre', categoriaGastoId: honorarios, cantidad: 1, costoUnitario: 200000 }],
      },
    });
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ total: 200000, retencion: 30500, estado: 'por_revisar' });
    // Vence según los días de crédito del proveedor (30 por defecto).
    expect(r.cuerpo.fechaVencimiento).toBe('2026-12-31');
    const a = await ctx.http('POST', `/compras/${r.cuerpo.id}/aceptar`, { token: t, cuerpo: {} });
    expect(a.cuerpo.saldo).toBe(169500);
    // El mismo documento no se registra dos veces.
    const repetida = await ctx.http('POST', '/compras', {
      token: t,
      cuerpo: { proveedorId: prov.cuerpo.id, tipo: 'boleta_honorarios', folio: 45, fechaEmision: '2026-12-01', sucursalId, lineas: [{ descripcion: 'x', categoriaGastoId: honorarios, cantidad: 1, costoUnitario: 1 }] },
    });
    expect(repetida.estado).toBe(409);
  });

  it('orden de compra: el bodeguero la pide, el dueño la aprueba, se recibe en partes y la factura se cruza sin duplicar stock', async () => {
    const bodega = await invitar(ctx, t, { rol: 'Bodega' });
    const tb = bodega.tokens.accessToken;
    const prov = (await ctx.http('GET', '/proveedores?buscar=Distribuidora', { token: t })).cuerpo[0];
    // Bodega no puede crear órdenes (solo ver compras e ingresar stock).
    expect((await ctx.http('POST', '/ordenes-compra', { token: tb, cuerpo: { proveedorId: prov.id, sucursalId, lineas: [{ productoId: agua, cantidad: 12, costoUnitario: 450 }] } })).estado).toBe(403);

    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const te = encargado.tokens.accessToken;
    const oc = await ctx.http('POST', '/ordenes-compra', { token: te, cuerpo: { proveedorId: prov.id, sucursalId, lineas: [{ productoId: agua, cantidad: 12, costoUnitario: 450 }] } });
    expect(oc.estado).toBe(201);
    expect(oc.cuerpo).toMatchObject({ numero: 1, estado: 'por_aprobar', neto: 5400 });
    // Sin aprobar no se recibe.
    expect((await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/recepciones`, { token: tb, cuerpo: { lineas: [{ productoId: agua, cantidad: 6 }] } })).estado).toBe(409);
    expect((await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/aprobar`, { token: te })).estado).toBe(403);
    expect((await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/aprobar`, { token: t })).cuerpo.estado).toBe('aprobada');

    const antes = Number((await stockDe(agua)).stock);
    const r1 = await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/recepciones`, { token: tb, cuerpo: { documento: 'Guía 77', lineas: [{ productoId: agua, cantidad: 6 }] } });
    expect(r1.estado).toBe(200);
    expect(r1.cuerpo.estado).toBe('recibida_parcial');
    const r2 = await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/recepciones`, { token: tb, cuerpo: { lineas: [{ productoId: agua, cantidad: 6 }] } });
    expect(r2.cuerpo.estado).toBe('recibida');
    const despues = Number((await stockDe(agua)).stock);
    expect(despues - antes).toBe(12);

    // La factura llega con un costo 5 % mayor: el cruce lo marca, y al aceptarla el stock no entra de nuevo.
    falsa.recibir({ empresa: rutEmpresa, folio: 18400, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.', lineas: [{ nombre: 'AGUA', codigo: 'AGM16', cantidad: 2, precio: 2835 }] });
    await ctx.http('POST', '/compras/sincronizar', { token: t });
    const f = (await ctx.http('GET', '/compras?buscar=18400', { token: t })).cuerpo[0];
    const det = (await ctx.http('GET', `/compras/${f.id}`, { token: t })).cuerpo;
    const con = await ctx.http('PATCH', `/compras/${f.id}`, { token: t, cuerpo: { lineas: det.lineas, ordenCompraId: oc.cuerpo.id } });
    expect(con.cuerpo.cruce).toMatchObject({ conRecepciones: true, cuadra: false });
    expect(con.cuerpo.cruce.lineas[0]).toMatchObject({ pedido: 12, recibido: 12, facturado: 12 });
    expect(con.cuerpo.cruce.lineas[0].avisos).toContain('El costo difiere de la orden en más de un 2 %');
    await ctx.http('POST', `/compras/${f.id}/aceptar`, { token: t, cuerpo: {} });
    expect(Number((await stockDe(agua)).stock)).toBe(despues);
  });

  it('cuentas por pagar: antigüedad por proveedor, pagos parciales y masivos, sin pagar de más', async () => {
    const resumen = await ctx.http('GET', '/cuentas-por-pagar', { token: t });
    expect(resumen.estado).toBe(200);
    const dist = resumen.cuerpo.proveedores.find((p: any) => p.proveedor.rut === '96509660-4');
    expect(dist.saldo).toBeGreaterThan(0);
    const pendientes = (await ctx.http('GET', `/cuentas-por-pagar/${dist.proveedor.id}`, { token: t })).cuerpo.filter((c: any) => c.saldo > 0);
    const factura = pendientes.find((c: any) => c.folio === 18231);
    expect(factura.saldo).toBe(28560);

    // El encargado no paga.
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const cuerpo = { proveedorId: dist.proveedor.id, fecha: '2026-12-05', medio: 'transferencia', referencia: 'TEF 123', aplicaciones: [{ compraId: factura.id, monto: 10000 }] };
    expect((await ctx.http('POST', '/pagos-proveedores', { token: encargado.tokens.accessToken, cuerpo })).estado).toBe(403);

    const pago = await ctx.http('POST', '/pagos-proveedores', { token: t, cuerpo });
    expect(pago.estado).toBe(201);
    expect(pago.cuerpo).toMatchObject({ numero: 1, monto: 10000 });
    expect((await ctx.http('GET', `/compras/${factura.id}`, { token: t })).cuerpo.saldo).toBe(18560);

    const demasiado = await ctx.http('POST', '/pagos-proveedores', { token: t, cuerpo: { ...cuerpo, aplicaciones: [{ compraId: factura.id, monto: 18561 }] } });
    expect(demasiado.estado).toBe(400);

    // Pago masivo: salda todo lo pendiente del proveedor.
    const todo = (await ctx.http('GET', `/cuentas-por-pagar/${dist.proveedor.id}`, { token: t })).cuerpo.filter((c: any) => c.saldo > 0);
    const masivo = await ctx.http('POST', '/pagos-proveedores', { token: t, cuerpo: { ...cuerpo, aplicaciones: todo.map((c: any) => ({ compraId: c.id, monto: c.saldo })) } });
    expect(masivo.estado).toBe(201);
    const fin = (await ctx.http('GET', '/cuentas-por-pagar', { token: t })).cuerpo.proveedores.find((p: any) => p.proveedor.rut === '96509660-4');
    expect(fin?.saldo ?? 0).toBe(0);

    // Anular un pago devuelve la deuda.
    const anulado = await ctx.http('POST', `/pagos-proveedores/${pago.cuerpo.id}/anular`, { token: t, cuerpo: { motivo: 'Transferencia rechazada' } });
    expect(anulado.cuerpo.estado).toBe('anulado');
    expect((await ctx.http('GET', `/compras/${factura.id}`, { token: t })).cuerpo.saldo).toBe(10000);
  });

  it('una compra a mano de mercadería ingresa el stock al aceptarse y se revierte al anularla', async () => {
    const prov = await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '77.777.777-7', razonSocial: 'Almacén Mayorista' } });
    const antes = Number((await stockDe(bebida)).stock);
    const c = await ctx.http('POST', '/compras', {
      token: t,
      cuerpo: { proveedorId: prov.cuerpo.id, tipo: 'boleta', folio: 3311, fechaEmision: '2026-12-02', sucursalId, lineas: [{ descripcion: 'Bebida cola', productoId: bebida, cantidad: 10, costoUnitario: 1190 }] },
    });
    expect(c.cuerpo).toMatchObject({ neto: 10000, iva: 1900, ivaNoRecuperable: 1900, total: 11900 });
    await ctx.http('POST', `/compras/${c.cuerpo.id}/aceptar`, { token: t, cuerpo: {} });
    expect(Number((await stockDe(bebida)).stock)).toBe(antes + 10);
    const a = await ctx.http('POST', `/compras/${c.cuerpo.id}/anular`, { token: t });
    expect(a.cuerpo.estado).toBe('anulada');
    expect(Number((await stockDe(bebida)).stock)).toBe(antes);
  });

  it('regla por monto: bajo el límite del día la orden queda aprobada sola; la suma cuenta y lo anulado no', async () => {
    const te = (await invitar(ctx, t, { rol: 'Encargado' })).tokens.accessToken;
    const [prov] = (await ctx.http('GET', '/proveedores?buscar=Distribuidora', { token: t })).cuerpo;
    const pedir = (costoUnitario: number, token = te) =>
      ctx.http('POST', '/ordenes-compra', { token, cuerpo: { proveedorId: prov.id, sucursalId, lineas: [{ productoId: agua, cantidad: 10, costoUnitario }] } });
    const regla = (monto: number, token = t) => ctx.http('PATCH', '/empresa', { token, cuerpo: { compraSinAprobacion: monto } });

    expect((await pedir(1)).cuerpo).toMatchObject({ estado: 'por_aprobar', motivoPorAprobar: null });
    expect((await regla(100_000)).cuerpo).toMatchObject({ compraSinAprobacion: 100_000 });
    expect((await regla(-1)).estado).toBe(400);

    const a = await pedir(6000);
    expect(a.cuerpo).toMatchObject({ estado: 'aprobada', aprobadaPor: null, aprobadaPorRegla: true, motivoPorAprobar: null });
    expect(a.cuerpo.aprobadaEn).not.toBeNull();
    // Cada una cabe, las dos no: ni partiendo la compra ni a la vez.
    const dos = await Promise.all([pedir(3000), pedir(3000)]);
    expect(dos.map((x) => x.cuerpo.estado).sort()).toEqual(['aprobada', 'por_aprobar']);
    const espera = dos.find((x) => x.cuerpo.estado === 'por_aprobar')!.cuerpo;
    expect(espera).toMatchObject({ aprobadaPorRegla: false, motivoPorAprobar: 'Lo pedido en el día sin aprobación pasaría de $100.000 netos' });
    // La aprueba el dueño: queda a su nombre y no descuenta del monto del encargado.
    expect((await ctx.http('POST', `/ordenes-compra/${espera.id}/aprobar`, { token: t })).cuerpo).toMatchObject({ estado: 'aprobada', aprobadaPorRegla: false, motivoPorAprobar: null });
    expect((await pedir(1000)).cuerpo.estado).toBe('aprobada');
    expect((await pedir(1)).cuerpo.estado).toBe('por_aprobar');
    // Lo anulado libera el monto; sin costo no se puede medir.
    expect((await ctx.http('POST', `/ordenes-compra/${a.cuerpo.id}/anular`, { token: te })).estado).toBe(200);
    expect((await pedir(6000)).cuerpo.estado).toBe('aprobada');
    await regla(1_000_000);
    expect((await pedir(0)).cuerpo).toMatchObject({ estado: 'por_aprobar', motivoPorAprobar: 'Tiene productos sin costo' });
    // Quien puede aprobar no pasa por la regla.
    expect((await pedir(900_000, t)).cuerpo).toMatchObject({ estado: 'aprobada', aprobadaPorRegla: false, aprobadaPor: expect.any(String) });
    await regla(0);
    expect((await pedir(1)).cuerpo.estado).toBe('por_aprobar');
  });

  it('el aislamiento por empresa también cubre las compras', async () => {
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA' });
    const to = otra.tokens.accessToken;
    expect((await ctx.http('GET', '/compras', { token: to })).cuerpo).toEqual([]);
    expect((await ctx.http('GET', '/proveedores', { token: to })).cuerpo).toEqual([]);
    const [mia] = (await ctx.http('GET', '/compras', { token: t })).cuerpo;
    expect((await ctx.http('GET', `/compras/${mia.id}`, { token: to })).estado).toBe(404);
  });
});
