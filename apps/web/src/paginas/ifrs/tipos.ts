// Formas de las respuestas del hito C9.3 (copia de c9-3-respuestas.ts del contrato): el backend las devuelve así.
// Montos en pesos enteros salvo que se diga otra cosa; fechas AAAA-MM-DD.

/* ---------------------------------------------------------------- Parte A: arrendamientos */

export type MonedaArriendo = 'CLP' | 'UF' | 'USD';
export type TratamientoArriendo = 'derecho_uso' | 'gasto';

export interface ArrendamientoResumen {
  id: string;
  codigo: string; // AR-0001
  descripcion: string;
  tipo: 'local' | 'bodega' | 'vehiculo' | 'equipo' | 'otro';
  proveedor: { id: string; nombre: string } | null;
  fechaInicio: string;
  plazoMeses: number;
  moneda: MonedaArriendo;
  cuota: number; // en la moneda
  tratamiento: TratamientoArriendo;
  estado: 'vigente' | 'terminado';
  /** Al día de hoy (pesos); null con tratamiento gasto. */
  derechoUsoNeto: number | null;
  pasivo: number | null;
  conAsientos: boolean;
}

export interface FilaTablaArriendo {
  mes: number; // 1..n
  periodo: string; // AAAA-MM
  saldoInicial: number; // en la moneda (4 decimales en UF, 2 en USD, enteros en CLP)
  interes: number;
  cuota: number;
  saldoFinal: number;
  /** Valor de la moneda al fin del mes, si se conoce; null si es futuro o falta. */
  valorMoneda: number | null;
  saldoFinalPesos: number | null;
  depreciacion: number; // pesos
}

export interface TablaArrendamiento {
  tasaMensual: number; // fracción (0.0041)
  pasivoInicial: number; // en la moneda
  pasivoInicialPesos: number | null;
  derechoUsoInicial: number | null; // pesos (pasivo en pesos + costos directos)
  mesesReconocidos: number;
  filas: FilaTablaArriendo[];
  totales: { cuotas: number; intereses: number; depreciacion: number };
  advertencias: string[];
}

export interface Arrendamiento extends ArrendamientoResumen {
  sucursal: { id: string; nombre: string } | null;
  centroCosto: { id: string; nombre: string } | null;
  pagoAlInicio: boolean;
  tasaAnual: number;
  costosDirectos: number;
  fechaReconocimiento: string;
  cuentaGasto: { id: string; codigo: string; nombre: string };
  opciones: string | null;
  fechaTermino: string | null;
  motivoTermino: string | null;
  tabla: TablaArrendamiento;
  /** Corriente y no corriente al día de hoy. */
  pasivoCorriente: number | null;
  pasivoNoCorriente: number | null;
  asientos: { id: string; numero: number; anio: number; fecha: string; glosa: string }[];
  advertencias: string[];
}

/** Cuerpo de POST /arrendamientos y /arrendamientos/simular. */
export interface CuerpoArrendamiento {
  descripcion: string;
  tipo: ArrendamientoResumen['tipo'];
  proveedorId?: string | null;
  sucursalId?: string | null;
  centroCostoId?: string | null;
  fechaInicio: string;
  plazoMeses: number;
  moneda: MonedaArriendo;
  cuota: number;
  pagoAlInicio: boolean;
  tasaAnual: number;
  costosDirectos?: number;
  fechaReconocimiento?: string | null;
  tratamiento?: TratamientoArriendo | null; // null/ausente: por defecto según norma y plazo
  cuentaGastoId?: string | null;
  opciones?: string | null;
}

/** `detalle` del ajuste mensual 'arrendamientos' (dentro de la respuesta de GET /ajustes/:periodo). */
export interface DetalleAjusteArrendamientos {
  tipo: 'arrendamientos';
  contratos: {
    id: string;
    codigo: string;
    descripcion: string;
    inicio: number; // derecho de uso reconocido este mes (0 si no)
    depreciacion: number;
    interes: number;
    reajuste: number; // + pérdida, − ganancia
    cuota: number; // cuota del mes que deja de ser gasto
    termino: number; // resultado del término anticipado (+ pérdida, − ganancia), 0 si no
    reclasificacion: number; // movimiento a la porción corriente
    pasivoFinal: number;
    advertencia: string | null;
  }[];
}

/* ---------------------------------------------------------------- Parte A: indemnización */

export interface SupuestosIndemnizacion {
  vigenteDesde: string | null; // null: por defecto
  tasaDescuento: number; // % anual
  rotacion: number;
  crecimientoSalarial: number;
  edadRetiro: number;
  porDefecto: boolean;
}

export interface TrabajadorIndemnizacion {
  id: string;
  nombre: string;
  rut: string | null;
  fechaIngreso: string;
  fechaNacimiento: string | null;
  remuneracion: number;
  tipo: 'todo_evento' | 'legal';
  probabilidad: number; // %
  topeAnios: number | null;
  topeUf: number | null;
  fechaRetiro: string | null;
  /** Cálculo al `hasta`; null si ya se retiró. */
  calculo: {
    aniosServicio: number; // con 2 decimales
    aniosHastaPago: number;
    remuneracionTopada: number;
    remuneracionProyectada: number;
    beneficioAtribuido: number;
    obligacion: number;
  } | null;
  enAjusteRegistrado: boolean;
}

