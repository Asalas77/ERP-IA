import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { LINEAS_EEFF } from '../src/contabilidad/eeff-lineas';
import { conceptosXbrl } from '../src/ifrs/xbrl-conceptos';
import { escaparXml } from '../src/ifrs/xbrl';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

/** XML bien formado (sin DTD): etiquetas balanceadas, atributos entre comillas y entidades conocidas. */
function bienFormado(xml: string): boolean {
  const sinComentarios = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/^<\?xml[^?]*\?>/, '');
  const pila: string[] = [];
  let raices = 0;
  const etiqueta = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+="[^"<]*")*)\s*(\/?)>/g;
  let fin = 0;
  for (let m = etiqueta.exec(sinComentarios); m; m = etiqueta.exec(sinComentarios)) {
    const texto = sinComentarios.slice(fin, m.index);
    if (/[<>]/.test(texto) || /&(?!(amp|lt|gt|quot|apos);)/.test(texto)) return false;
    if (!pila.length && texto.trim()) return false;
    fin = etiqueta.lastIndex;
    const [, cierra, nombre, , vacia] = m;
    if (cierra) {
      if (pila.pop() !== nombre) return false;
    } else if (!vacia) {
      if (!pila.length) raices++;
      pila.push(nombre);
    } else if (!pila.length) raices++;
  }
  return !pila.length && raices === 1 && !sinComentarios.slice(fin).trim();
}

describe('exportación XBRL (hito C9.3)', () => {
  let ctx: Contexto;
  let t: string;
  let base: string;
  const hoy = hoyEnChile();
  const inicio = `${hoy.slice(0, 7)}-01`;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const descargar = (ruta: string, token = t) => fetch(`${base}${ruta}`, { headers: { authorization: `Bearer ${token}` } });
  const hecho = (xml: string, concepto: string, contexto: string) => {
    const m = new RegExp(`<ifrs-full:${concepto} contextRef="${contexto}" unitRef="CLP" decimals="0">(-?\\d+)</ifrs-full:${concepto}>`).exec(xml);
    return m ? Number(m[1]) : null;
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    const d = await registrarEmpresa(ctx, { razonSocial: 'Pérez & Hijos SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    const cuentas = Object.fromEntries(((await ok('GET', '/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    const centroId = (await ok('GET', '/contabilidad/centros-costo'))[0]?.id ?? null;
    const linea = (codigo: string, debe: number, haber: number) => ({ cuentaId: cuentas[codigo], debe, haber, centroCostoId: centroId });
    await ok('POST', '/contabilidad/asientos', { fecha: inicio, glosa: 'Aporte de capital', lineas: [linea('1.1.01.001', 2_000_000, 0), linea('3.1.01.001', 0, 2_000_000)] });
    await ok('POST', '/contabilidad/asientos', { fecha: inicio, glosa: 'Venta', lineas: [linea('1.1.01.001', 800_000, 0), linea('4.1.01.001', 0, 800_000)] });
    await ok('POST', '/contabilidad/asientos', { fecha: inicio, glosa: 'Arriendo', lineas: [linea('6.1.01.001', 300_000, 0), linea('1.1.01.001', 0, 300_000)] });
  });

  afterAll(() => ctx?.cerrar());

  it('escapa el XML', () => {
    expect(escaparXml(`a & b < c > "d" 'e'`)).toBe('a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;');
  });

  it('mapea cada línea de los estados y los totales a un concepto', async () => {
    const conceptos = await ok('GET', '/ifrs/xbrl/conceptos');
    expect(conceptos).toEqual(conceptosXbrl());
    for (const l of LINEAS_EEFF) expect(conceptos.some((c: any) => c.linea === l.codigo)).toBe(true);
    expect(conceptos.find((c: any) => c.linea === 'sf_efectivo')).toEqual({ linea: 'sf_efectivo', nombre: 'Efectivo y equivalentes al efectivo', concepto: 'ifrs-full:CashAndCashEquivalents', tipo: 'instante', extension: false });
    expect(conceptos.find((c: any) => c.linea === 'rf_unidades_reajuste')).toMatchObject({ concepto: 'erpia:ResultadoPorUnidadesDeReajuste', extension: true, tipo: 'duracion' });
    expect(conceptos.find((c: any) => c.linea === 'total_activos')).toMatchObject({ concepto: 'ifrs-full:Assets', tipo: 'instante' });
  });

  it('genera un documento XBRL bien formado con los mismos valores que los estados', async () => {
    const res = await descargar(`/ifrs/xbrl?hasta=${hoy}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/xml/);
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`estados-ifrs-\\d+-[\\dkK]-${hoy}\\.xbrl`));
    const xml = await res.text();
    expect(bienFormado(xml)).toBe(true);
    expect(xml).toContain('xlink:href="https://xbrl.ifrs.org/taxonomy/2024-03-27/full_ifrs_entry_point_2024-03-27.xsd"');
    expect(xml).toMatch(/<xbrli:identifier scheme="http:\/\/www\.sii\.cl\/rut">\d+-[\dkK]<\/xbrli:identifier>/);
    expect(xml).toContain('<xbrli:measure>iso4217:CLP</xbrli:measure>');
    expect(xml).toContain('valida con el destinatario');
    expect(xml).toContain(`<xbrli:instant>${Number(hoy.slice(0, 4)) - 1}-12-31</xbrli:instant>`);

    const e = await ok('GET', `/contabilidad/estados?hasta=${hoy}`);
    expect(hecho(xml, 'Assets', 'I_actual')).toBe(e.situacion.totalActivos.actual);
    expect(hecho(xml, 'Assets', 'I_actual')).toBe(2_500_000);
    expect(hecho(xml, 'EquityAndLiabilities', 'I_actual')).toBe(2_500_000);
    expect(hecho(xml, 'CashAndCashEquivalents', 'I_actual')).toBe(2_500_000);
    expect(hecho(xml, 'IssuedCapital', 'I_actual')).toBe(2_000_000);
    // El resultado del período va dentro de los resultados acumulados.
    expect(hecho(xml, 'RetainedEarnings', 'I_actual')).toBe(500_000);
    expect(hecho(xml, 'Revenue', 'D_actual')).toBe(800_000);
    expect(hecho(xml, 'AdministrativeExpense', 'D_actual')).toBe(300_000);
    expect(hecho(xml, 'ProfitLoss', 'D_actual')).toBe(500_000);
    expect(hecho(xml, 'Assets', 'I_anterior')).toBe(0);
  });

  it('sin comparativo solo trae los contextos del período; sin sesión 401', async () => {
    const xml = await (await descargar(`/ifrs/xbrl?hasta=${hoy}&comparativo=no`)).text();
    expect(bienFormado(xml)).toBe(true);
    expect(xml).not.toContain('I_anterior');
    expect((await fetch(`${base}/ifrs/xbrl`)).status).toBe(401);
  });
});
