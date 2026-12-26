import { redondearTipoCambio } from '@erpia/dominio';
import { z } from 'zod';
import { diasEntre } from '../comun/fechas';
import { leerRespuestaCmf, type MonedaExtranjera, urlCmf } from './tipos-cambio';

/**
 * Portales de indicadores en internet. A ninguno se le envía dato alguno de la empresa: solo qué indicador y de qué año o mes.
 * - mindicador.cl: público y sin clave. Republica los valores del Banco Central (dólar observado, euro, UF) y la UTM.
 * - CMF: la API oficial, con CMF_API_KEY.
 */
export type FuentePortal = 'mindicador' | 'cmf';
export const PORTALES: Record<FuentePortal, string> = { mindicador: 'mindicador.cl', cmf: 'CMF' };

export interface ValorDia {
  fecha: string;
  valor: number;
}

const BASE_MINDICADOR = 'https://mindicador.cl/api';
/** Dirección del portal; con INDICADORES_URL=off la instalación no se conecta. */
const baseMindicador = () => (process.env.INDICADORES_URL || BASE_MINDICADOR).replace(/\/+$/, '');

export const portalDisponible = (f: FuentePortal) => (f === 'cmf' ? Boolean(process.env.CMF_API_KEY) : baseMindicador() !== 'off');

const CODIGO_MINDICADOR = { USD: 'dolar', EUR: 'euro', CLF: 'uf', UTM: 'utm' } as const;
type Indicador = keyof typeof CODIGO_MINDICADOR;

const SerieMindicador = z.object({ codigo: z.string(), serie: z.array(z.object({ fecha: z.string(), valor: z.number() })).max(1000) });

/** Lee `{ codigo, serie: [{ fecha: '2026-12-24T03:00:00.000Z', valor }] }`. La hora es la medianoche de Chile. */
export function leerMindicador(indicador: Indicador, cuerpo: unknown): ValorDia[] {
  const r = SerieMindicador.safeParse(cuerpo);
  if (!r.success || r.data.codigo !== CODIGO_MINDICADOR[indicador]) throw new Error('la respuesta no tiene el formato esperado');
  return r.data.serie
    .map((x) => ({ fecha: x.fecha.slice(0, 10), valor: x.valor }))
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.fecha) && x.valor > 0 && x.valor < 1e11)
    .map((x) => ({ ...x, valor: redondearTipoCambio(x.valor) }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}

async function pedirJson(url: string, portal: FuentePortal): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    // El mensaje de fetch puede traer la dirección, que en la CMF lleva la clave.
    throw new Error((e as Error).name === 'TimeoutError' ? `${PORTALES[portal]} no contestó a tiempo` : `no hay conexión con ${PORTALES[portal]}`);
  }
  if (!res.ok) throw new Error(`${PORTALES[portal]} respondió ${res.status}`);
  return res.json().catch(() => {
    throw new Error(`${PORTALES[portal]} no entregó datos`);
  });
}

/** Lo que entregó el portal se comparte entre empresas un rato: con muchas, la descarga diaria es una sola consulta. */
const MINUTOS_MEMORIA = 20;
const memoria = new Map<string, { hasta: number; valores: Promise<ValorDia[]> }>();
export const olvidarIndicadores = () => memoria.clear();

function conMemoria(clave: string, pedir: () => Promise<ValorDia[]>): Promise<ValorDia[]> {
  const ahora = Date.now();
  for (const [k, v] of memoria) if (v.hasta <= ahora) memoria.delete(k);
  const guardada = memoria.get(clave);
  if (guardada) return guardada.valores;
  const valores = pedir();
  memoria.set(clave, { hasta: ahora + MINUTOS_MEMORIA * 60_000, valores });
  // Un error no se recuerda: el próximo intento vuelve a preguntar.
  valores.catch(() => memoria.delete(clave));
  return valores;
}

const mesesEntre = (desde: string, hasta: string) => {
  const meses: [number, number][] = [];
  for (let a = Number(desde.slice(0, 4)), m = Number(desde.slice(5, 7)); a * 100 + m <= Number(hasta.slice(0, 4)) * 100 + Number(hasta.slice(5, 7)); m === 12 ? ((a += 1), (m = 1)) : (m += 1)) meses.push([a, m]);
  return meses;
};

/** Valores publicados entre dos fechas, en orden. */
export async function pedirValores(portal: FuentePortal, indicador: Indicador, desde: string, hasta: string): Promise<ValorDia[]> {
  const partes =
    portal === 'mindicador'
      ? [...new Set(mesesEntre(desde, hasta).map(([a]) => a))].map((anio) =>
          conMemoria(`mindicador:${indicador}:${anio}`, async () => leerMindicador(indicador, await pedirJson(`${baseMindicador()}/${CODIGO_MINDICADOR[indicador]}/${anio}`, portal))))
      : mesesEntre(desde, hasta).map(([a, m]) =>
          conMemoria(`cmf:${indicador}:${a}-${m}`, async () => leerRespuestaCmf(indicador as MonedaExtranjera, await pedirJson(urlCmf(indicador as MonedaExtranjera, a, m, process.env.CMF_API_KEY!), portal))));
  return (await Promise.all(partes)).flat().filter((v) => v.fecha >= desde && v.fecha <= hasta);
}

/** Días sin valores pasados los cuales ya no se compara: una diferencia grande puede ser real. */
const DIAS_COMPARABLES = 31;

/**
 * Separa los valores que saltan más de `maximo` por ciento contra el anterior: un error del portal descuadraría la
 * contabilidad. `conocidos` son los que ya tiene la empresa; uno ingresado a mano confirma el salto y los siguientes pasan.
 */
export function separarSaltos(nuevos: ValorDia[], conocidos: ValorDia[], maximo: number): { buenos: ValorDia[]; raros: ValorDia[] } {
  const buenos: ValorDia[] = [];
  const raros: ValorDia[] = [];
  for (const v of nuevos) {
    let previo: ValorDia | null = null;
    for (const c of [...conocidos, ...buenos]) if (c.fecha < v.fecha && (!previo || c.fecha > previo.fecha)) previo = c;
    const salta = previo && diasEntre(previo.fecha, v.fecha) <= DIAS_COMPARABLES && Math.abs(v.valor / previo.valor - 1) * 100 > maximo;
    (salta ? raros : buenos).push(v);
  }
  return { buenos, raros };
}
