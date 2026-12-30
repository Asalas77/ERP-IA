import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { calcularCobro, calcularTotales } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cuerpoExportacion, cuerpoGuia, cuerpoNotaCredito, cuerpoVenta, Transporte } from '../src/facturacion/mapeo';
import { TransporteSchema } from '../src/pedidos/transporte';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';
import { hoyEnChile } from '../src/comun/fechas';

/**
 * Prueba de contrato con el código real de API_SII (su build en ../API_SII/apps/api/dist): cada documento que arma
 * ERP-IA debe pasar el esquema Joi de POST /documentos y su total debe ser el mismo que calcula API_SII. Si API_SII no
 * está compilado al lado (por ejemplo en CI), la prueba se omite.
 */
const DIST = process.env.API_SII_DIST ?? path.resolve(__dirname, '..', '..', '..', '..', 'API_SII', 'apps', 'api', 'dist');
const disponible = existsSync(path.join(DIST, 'documentos', 'documentos.dto.js'));
const importar = (url: string): Promise<any> => import(/* @vite-ignore */ url);

describe.skipIf(!disponible)('contrato con el código real de API_SII', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let calcularTotalesApiSii: (doc: unknown) => { mntTotal: number };
  let t: string;
  let cajaId: string;
  const p: Record<string, { id: string; precio: number; exento?: boolean }> = {};

  beforeAll(async () => {
    const { emitirDocumentoSchema } = await importar(pathToFileURL(path.join(DIST, 'documentos', 'documentos.dto.js')).href);
    ({ calcularTotales: calcularTotalesApiSii } = await importar(pathToFileURL(path.join(DIST, 'dte-core', 'index.js')).href));
    falsa = await crearApiSiiFalsa({
      validar: (cuerpo) => {
        const { error } = emitirDocumentoSchema.validate(cuerpo, { abortEarly: false });
        return error ? error.message : null;
      },
    });
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { rubro: 'minimarket' });
    t = d.tokens.accessToken;
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Minimarket' } });
    await ctx.http('PUT', '/facturacion/datos', { token: t, cuerpo: { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [471100] } });
    expect((await ctx.http('POST', '/facturacion/conectar', { token: t })).estado).toBe(200);
    cajaId = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo[0].cajas[0].id;
    for (const [nombre, cuerpo] of [
      ['queso', { nombre: 'Queso mantecoso laminado', precio: 12990, tipo: 'pesable', unidad: 'KG' }],
      ['bebida', { nombre: 'Bebida cola 1,5 L', precio: 1990 }],
      ['huevos', { nombre: 'Huevos blancos bandeja de 12 unidades extra grande de campo', precio: 3790 }],
      ['libro', { nombre: 'Libro de cuentos', precio: 7990, exento: true }],
    ] as const) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo });
      p[nombre] = { id: r.cuerpo.id, precio: cuerpo.precio, exento: 'exento' in cuerpo };
    }
    await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 0 } });
  });
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  const vender = async (lineas: [string, number, number?][], extra: Record<string, unknown> = {}) => {
    const modo = extra.tipoDocumento === 'factura' ? 'factura' : 'boleta';
    const { total } = calcularTotales(lineas.map(([n, cantidad, pct]) => ({ cantidad, precioUnitario: p[n].precio, descuentoPorcentaje: pct, exento: p[n].exento })), modo, 19);
    const r = await ctx.http('POST', '/ventas', {
      token: t,
      cuerpo: {
        id: randomUUID(), cajaId, ...extra,
        lineas: lineas.map(([n, cantidad, pct]) => ({ productoId: p[n].id, cantidad, descuentoPorcentaje: pct ?? 0 })),
        pagos: [{ medio: 'efectivo', monto: calcularCobro(total, 0).efectivoACobrar }],
      },
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    return r.cuerpo;
  };

  const comprobar = (total: number) => {
    const ultimo = falsa.documentos.at(-1)!;
    expect(calcularTotalesApiSii(ultimo.cuerpo).mntTotal).toBe(total);
    return ultimo;
  };

  it('boleta con pesables, descuentos, exentos y nombres largos', async () => {
    const venta = await vender([['queso', 0.355], ['bebida', 3, 7.5], ['huevos', 2], ['libro', 1]]);
    expect(venta.documento).toMatchObject({ tipoDte: 39, estado: 'emitido' });
    comprobar(venta.totales.total);
  });

  it('factura y su nota de crédito, al peso', async () => {
    const cliente = await ctx.http('POST', '/clientes', {
      token: t,
      cuerpo: { rut: '76.086.428-5', razonSocial: 'Restaurante Cliente SpA', giro: 'Restaurante', direccion: 'Av. Siempre 742', comuna: 'Providencia', ciudad: 'Santiago' },
    });
    const venta = await vender([['queso', 1.237], ['bebida', 24, 10], ['libro', 2]], { tipoDocumento: 'factura', clienteId: cliente.cuerpo.id });
    expect(venta.documento).toMatchObject({ tipoDte: 33, estado: 'emitido' });
    comprobar(venta.totales.total);

    const dev = await ctx.http('POST', `/ventas/${venta.id}/devoluciones`, {
      token: t,
      cuerpo: { id: randomUUID(), cajaId, motivo: 'Devolución parcial', medio: 'transferencia', lineas: [{ linea: 2, cantidad: 5 }, { linea: 3, cantidad: 1 }] },
    });
    expect(dev.estado, JSON.stringify(dev.cuerpo)).toBe(201);
    expect(dev.cuerpo.documento).toMatchObject({ tipoDte: 61, estado: 'emitido' });
    comprobar(dev.cuerpo.total);
  });

  it('nota de crédito de una boleta (con cliente identificado)', async () => {
    const venta = await vender([['bebida', 2], ['queso', 0.5]]);
    const cliente = await ctx.http('POST', '/clientes', { token: t, cuerpo: { rut: '12.345.678-5', razonSocial: 'Cliente Boleta' } });
    const dev = await ctx.http('POST', `/ventas/${venta.id}/devoluciones`, {
      token: t,
      cuerpo: { id: randomUUID(), cajaId, motivo: 'Anula la boleta', medio: 'debito', clienteId: cliente.cuerpo.id, lineas: [{ linea: 1, cantidad: 2 }, { linea: 2, cantidad: 0.5 }] },
    });
    expect(dev.estado, JSON.stringify(dev.cuerpo)).toBe(201);
    expect(dev.cuerpo).toMatchObject({ codigoReferencia: 1, documento: { tipoDte: 61, estado: 'emitido' } });
    comprobar(dev.cuerpo.total);
  });
});

