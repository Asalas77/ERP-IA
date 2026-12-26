import { BadRequestException } from '@nestjs/common';
import { Moneda, MONEDAS_EXTRANJERAS, redondearTipoCambio } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { diasEntre, fechaIso } from '../comun/fechas';
import { parametros } from '../parametros/parametros';

/**
 * Tipos de cambio (hito C7.1): selección del valor vigente en una fecha, lectura del texto pegado desde Excel y de la
 * respuesta de la API de la CMF. Las funciones puras tienen pruebas unitarias; las consultas las usan las compras, los
 * pagos, la tesorería y el ajuste mensual.
 */

export type MonedaExtranjera = Exclude<Moneda, 'CLP'>;
export type FuenteTipoCambio = 'manual' | 'cmf' | 'importado' | 'mindicador';

export interface ValorTipoCambio {
  fecha: string;
  valor: number;
  fuente: FuenteTipoCambio;
}

export interface Vigente {
  moneda: Moneda;
  /** Fecha del valor usado. */
  fecha: string;
  valor: number;
  fuente: FuenteTipoCambio | null;
  advertencia: string | null;
}

/** «dd-mm-aaaa» de una fecha AAAA-MM-DD. */
export const fechaTexto = (f: string) => `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}`;

/** «del USD», «del EUR», «de la UF». */
export const delMoneda = (m: Moneda) => (m === 'CLF' ? 'de la UF' : `del ${m}`);
/** «USD», «EUR», «UF». */
export const nombreCorto = (m: Moneda) => (m === 'CLF' ? 'UF' : m);

export const mensajeFalta = (moneda: Moneda, fecha: string) => `Falta el tipo de cambio ${delMoneda(moneda)} al ${fechaTexto(fecha)}: ingrésalo en Monedas`;

/**
 * El valor vigente en `fecha`: el de esa fecha o el último anterior (de `valores`, en cualquier orden). Si el último
 * tiene más de `diasMaximos` días se usa igual, con advertencia. Sin ninguno: null.
 */
export function seleccionarVigente(moneda: Moneda, valores: ValorTipoCambio[], fecha: string, diasMaximos: number): Vigente | null {
  if (moneda === 'CLP') return { moneda, fecha, valor: 1, fuente: null, advertencia: null };
  let elegido: ValorTipoCambio | null = null;
  for (const v of valores) if (v.fecha <= fecha && (!elegido || v.fecha > elegido.fecha)) elegido = v;
  if (!elegido) return null;
  const dias = diasEntre(elegido.fecha, fecha);
  const advertencia = dias > diasMaximos ? `El último valor ${delMoneda(moneda)} es del ${fechaTexto(elegido.fecha)} (${dias} días antes)` : null;
  return { moneda, fecha: elegido.fecha, valor: elegido.valor, fuente: elegido.fuente, advertencia };
}

/** El valor vigente en `fecha` según la tabla, o null. */
export async function vigenteEn(q: Q, moneda: Moneda, fecha: string): Promise<Vigente | null> {
  if (moneda === 'CLP') return seleccionarVigente(moneda, [], fecha, 0);
  const filas = await q<{ fecha: Date | string; valor: string; fuente: FuenteTipoCambio }>(
    `SELECT fecha, valor, fuente FROM tipos_cambio WHERE moneda = $1 AND fecha <= $2::date ORDER BY fecha DESC LIMIT 1`,
    [moneda, fecha],
  );
  return seleccionarVigente(moneda, filas.map((f) => ({ fecha: fechaIso(f.fecha)!, valor: Number(f.valor), fuente: f.fuente })), fecha, (await parametros(q)).tipoCambioDias);
}

/** Como vigenteEn, pero sin valor responde 400 con «Falta el tipo de cambio…». */
export async function exigirVigente(q: Q, moneda: Moneda, fecha: string): Promise<Vigente> {
  const v = await vigenteEn(q, moneda, fecha);
  if (!v) throw new BadRequestException(mensajeFalta(moneda, fecha));
  return v;
}

/** El tipo de cambio indicado por el usuario o, si no viene, el vigente (que debe existir). */
export async function tipoCambioDe(q: Q, moneda: Moneda, fecha: string, indicado?: number | null): Promise<number> {
  if (moneda === 'CLP') return 1;
  if (indicado !== undefined && indicado !== null) return redondearTipoCambio(indicado);
  return (await exigirVigente(q, moneda, fecha)).valor;
}

/* ------------------------------------------------------------------------------------------- texto pegado */

/** Número escrito a la chilena («38.123,45», «950,5») o con punto decimal («950.25»). */
export function leerNumero(texto: string): number | null {
  const t = texto.trim().replace(/\s/g, '').replace(/^\$/, '');
  if (!t) return null;
  let normal: string;
  if (t.includes(',')) normal = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) normal = t.replace(/\./g, '');
  else normal = t;
  if (!/^\d+(\.\d+)?$/.test(normal)) return null;
  const n = Number(normal);
  return Number.isFinite(n) ? n : null;
}

