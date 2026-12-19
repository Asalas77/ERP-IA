// Formas de las respuestas del hito C9.1 (renta anual, F22 y DJ 1879), copiadas del contrato: la API las devuelve así.
// Montos en pesos enteros; factores como fracción (0,039 = 3,9 %).

export type Regimen = 'pro_pyme_general' | 'pro_pyme_transparente' | 'semi_integrado';
export type EstadoDeterminacion = 'borrador' | 'aprobada' | 'contabilizada';
export type SeccionRenta = 'base' | 'agregado' | 'deduccion' | 'percibido' | 'cm';

export interface LineaRenta {
  /** Clave estable: 'base', 'cuenta:<cuentaId>', 'percibido_clientes', 'pagado_proveedores', 'existencias', 'cm', 'manual:<ajusteId>'. */
  clave: string;
  seccion: SeccionRenta;
  glosa: string;
  /** Efecto en la RLI (+ aumenta). Ya incluye el reemplazo manual, si lo hay. */
  monto: number;
  origen: 'automatica' | 'manual';
  /** Solo si un ajuste reemplazó el monto automático. */
  montoCalculado?: number;
  motivo?: string;
  ajusteId?: string;
  /** Explicación breve de cómo se calculó. */
  detalle?: string;
}

export interface AjusteRenta {
  id: string;
  tipo: 'linea' | 'reemplazo';
  clave: string | null;
  seccion: 'agregado' | 'deduccion' | null;
  glosa: string | null;
  monto: number;
  motivo: string;
  usuario: string | null;
  fecha: string;
}

export interface MesPpm {
  periodo: string; // AAAA-MM
  nominal: number;
  factor: number;
  reajustado: number;
}

export interface CorreccionMonetaria {
  aplica: boolean;
  factorInicial: number;
  cptInicial: number;
  cmCpt: number;
  aumentos: { periodo: string; monto: number; factor: number; correccion: number }[];
  disminuciones: { periodo: string; monto: number; factor: number; correccion: number }[];
  activos: { activoId: string; codigo: string; descripcion: string; base: number; factor: number; correccion: number }[];
  existencias: number;
  /** Efecto en la RLI. */
  total: number;
}

export interface RegistroTributario {
  registro: 'RAI' | 'REX' | 'SAC' | 'DDAN';
  saldoInicial: number;
  reajuste: number;
  movimientos: { glosa: string; monto: number }[];
  saldoFinal: number;
}

export interface Registros {
  aplica: boolean;
  /** true si los saldos iniciales vienen del año anterior (no se editan). */
  saldosDesdeAnterior: boolean;
  cptFinal: number;
  capitalReajustado: number;
  retirosReajustados: number;
  sinImputar: number;
  registros: RegistroTributario[];
}

export interface Conciliacion {
  resultadoIfrs: number;
  resultadoTributario: number;
  diferencias: { cuentaId: string; codigo: string; nombre: string; ifrs: number; tributario: number; diferencia: number }[];
  rli: number;
  impuestoCorriente: number;
  impuestoDiferido: number;
  /** null si el resultado IFRS antes de impuestos es <= 0. */
  tasaEfectiva: number | null;
}

export interface Determinacion {
  anio: number;
  regimen: Regimen;
  estado: EstadoDeterminacion;
  /** false si aún no se guardó (GET de un año sin fila). */
  guardada: boolean;
  lineas: LineaRenta[];
  ajustes: AjusteRenta[];
  subtotal: number;
  perdidaArrastreInicial: number;
  /** true si la pérdida inicial viene de la determinación del año anterior (no se edita). */
  perdidaDesdeAnterior: boolean;
  perdidaImputada: number;
  perdidaArrastreFinal: number;
  rli: number;
  tasa: number; // porcentaje
  /** true si la tasa es la del régimen (no se cambió). */
  tasaPorDefecto: boolean;
  impuesto: number;
  ppm: { nominal: number; reajustado: number; fuente: 'f29' | 'cuenta'; meses: MesPpm[] };
  /** impuesto − PPM reajustado: > 0 a pagar, < 0 a devolver. */
  resultado: number;
  correccionMonetaria: CorreccionMonetaria;
  registros: Registros;
  atribucion: { socioId: string; rut: string; nombre: string; porcentaje: number; monto: number }[];
  conciliacion: Conciliacion;
  factores: { periodo: string; factor: number }[]; // 12 meses del año
  ipcFaltantes: string[]; // AAAA-MM
  advertencias: string[];
  asientoProvision: { id: string; numero: number; anio: number } | null;
  asientoCm: { id: string; numero: number; anio: number } | null;
  aprobadaPor: string | null;
  aprobadaEn: string | null;
  calculadaEn: string;
}

export interface Socio {
  id: string;
  rut: string;
  nombre: string;
  porcentaje: number;
}