describe.skipIf(!disponible)('contrato de la venta a empresas con el código real de API_SII (hito M3)', () => {
  let revisar: (cuerpo: any) => { mntTotal: number };
  const receptor = { rut: 76086428, dv: '5', razonSocial: 'Restaurante Cliente SpA', giro: 'Restaurante', direccion: 'Av. Siempre 742', comuna: 'Providencia', ciudad: 'Santiago', email: null };
  const lineas = [
    { descripcion: 'Queso mantecoso', sku: 'Q-1', unidad: 'KG', cantidad: 1.237, precioUnitario: 12990, descuentoPorcentaje: 0, exento: false },
    { descripcion: 'Bebida cola 1,5 L', sku: 'B-1', unidad: 'UN', cantidad: 24, precioUnitario: 1990, descuentoPorcentaje: 7.5, exento: false },
    { descripcion: 'Libro de cuentos', sku: 'L-1', unidad: 'UN', cantidad: 2, precioUnitario: 7990, descuentoPorcentaje: 0, exento: true },
  ];
  const totalDe = (modo: 'boleta' | 'factura', ls: { cantidad: number; precioUnitario: number; descuentoPorcentaje: number; descuentoMonto?: number; exento: boolean }[]) => calcularTotales(ls, modo, 19).total;
  const destino = { direccion: 'Bodega 12', comuna: 'Maipú', ciudad: null };
  const origen = { direccion: 'Calle 1', comuna: 'Ñuñoa' };
  const guia = (tipo: 'venta' | 'traslado' | 'devolucion', transporte: unknown) =>
    cuerpoGuia({ tasaIva: 19,
      id: randomUUID(), numero: 1, tipo, fecha: hoyEnChile(), lineas, receptor, origen, destino, transporte: TransporteSchema.parse(transporte) as Transporte,
      ...(tipo === 'venta' ? { referencias: [{ tipo: 801 as const, folio: 'OC-55', fecha: hoyEnChile() }] } : {}),
      ...(tipo === 'devolucion' ? { motivoDevolucion: 'Llegó vencida', referencias: [{ tipo: 33 as const, folio: 881, fecha: hoyEnChile(), rutEmisor: '76086428-5' }] } : {}),
    });
  const propio = { categoria: 'autogestionado', transportista: { rut: '76.086.428-5' }, chofer: { rut: '12.345.678-5', nombre: 'Juan Pérez' }, patente: 'BCDF12', fechaSalida: hoyEnChile(), horaSalida: '09:30' };

  beforeAll(async () => {
    const { emitirDocumentoSchema } = await importar(pathToFileURL(path.join(DIST, 'documentos', 'documentos.dto.js')).href);
    const nucleo = await importar(pathToFileURL(path.join(DIST, 'dte-core', 'index.js')).href);
    revisar = (cuerpo) => {
      const { error, value } = emitirDocumentoSchema.validate(cuerpo, { abortEarly: false });
      expect(error?.message).toBeUndefined();
      // Las reglas de la guía que no están en el esquema: datos obligatorios del transporte y precio mayor que cero.
      // Como la API real, un precio omitido cuenta como cero.
      const doc = { ...value, emisor: origen, idDoc: { fechaEmision: hoyEnChile(), ...value.idDoc }, detalle: value.detalle.map((d: any) => ({ ...d, precioUnitario: d.precioUnitario ?? 0 })) };
      nucleo.normalizarTraslado(doc, { exigirTrasladoGuias: true });
      return nucleo.calcularTotales(doc);
    };
  });

  it('guía de venta con vehículo propio, al peso', () => {
    expect(revisar(guia('venta', propio)).mntTotal).toBe(totalDe('factura', lineas));
  });

  it('guía con un transportista externo y datos que se declaran desconocidos', () => {
    const externo = { categoria: 'tercerizado', transportista: { rut: '96.509.660-4' }, sinDato: ['choferRut', 'choferNombre', 'patente', 'fechaSalida'] };
    expect(revisar(guia('venta', externo)).mntTotal).toBe(totalDe('factura', lineas));
  });

  it('guía de un traslado interno, sin precios', () => {
    expect(revisar(guia('traslado', propio)).mntTotal).toBe(0);
  });

  it('guía de una devolución a proveedor (indicador 7): sin precios, con el motivo y la factura del proveedor', () => {
    const cuerpo = guia('devolucion', propio);
    expect(cuerpo.idDoc.indTraslado).toBe(7);
    expect(revisar(cuerpo).mntTotal).toBe(0);
    const { motivoSinPrecio: _, ...traslado } = cuerpo.traslado as Record<string, unknown>;
    expect(() => revisar({ ...cuerpo, traslado })).toThrow(/motivo/);
  });

  it('la revisión detecta una guía incompleta', () => {
    const { traslado: _, ...sinTraslado } = guia('venta', propio);
    expect(() => revisar(sinTraslado)).toThrow();
  });

  it('factura a crédito de varias guías, fechada el mes anterior', () => {
    const cuerpo = cuerpoVenta({ tasaIva: 19,
      id: randomUUID(), numero: 9, tipo: 33, lineas, receptor, fechaEmision: '2026-11-30', vencimiento: '2026-12-30',
      referencias: [{ tipo: 52, folio: 11, fecha: '2026-11-03' }, { tipo: 52, folio: 12, fecha: '2026-11-18' }, { tipo: 801, folio: 'OC-55', fecha: '2026-11-02' }],
    });
    expect(cuerpo.idDoc).toEqual({ tipoDte: 33, fechaEmision: '2026-11-30', formaPago: 2, fechaVencimiento: '2026-12-30' });
    expect(revisar(cuerpo).mntTotal).toBe(totalDe('factura', lineas));
  });

  it('factura, guía y nota de crédito con el impuesto a las bebidas (ILA), al peso', () => {
    const conIla = lineas.map((l, i) => (i === 1 ? { ...l, impuesto: { codigo: 24, tasa: 31.5 } } : i === 0 ? { ...l, impuesto: { codigo: 271, tasa: 18 } } : l));
    const t = calcularTotales(conIla, 'factura', 19);
    expect(t.adicionales.map((a) => a.codigo)).toEqual([24, 271]);
    const base = { tasaIva: 19, id: randomUUID(), numero: 9, lineas, receptor, adicionales: t.adicionales };
    expect(revisar(cuerpoVenta({ ...base, tipo: 33 })).mntTotal).toBe(t.total);
    expect(revisar(cuerpoGuia({ ...base, tipo: 'venta', fecha: hoyEnChile(), origen, destino, transporte: TransporteSchema.parse(propio) as Transporte })).mntTotal).toBe(t.total);
    const nota = cuerpoNotaCredito({ ...base, devolucionId: randomUUID(), referencia: { tipoDte: 33, folio: 5, fecha: hoyEnChile() }, codigoReferencia: 1, motivo: 'Anula' });
    expect(revisar(nota).mntTotal).toBe(t.total);
  });

  it('boleta con descuento en pesos', () => {
    const conDescuento = [{ ...lineas[1], descuentoPorcentaje: 0, descuentoMonto: 1990 }, lineas[2]];
    expect(revisar(cuerpoVenta({ tasaIva: 19, id: randomUUID(), numero: 10, tipo: 39, lineas: conDescuento, receptor: null })).mntTotal).toBe(totalDe('boleta', conDescuento));
  });
});

