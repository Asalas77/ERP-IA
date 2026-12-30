import { formatearPesos } from '@erpia/dominio';
import { fechaDia } from '../../formato';

export type TipoDato = 'pesos' | 'numero' | 'porcentaje' | 'texto' | 'fecha' | 'booleano';
export type Operador = 'igual' | 'distinto' | 'en' | 'contiene' | 'mayor' | 'mayor_igual' | 'menor' | 'menor_igual' | 'entre' | 'vacio' | 'no_vacio';
export type TipoPeriodo = 'hoy' | 'ayer' | 'esta_semana' | 'este_mes' | 'mes_pasado' | 'este_anio' | 'ultimos_dias' | 'rango';
type Valor = string | number | boolean;

export interface Filtro {
  campo: string;
  operador: Operador;
  valor?: Valor | (string | number)[];
}
export interface Periodo {
  tipo: TipoPeriodo;
  dias?: number;
  desde?: string;
  hasta?: string;
}
export interface Orden {
  campo: string;
  direccion: 'asc' | 'desc';
}
export interface Definicion {
  conjunto: string;
  medidas: string[];
  dimensiones: string[];
  filtros: Filtro[];
  periodo: Periodo;
  comparar?: 'periodo_anterior' | 'anio_anterior';
  orden?: Orden;
  limite: number;
  grafico?: 'barras' | 'lineas' | 'ninguno';
}

export interface CampoCatalogo {
  clave: string;
  nombre: string;
  descripcion: string;
  tipo: TipoDato;
  operadores: Operador[];
  esTiempo?: boolean;
  esEntidad?: boolean;
  valores?: Record<string, string>;
  porDefecto?: string;
}
export interface ConjuntoCatalogo {
  clave: string;
  nombre: string;
  descripcion: string;
  /** Muestra cómo está hoy: no usa período. */
  foto: boolean;
  medidas: CampoCatalogo[];
  dimensiones: CampoCatalogo[];
  filtros: CampoCatalogo[];
}

export interface Resultado {
  columnas: { clave: string; nombre: string; tipo: TipoDato; esMedida: boolean }[];
  filas: Record<string, unknown>[];
  totales: Record<string, number | null>;
  periodo: { desde: string; hasta: string };
  anterior?: { desde: string; hasta: string };
  truncado: boolean;
}

export interface ReporteResumen {
  id: string;
  nombre: string;
  descripcion: string | null;
  compartido: boolean;
  creador: string;
  esMio: boolean;
  puedeEditar: boolean;
  /** Otros sistemas lo pueden leer por la API, con los permisos que tenga su dueño. Solo él lo decide. */
  disponibleApi: boolean;
  alertas: number;
  conjunto: string;
}
export type ReporteGuardado = Omit<ReporteResumen, 'conjunto'> & { definicion: Definicion };

export interface Alerta {
  id: string;
  nombre: string;
  reporteId: string;
  reporte: string;
  medida: string;
  medidaNombre: string;
  medidaTipo: TipoDato;
  operador: 'mayor' | 'mayor_igual' | 'menor' | 'menor_igual';
  umbral: number;
  frecuencia: 'hora' | 'dia' | 'semana';
  hora: number;
  /** Además de la campana, llega un correo a quien la creó. */
  porCorreo: boolean;
  activa: boolean;
  enAlerta: boolean;
  proximaRevision: string;
  ultimaRevision: string | null;
  ultimoError: string | null;
}

export const PERIODOS: [TipoPeriodo, string][] = [
  ['hoy', 'Hoy'], ['ayer', 'Ayer'], ['esta_semana', 'Esta semana'], ['este_mes', 'Este mes'], ['mes_pasado', 'Mes pasado'], ['este_anio', 'Este año'], ['ultimos_dias', 'Últimos días…'], ['rango', 'Entre fechas…'],
];

