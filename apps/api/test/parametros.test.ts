import { CLAVES_PARAMETROS, errorParametro, PARAMETROS, PARAMETROS_INICIALES } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasaRenta } from '../src/impuestos/parametros';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('catálogo de parámetros', () => {
  it('cada valor inicial respeta sus propios límites', () => {
    for (const c of CLAVES_PARAMETROS) expect(errorParametro(c, PARAMETROS[c].inicial), c).toBeNull();
  });
  it('explica por qué un valor no sirve', () => {
    expect(errorParametro('pinIntentos', 2)).toBe('«Intentos del PIN» va de 3 a 10');
    expect(errorParametro('pinIntentos', 4.5)).toMatch(/números enteros/);
    expect(errorParametro('tarjetaComisionMaxima', 2.95)).toBeNull();
    expect(errorParametro('tarjetaComisionMaxima', 2.955)).toMatch(/2 decimales/);
    expect(errorParametro('castigoDias', Number.NaN)).not.toBeNull();
  });
});

describe('parámetros de la empresa', () => {
  let ctx: Contexto;
  let t: string;
  let otra: string;
  let tenantId: string;
  let encargadoId: string;
  const pedir = (token: string, metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo as 'GET', ruta, { token, cuerpo });
  const cambiar = (valores: Record<string, number>) => pedir(t, 'PUT', '/parametros', { valores });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería El Perno SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.yo.empresa.id;
    encargadoId = d.yo.usuario.id;
    otra = (await registrarEmpresa(ctx, { razonSocial: 'Otra SpA', rubro: 'minimarket' })).tokens.accessToken;
  });
  afterAll(() => ctx.cerrar());

  it('parte con los iniciales, guarda solo lo que cambia y no toca a otra empresa', async () => {
    expect((await pedir(t, 'GET', '/parametros')).cuerpo).toEqual(PARAMETROS_INICIALES);
    const r = await cambiar({ cotizacionDias: 7, castigoDias: 90 });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toEqual({ ...PARAMETROS_INICIALES, cotizacionDias: 7 });
    expect((await pedir(t, 'GET', '/auth/yo')).cuerpo.parametros.cotizacionDias).toBe(7);
    expect((await pedir(otra, 'GET', '/parametros')).cuerpo).toEqual(PARAMETROS_INICIALES);
    const guardados = () => ctx.db.pg.query(`SELECT clave FROM parametros WHERE tenant_id = $1`, [tenantId]);
    expect((await guardados()).rows).toEqual([{ clave: 'cotizacionDias' }]);
    const { rows } = await ctx.db.pg.query(`SELECT cambios FROM audit_logs WHERE tenant_id = $1 AND entidad = 'parametros'`, [tenantId]);
    expect(rows).toEqual([{ cambios: { cotizacionDias: { antes: 15, despues: 7 } } }]);
    // Al volver al inicial, sigue otra vez al sistema.
    await cambiar({ cotizacionDias: 15 });
    expect((await guardados()).rows).toEqual([]);
  });

  it('rechaza valores fuera de límite, claves desconocidas y a quien no puede configurar', async () => {
    expect(await cambiar({ pinIntentos: 1 })).toMatchObject({ estado: 400 });
    expect(await cambiar({ inventado: 1 })).toMatchObject({ estado: 400 });
    expect(await cambiar({ deterioroMeses: 6, deterioroMesesMinimo: 12 })).toMatchObject({ estado: 400 });
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await pedir(cajero.tokens.accessToken, 'PUT', '/parametros', { valores: { pinIntentos: 4 } })).estado).toBe(403);
    expect((await pedir(cajero.tokens.accessToken, 'GET', '/parametros')).cuerpo).toEqual(PARAMETROS_INICIALES);
  });

  it('el bloqueo del PIN usa los intentos y minutos de la empresa', async () => {
    await cambiar({ pinIntentos: 3, pinMinutosBloqueo: 30 });
    expect((await pedir(t, 'PUT', '/autorizaciones/pin', { clave: CLAVE, pin: '2580' })).estado).toBeLessThan(300);
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const probar = () => pedir(cajero.tokens.accessToken, 'POST', '/autorizaciones', { permiso: 'caja.retirar', valor: 1000, encargadoId, pin: '1357' });
    expect((await probar()).cuerpo.mensaje).toMatch(/Quedan 2 intentos/);
    expect((await probar()).cuerpo.mensaje).toMatch(/Queda 1 intento/);
    expect(await probar()).toMatchObject({ estado: 429, cuerpo: { mensaje: expect.stringMatching(/30 minutos después de 3 intentos/) } });
    const { rows } = await ctx.db.pg.query<{ min: string }>(`SELECT round(extract(epoch FROM bloqueado_hasta - now()) / 60) AS min FROM autorizacion_pines WHERE usuario_id = $1`, [encargadoId]);
    expect(Number(rows[0].min)).toBe(30);
  });

  it('las sugerencias de compra parten con los días de la empresa', async () => {
    await cambiar({ coberturaDias: 21, salidasDias: 60 });
    expect((await pedir(t, 'GET', '/produccion/compras-sugeridas')).cuerpo).toMatchObject({ dias: 21, historico: 60 });
    expect((await pedir(t, 'GET', '/produccion/compras-sugeridas?dias=7')).cuerpo).toMatchObject({ dias: 7, historico: 60 });
  });

  it('la tasa de renta depende del régimen y del año, y se puede cambiar', async () => {
    const tasas = (regimen: string) => ctx.db.tx(tenantId, async (q) => {
      const r: number[] = [];
      for (const anio of [2024, 2025, 2026, 2027, 2028, 2029, 2030]) r.push(await tasaRenta(q, regimen, `${anio}-12-31`));
      return r;
    });
    expect(await tasas('pro_pyme_general')).toEqual([25, 12.5, 12.5, 12.5, 15, 23, 23]);
    expect(await tasas('semi_integrado')).toEqual([27, 27, 27, 25.5, 24, 23, 23]);
    expect(await tasas('pro_pyme_transparente')).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect((await pedir(t, 'PUT', '/impuestos/tasas', { impuesto: 'renta_pro_pyme_general', desde: '2029-01-01', tasa: 24 })).estado).toBe(200);
    expect((await tasas('pro_pyme_general'))[5]).toBe(24);
    expect((await pedir(t, 'GET', '/renta/2026')).cuerpo).toMatchObject({ tasa: 12.5, tasaPorDefecto: true });
  });
});
