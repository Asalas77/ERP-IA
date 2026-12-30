/** Tipos y textos del módulo de contabilidad: plan de cuentas, asientos, libros y períodos. */

import type { DetalleAjusteArrendamientos, DetalleAjusteIndemnizacion } from '../ifrs/tipos';

export type TipoCuenta = 'activo' | 'pasivo' | 'patrimonio' | 'ingreso' | 'costo' | 'gasto';
export type Libro = 'ambos' | 'ifrs' | 'tributario';
export type TipoAuxiliar = 'cliente' | 'proveedor' | 'banco';

export interface CuentaCorta {
  id: string;
  codigo: string;
  nombre: string;
}

export interface Cuenta extends CuentaCorta {
  tipo: TipoCuenta;
  padreId: string | null;
  nivel: number;
  imputable: boolean;
  exigeAuxiliar: TipoAuxiliar | null;
  exigeCentroCosto: boolean;
  activa: boolean;
  conMovimientos: boolean;
}

export interface CentroCosto {
  id: string;
  codigo: string;
  nombre: string;
  sucursalId: string | null;
  activo: boolean;
}

export interface ValorDimension {
  id: string;
  codigo: string;
  nombre: string;
  activo: boolean;
}

export interface Dimension {
  id: string;
  nombre: string;
  activa: boolean;
  valores: ValorDimension[];
}

export interface Periodo {
  anio: number;
  mes: number;
  estado: 'abierto' | 'cerrado';
  cerradoPor: string | null;
  cerradoEn: string | null;
  asientos: number;
}

export interface AsientoResumen {
  id: string;
  anio: number;
  numero: number;
  /** AAAA-MM-DD */
  fecha: string;
  tipo: string;
  origen: string | null;
  origenId: string | null;
  glosa: string;
  total: number;
  reversaDe: string | null;
  reversadoPor: string | null;
  vigente: boolean;
}

export interface LineaAsiento {
  linea: number;
  cuenta: CuentaCorta;
  debe: number;
  haber: number;
  libro: Libro;
  centroCosto: { id: string; codigo: string; nombre: string } | null;
  dimensiones: { dimension: string; valor: string }[];
  auxiliar: { tipo: string; id: string; nombre: string; rut: string | null } | null;
  glosa: string | null;
  /** Línea en moneda extranjera (C7.1): moneda, monto de origen (positivo) y tipo de cambio; null en pesos. */
  moneda?: string | null;
  montoOrigen?: number | null;
  tipoCambio?: number | null;
}

export interface Asiento extends AsientoResumen {
  creadoPor: string;
  creadoEn: string;
  lineas: LineaAsiento[];
  /** Ruta de la web al hecho de origen, p. ej. '/compras/<id>'. */
  enlace: { ruta: string; texto: string } | null;
}

export interface LineaNueva {
  cuentaId: string;
  debe: number;
  haber: number;
  libro?: Libro;
  centroCostoId?: string | null;
  dimensiones?: Record<string, string>;
  auxiliarTipo?: TipoAuxiliar | null;
  auxiliarId?: string | null;
  glosa?: string;
}

export interface ResumenContable {
  periodoActual: Periodo;
  ultimoAsiento: AsientoResumen | null;
  sinContabilizar: number;
  asientosMes: number;
}

export interface FilaDeterminacion {
  clave: string;
  descripcion: string;
  grupo: string;
  referencia: { tipo: 'categoria' | 'categoria_gasto'; id: string; nombre: string } | null;
  cuenta: CuentaCorta | null;
}

export interface Recurrente {
  id: string;
  glosa: string;
  diaMes: number;
  desde: string;
  hasta: string | null;
  proximo: string;
  activo: boolean;
  total: number;
}

export interface ResultadoRecontabilizar {
  creados: number;
  rehechos: number;
  omitidos: number;
  errores: { origen: string; origenId: string; mensaje: string }[];
}

export interface LibroDiario {
  asientos: Asiento[];
  totalDebe: number;
  totalHaber: number;
  truncado?: boolean;
}

