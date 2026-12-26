import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { leerMindicador, olvidarIndicadores, separarSaltos } from '../src/monedas/indicadores';
import { MonedasService } from '../src/monedas/monedas.service';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

const dia = (fecha: string, valor: number) => ({ fecha: `${fecha}T03:00:00.000Z`, valor });

describe('portal de indicadores (funciones puras)', () => {
  it('lee la serie en orden, sin valores imposibles, y rechaza una respuesta de otro indicador', () => {
    const cuerpo = { codigo: 'dolar', serie: [dia('2026-12-24', 1017.05), dia('2026-12-23', 1010.87), dia('2026-12-22', 0)] };
    expect(leerMindicador('USD', cuerpo)).toEqual([{ fecha: '2026-12-23', valor: 1010.87 }, { fecha: '2026-12-24', valor: 1017.05 }]);
    expect(() => leerMindicador('EUR', cuerpo)).toThrow(/formato/);
    expect(() => leerMindicador('USD', '<html>mantención</html>')).toThrow(/formato/);
  });

  it('separa los saltos; un valor ingresado a mano confirma el cambio y los siguientes pasan', () => {
    const v = (fecha: string, valor: number) => ({ fecha, valor });
    const nuevos = [v('2026-12-02', 1005), v('2026-12-03', 10_050), v('2026-12-04', 1010)];
    expect(separarSaltos(nuevos, [v('2026-12-01', 1000)], 10)).toEqual({ buenos: [nuevos[0], nuevos[2]], raros: [nuevos[1]] });
    const alza = [v('2026-12-02', 1300), v('2026-12-03', 1310)];
    expect(separarSaltos(alza, [v('2026-12-01', 1000)], 10).raros).toHaveLength(2);
    expect(separarSaltos(alza, [v('2026-12-01', 1000), v('2026-12-02', 1300)], 10).raros).toEqual([alza[0]]);
    // Contra un valor de hace meses no se compara.
    expect(separarSaltos(alza, [v('2026-06-01', 1000)], 10).raros).toEqual([]);
  });
});

