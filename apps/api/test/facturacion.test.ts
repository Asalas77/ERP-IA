import { randomUUID } from 'node:crypto';
import { calcularCobro, calcularTotales } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { FacturacionService } from '../src/facturacion/facturacion.service';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('facturación electrónica con API_SII', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let rutEmpresa: string;
  let cajaId: string;
  const productos: Record<string, { id: string; precio: number }> = {};

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Facturadora SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    rutEmpresa = d.yo.empresa.rut;
    const sucursales = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    cajaId = sucursales[0].cajas[0].id;
    for (const [nombre, precio, extra] of [
      ['Martillo carpintero', 8990, {}],
      ['Cable eléctrico 2,5 mm', 990, { tipo: 'pesable', unidad: 'MT' }],
      ['Corte de llaves', 2000, { tipo: 'servicio', exento: true }],
    ] as const) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre, precio, ...extra } });
      productos[nombre] = { id: r.cuerpo.id, precio };
    }
    await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 50000 } });
  });
  afterAll(async () => {
    await ctx.cerrar();
    await falsa.cerrar();
  });

  const vender = (lineas: { nombre: string; cantidad: number; descuentoPorcentaje?: number }[], extra: Record<string, unknown> = {}, token = t) => {
    const modo = extra.tipoDocumento === 'factura' ? 'factura' : 'boleta';
    const { total } = calcularTotales(lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: productos[l.nombre].precio, descuentoPorcentaje: l.descuentoPorcentaje, exento: l.nombre === 'Corte de llaves' })), modo, 19);
    const cobro = calcularCobro(total, 0);
    return ctx.http('POST', '/ventas', {
      token,
      cuerpo: {
        id: randomUUID(), cajaId, ...extra,
        lineas: lineas.map((l) => ({ productoId: productos[l.nombre].id, cantidad: l.cantidad, descuentoPorcentaje: l.descuentoPorcentaje ?? 0 })),
        pagos: cobro.efectivoACobrar ? [{ medio: 'efectivo', monto: cobro.efectivoACobrar, recibido: cobro.efectivoACobrar }] : [],
      },
    });
  };

  it('sin facturación conectada, la venta queda sin documento tributario', async () => {
    const r = await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }]);
    expect(r.estado).toBe(201);
    expect(r.cuerpo.documento).toBeNull();
  });

  it('conecta la empresa: la crea en API_SII y guarda cifrada su key propia', async () => {
    const incompleta = await ctx.http('POST', '/facturacion/conectar', { token: t });
    expect(incompleta.estado).toBe(400);
    expect(incompleta.cuerpo.mensaje).toMatch(/falta giro, dirección, comuna, ciudad, actividad económica/);

    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Venta de artículos de ferretería' } });
    const datos = await ctx.http('PUT', '/facturacion/datos', {
      token: t,
      cuerpo: { direccion: 'Av. Prueba 123', comuna: 'Santiago', ciudad: 'Santiago', actecos: [475201], resolucionNumero: 0, resolucionFecha: '2026-12-01' },
    });
    expect(datos.estado).toBe(200);
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);

    expect(falsa.empresas.get(rutEmpresa)).toMatchObject({ rut: rutEmpresa, giro: 'Venta de artículos de ferretería', actecos: [475201], ambienteSii: 'certificacion' });
    const [{ api_sii_key_cifrada }] = await ctx.db.query(`SELECT api_sii_key_cifrada FROM tenants WHERE id = $1`, [tenantId]);
    expect(api_sii_key_cifrada).toMatch(/^v1:/);
    expect([...falsa.keys.values()]).toContainEqual([rutEmpresa]);

    // Volver a conectar actualiza la empresa en vez de fallar.
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);
  });

  it('sube el certificado y el CAF a API_SII sin guardarlos, y muestra los folios', async () => {
    const cert = await ctx.http('POST', '/facturacion/certificado', { token: t, cuerpo: { archivoBase64: Buffer.from('pfx-de-prueba').toString('base64'), password: 'clave-pfx' } });
    expect(cert.estado).toBe(201);
    expect(falsa.certificados).toEqual([rutEmpresa]);
    const caf = await ctx.http('POST', '/facturacion/caf', { token: t, cuerpo: { archivoBase64: Buffer.from('<AUTORIZACION><CAF version="1.0">datos de prueba del CAF, razón social Ñuñoa</CAF></AUTORIZACION>', 'latin1').toString('base64') } });
    expect(caf.estado).toBe(201);
    const malo = await ctx.http('POST', '/facturacion/caf', { token: t, cuerpo: { archivoBase64: Buffer.from('esto no es un CAF, es un texto cualquiera de prueba').toString('base64') } });
    expect(malo.estado).toBe(400);
    expect(malo.cuerpo.mensaje).toMatch(/API_SII rechazó/);
    const estado = await ctx.http('GET', '/facturacion', { token: t });
    expect(estado.cuerpo).toMatchObject({ activa: true, folios: [{ tipoDte: 39, disponibles: 100 }] });
  });

  it('emite la boleta al cobrar, con precios con IVA y una clave de idempotencia', async () => {
    const r = await vender([{ nombre: 'Martillo carpintero', cantidad: 2, descuentoPorcentaje: 5 }, { nombre: 'Cable eléctrico 2,5 mm', cantidad: 3.5 }]);
    expect(r.estado).toBe(201);
    expect(r.cuerpo.documento).toMatchObject({ tipoDte: 39, folio: 1, estado: 'emitido' });
    const enviado = falsa.documentos.at(-1)!;
    expect(enviado.idempotencia).toBe(`erpia:${tenantId}:${r.cuerpo.documento.id}`);
    expect(enviado.cuerpo).toMatchObject({
      idDoc: { tipoDte: 39, indServicio: 3, fechaEmision: hoyEnChile() },
      detalle: [
        { nombre: 'Martillo carpintero', cantidad: 2, precioUnitario: 8990, descuentoPorcentaje: 5, unidad: 'UN' },
        { nombre: 'Cable eléctrico 2,5 mm', cantidad: 3.5, precioUnitario: 990, unidad: 'MT' },
      ],
    });
    expect(enviado.cuerpo).not.toHaveProperty('receptor');
  });

  it('emite factura con el cliente, precios netos y el total calculado como el SII', async () => {
    const sinCliente = await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }], { tipoDocumento: 'factura' });
    expect(sinCliente.cuerpo.mensaje).toBe('Para emitir una factura, elige el cliente');
    const incompleto = await ctx.http('POST', '/clientes', { token: t, cuerpo: { rut: '11.111.111-1', razonSocial: 'Persona Natural' } });
    expect((await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }], { tipoDocumento: 'factura', clienteId: incompleto.cuerpo.id })).cuerpo.mensaje).toMatch(/giro, dirección y comuna/);

    const cliente = await ctx.http('POST', '/clientes', {
      token: t,
      cuerpo: { rut: '77.777.777-7', razonSocial: 'Constructora Prueba Ltda', giro: 'Construcción', direccion: 'Calle Obra 45', comuna: 'Maipú', ciudad: 'Santiago' },
    });
    expect(cliente.cuerpo.facturable).toBe(true);
    const lineas = [{ nombre: 'Martillo carpintero', cantidad: 3 }, { nombre: 'Cable eléctrico 2,5 mm', cantidad: 10.25 }];
    const r = await vender(lineas, { tipoDocumento: 'factura', clienteId: cliente.cuerpo.id });
    expect(r.estado).toBe(201);
    const esperado = calcularTotales(lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: productos[l.nombre].precio })), 'factura', 19);
    expect(r.cuerpo.totales).toMatchObject({ neto: esperado.neto, iva: esperado.iva, total: esperado.total });
    expect(r.cuerpo.documento).toMatchObject({ tipoDte: 33, folio: 1 });
    const enviado = falsa.documentos.at(-1)!.cuerpo;
    expect(enviado.receptor).toMatchObject({ rut: '77777777-7', razonSocial: 'Constructora Prueba Ltda', giro: 'Construcción', comuna: 'Maipú' });
    expect(enviado.detalle[0].precioUnitario).toBeCloseTo(8990 / 1.19, 0);
  });

  it('si API_SII no responde, la venta queda con el documento por emitir, el turno no cierra y la cola lo emite después', async () => {
    falsa.fallarProximas(1);
    const r = await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }]);
    expect(r.estado).toBe(201);
    expect(r.cuerpo.documento).toMatchObject({ estado: 'por_emitir', folio: null });
    expect(r.cuerpo.documento.error).toMatch(/Servicio caído/);

    const turno = (await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno;
    const cierre = await ctx.http('POST', `/turnos/${turno.id}/cerrar`, { token: t, cuerpo: { declarado: { efectivo: 0, debito: 0, credito: 0, transferencia: 0 } } });
    expect(cierre.estado).toBe(409);
    expect(cierre.cuerpo.mensaje).toMatch(/sin folio/);

    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'dte.emitir'`);
    await ctx.worker.procesarPendientes(50);
    const venta = await ctx.http('GET', `/ventas/${r.cuerpo.id}`, { token: t });
    expect(venta.cuerpo.documento).toMatchObject({ estado: 'emitido', folio: 2 });
  });

  it('el seguimiento envía lo emitido al SII y actualiza los estados', async () => {
    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'dte.seguimiento'`);
    await ctx.worker.procesarPendientes(50);
    const docs = (await ctx.http('GET', '/documentos', { token: t })).cuerpo;
    expect(docs.total).toBe(3);
    expect(docs.datos.every((d: { estado: string }) => d.estado === 'aceptado')).toBe(true);
    const [trabajo] = await ctx.db.query(`SELECT estado FROM jobs WHERE tipo = 'dte.seguimiento'`);
    expect(trabajo.estado).toBe('hecho');
  });

  it('una devolución genera la nota de crédito con referencia al documento y devuelve stock y efectivo', async () => {
    const venta = await vender([{ nombre: 'Martillo carpintero', cantidad: 2 }, { nombre: 'Cable eléctrico 2,5 mm', cantidad: 4 }]);
    const boleta = venta.cuerpo.documento;
    const devolver = (cuerpo: Record<string, unknown>, token = t) =>
      ctx.http('POST', `/ventas/${venta.cuerpo.id}/devoluciones`, { token, cuerpo: { id: randomUUID(), cajaId, motivo: 'Producto fallado', ...cuerpo } });

    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const sinCliente = await devolver({ lineas: [{ linea: 1, cantidad: 1 }] });
    expect(sinCliente.cuerpo.mensaje).toMatch(/RUT y el nombre del cliente/);
    expect((await devolver({ lineas: [{ linea: 1, cantidad: 3 }] })).cuerpo.mensaje).toMatch(/como máximo 2/);

    const cliente = await ctx.http('POST', '/clientes', { token: t, cuerpo: { rut: '12.345.678-5', razonSocial: 'Cliente de Mesón' } });
    // Un cajero la arma, pero registrarla necesita la autorización de un encargado.
    const deCajero = await devolver({ lineas: [{ linea: 1, cantidad: 1 }], clienteId: cliente.cuerpo.id }, cajero.tokens.accessToken);
    expect(deCajero).toMatchObject({ estado: 403, cuerpo: { codigo: 'requiere_autorizacion', permiso: 'devoluciones.crear' } });
    const stockAntes = (await ctx.http('GET', `/productos/${productos['Martillo carpintero'].id}`, { token: t })).cuerpo.stock;
    const parcial = await devolver({ lineas: [{ linea: 1, cantidad: 1 }], clienteId: cliente.cuerpo.id });
    expect(parcial.estado).toBe(201);
    expect(parcial.cuerpo).toMatchObject({ codigoReferencia: 3, documento: { tipoDte: 61, folio: 1, estado: 'emitido' } });
    const nota = falsa.documentos.at(-1)!.cuerpo;
    expect(nota.referencias).toEqual([{ tipoDocRef: '39', folioRef: boleta.folio, fechaRef: hoyEnChile(), codRef: 3, razonRef: 'Producto fallado' }]);
    expect(nota.receptor).toMatchObject({ rut: '12345678-5', razonSocial: 'Cliente de Mesón' });
    expect(parcial.cuerpo.total).toBe(calcularTotales([{ cantidad: 1, precioUnitario: 8990 }], 'factura', 19).total);
    expect((await ctx.http('GET', `/productos/${productos['Martillo carpintero'].id}`, { token: t })).cuerpo.stock).toBe(stockAntes + 1);

    const turno = (await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno;
    expect(turno.movimientos.at(-1)).toMatchObject({ tipo: 'retiro', monto: parcial.cuerpo.efectivoDevuelto, motivo: `Devolución venta ${venta.cuerpo.numero}` });

    const otra = await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }], { clienteId: cliente.cuerpo.id });
    const total = await ctx.http('POST', `/ventas/${otra.cuerpo.id}/devoluciones`, {
      token: t, cuerpo: { id: randomUUID(), cajaId, motivo: 'Se arrepintió', medio: 'debito', lineas: [{ linea: 1, cantidad: 1 }] },
    });
    expect(total.cuerpo).toMatchObject({ codigoReferencia: 1, efectivoDevuelto: null, documento: { tipoDte: 61, folio: 2 } });
    const porNumero = await ctx.http('GET', `/ventas?numero=${venta.cuerpo.numero}`, { token: t });
    expect(porNumero.cuerpo.lineas.map((l: { devuelta: number }) => l.devuelta)).toEqual([1, 0]);
  });

  it('entrega el PDF a través de ERP-IA, en formato térmico para boletas', async () => {
    const docs = (await ctx.http('GET', '/documentos?tipoDte=39', { token: t })).cuerpo.datos;
    const res = await fetch(`${await ctx.app.getUrl()}/api/documentos/${docs[0].id}/pdf`, { headers: { authorization: `Bearer ${t}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(await res.text()).toBe('%PDF-1.4 falso termica80');
  });
  it('vuelve a encolar la emisión de un documento por emitir que agotó sus intentos, sin martillar a API_SII', async () => {
    const facturacion = ctx.app.get(FacturacionService);
    falsa.fallarProximas(1);
    const r = await vender([{ nombre: 'Martillo carpintero', cantidad: 1 }]);
    const docId = r.cuerpo.documento.id;
    expect(r.cuerpo.documento.estado).toBe('por_emitir');
    // Agotó los intentos: su trabajo quedó fallido y el documento, atascado.
    await ctx.db.pg.query(`UPDATE jobs SET estado = 'fallido', terminado_en = now() WHERE clave_unica = $1`, [`emitir:${docId}`]);
    // Recién intentado: todavía no se vuelve a encolar.
    await ctx.db.pg.query(`UPDATE documentos SET creado_en = now() - interval '2 hours' WHERE id = $1`, [docId]);
    expect(await facturacion.reencolarPorEmitir(tenantId)).toBe(0);
    await ctx.db.pg.query(`UPDATE documentos SET actualizado_en = now() - interval '1 hour' WHERE id = $1`, [docId]);
    expect(await facturacion.reencolarPorEmitir(tenantId)).toBe(1);
    // Con su trabajo pendiente no se duplica.
    expect(await facturacion.reencolarPorEmitir(tenantId)).toBe(0);

    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE clave_unica = $1 AND estado = 'pendiente'`, [`emitir:${docId}`]);
    await ctx.worker.procesarPendientes(50);
    const venta = await ctx.http('GET', `/ventas/${r.cuerpo.id}`, { token: t });
    expect(venta.cuerpo.documento.estado).toBe('emitido');
  });

  it('el seguimiento no se da por perdido: al agotar los intentos sigue cada hora mientras la empresa facture', async () => {
    const falla = vi.spyOn(ctx.app.get(FacturacionService), 'seguimiento').mockRejectedValue(new Error('API_SII no responde'));
    // Los trabajos ya hechos quedan en la tabla: se usa el último.
    const [{ id }] = (await ctx.db.pg.query<any>(`SELECT id FROM jobs WHERE tipo = 'dte.seguimiento' ORDER BY id DESC LIMIT 1`)).rows;
    const correr = async (intentos: number) => {
      await ctx.db.pg.query(`UPDATE jobs SET estado = 'pendiente', intentos = $1, ejecutar_en = now() WHERE id = $2`, [intentos, id]);
      await ctx.worker.procesarPendientes(50);
      const { rows } = await ctx.db.pg.query<any>(`SELECT estado, intentos, extract(epoch FROM ejecutar_en - now())::int AS espera FROM jobs WHERE id = $1`, [id]);
      return rows[0];
    };
    try {
      expect(await correr(3)).toMatchObject({ estado: 'pendiente', intentos: 4 });
      const ultimo = await correr(9);
      expect(ultimo).toMatchObject({ estado: 'pendiente', intentos: 0 });
      expect(ultimo.espera).toBeGreaterThan(3000);
      // Si la empresa dejó de facturar, sí termina en fallido.
      await ctx.db.pg.query(`UPDATE tenants SET facturacion_activa = false WHERE id = $1`, [tenantId]);
      const [{ max_intentos: maximo }] = (await ctx.db.pg.query<any>(`SELECT max_intentos FROM jobs WHERE id = $1`, [id])).rows;
      expect((await correr(maximo - 1)).estado).toBe('fallido');
    } finally {
      falla.mockRestore();
      await ctx.db.pg.query(`UPDATE tenants SET facturacion_activa = true WHERE id = $1`, [tenantId]);
    }
  });

  it('una boleta que se emite otro día lleva la fecha de la venta, y al conectar las cajas dejan de vender sin conexión', async () => {
    const turno = (await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno;
    const ayer = new Date(Date.now() - 24 * 3_600_000);
    await ctx.db.pg.query(`UPDATE turnos_caja SET abierto_en = $2 WHERE id = $1`, [turno.id, new Date(ayer.getTime() - 3_600_000)]);
    const yo = (await ctx.http('GET', '/auth/yo', { token: t })).cuerpo.usuario.id;
    const p = productos['Martillo carpintero'];
    const { efectivoACobrar } = calcularCobro(p.precio, 0);
    const id = randomUUID();
    const r = await ctx.http('POST', '/ventas/sin-conexion', {
      token: t,
      cuerpo: {
        id, cajaId, turnoId: turno.id, vendedorId: yo, ocurridaEn: ayer.toISOString(), total: p.precio, pagos: [{ medio: 'efectivo', monto: efectivoACobrar }],
        lineas: [{ productoId: p.id, descripcion: 'Martillo carpintero', cantidad: 1, precio: p.precio, precioBase: p.precio, exento: false }],
      },
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(falsa.documentos.at(-1)!.cuerpo.idDoc.fechaEmision).toBe(ayer.toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' }));
    // Una empresa que ya emite boletas no puede activarlo.
    expect((await ctx.http('PATCH', `/cajas/${cajaId}`, { token: t, cuerpo: { sinConexion: true } })).cuerpo.mensaje).toMatch(/boletas electrónicas/);
    await ctx.db.pg.query(`UPDATE cajas SET sin_conexion = true WHERE id = $1`, [cajaId]);
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);
    expect((await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.caja.sinConexion).toBe(false);
  });

  it('el seguimiento rota: con más de 200 documentos en curso, todos se van consultando', async () => {
    const facturacion = ctx.app.get(FacturacionService);
    // 250 documentos "enviados" que API_SII no conoce (no cambian de estado), con sus ventas.
    const [base] = await ctx.db.pg.query<{ id: string }>(`SELECT id FROM ventas WHERE tenant_id = $1 LIMIT 1`, [tenantId]).then((x) => x.rows);
    await ctx.db.pg.query(
      `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, caja_id, turno_id, vendedor_id, neto, exento, iva, total)
       SELECT gen_random_uuid(), tenant_id, 1000000 + g, sucursal_id, caja_id, turno_id, vendedor_id, 0, 0, 0, 0
         FROM ventas, generate_series(1, 250) AS g WHERE id = $1`,
      [base.id],
    );
    await ctx.db.pg.query(
      `INSERT INTO documentos (tenant_id, venta_id, tipo_dte, folio, monto_total, estado, api_sii_id, fecha_emision)
       SELECT tenant_id, id, 39, numero, 0, 'enviado', gen_random_uuid(), current_date FROM ventas WHERE tenant_id = $1 AND numero > 1000000`,
      [tenantId],
    );
    const sinConsultar = async () =>
      (
        await ctx.db.pg.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM documentos WHERE tenant_id = $1 AND estado IN ('emitido', 'encolado', 'enviado')
              AND api_sii_id IS NOT NULL AND consultado_en IS NULL`,
          [tenantId],
        )
      ).rows[0].n;
    const antes = await sinConsultar();
    expect(antes).toBeGreaterThan(200);
    expect(await facturacion.seguimiento(tenantId)).toEqual({ repetirEnSegundos: 120 });
    expect(await sinConsultar()).toBe(antes - 200);
    await facturacion.seguimiento(tenantId);
    expect(await sinConsultar()).toBe(0);
    // Los desconocidos para API_SII siguen como estaban.
    const [{ n }] = (
      await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM documentos WHERE tenant_id = $1 AND folio > 1000000 AND estado = 'enviado'`, [tenantId])
    ).rows;
    expect(n).toBe(250);
  });
});
