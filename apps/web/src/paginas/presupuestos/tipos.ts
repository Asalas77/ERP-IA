/** Tipos y textos del módulo de presupuestos (hito C8.1): versiones, grilla, real contra presupuesto y control de órdenes. */

export type EstadoPresupuesto = 'borrador' | 'vigente' | 'reemplazado';
export type ControlPresupuesto = 'ninguno' | 'advertir' | 'bloquear';
export type OrigenPresupuesto = 'vacio' | 'copia' | 'real_anterior';
export type TipoCuentaPresupuesto = 'activo' | 'ingreso' | 'costo' | 'gasto';
export type Semaforo = 'bien' | 'atencion' | 'mal';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export type Libro = 'ifrs' | 'tributario';

export interface CuentaCorta {
  id: string;
  codigo: string;
  nombre: string;
}

export interface CuentaPresupuesto extends CuentaCorta {
  tipo: TipoCuentaPresupuesto;
}

export interface CentroPresupuesto {
  id: string;
  codigo: string;
  nombre: string;
}

/** GET /presupuestos?anio (año desc, versión desc). */
export interface Presupuesto {
  id: string;
  anio: number;
  version: number;
  nombre: string;
  estado: EstadoPresupuesto;
  control: ControlPresupuesto;
  toleranciaPct: number;
  nota: string | null;
  total: number;
  creadoPor: string;
  creadoEn: string;
  aprobadoPor: string | null;
  aprobadoEn: string | null;
}

export interface FilaPresupuesto {
  cuenta: CuentaPresupuesto;
  /** null = toda la empresa. */
  centroCosto: CentroPresupuesto | null;
  meses: number[];
  total: number;
}

export interface TotalesTipo {
  meses: number[];
  total: number;
}

/** GET /presupuestos/:id */
export interface PresupuestoDetalle extends Presupuesto {
  filas: FilaPresupuesto[];
  totales: { porMes: number[]; ingresos: TotalesTipo; costos: TotalesTipo; gastos: TotalesTipo; activos: TotalesTipo; resultado: TotalesTipo };
  /** La vigente del mismo año (distinta de esta), para avisar al aprobar qué versión reemplaza. */
  vigenteDelAnio: { id: string; version: number; nombre: string } | null;
}

/** POST /presupuestos/:id/importar */
export interface ResultadoImportacionPresupuesto {
  validos: { linea: number; cuenta: CuentaPresupuesto; centroCosto: CentroPresupuesto | null; meses: number[]; total: number }[];
  errores: { linea: number; texto: string; mensaje: string }[];
  /** Filas guardadas (0 en la vista previa). */
  guardados: number;
}

export interface FilaControl {
  /** «cuentaId|centroId» o el código de la línea. */
  clave: string;
  cuenta: CuentaPresupuesto | null;
  linea: { codigo: string; nombre: string } | null;
  tipo: TipoCuentaPresupuesto;
  centroCosto: CentroPresupuesto | null;
  /** false: cuenta con real pero sin fila en el presupuesto. */
  enPresupuesto: boolean;
  presupuestoMes: number;
  realMes: number;
  presupuestoAcumulado: number;
  realAcumulado: number;
  presupuestoAnual: number;
  realAnual: number;
  compromisos: number;
  disponibleAnual: number;
  variacion: number;
  variacionPct: number | null;
  ejecucionPct: number | null;
  semaforo: Semaforo;
  semaforoTexto: string;
  sobrePresupuestoMes: boolean;
}

export interface TotalControl {
  presupuestoMes: number;
  realMes: number;
  presupuestoAcumulado: number;
  realAcumulado: number;
  presupuestoAnual: number;
  variacion: number;
  variacionPct: number | null;
}

/** GET /presupuestos/control */
export interface RespuestaControl {
  presupuesto: { id: string; anio: number; version: number; nombre: string; control: ControlPresupuesto; toleranciaPct: number } | null;
  mensaje?: string;
  anio: number;
  /** AAAA-MM */
  hasta: string;
  mes: number;
  libro: Libro;
  agrupar: 'cuenta' | 'linea_eeff';
  centroCosto: CentroPresupuesto | null;
  filas: FilaControl[];
  totales: { ingresos: TotalControl; costos: TotalControl; gastos: TotalControl; activos: TotalControl; resultado: TotalControl };
  resumen: { gastoEjecutadoPct: number | null; compromisos: number; cuentasSobrePresupuesto: number };
}