export interface Indemnizaciones {
  hasta: string;
  supuestos: SupuestosIndemnizacion;
  historialSupuestos: SupuestosIndemnizacion[];
  trabajadores: TrabajadorIndemnizacion[];
  total: number; // obligación total al hasta
  saldoContable: number; // saldo IFRS de la provisión al hasta
  norma: 'niif_pymes' | 'niif_completas';
  advertencias: string[];
}

export interface DetalleAjusteIndemnizacion {
  tipo: 'indemnizacion';
  obligacion: number;
  saldoAnterior: number;
  gasto: number; // a resultado
  actuarial: number; // por cambio de supuestos (+ pérdida); a ORI con niif_completas, a resultado con niif_pymes
  actuarialEn: 'ori' | 'resultado';
  trabajadores: { id: string; nombre: string; obligacion: number; retirado: boolean }[];
}

/* ---------------------------------------------------------------- Parte B: revisiones de activos */

export interface ComponenteRevision {
  componenteId: string;
  nombre: string;
  librosAntes: number;
  valorNuevo: number;
  mesesRestantes: number;
  valorResidual: number;
}

export interface RevisionActivo {
  id: string;
  tipo: 'deterioro' | 'reversion' | 'revaluacion' | 'vida_util';
  fecha: string;
  valorLibrosAntes: number;
  valorNuevo: number;
  /** valorNuevo − valorLibrosAntes (negativo en deterioro). */
  diferencia: number;
  componentes: ComponenteRevision[];
  indicios: string[];
  valorRazonableMenosCostos: number | null;
  valorEnUso: number | null;
  importeRecuperable: number | null;
  flujos: { anio: number; monto: number }[] | null;
  tasaDescuento: number | null;
  nivelValorRazonable: 1 | 2 | 3 | null;
  fuente: string | null;
  observacion: string | null;
  /** Reparto del asiento: a resultado y a superávit (ORI). */
  aResultado: number;
  aSuperavit: number;
  asiento: { id: string; numero: number; anio: number } | null;
  anulada: boolean;
  /** Solo la última no anulada con período abierto. */
  anulable: boolean;
  creadoPor: string | null;
  creadoEn: string;
}

export interface RevisionesActivo {
  activoId: string;
  modeloPpe: 'costo' | 'revaluacion';
  valorLibrosIfrs: number; // hoy
  deterioroAcumulado: number;
  superavit: number;
  revisiones: RevisionActivo[];
  /** Indicios sugeridos para la lista de verificación de la prueba de deterioro. */
  indiciosSugeridos: string[];
  advertencias: string[];
}

/* ---------------------------------------------------------------- Parte B: inversiones */

export interface InversionResumen {
  id: string;
  nombre: string;
  tipo: 'acciones' | 'fondo_mutuo' | 'deposito' | 'bono' | 'otro';
  cuenta: { id: string; codigo: string; nombre: string };
  cambiosEn: 'resultado' | 'ori';
  nivel: 1 | 2 | 3;
  tecnica: string | null;
  estado: 'vigente' | 'vendida';
  costo: number;
  valorLibros: number; // costo + ajustes
  ultimaValorizacion: { fecha: string; valorRazonable: number } | null;
}

export interface Valorizacion {
  id: string;
  fecha: string;
  valorRazonable: number;
  fuente: string | null;
  valorLibrosAntes: number;
  ajuste: number; // + ganancia
  asiento: { id: string; numero: number; anio: number } | null;
  anulada: boolean;
  anulable: boolean;
  creadoPor: string | null;
  creadoEn: string;
}

export interface Inversion extends InversionResumen {
  valorizaciones: Valorizacion[];
  advertencias: string[];
}

/* ---------------------------------------------------------------- Parte B: hechos posteriores */

export interface PreguntaHechos {
  clave: string;
  texto: string;
  /** Lo habitual: si ocurre, ¿ajusta los estados o solo se revela? */
  sueleSer: 'ajusta' | 'no_ajusta';
  respuesta: 'si' | 'no' | 'no_aplica' | null;
  comentario: string | null;
}

export interface HechoPosterior {
  id: string;
  fechaHecho: string;
  descripcion: string;
  tipo: 'ajusta' | 'no_ajusta';
  efectoEstimado: number | null;
  asiento: { id: string; numero: number; anio: number; glosa: string } | null;
  revelar: boolean;
  creadoPor: string | null;
  creadoEn: string;
}

export interface HechosPosteriores {
  anio: number;
  preguntas: PreguntaHechos[];
  fechaAutorizacion: string | null;
  completada: boolean;
  revisadoPor: string | null;
  revisadoEn: string | null;
  hechos: HechoPosterior[];
  advertencias: string[];
}

/* ---------------------------------------------------------------- Parte B: XBRL */

export interface ConceptoXbrl {
  linea: string; // código EEFF o total (total_activos…)
  nombre: string; // nombre de la línea en español
  concepto: string; // ifrs-full:CashAndCashEquivalents o erpia:…
  tipo: 'instante' | 'duracion';
  extension: boolean; // true si no hay concepto IFRS claro
}
