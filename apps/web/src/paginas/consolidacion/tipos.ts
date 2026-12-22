// Formas de las respuestas de la API de consolidación (hito C9.2), copiadas del contrato con el backend.
// Montos en la moneda del grupo (enteros en CLP; 2 decimales en USD/EUR).

export type MonedaGrupo = 'CLP' | 'USD' | 'EUR';

export interface EmpresaDisponible {
  empresaId: string;
  nombre: string;
  rut: string;
}

export interface Miembro {
  id: string;
  empresaId: string;
  nombre: string;
  rut: string;
  tipo: 'filial' | 'asociada';
  participacion: number; // porcentaje
  desde: string; // AAAA-MM-DD
  cuentaInversionId: string | null;
  cuentaInversion: { codigo: string; nombre: string } | null;
  tipoCambioHistorico: number | null;
  /** false si la persona ya no tiene acceso a esa empresa. */
  accesible: boolean;
}

export interface LineaEliminacionManual {
  linea: string; // código EEFF sf_* o rf_*
  debe: number;
  haber: number;
}

export interface EliminacionManual {
  id: string;
  anio: number;
  glosa: string;
  motivo: string;
  lineas: LineaEliminacionManual[];
  creadoPor: string | null;
  creadoEn: string;
}

export interface GrupoResumen {
  id: string;
  nombre: string;
  moneda: MonedaGrupo;
  miembros: number;
}

export interface Grupo extends GrupoResumen {
  matriz: { empresaId: string; nombre: string; rut: string };
  miembros: number;
  lista: Miembro[];
  eliminaciones: EliminacionManual[];
}

/** Una columna de los estados: la matriz o una filial (las asociadas no se suman línea a línea). */
export interface ColumnaEmpresa {
  empresaId: string;
  nombre: string;
  rol: 'matriz' | 'filial';
  participacion: number;
}

export interface Par {
  actual: number;
  anterior: number;
}

export interface FilaConsolidada {
  codigo: string; // sf_*, rf_*, o las propias: sf_no_controladoras, rf_asociadas, sf_diferencia_conversion
  nombre: string;
  seccion: string; // activo_corriente, ..., patrimonio, o 'resultados'
  /** Subtotal o total recalculado (no se suma por empresa). */
  calculada: boolean;
  /** Por empresa, en el orden de `columnas`. */
  empresas: Par[];
  eliminaciones: Par;
  consolidado: Par;
}

export interface Ajuste {
  tipo: 'saldos' | 'ventas' | 'inversion' | 'no_controladoras' | 'asociada' | 'manual' | 'conversion';
  glosa: string;
  lineas: { linea: string; debe: number; haber: number }[];
}

export interface EstadosConsolidados {
  grupo: { id: string; nombre: string; moneda: MonedaGrupo };
  hasta: string;
  hastaAnterior: string | null;
  columnas: ColumnaEmpresa[];
  situacion: FilaConsolidada[];
  resultados: FilaConsolidada[];
  totales: {
    activos: Par;
    pasivos: Par;
    patrimonio: Par; // incluye no controladoras
    diferencia: Par; // activos − pasivos − patrimonio; 0 si cuadra
  };
  resultado: {
    consolidado: Par;
    controladora: Par;
    noControladoras: Par;
  };
  asociadas: { empresaId: string; nombre: string; participacion: number; patrimonio: number; valorParticipacion: number; resultadoParticipacion: number }[];
  conversion: {
    aplica: boolean;
    tipos: { empresaId: string; nombre: string; cierre: number; promedio: number; historico: number; diferencia: number }[];
  };
  /** Todas las eliminaciones y ajustes del período actual, para explicar la columna de eliminaciones. */
  ajustes: Ajuste[];
  advertencias: string[];
  calculadoEn: string;
}

export interface Intercompania {
  hasta: string;
  saldos: {
    acreedora: { empresaId: string; nombre: string }; // la que cobra
    deudora: { empresaId: string; nombre: string }; // la que paga
    porCobrar: number; // según la que cobra
    porPagar: number; // según la que paga
    eliminado: number;
    diferencia: number;
  }[];
  transacciones: {
    vendedora: { empresaId: string; nombre: string };
    compradora: { empresaId: string; nombre: string };
    ventas: number; // netas, según la vendedora
    compras: number; // netas, según la compradora
    eliminado: number;
    diferencia: number;
  }[];
  advertencias: string[];
}

/* ------------------------------------------------------------------ cuerpos de las peticiones */

export interface CuerpoGrupo {
  nombre: string;
  moneda: MonedaGrupo;
}

export interface CuerpoMiembro {
  empresaId: string;
  tipo: 'filial' | 'asociada';
  participacion: number;
  desde: string;
  cuentaInversionId?: string | null;
  tipoCambioHistorico?: number | null;
}

export interface CuerpoEliminacion {
  anio: number;
  glosa: string;
  motivo: string;
  lineas: LineaEliminacionManual[];
}

/* ------------------------------------------------------------------ textos */

export const MONEDAS_GRUPO: { valor: MonedaGrupo; texto: string }[] = [
  { valor: 'CLP', texto: 'Pesos chilenos (CLP)' },
  { valor: 'USD', texto: 'Dólares (USD)' },
  { valor: 'EUR', texto: 'Euros (EUR)' },
];

export const TIPOS_MIEMBRO: { valor: Miembro['tipo']; texto: string; ayuda: string }[] = [
  { valor: 'filial', texto: 'Filial', ayuda: 'Controlada (más del 50 %): se suma línea a línea.' },
  { valor: 'asociada', texto: 'Asociada', ayuda: 'Influencia significativa (20 % a 50 %): método de la participación.' },
];

export const TIPOS_AJUSTE: Record<Ajuste['tipo'], string> = {
  saldos: 'Saldos entre empresas',
  ventas: 'Ventas entre empresas',
  inversion: 'Inversión contra patrimonio',
  no_controladoras: 'Participaciones no controladoras',
  asociada: 'Asociada',
  manual: 'Eliminación manual',
  conversion: 'Conversión',
};

/** Filas que solo existen en el consolidado. */
export const FILAS_PROPIAS = new Set(['sf_no_controladoras', 'rf_asociadas', 'sf_diferencia_conversion']);