/** Fecha dd-mm-aaaa, dd/mm/aaaa, dd.mm.aaaa o aaaa-mm-dd; null si no es una fecha válida. */
export function leerFecha(texto: string): string | null {
  const t = texto.trim();
  let a: number, m: number, d: number;
  let p = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (p) {
    [d, m, a] = [Number(p[1]), Number(p[2]), Number(p[3])];
  } else if ((p = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) {
    [a, m, d] = [Number(p[1]), Number(p[2]), Number(p[3])];
  } else return null;
  const fecha = `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const x = new Date(`${fecha}T00:00:00Z`);
  if (Number.isNaN(x.getTime()) || x.getUTCMonth() + 1 !== m || x.getUTCDate() !== d) return null;
  return fecha;
}

export interface ResultadoTexto {
  validos: { linea: number; fecha: string; valor: number }[];
  errores: { linea: number; texto: string; mensaje: string }[];
}

/**
 * Lee el texto pegado desde Excel: una línea «fecha;valor» (o separadas por tabulador; con coma solo si el valor usa
 * punto decimal). Acepta coma decimal y fechas dd-mm-aaaa. Las líneas vacías se omiten y una fila de títulos al
 * comienzo se ignora. Si una fecha se repite, vale la última.
 */
export function parsearTexto(texto: string): ResultadoTexto {
  const validos = new Map<string, { linea: number; fecha: string; valor: number }>();
  const errores: ResultadoTexto['errores'] = [];
  const lineas = texto.replace(/\r/g, '').split('\n');
  lineas.forEach((cruda, i) => {
    const linea = i + 1;
    const t = cruda.trim();
    if (!t) return;
    let partes = t.split(/[;\t]/).map((x) => x.trim());
    if (partes.length === 1 && t.includes(',')) partes = t.split(',').map((x) => x.trim());
    if (partes.length < 2) {
      errores.push({ linea, texto: t.slice(0, 120), mensaje: 'Falta el valor: usa «fecha;valor»' });
      return;
    }
    const fecha = leerFecha(partes[0]);
    const valor = leerNumero(partes[1]);
    if (!fecha && !valor && validos.size === 0 && errores.length === 0 && /[a-z]/i.test(t)) return; // títulos
    if (!fecha) {
      errores.push({ linea, texto: t.slice(0, 120), mensaje: 'La fecha no es válida: usa dd-mm-aaaa' });
      return;
    }
    if (valor === null || valor <= 0) {
      errores.push({ linea, texto: t.slice(0, 120), mensaje: 'El valor no es un número mayor que 0' });
      return;
    }
    if (valor >= 1e12) {
      errores.push({ linea, texto: t.slice(0, 120), mensaje: 'El valor es demasiado grande' });
      return;
    }
    validos.set(fecha, { linea, fecha, valor: redondearTipoCambio(valor) });
  });
  return { validos: [...validos.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)), errores };
}

/* ------------------------------------------------------------------------------------------- CMF */

/** Recurso de la API de la CMF (api.cmfchile.cl/api-sbifv3/recursos_api) y la llave de su respuesta. */
export const RECURSO_CMF: Record<MonedaExtranjera, { recurso: string; llave: string }> = {
  USD: { recurso: 'dolar', llave: 'Dolares' },
  EUR: { recurso: 'euro', llave: 'Euros' },
  CLF: { recurso: 'uf', llave: 'UFs' },
};

export const urlCmf = (moneda: MonedaExtranjera, anio: number, mes: number, apiKey: string) =>
  `https://api.cmfchile.cl/api-sbifv3/recursos_api/${RECURSO_CMF[moneda].recurso}/${anio}/${String(mes).padStart(2, '0')}?apikey=${encodeURIComponent(apiKey)}&formato=json`;

/** Lee la respuesta JSON de la CMF: `{ Dolares: [{ Valor: '950,12', Fecha: '2026-12-01' }] }`. Ignora las filas ilegibles. */
export function leerRespuestaCmf(moneda: MonedaExtranjera, cuerpo: unknown): { fecha: string; valor: number }[] {
  const lista = (cuerpo as Record<string, unknown> | null)?.[RECURSO_CMF[moneda].llave];
  if (!Array.isArray(lista)) return [];
  const salida: { fecha: string; valor: number }[] = [];
  for (const fila of lista) {
    const f = fila as { Valor?: unknown; Fecha?: unknown };
    const fecha = typeof f.Fecha === 'string' ? leerFecha(f.Fecha) : null;
    const valor = typeof f.Valor === 'string' ? leerNumero(f.Valor) : typeof f.Valor === 'number' ? f.Valor : null;
    if (fecha && valor && valor > 0) salida.push({ fecha, valor: redondearTipoCambio(valor) });
  }
  return salida;
}

export const esMonedaExtranjera = (m: string): m is MonedaExtranjera => (MONEDAS_EXTRANJERAS as string[]).includes(m);