export interface MovimientoMayor {
  asientoId: string;
  numero: number;
  fecha: string;
  glosa: string;
  debe: number;
  haber: number;
  saldo: number;
  auxiliar: string | null;
  tipo: string;
  /** Moneda de origen de la línea (C7.1); null en pesos. */
  moneda?: string | null;
  /** Con signo: positivo en el debe, negativo en el haber. */
  montoOrigen?: number | null;
  tipoCambio?: number | null;
  /** Solo con enOrigen=1. */
  saldoOrigen?: number;
}

export interface LibroMayor {
  cuenta: Cuenta;
  saldoInicial: number;
  movimientos: MovimientoMayor[];
  totalDebe: number;
  totalHaber: number;
  saldoFinal: number;
  /** Monedas extranjeras con movimientos en la cuenta (C7.1). */
  monedas?: string[];
  /** Con enOrigen=1: los saldos y totales en la moneda de origen. */
  origen?: { moneda: string; saldoInicial: number; saldoFinal: number; totalDebe: number; totalHaber: number } | null;
}

export interface ColumnasBalance {
  debitos: number;
  creditos: number;
  deudor: number;
  acreedor: number;
  activo: number;
  pasivo: number;
  perdida: number;
  ganancia: number;
}

export interface Balance {
  filas: ({ cuenta: CuentaCorta & { tipo: TipoCuenta } } & ColumnasBalance)[];
  totales: ColumnasBalance;
  /** ganancia − pérdida */
  resultado: number;
  cuadra: boolean;
}

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export const TIPOS_CUENTA: { valor: TipoCuenta; texto: string }[] = [
  { valor: 'activo', texto: 'Activo' },
  { valor: 'pasivo', texto: 'Pasivo' },
  { valor: 'patrimonio', texto: 'Patrimonio' },
  { valor: 'ingreso', texto: 'Ingreso' },
  { valor: 'costo', texto: 'Costo' },
  { valor: 'gasto', texto: 'Gasto' },
];
export const nombreTipoCuenta = (t: string) => TIPOS_CUENTA.find((x) => x.valor === t)?.texto ?? t;

export const TIPOS_ASIENTO: Record<string, { texto: string; tono: Tono }> = {
  apertura: { texto: 'Apertura', tono: 'neutra' },
  automatico: { texto: 'Automático', tono: 'neutra' },
  manual: { texto: 'Manual', tono: 'neutra' },
  recurrente: { texto: 'Recurrente', tono: 'neutra' },
  reversa: { texto: 'Reversa', tono: 'practica' },
  ajuste: { texto: 'Ajuste', tono: 'neutra' },
  cierre: { texto: 'Cierre', tono: 'neutra' },
};
export const nombreTipoAsiento = (t: string) => TIPOS_ASIENTO[t]?.texto ?? t;

export const ORIGENES: Record<string, string> = {
  turno: 'Cierre de turno',
  venta: 'Venta',
  devolucion: 'Devolución',
  garantia_devuelta: 'Garantía de envases devuelta',
  propina_entregada: 'Propinas entregadas',
  sueldos: 'Sueldos',
  pago_sueldos: 'Pago de sueldos',
  movimiento_caja: 'Movimiento de caja',
  movimiento_stock: 'Movimiento de stock',
  compra: 'Compra',
  recepcion: 'Recepción de mercadería',
  pago_proveedor: 'Pago a proveedor',
  uso_anticipo_cliente: 'Uso del saldo a favor de un cliente',
  uso_anticipo_proveedor: 'Uso de un anticipo a proveedor',
  devolucion_proveedor: 'Devolución a proveedor',
  cierre_devolucion_proveedor: 'Devolución a proveedor cerrada sin nota de crédito',
  pago_f29: 'Pago del F29',
  iva_proporcional: 'IVA de uso común sin crédito',
  ila_credito: 'Crédito de ILA de las compras',
  reembolso_anticipo: 'Reembolso de IVA anticipado',
  alta_activo: 'Alta de activo fijo',
  baja_activo: 'Baja de activo fijo',
  depreciacion: 'Depreciación',
  cierre_anual: 'Cierre del ejercicio',
  apertura_anual: 'Apertura del ejercicio',
  ajuste_ifrs: 'Ajuste IFRS',
  diferencia_cambio: 'Diferencias de cambio',
  ingreso_diferido: 'Ingreso diferido',
  transicion_ifrs: 'Transición a IFRS',
  orden_produccion: 'Orden de producción',
  traslado: 'Traslado entre sucursales',
  despacho: 'Guía de despacho',
  venta_tardia: 'Venta sin conexión recibida con el turno cerrado',
};
export const nombreOrigen = (o: string) => ORIGENES[o] ?? o;