describe('portal de indicadores', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  const hoy = hoyEnChile();
  const ayer = sumarDias(hoy, -1);
  let series: Record<string, unknown[]>;
  let caido: boolean;
  let urls: string[];
  beforeEach(() => {
    vi.stubEnv('INDICADORES_URL', 'https://portal.prueba/api/');
    olvidarIndicadores();
    caido = false;
    urls = [];
    series = { dolar: [dia(ayer, 1010), dia(hoy, 1017.05)], euro: [dia(hoy, 1085.55)], uf: [dia(hoy, 41630.28), dia(sumarDias(hoy, 5), 41650)], utm: [dia(`${hoy.slice(0, 7)}-01`, 72802)] };
    const original = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada: any, init?: any) => {
      const url = String(entrada instanceof Request ? entrada.url : entrada);
      if (url.includes('cmfchile')) return new Response(JSON.stringify({ Dolares: [{ Fecha: hoy, Valor: '1.018,00' }] }), { status: 200 });
      if (!url.startsWith('https://portal.prueba/')) return original(entrada, init);
      urls.push(url);
      if (caido) return new Response('fuera de servicio', { status: 503 });
      const [, codigo, a] = /api\/(\w+)\/(\d+)$/.exec(url)!;
      return new Response(JSON.stringify({ codigo, serie: (series[codigo] as { fecha: string }[]).filter((x) => x.fecha.startsWith(a)) }), { status: 200 });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const empresa = async () => {
    const e = await registrarEmpresa(ctx);
    const t = e.tokens.accessToken;
    const llamar = (metodo: string, ruta: string, cuerpo?: unknown) => ctx.http(metodo, ruta, { token: t, cuerpo });
    const valores = async (moneda: string) => (await llamar('GET', `/tipos-cambio?moneda=${moneda}&desde=${sumarDias(hoy, -40)}&hasta=${sumarDias(hoy, 40)}`)).cuerpo.datos.map((x: any) => [x.fecha, x.valor, x.fuente]);
    return { ...e, llamar, valores, diaria: () => ctx.app.get(MonedasService).descargaDiaria(e.tenantId) };
  };

  it('la descarga diaria trae dólar, euro, UF y UTM, no pisa lo que puso una persona y vuelve mañana', async () => {
    const e = await empresa();
    // Al crear la empresa queda encolada.
    const enCola = (await ctx.db.pg.query(`SELECT 1 FROM jobs WHERE tenant_id = $1 AND tipo = 'monedas.indicadores' AND estado = 'pendiente'`, [e.tenantId])).rows;
    expect(enCola).toHaveLength(1);
    await e.llamar('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: ayer, valor: 1000 }] });
    await e.llamar('POST', '/tipos-cambio/importar', { moneda: 'EUR', texto: `${hoy};1080`, guardar: true });

    const r = await e.diaria();
    expect(r!.repetirEnSegundos).toBeGreaterThanOrEqual(60);
    expect(r!.repetirEnSegundos).toBeLessThanOrEqual(25 * 3600);
    expect(await e.valores('USD')).toEqual([[ayer, 1000, 'manual'], [hoy, 1017.05, 'mindicador']]);
    expect(await e.valores('EUR')).toEqual([[hoy, 1080, 'importado']]);
    expect(await e.valores('CLF')).toEqual([[hoy, 41630.28, 'mindicador'], [sumarDias(hoy, 5), 41650, 'mindicador']]);
    expect((await e.llamar('GET', '/impuestos/utm')).cuerpo.datos).toEqual([{ periodo: hoy.slice(0, 7), valor: 72802, fuente: 'mindicador' }]);
    const m = (await e.llamar('GET', '/monedas')).cuerpo;
    expect(m.descargaAutomatica).toBe(true);
    expect(m.indicadores).toMatchObject({ automatico: true, fuente: 'mindicador', hora: 7, error: null, ultimaEn: expect.any(String) });
    // Al portal solo se le pide un indicador y un año.
    expect(urls.every((u) => /^https:\/\/portal\.prueba\/api\/(dolar|euro|uf|utm)\/\d{4}$/.test(u))).toBe(true);

    // Otra empresa usa la misma respuesta: no se vuelve a preguntar, y cada una tiene sus valores.
    const antes = urls.length;
    const otra = await empresa();
    expect(await otra.valores('USD')).toEqual([]);
    await otra.diaria();
    expect(urls).toHaveLength(antes);
    expect(await otra.valores('USD')).toHaveLength(2);
  });

  it('una UTM ingresada a mano se respeta', async () => {
    const e = await empresa();
    await e.diaria();
    await e.llamar('PUT', '/impuestos/utm', { periodo: hoy.slice(0, 7), valor: 70000 });
    await e.diaria();
    expect((await e.llamar('GET', '/impuestos/utm')).cuerpo.datos).toEqual([{ periodo: hoy.slice(0, 7), valor: 70000, fuente: 'manual' }]);
  });

  it('un valor que salta demasiado no se guarda y se avisa; ingresado a mano, deja de avisar', async () => {
    const e = await empresa();
    series.dolar = [dia(ayer, 1010), dia(hoy, 10170.5)];
    const r = await e.diaria();
    expect(r!.repetirEnSegundos).toBeGreaterThan(0);
    expect(await e.valores('USD')).toEqual([[ayer, 1010, 'mindicador']]);
    expect((await e.llamar('GET', '/monedas')).cuerpo.indicadores.error).toMatch(/Dólar.*cambia demasiado/);
    await e.llamar('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: hoy, valor: 1017.05 }] });
    await e.diaria();
    expect((await e.llamar('GET', '/monedas')).cuerpo.indicadores.error).toBeNull();
  });

  it('si el portal falla se reintenta en media hora y se dice; con la clave de la CMF se usa esa fuente', async () => {
    const e = await empresa();
    caido = true;
    expect((await e.diaria())!.repetirEnSegundos).toBeLessThanOrEqual(1800);
    const { indicadores } = (await e.llamar('GET', '/monedas')).cuerpo;
    expect(indicadores.error).toMatch(/mindicador\.cl respondió 503/);
    expect(indicadores.ultimaEn).toBeNull();

    vi.stubEnv('CMF_API_KEY', 'clave-falsa');
    const r = (await e.llamar('POST', '/tipos-cambio/actualizar', { monedas: ['USD'] })).cuerpo;
    expect(r.monedas[0]).toMatchObject({ moneda: 'USD', fuente: 'cmf', guardados: 1, error: null });
    expect(await e.valores('USD')).toEqual([[hoy, 1018, 'cmf']]);
  });

  it('se configura con permiso; apagada no descarga, y al encenderla vuelve a quedar en la cola', async () => {
    const e = await empresa();
    const cajero = await invitar(ctx, e.tokens.accessToken, { rol: 'Cajero' });
    const cuerpo = { automatico: false, fuente: 'mindicador', hora: 9 };
    expect((await ctx.http('PUT', '/monedas/indicadores', { token: cajero.tokens.accessToken, cuerpo })).estado).toBe(403);
    expect((await e.llamar('PUT', '/monedas/indicadores', { ...cuerpo, automatico: true, fuente: 'cmf' })).estado).toBe(400);
    expect((await e.llamar('PUT', '/monedas/indicadores', { ...cuerpo, hora: 24 })).estado).toBe(400);
    expect((await e.llamar('PUT', '/monedas/indicadores', cuerpo)).estado).toBe(200);
    expect(await e.diaria()).toBeUndefined();
    expect(await e.valores('USD')).toEqual([]);

    await ctx.db.pg.query(`UPDATE jobs SET estado = 'hecho' WHERE tenant_id = $1 AND tipo = 'monedas.indicadores'`, [e.tenantId]);
    await e.llamar('PUT', '/monedas/indicadores', { ...cuerpo, automatico: true });
    const enCola = (await ctx.db.pg.query(`SELECT 1 FROM jobs WHERE tenant_id = $1 AND tipo = 'monedas.indicadores' AND estado = 'pendiente'`, [e.tenantId])).rows;
    expect(enCola).toHaveLength(1);
    expect((await e.llamar('GET', '/monedas')).cuerpo.indicadores).toMatchObject({ automatico: true, hora: 9 });
  });

  it('con la descarga al día no reclama por un feriado', async () => {
    const e = await empresa();
    await e.llamar('POST', '/proveedores', { extranjero: true, pais: 'US', identificadorFiscal: '1', razonSocial: 'ACME', moneda: 'USD' });
    expect((await e.llamar('GET', '/monedas')).cuerpo.faltaHoy).toEqual(['USD']);
    series.dolar = [dia(ayer, 1010)];
    await e.diaria();
    expect((await e.llamar('GET', '/monedas')).cuerpo.faltaHoy).toEqual([]);
  });
});
