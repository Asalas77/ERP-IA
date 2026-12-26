/** Tipos y textos de monedas, tipos de cambio y diferencias de cambio (hito C7.1). */
import type { DatosMoneda, Moneda } from '@erpia/dominio';

export type { Moneda };
export type MonedaExtranjera = Exclude<Moneda, 'CLP'>;

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export type FuentePortal = 'mindicador' | 'cmf';

/** Conexión con el portal de indicadores en internet. */
export interface ConexionIndicadores {
  automatico: boolean;
  fuente: FuentePortal;
  /** Hora de Chile de la descarga diaria. */
  hora: number;
  /** Última descarga completa. */
  ultimaEn: string | null;
  error: string | null;
  portales: { codigo: FuentePortal; nombre: string; disponible: boolean }[];
}

/** GET /monedas */
export interface RespuestaMonedas {
  monedas: DatosMoneda[];
  /** Hay un portal de indicadores disponible: se puede descargar. */
  descargaAutomatica: boolean;
  indicadores: ConexionIndicadores;
  /** Monedas extranjeras usadas por proveedores, compras, cuentas de tesorería o créditos. */
  enUso: MonedaExtranjera[];
  /** De las en uso, las que no tienen valor con la fecha de hoy. */
  faltaHoy: MonedaExtranjera[];
  hoy: string;
}

export type FuenteTipoCambio = 'manual' | 'cmf' | 'importado' | 'mindicador';

export const FUENTES_TIPO_CAMBIO: Record<FuenteTipoCambio, { texto: string; tono: Tono }> = {
  manual: { texto: 'Manual', tono: 'neutra' },
  mindicador: { texto: 'mindicador.cl', tono: 'exito' },
  cmf: { texto: 'CMF', tono: 'exito' },
  importado: { texto: 'Importado', tono: 'neutra' },
};

export interface TipoCambio {
  moneda: MonedaExtranjera;
  fecha: string;
  /** Pesos por unidad. */
  valor: number;
  fuente: FuenteTipoCambio;
  actualizadoEn: string;
  actualizadoPor: string | null;
}

/** GET /tipos-cambio?moneda&desde&hasta */
export interface RespuestaTiposCambio {
  moneda: MonedaExtranjera;
  desde: string;
  hasta: string;
  datos: TipoCambio[];
}

/** GET /tipos-cambio/vigente?moneda&fecha: el valor de esa fecha o el último anterior. Sin ninguno, 400. */
export interface TipoCambioVigente {
  moneda: Moneda;
  fechaPedida: string;
  /** Fecha del valor usado. */
  fecha: string;
  valor: number;
  fuente: FuenteTipoCambio | null;
  /** Si el valor tiene más de 5 días. */
  advertencia: string | null;
}

/** POST /tipos-cambio/importar (guardar=false: vista previa). */
export interface ResultadoImportacion {
  moneda: MonedaExtranjera;
  validos: { linea: number; fecha: string; valor: number }[];
  errores: { linea: number; texto: string; mensaje: string }[];
  guardados: number;
  /** Fechas válidas que no se guardaron porque ya tenían un valor manual. */
  respetados: number;
}

export interface ResultadoIndicador {
  fuente: FuentePortal | null;
  recibidos: number;
  guardados: number;
  respetados: number;
  error: string | null;
}

/** POST /tipos-cambio/actualizar */
export interface ResultadoActualizacion {
  periodo: string;
  monedas: ({ moneda: MonedaExtranjera } & ResultadoIndicador)[];
  utm: ResultadoIndicador | null;
}

/* ------------------------------------------------------------------ diferencias de cambio */

export type TipoPartida = 'tesoreria' | 'proveedor' | 'cliente' | 'credito';

export const TIPOS_PARTIDA: { valor: TipoPartida; texto: string; ayuda: string }[] = [
  { valor: 'tesoreria', texto: 'Cuentas de tesorería', ayuda: 'Saldo en moneda extranjera por el tipo de cambio de cierre, contra el saldo en pesos de su cuenta contable.' },
  { valor: 'proveedor', texto: 'Documentos de proveedores', ayuda: 'Saldo pendiente en moneda de origen por el tipo de cambio de cierre, contra su saldo en pesos registrado.' },
  { valor: 'cliente', texto: 'Clientes', ayuda: 'Saldo por cobrar de las facturas de exportación en moneda de origen por el tipo de cambio de cierre, contra su saldo en pesos registrado.' },
  { valor: 'credito', texto: 'Créditos', ayuda: 'Saldo de capital en UF o en dólares por el valor de cierre, contra su saldo en pesos registrado.' },
];

export interface PartidaDiferencia {
  tipo: TipoPartida;
  /** id de la cuenta de tesorería, de la compra, de la venta o del crédito. */
  referencia: string;
  nombre: string;
  moneda: MonedaExtranjera;
  saldoOrigen: number;
  tipoCambio: number;
  /** Saldo registrado en pesos (positivo: el activo o el pasivo). */
  saldoPesos: number;
  /** saldoOrigen × tipoCambio, redondeado al peso. */
  objetivoPesos: number;
  /** objetivoPesos − saldoPesos: cuánto sube (+) o baja (−) el activo o el pasivo. */
  ajuste: number;
  /** Efecto en resultados: positivo = ganancia, negativo = pérdida. */
  resultado: number;
  /** Fecha del tipo de cambio usado (puede ser anterior al cierre). */
  fechaTipoCambio: string;
  enlace: string | null;
}

export type EstadoDiferencias = 'pendiente' | 'registrado' | 'sin_cambios';

export const ESTADOS_DIFERENCIAS: Record<EstadoDiferencias, { texto: string; tono: Tono }> = {
  pendiente: { texto: 'Pendiente', tono: 'practica' },
  registrado: { texto: 'Registrado', tono: 'exito' },
  sin_cambios: { texto: 'Sin cambios', tono: 'neutra' },
};

/** GET /contabilidad/diferencias-cambio/:periodo y su POST …/registrar (que agrega registrado: true). */
export interface RespuestaDiferencias {
  periodo: string;
  /** Último día del mes. */
  fecha: string;
  estado: EstadoDiferencias;
  partidas: PartidaDiferencia[];
  /** Suma de `resultado` (positivo = ganancia neta). */
  total: number;
  asientoId: string | null;
  asiento: { id: string; numero: number; anio: number; fecha: string } | null;
  advertencias: string[];
  periodoCerrado: boolean;
  registrado?: boolean;
}