/** Cómo se dice cada operador; las fechas se leen distinto que los números. */
export const textoOperador = (o: Operador, tipo: TipoDato = 'numero') =>
  tipo === 'fecha'
    ? { igual: 'es el', distinto: 'no es el', en: 'es alguno de', contiene: 'contiene', mayor: 'después del', mayor_igual: 'desde el', menor: 'antes del', menor_igual: 'hasta el', entre: 'entre', vacio: 'no tiene', no_vacio: 'tiene' }[o]
    : { igual: 'es', distinto: 'no es', en: 'es alguno de', contiene: 'contiene', mayor: 'más de', mayor_igual: 'al menos', menor: 'menos de', menor_igual: 'a lo más', entre: 'entre', vacio: 'no tiene', no_vacio: 'tiene' }[o];

export function darFormato(valor: unknown, tipo: TipoDato): string {
  if (valor === null || valor === undefined) return '—';
  if (typeof valor === 'number') return tipo === 'pesos' ? formatearPesos(valor) : `${valor.toLocaleString('es-CL', { maximumFractionDigits: 3 })}${tipo === 'porcentaje' ? ' %' : ''}`;
  const t = String(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return fechaDia(t);
  if (/^\d{4}-\d{2}$/.test(t)) return new Date(Number(t.slice(0, 4)), Number(t.slice(5)) - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });
  if (/^\d{4}-T[1-4]$/.test(t)) return `Trimestre ${t.slice(6)} de ${t.slice(0, 4)}`;
  return t;
}

/** Variación contra el período anterior; null si antes no había con qué comparar. */
export const variacion = (ahora: number | null, antes: number | null) => (ahora !== null && antes !== null && antes > 0 ? Math.round(((ahora - antes) / antes) * 1000) / 10 : null);

/* ------------------------------------------------------------------ la definición viaja en la dirección */

/** Lee la definición de la dirección. La API la valida entera; aquí basta con que se pueda mostrar. */
export function leerDefinicion(texto: string | null): Definicion | null {
  try {
    const d = JSON.parse(texto ?? 'null');
    if (!d || typeof d.conjunto !== 'string') return null;
    const textos = (x: unknown): string[] => (Array.isArray(x) ? x.filter((y) => typeof y === 'string') : []);
    return {
      ...d, medidas: textos(d.medidas), dimensiones: textos(d.dimensiones),
      filtros: Array.isArray(d.filtros) ? d.filtros.filter((f: Filtro) => typeof f?.campo === 'string' && typeof f.operador === 'string') : [],
      periodo: typeof d.periodo?.tipo === 'string' ? d.periodo : { tipo: 'este_mes' }, limite: Number(d.limite) || 50,
    };
  } catch {
    return null;
  }
}

/** Enlace que abre una definición sin guardarla («Abrir como reporte»). */
export const enlaceReporte = (d: Definicion, nombre?: string) => `/reportes/medida/nuevo?${new URLSearchParams({ d: JSON.stringify(d), ...(nombre ? { nombre } : {}) })}`;

const completo = (f: Filtro) =>
  f.operador === 'vacio' || f.operador === 'no_vacio' || (Array.isArray(f.valor) ? f.valor.length > 0 && (f.operador !== 'entre' || f.valor.length === 2) && f.valor.every((v) => v !== '') : f.valor !== undefined && f.valor !== '');

/** La definición sin los filtros a medio escribir, o null si aún no se puede ejecutar. */
export function paraEjecutar(d: Definicion): Definicion | null {
  const { tipo, dias, desde, hasta } = d.periodo;
  if (!d.medidas.length || (tipo === 'ultimos_dias' && !dias) || (tipo === 'rango' && (!desde || !hasta || desde > hasta))) return null;
  return { ...d, filtros: d.filtros.filter(completo) };
}

export const definicionInicial = (c: ConjuntoCatalogo): Definicion => ({
  conjunto: c.clave, medidas: [c.medidas[0].clave], dimensiones: [c.dimensiones[0].clave], filtros: [], periodo: { tipo: 'este_mes' }, limite: 50,
});