export interface TratamientoCuenta {
  cuentaId: string;
  codigo: string;
  nombre: string;
  tipo: 'ingreso' | 'costo' | 'gasto';
  tratamiento: 'normal' | 'agregado' | 'deduccion';
}

export interface MesIpc {
  periodo: string;
  indice: number | null;
}

export interface LineaF22 {
  codigo: number | null;
  glosa: string;
  monto: number;
  seccion: 'datos_contables' | 'rli' | 'impuesto' | 'resultado';
  validacion: 'confirmado' | 'por_validar';
}

export interface F22 {
  anio: number; // año comercial
  anioTributario: number; // anio + 1
  regimen: Regimen;
  estadoDeterminacion: EstadoDeterminacion | null;
  declaracion: { id: string; estado: 'borrador' | 'presentada' | 'pagada' | 'rectificada'; folio: number | null; presentadaEn: string | null } | null;
  lineas: LineaF22[];
  advertencias: string[];
}

export interface FilaDj1879 {
  rut: string;
  nombre: string;
  meses: { mes: number; bruto: number; retencion: number }[]; // 12 elementos
  totalBruto: number;
  totalRetencion: number;
}

export interface Dj1879 {
  anio: number;
  filas: FilaDj1879[];
  totales: { bruto: number; retencion: number; informados: number };
  declaracion: { id: string; estado: string; folio: number | null; presentadaEn: string | null } | null;
  advertencias: string[];
}

/* ------------------------------------------------------------------ textos y utilidades de la web */

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export const NOMBRES_REGIMEN: Record<Regimen, string> = {
  pro_pyme_general: 'Pro Pyme general (14 D N° 3)',
  pro_pyme_transparente: 'Pro Pyme transparente (14 D N° 8)',
  semi_integrado: 'Semi integrado (14 A)',
};

export const ESTADOS_DETERMINACION: Record<EstadoDeterminacion, { texto: string; tono: Tono }> = {
  borrador: { texto: 'Borrador', tono: 'practica' },
  aprobada: { texto: 'Aprobada', tono: 'neutra' },
  contabilizada: { texto: 'Contabilizada', tono: 'exito' },
};

export const SECCIONES_RENTA: { seccion: SeccionRenta; titulo: string; ayuda: string }[] = [
  { seccion: 'base', titulo: 'Resultado tributario del año', ayuda: 'Ingresos menos costos y gastos del libro tributario, sin asientos de cierre.' },
  { seccion: 'agregado', titulo: 'Agregados', ayuda: 'Gastos rechazados o no deducibles: aumentan la renta.' },
  { seccion: 'deduccion', titulo: 'Deducciones', ayuda: 'Ingresos no renta o exentos: disminuyen la renta.' },
  { seccion: 'percibido', titulo: 'Base percibida y pagada (Pro Pyme)', ayuda: 'Ventas no cobradas, gastos no pagados y existencias del año (art. 14 D).' },
  { seccion: 'cm', titulo: 'Corrección monetaria', ayuda: 'Efecto de la corrección monetaria del régimen semi integrado.' },
];

export const SECCIONES_F22: { seccion: LineaF22['seccion']; titulo: string }[] = [
  { seccion: 'datos_contables', titulo: 'Datos contables' },
  { seccion: 'rli', titulo: 'Renta líquida imponible' },
  { seccion: 'impuesto', titulo: 'Impuesto de primera categoría' },
  { seccion: 'resultado', titulo: 'Resultado de la liquidación' },
];

export const ESTADOS_DECLARACION_ANUAL: Record<string, { texto: string; tono: Tono }> = {
  borrador: { texto: 'Propuesta', tono: 'practica' },
  presentada: { texto: 'Presentada', tono: 'neutra' },
  pagada: { texto: 'Pagada', tono: 'exito' },
  rectificada: { texto: 'Rectificada', tono: 'neutra' },
};

export const TRATAMIENTOS: { valor: TratamientoCuenta['tratamiento']; texto: string }[] = [
  { valor: 'normal', texto: 'Normal' },
  { valor: 'agregado', texto: 'Agregado (gasto rechazado)' },
  { valor: 'deduccion', texto: 'Deducción (ingreso no renta)' },
];

/** Las respuestas de lista pueden venir como arreglo o como { datos }. */
export const comoLista = <T>(data: T[] | { datos: T[] }): T[] => (Array.isArray(data) ? data : data.datos);

/** 0.039 -> "3,9 %". */
export const textoFactor = (f: number) => `${(f * 100).toLocaleString('es-CL', { maximumFractionDigits: 2 })} %`;

/** 25 -> "25 %"; null -> "—". */
export const textoPorcentaje = (n: number | null | undefined, decimales = 2) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: decimales })} %`;