export const AUXILIARES: Record<TipoAuxiliar, string> = { cliente: 'Cliente', proveedor: 'Proveedor', banco: 'Banco' };

export const LIBROS: { valor: Libro; texto: string }[] = [
  { valor: 'ambos', texto: 'Ambos libros' },
  { valor: 'ifrs', texto: 'Solo IFRS' },
  { valor: 'tributario', texto: 'Solo tributario' },
];

export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const nombrePeriodo = (anio: number, mes: number) => `${MESES[mes - 1] ?? mes} ${anio}`;

/** "N° 15/2026". */
export const numeroAsiento = (a: { numero: number; anio: number }) => `N° ${a.numero}/${a.anio}`;

/** Hoy en Chile, AAAA-MM-DD. */
export const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
export const inicioMes = (dia = hoy()) => `${dia.slice(0, 7)}-01`;
export const inicioAnio = (dia = hoy()) => `${dia.slice(0, 4)}-01-01`;

/** Resta meses a una fecha AAAA-MM-DD (el día se ajusta al último del mes si no existe). */
export function restarMeses(dia: string, meses: number): string {
  const [a, m, d] = dia.split('-').map(Number);
  const base = new Date(a, m - 1 - meses, 1);
  const ultimo = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  base.setDate(Math.min(d, ultimo));
  return base.toLocaleDateString('sv-SE');
}