/** Una combinación (cuenta, centro, mes) de la orden controlada contra el presupuesto. */
export interface DetalleExceso {
  cuenta: CuentaCorta;
  centroCosto: CentroPresupuesto | null;
  ambito: 'centro' | 'empresa';
  anio: number;
  mes: number;
  presupuesto: number;
  presupuestoConTolerancia: number;
  real: number;
  /** Compromisos de otras órdenes. */
  compromisos: number;
  /** Disponible antes de esta orden. */
  disponible: number;
  /** Neto de esta orden en la combinación. */
  monto: number;
  exceso: number;
  excede: boolean;
}

/** El control del presupuesto sobre una orden; null sin presupuesto vigente o con control «ninguno». */
export interface PresupuestoOrden {
  presupuestoId: string;
  version: number;
  nombre: string;
  control: 'advertir' | 'bloquear';
  toleranciaPct: number;
  excede: boolean;
  detalle: DetalleExceso[];
  /** Cuentas de la orden sin línea en el presupuesto: pasan sin control. */
  sinPresupuesto: CuentaCorta[];
  calculadoEn: string;
}

/** POST /presupuestos/evaluar-orden */
export interface RespuestaEvaluarOrden {
  presupuesto: PresupuestoOrden | null;
}

export const ESTADOS_PRESUPUESTO: Record<EstadoPresupuesto, { texto: string; tono: Tono }> = {
  borrador: { texto: 'Borrador', tono: 'practica' },
  vigente: { texto: 'Vigente', tono: 'exito' },
  reemplazado: { texto: 'Reemplazado', tono: 'neutra' },
};

export const CONTROLES: { valor: ControlPresupuesto; texto: string; ayuda: string }[] = [
  { valor: 'ninguno', texto: 'Sin control', ayuda: 'Las órdenes de compra se crean y aprueban como siempre.' },
  { valor: 'advertir', texto: 'Advertir', ayuda: 'La orden se crea, pero avisa si excede lo disponible.' },
  { valor: 'bloquear', texto: 'Bloquear', ayuda: 'Una orden que excede queda por aprobar y solo la aprueba quien tiene permiso.' },
];
export const nombreControl = (c: string) => CONTROLES.find((x) => x.valor === c)?.texto ?? c;

/**
 * Semáforo de ejecución con texto: el color no es la única señal. Los umbrales los calcula la API (gasto: ≤ 90 % bien,
 * 90–100 % atención, > 100 % mal; ingreso al revés: ≥ 100 % bien).
 */
export const SEMAFOROS: Record<Semaforo, { texto: string; clase: string; icono: string }> = {
  bien: { texto: 'Bien', clase: 'semaforo-bien', icono: '●' },
  atencion: { texto: 'Atención', clase: 'semaforo-atencion', icono: '▲' },
  mal: { texto: 'Excedido', clase: 'semaforo-mal', icono: '■' },
};

export const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

export const TIPOS_PRESUPUESTABLES: TipoCuentaPresupuesto[] = ['ingreso', 'costo', 'gasto', 'activo'];
export const TEXTO_TIPO: Record<TipoCuentaPresupuesto, string> = { ingreso: 'Ingresos', costo: 'Costos', gasto: 'Gastos', activo: 'Compras de activos' };

/** Clave de una fila de la grilla: cuenta y centro (vacío = toda la empresa). */
export const claveFila = (cuentaId: string, centroCostoId: string | null | undefined) => `${cuentaId}|${centroCostoId ?? ''}`;

/** Monto entero a partir de lo que se escribe en una celda: "1.234.567", "$ 1234", "1234,4". NaN si no es número. */
export function leerCelda(texto: string): number {
  const t = texto.trim().replace(/[$\s]/g, '');
  if (!t) return 0;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

/** Reparte un total en 12 meses enteros: el resto del redondeo va a los primeros meses. */
export function repartirEn12(total: number): number[] {
  const base = Math.floor(total / 12);
  const resto = total - base * 12;
  return Array.from({ length: 12 }, (_, i) => base + (i < resto ? 1 : 0));
}
