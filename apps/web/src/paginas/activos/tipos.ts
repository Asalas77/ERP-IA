/** Tipos y textos del activo fijo: clases, activos, componentes y depreciación (hito C5.1). */

export type MetodoTributario = 'normal' | 'acelerada' | 'instantanea';
export type EstadoActivo = 'en_uso' | 'dado_de_baja';

/** GET /activos/clases */
export interface ClaseActivo {
  id: string;
  codigo: string;
  nombre: string;
  vidaUtilFinancieraMeses: number;
  vidaUtilTributariaMeses: number;
  /** En porcentaje del valor: 10 es 10 %. */
  valorResidualPct: number;
  activa: boolean;
}

export interface Referencia {
  id: string;
  nombre: string;
  codigo?: string;
}

/** Una fila de GET /activos. */
export interface ActivoFila {
  id: string;
  codigo: string;
  descripcion: string;
  clase: Referencia;
  sucursal: Referencia | null;
  centroCosto: Referencia | null;
  /** AAAA-MM-DD */
  fechaAlta: string;
  valorCompra: number;
  metodoTributario: MetodoTributario;
  depreciacionIfrs: number;
  depreciacionTributaria: number;
  valorLibroIfrs: number;
  valorLibroTributario: number;
  estado: EstadoActivo;
}

export interface Componente {
  id: string;
  nombre: string;
  valor: number;
  vidaUtilFinancieraMeses: number;
  valorResidual: number;
}

/** Una fila de la tabla de depreciación: por período y libro (la IFRS puede venir por componente). */
export interface FilaDepreciacion {
  /** AAAA-MM */
  periodo: string;
  libro: 'ifrs' | 'tributario';
  componenteId?: string | null;
  monto: number;
  asientoId: string | null;
  /** Meses futuros: lo que se depreciará si nada cambia. */
  proyeccion: boolean;
}

/** GET /activos/:id */
export interface ActivoDetalle extends ActivoFila {
  compraId: string | null;
  linea: number | null;
  asientoAltaId: string | null;
  asientoBajaId?: string | null;
  fechaBaja: string | null;
  motivoBaja: string | null;
  componentes: Componente[];
  depreciaciones: FilaDepreciacion[];
}

/** POST /activos/depreciar */
export interface ResultadoDepreciacion {
  periodo?: string;
  activos: number;
  totalIfrs: number;
  totalTributario: number;
  asientoId?: string | null;
}

export const METODOS_TRIBUTARIOS: { valor: MetodoTributario; texto: string; ayuda: string }[] = [
  { valor: 'normal', texto: 'Normal', ayuda: 'Lineal según la vida útil tributaria de la clase.' },
  { valor: 'acelerada', texto: 'Acelerada', ayuda: 'Un tercio de la vida útil tributaria (mínimo 12 meses).' },
  { valor: 'instantanea', texto: 'Instantánea (Pro Pyme)', ayuda: 'Todo el valor el mes del alta, solo en el libro tributario. Solo para empresas en régimen Pro Pyme.' },
];
export const nombreMetodo = (m: string) => METODOS_TRIBUTARIOS.find((x) => x.valor === m)?.texto ?? m;

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';
export const ESTADOS_ACTIVO: Record<EstadoActivo, { texto: string; tono: Tono }> = {
  en_uso: { texto: 'En uso', tono: 'exito' },
  dado_de_baja: { texto: 'Dado de baja', tono: 'neutra' },
};

/** "2026-11" -> "Noviembre 2026". */
export function nombrePeriodoMes(periodo: string): string {
  const [a, m] = periodo.split('-').map(Number);
  const meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  return `${meses[m - 1] ?? m} ${a}`;
}

/** 84 -> "84 meses (7 años)". */
export function textoVida(meses: number): string {
  const anios = meses / 12;
  const textoAnios = Number.isInteger(anios) ? `${anios} ${anios === 1 ? 'año' : 'años'}` : `${anios.toLocaleString('es-CL', { maximumFractionDigits: 1 })} años`;
  return `${meses} meses (${textoAnios})`;
}