/** Monto en pesos a partir de lo que escribe el usuario o trae una planilla: "1.234.567", "$ 1234", 1234.4. */
export function leerMonto(valor: unknown): number {
  if (typeof valor === 'number') return Number.isFinite(valor) ? Math.round(valor) : NaN;
  const texto = String(valor ?? '').trim();
  if (!texto) return 0;
  const limpio = texto.replace(/[$\s]/g, '').replace(/\./g, '').replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

/** Descarga una tabla como CSV con punto y coma (así la abre Excel en Chile) y BOM para los acentos. */
export function descargarCsv(nombre: string, filas: (string | number | null | undefined)[][]) {
  const celda = (v: string | number | null | undefined) => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const texto = filas.map((f) => f.map(celda).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿', texto], { type: 'text/csv;charset=utf-8' }));
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre.endsWith('.csv') ? nombre : `${nombre}.csv`;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/* ------------------------------------------------------------------ cierre mensual y anual (C5.1) */

export type EstadoVerificacion = 'ok' | 'pendiente' | 'advertencia' | 'no_aplica';

export interface Verificacion {
  clave: string;
  titulo: string;
  estado: EstadoVerificacion;
  /** Si no está ok ni no_aplica, impide cerrar el mes. */
  bloquea: boolean;
  detalle: string | null;
  /** Ruta de la web donde se resuelve, p. ej. '/turnos'. */
  enlace: string | null;
}

/** GET /contabilidad/cierre/:anio/:mes */
export interface CierreMes {
  anio: number;
  mes: number;
  estado: 'abierto' | 'cerrado';
  puedeCerrar: boolean;
  verificaciones: Verificacion[];
}

/** Semáforo de la lista de verificación: verde, amarillo, rojo y gris. */
export const ESTADOS_VERIFICACION: Record<EstadoVerificacion, { texto: string; clase: string }> = {
  ok: { texto: 'Listo', clase: 'semaforo-ok' },
  advertencia: { texto: 'Advertencia', clase: 'semaforo-advertencia' },
  pendiente: { texto: 'Pendiente', clase: 'semaforo-pendiente' },
  no_aplica: { texto: 'No aplica', clase: 'semaforo-no-aplica' },
};

/** Un ejercicio (año) en GET /contabilidad/ejercicios. */
export interface Ejercicio {
  anio: number;
  estado: 'abierto' | 'cerrado';
  asientoCierreId: string | null;
  asientoAperturaId: string | null;
  cerradoPor: string | null;
  cerradoEn: string | null;
}

/** POST /contabilidad/ejercicios/:anio/cerrar: el ejercicio con sus dos asientos y los totales. */
export interface ResultadoCierreEjercicio extends Partial<Ejercicio> {
  asientoCierre?: AsientoResumen | null;
  asientoApertura?: AsientoResumen | null;
  resultadoIfrs?: number;
  resultadoTributario?: number;
  cuentas?: number;
}

/* ------------------------------------------------------------------ políticas contables */

export type Norma = 'niif_pymes' | 'niif_completas';
export type PresentacionGastos = 'funcion' | 'naturaleza';
export type MetodoFlujo = 'indirecto' | 'directo';
export type ModeloPpe = 'costo' | 'revaluacion';
export type FormulaInventario = 'promedio_ponderado';

export interface Politica {
  id: string | null;
  /** AAAA-MM-DD */
  vigenteDesde: string;
  norma: Norma;
  monedaFuncional: string;
  presentacionGastos: PresentacionGastos;
  metodoFlujo: MetodoFlujo;
  modeloPpe: ModeloPpe;
  formulaInventario: FormulaInventario;
  /** En porcentaje: 25 es 25 %. */
  tasaImpuestoRenta: number;
  creadoPor: string | null;
  creadoEn: string | null;
  porDefecto?: boolean;
}

/** GET /contabilidad/politicas */
export interface RespuestaPoliticas {
  vigente: Politica;
  historial: Politica[];
  porDefecto?: boolean;
}

export const NORMAS: { valor: Norma; texto: string; ayuda: string }[] = [
  { valor: 'niif_pymes', texto: 'NIIF para las pymes', ayuda: 'La norma de la mayoría de las pymes chilenas: más simple y con menos revelaciones.' },
  { valor: 'niif_completas', texto: 'NIIF completas', ayuda: 'Para empresas que la exige un banco, un inversionista o la CMF.' },
];
export const PRESENTACIONES: { valor: PresentacionGastos; texto: string; ayuda: string }[] = [
  { valor: 'funcion', texto: 'Por función', ayuda: 'Agrupa los gastos según para qué sirven: costo de ventas, distribución, administración.' },
  { valor: 'naturaleza', texto: 'Por naturaleza', ayuda: 'Agrupa los gastos según qué son: mercaderías, remuneraciones, depreciación, otros.' },
];
export const METODOS_FLUJO: { valor: MetodoFlujo; texto: string; ayuda: string; pendiente?: boolean }[] = [
  { valor: 'indirecto', texto: 'Indirecto', ayuda: 'Parte del resultado y lo ajusta por lo que no es caja (depreciación, variación de deudores…).' },
  { valor: 'directo', texto: 'Directo', ayuda: 'Muestra los cobros a clientes y los pagos a proveedores y empleados.', pendiente: true },
];
export const MODELOS_PPE: { valor: ModeloPpe; texto: string; ayuda: string; pendiente?: boolean }[] = [
  { valor: 'costo', texto: 'Modelo del costo', ayuda: 'El activo fijo se muestra a su costo menos la depreciación acumulada.' },
  { valor: 'revaluacion', texto: 'Modelo de revaluación', ayuda: 'El activo fijo se lleva a su valor razonable con tasaciones periódicas: se revalúa desde la ficha de cada activo (solo libro IFRS).' },
];
export const FORMULAS_INVENTARIO: { valor: FormulaInventario; texto: string; ayuda: string }[] = [
  { valor: 'promedio_ponderado', texto: 'Costo promedio ponderado', ayuda: 'Es la fórmula que usa el inventario de ERP-IA.' },
];

export const AVISO_NO_IMPLEMENTADO = 'Aún no implementado: los estados usan el método indirecto';

/* ------------------------------------------------------------------ mapeo a los estados financieros */

export type EstadoEeff = 'situacion' | 'funcion' | 'naturaleza';

/** Una línea del catálogo fijo de los estados (contabilidad/eeff-lineas.ts en la API). */
export interface LineaEeff {
  codigo: string;
  estado: EstadoEeff;
  nombre: string;
  orden: number;
  seccion: string;
  signo: number;
  /** Solo en la situación financiera. */
  corriente?: boolean | null;
  /** Las líneas calculadas (ganancia bruta, resultado…) no reciben cuentas. */
  calculada?: boolean;
}

/** Línea efectiva de una cuenta en un estado. */
export interface LineaAsignada {
  linea: string;
  /** true si el contador la eligió; false si es la por defecto. */
  personalizada: boolean;
}

export interface CuentaMapeo {
  id: string;
  codigo: string;
  nombre: string;
  tipo: TipoCuenta;
  saldoIfrs: number;
  /** null en los estados que no corresponden al tipo de la cuenta. */
  situacion: LineaAsignada | null;
  funcion: LineaAsignada | null;
  naturaleza: LineaAsignada | null;
}

/** GET /contabilidad/mapeo-eeff */
export interface RespuestaMapeo {
  lineas: LineaEeff[];
  cuentas: CuentaMapeo[];
}

export const ESTADOS_EEFF: { valor: EstadoEeff; texto: string; campo: 'lineaSituacion' | 'lineaFuncion' | 'lineaNaturaleza' }[] = [
  { valor: 'situacion', texto: 'Situación financiera', campo: 'lineaSituacion' },
  { valor: 'funcion', texto: 'Resultados por función', campo: 'lineaFuncion' },
  { valor: 'naturaleza', texto: 'Resultados por naturaleza', campo: 'lineaNaturaleza' },
];

const SECCIONES_EEFF: Record<string, string> = {
  activo_corriente: 'Activos corrientes',
  activo_no_corriente: 'Activos no corrientes',
  pasivo_corriente: 'Pasivos corrientes',
  pasivo_no_corriente: 'Pasivos no corrientes',
  patrimonio: 'Patrimonio',
};
/** "activo_no_corriente" -> "Activos no corrientes"; una sección desconocida se muestra legible. */
export const nombreSeccion = (s: string) => SECCIONES_EEFF[s] ?? (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, ' ');

/* ------------------------------------------------------------------ estados financieros */

export interface Comparativo {
  actual: number;
  anterior: number | null;
}

export interface CuentaEstado extends Comparativo {
  id: string;
  codigo: string;
  nombre: string;
}

export interface LineaEstado extends Comparativo {
  codigo: string;
  nombre: string;
  calculada?: boolean;
  cuentas?: CuentaEstado[];
}

export interface SeccionSituacion {
  clave: string;
  nombre: string;
  lineas: LineaEstado[];
  total: Comparativo;
}

export interface FilaPatrimonio {
  concepto: string;
  [componente: string]: number | string | null;
}

export interface LineaFlujo {
  concepto?: string;
  nombre?: string;
  codigo?: string;
  actual?: number;
  monto?: number;
  anterior?: number | null;
}

/** GET /contabilidad/estados */
export interface EstadosFinancieros {
  hasta: string;
  libro: 'ifrs' | 'tributario';
  politica: Politica;
  situacion: {
    secciones: SeccionSituacion[];
    totalActivos: Comparativo;
    totalPasivosPatrimonio: Comparativo;
  };
  resultados: { presentacion: PresentacionGastos; lineas: LineaEstado[] };
  patrimonio: { componentes: string[]; filas: FilaPatrimonio[] };
  flujo: {
    metodo: MetodoFlujo;
    operacion: LineaFlujo[];
    inversion: LineaFlujo[];
    financiamiento: LineaFlujo[];
    variacion: number;
    efectivoInicial: number;
    efectivoFinal: number;
    diferencia: number;
    /** Transacciones que no usaron efectivo (NIIF para las pymes 7.18): aportes en especie, compras de activo a crédito. */
    sinEfectivo?: { concepto: string; monto: number }[];
  };
  advertencias: string[];
  /** Presupuestos (C8.1): con comparar=presupuesto, la columna «anterior» de resultados es el presupuesto acumulado. */
  comparar?: 'anterior' | 'presupuesto';
  presupuesto?: { id: string; anio: number; version: number; nombre: string; hastaMes: number } | null;
}

export const COMPONENTES_PATRIMONIO: Record<string, string> = {
  capital: 'Capital',
  resultados_acumulados: 'Resultados acumulados',
  otras_reservas: 'Otras reservas',
  total: 'Total',
};

/* ------------------------------------------------------------------ ajustes IFRS del mes (C5.2) */

export type TipoAjuste = 'deterioro_deudores' | 'vnr' | 'vacaciones' | 'ingresos_diferidos' | 'arrendamientos' | 'indemnizacion' | 'impuestos_diferidos';
export type EstadoAjuste = 'pendiente' | 'registrado' | 'sin_cambios';
export type TramoDeterioro = 'al_dia' | '1_30' | '31_60' | '61_90' | 'mas_90' | 'mas_180';
export type OrigenTasa = 'historica' | 'manual' | 'defecto';

export const TIPOS_AJUSTE: { valor: TipoAjuste; texto: string }[] = [
  { valor: 'deterioro_deudores', texto: 'Deterioro de deudores' },
  { valor: 'vnr', texto: 'Valor neto realizable de inventarios' },
  { valor: 'vacaciones', texto: 'Provisión de vacaciones' },
  { valor: 'ingresos_diferidos', texto: 'Ingresos diferidos' },
  { valor: 'arrendamientos', texto: 'Arrendamientos' },
  { valor: 'indemnizacion', texto: 'Indemnización por años de servicio' },
  { valor: 'impuestos_diferidos', texto: 'Impuestos diferidos' },
];

export const TRAMOS_DETERIORO: { valor: TramoDeterioro; texto: string }[] = [
  { valor: 'al_dia', texto: 'Al día' },
  { valor: '1_30', texto: '1 a 30 días' },
  { valor: '31_60', texto: '31 a 60 días' },
  { valor: '61_90', texto: '61 a 90 días' },
  { valor: 'mas_90', texto: '91 a 180 días' },
  { valor: 'mas_180', texto: 'Más de 180 días' },
];
export const nombreTramo = (t: string) => TRAMOS_DETERIORO.find((x) => x.valor === t)?.texto ?? t;

export const ORIGENES_TASA: Record<OrigenTasa, { texto: string; tono: Tono }> = {
  historica: { texto: 'Histórica', tono: 'exito' },
  manual: { texto: 'Manual', tono: 'neutra' },
  defecto: { texto: 'Por defecto', tono: 'practica' },
};

export const ESTADOS_AJUSTE: Record<EstadoAjuste, { texto: string; tono: Tono }> = {
  pendiente: { texto: 'Pendiente', tono: 'practica' },
  registrado: { texto: 'Registrado', tono: 'exito' },
  sin_cambios: { texto: 'Sin cambios', tono: 'neutra' },
};

export interface TramoAjuste {
  tramo: TramoDeterioro;
  nombre: string;
  saldo: number;
  tasaPct: number;
  origen: OrigenTasa;
  /** null si no hay historia suficiente. */
  tasaHistoricaPct: number | null;
  tasaDefectoPct: number;
  estimacion: number;
}

export interface DetalleDeterioro {
  tipo: 'deterioro_deudores';
  /** Meses de historia de ventas a crédito (con menos de 6 se usan las tasas por defecto). */
  historiaMeses: number;
  tramos: TramoAjuste[];
  totalSaldo: number;
}

export interface ProductoVnr {
  productoId: string;
  sku: string;
  nombre: string;
  stock: number;
  costo: number;
  precioNeto: number;
  vnr: number;
  ajuste: number;
  sinRotacion: boolean;
  manual: { monto: number; motivo: string } | null;
}

export interface DetalleVnr {
  tipo: 'vnr';
  gastoVentaPct: number;
  diasSinRotacion: number;
  /** Con VNR menor que el costo, sin rotación o con ajuste manual. */
  productos: ProductoVnr[];
  productosRevisados: number;
  totalAutomatico: number;
  totalManual: number;
}

export interface TrabajadorVacaciones {
  nombre: string;
  diasPendientes: number;
  remuneracionDiaria: number;
}

export interface DetalleVacaciones {
  tipo: 'vacaciones';
  /** La base usada (la del período o la del último anterior con base); null si no hay ninguna. */
  periodoBase: string | null;
  trabajadores: (TrabajadorVacaciones & { monto: number })[] | null;
  montoTotal: number | null;
  nota: string | null;
}

export interface BaseGuardadaVacaciones {
  periodo: string;
  trabajadores: TrabajadorVacaciones[] | null;
  montoTotal: number | null;
  nota: string | null;
  actualizadaEn: string;
}

/** GET /contabilidad/ajustes/vacaciones/:periodo */
export interface BaseVacaciones {
  periodo: string;
  base: BaseGuardadaVacaciones | null;
  usada: BaseGuardadaVacaciones | null;
  objetivo: number;
  advertencias: string[];
}

export interface DetalleIngresosDiferidos {
  tipo: 'ingresos_diferidos';
  ingresos: (IngresoDiferido & { reconocerHasta: number; reconocerEnPeriodo: number })[];
  totalReconocer: number;
}

export interface DiferenciaTemporaria {
  cuenta: CuentaCorta & { tipo: 'activo' | 'pasivo' };
  baseIfrs: number;
  baseTributaria: number;
  diferencia: number;
  tasa: number;
  activoPasivo: 'activo' | 'pasivo';
  monto: number;
}

export interface DetalleImpuestosDiferidos {
  tipo: 'impuestos_diferidos';
  tasa: number;
  diferencias: DiferenciaTemporaria[];
  objetivoActivo: number;
  objetivoPasivo: number;
  saldoActivo: number;
  saldoPasivo: number;
  ajusteActivo: number;
  ajustePasivo: number;
  /** En el cálculo sin registrar, los otros ajustes pendientes se simulan como registrados. */
  incluyePendientes: boolean;
}

export type DetalleAjuste =
  | DetalleDeterioro
  | DetalleVnr
  | DetalleVacaciones
  | DetalleIngresosDiferidos
  | DetalleAjusteArrendamientos
  | DetalleAjusteIndemnizacion
  | DetalleImpuestosDiferidos;

export interface TasaEfectiva {
  desde: string;
  hasta: string;
  resultadoAntesImpuestos: number;
  tasaLegalPct: number;
  impuestoTeorico: number;
  impuestoDiferido: number;
  /** El impuesto corriente llega en C9. */
  impuestoCorriente: number | null;
  impuestoCorrienteEstado: string;
  tasaEfectivaPct: number | null;
  diferencia: number;
}

export interface AjusteIfrs {
  tipo: TipoAjuste;
  titulo: string;
  /** Saldos en positivo de la estimación o provisión; ajuste = objetivo − saldoActual. */
  objetivo: number;
  saldoActual: number;
  ajuste: number;
  estado: EstadoAjuste;
  asientoId: string | null;
  asiento: { id: string; numero: number; anio: number; fecha: string } | null;
  detalle: DetalleAjuste;
  advertencias: string[];
}

/** GET /contabilidad/ajustes/:periodo y POST …/registrar */
export interface RespuestaAjustes {
  periodo: string;
  fecha: string;
  periodoCerrado: boolean;
  ajustes: AjusteIfrs[];
  tasaEfectiva: TasaEfectiva;
  /** Solo en el POST. */
  registrados?: TipoAjuste[];
}

/** GET /contabilidad/ajustes/parametros */
export interface ParametrosAjustes {
  gastoVentaPct: number;
  diasSinRotacion: number;
  porDefecto: boolean;
}

/* ------------------------------------------------------------------ ingresos diferidos */

export type TipoIngresoDiferido = 'anticipo_cliente' | 'tarjeta_regalo' | 'otro';
export type EstadoIngresoDiferido = 'vigente' | 'reconocido' | 'anulado';
/** lineal: desde es AAAA-MM. */
export type Reconocimiento = { tipo: 'fecha'; fecha: string } | { tipo: 'lineal'; desde: string; meses: number };

export interface IngresoDiferido {
  id: string;
  descripcion: string;
  tipo: TipoIngresoDiferido;
  cliente: { id: string; razonSocial: string } | null;
  monto: number;
  fecha: string;
  cuentaCobro: CuentaCorta;
  cuentaIngreso: CuentaCorta;
  reconocimiento: Reconocimiento;
  reconocido: number;
  pendiente: number;
  estado: EstadoIngresoDiferido;
  asientoId: string | null;
  creadoEn: string;
}

export const TIPOS_INGRESO_DIFERIDO: { valor: TipoIngresoDiferido; texto: string }[] = [
  { valor: 'anticipo_cliente', texto: 'Anticipo de cliente' },
  { valor: 'tarjeta_regalo', texto: 'Tarjeta de regalo' },
  { valor: 'otro', texto: 'Otro' },
];
export const nombreTipoIngreso = (t: string) => TIPOS_INGRESO_DIFERIDO.find((x) => x.valor === t)?.texto ?? t;

export const ESTADOS_INGRESO_DIFERIDO: Record<EstadoIngresoDiferido, { texto: string; tono: Tono }> = {
  vigente: { texto: 'Vigente', tono: 'exito' },
  reconocido: { texto: 'Reconocido', tono: 'neutra' },
  anulado: { texto: 'Anulado', tono: 'peligro' },
};

/* ------------------------------------------------------------------ notas a los estados financieros */

export interface TablaNota {
  titulo: string | null;
  columnas: string[];
  /** Texto o número (montos en pesos enteros); la primera columna suele ser el concepto. */
  filas: (string | number | null)[][];
  total: (string | number | null)[] | null;
}

export interface NotaEeff {
  clave: string;
  orden: number;
  titulo: string;
  datos: { tablas: TablaNota[] };
  texto: string;
  textoSugerido: string;
  estado: 'borrador' | 'emitida';
  /** false: generada al vuelo, aún no guardada. */
  guardada: boolean;
  editada: boolean;
}

/** GET /contabilidad/notas */
export interface RespuestaNotas {
  hasta: string;
  /** Avisos de las notas (por ejemplo, la revisión de hechos posteriores sin completar), si la API los envía. */
  advertencias?: string[];
  estado: 'sin_guardar' | 'borrador' | 'emitida';
  emitidaEn: string | null;
  emitidaPor: string | null;
  notas: NotaEeff[];
}

/* ------------------------------------------------------------------ transición a IFRS */

export interface Exencion {
  clave: string;
  descripcion: string;
  elegida: boolean;
}

export interface AjusteTransicion {
  tipo: 'deterioro_deudores' | 'vnr' | 'vacaciones' | 'impuestos_diferidos';
  titulo: string;
  /** Negativo disminuye el patrimonio; positivo lo aumenta. */
  efectoPatrimonio: number;
  detalle: DetalleAjuste;
  advertencias: string[];
}

export interface ConciliacionPatrimonio {
  fecha: string;
  patrimonioTributario: number;
  diferenciasPrevias: number;
  patrimonioIfrs: number;
  filas: { concepto: string; monto: number }[];
  cuadra: boolean;
}

/** GET /contabilidad/transicion */
export interface RespuestaTransicion {
  estado: 'borrador' | 'aplicada';
  porDefecto: boolean;
  fechaTransicion: string;
  exenciones: Exencion[];
  propuesta: {
    ajustes: AjusteTransicion[];
    lineas: { cuenta: CuentaCorta; debe: number; haber: number }[];
    conciliacion: ConciliacionPatrimonio;
  } | null;
  conciliacion: ConciliacionPatrimonio | null;
  asientoId: string | null;
  aplicadaEn: string | null;
  aplicadaPor: string | null;
  advertencias: string[];
}
