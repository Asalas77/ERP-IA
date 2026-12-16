import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { calcularCobro, calcularTotales } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cuerpoExportacion } from '../src/facturacion/mapeo';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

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
    const { total } = calcularTotales(lineas.map(([n, cantidad, pct]) => ({ cantidad, precioUnitario: p[n].precio, descuentoPorcentaje: pct, exento: p[n].exento })), modo);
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

describe.skipIf(!disponible)('contrato de la factura de exportación (110) con el esquema real de API_SII (hito C7.2)', () => {
  it('el cuerpo de una exportación pasa el esquema Joi de POST /documentos', async () => {
    const { emitirDocumentoSchema } = await importar(pathToFileURL(path.join(DIST, 'documentos', 'documentos.dto.js')).href);
    const cuerpo = cuerpoExportacion({
      id: randomUUID(), numero: 1, glosaMoneda: 'DOLAR USA', tipoCambio: 950.25,
      lineas: [{ descripcion: 'Vino tinto reserva', sku: 'VT-1', unidad: 'UN', cantidad: 120, precioUnitarioOrigen: 8.75 }],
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