describe.skipIf(!disponible)('contrato de la factura de exportación (110) con el esquema real de API_SII (hito C7.2)', () => {
  it('el cuerpo de una exportación pasa el esquema Joi de POST /documentos', async () => {
    const { emitirDocumentoSchema } = await importar(pathToFileURL(path.join(DIST, 'documentos', 'documentos.dto.js')).href);
    const cuerpo = cuerpoExportacion({
      id: randomUUID(), numero: 1, glosaMoneda: 'DOLAR USA', tipoCambio: 950.25,
      lineas: [{ descripcion: 'Vino tinto reserva', sku: 'VT-1', unidad: 'UN', cantidad: 120, precioUnitarioOrigen: 8.75, series: ['N-1', 'N-2'] }],
      receptor: { razonSocial: 'Wine Imports LLC', direccion: '100 Main St', ciudad: 'Miami', email: 'compras@example.com', pais: 225, identificadorFiscal: '12-3456789' },
      aduana: {
        modalidad: 1, clausula: 5, totalClausula: 1050, via: 1, puertoEmbarque: 906, puertoDesembarque: 141, paisDestino: 225, formaPago: 1,
        flete: 20, seguro: 5.5, totalBultos: 10, tipoBulto: 75, pesoBruto: 150, pesoNeto: 140, unidadPeso: 6, nombreTransporte: 'MSC Aurora', condicion: 'contado',
      },
    });
    const { error } = emitirDocumentoSchema.validate(cuerpo, { abortEarly: false });
    expect(error?.message).toBeUndefined();
  });
});
