/** Tipos y textos de las facturas de exportación (DTE 110, hito C7.2). */
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';

export type MonedaExportacion = 'USD' | 'EUR';

/** Una fila de las tablas de Aduana (Anexo 51). */
export interface FilaTabla {
  codigo: number;
  nombre: string;
}

/** GET /exportacion/tablas */
export interface TablasAduana {
  paises: FilaTabla[];
  puertos: FilaTabla[];
  vias: FilaTabla[];
  clausulas: FilaTabla[];
  modalidades: FilaTabla[];
  formasPago: FilaTabla[];
  tiposBulto: FilaTabla[];
  unidades: FilaTabla[];
  monedas: { codigo: MonedaExportacion; nombre: string }[];
  porDefecto: { clausula: number; modalidad: number; via: number; formaPago: number; unidadPeso: number };
}

/** Las tablas de Aduana casi no cambian: se piden una vez por sesión. */
export function useTablasAduana(activa = true) {
  return useQuery({
    queryKey: ['exportacion', 'tablas'],
    queryFn: async () => (await api.get<TablasAduana>('/exportacion/tablas')).data,
    staleTime: Infinity,
    enabled: activa,
  });
}

export interface AduanaRespuesta {
  modalidad: FilaTabla;
  clausula: FilaTabla;
  totalClausula: number;
  via: FilaTabla;
  puertoEmbarque: FilaTabla;
  puertoDesembarque: FilaTabla;
  paisDestino: FilaTabla;
  formaPago: FilaTabla;
  flete: number | null;
  seguro: number | null;
  totalBultos: number | null;
  tipoBulto: FilaTabla | null;
  pesoBruto: number | null;
  pesoNeto: number | null;
  unidadPeso: FilaTabla | null;
  nombreTransporte: string | null;
}

export type CondicionExportacion = 'contado' | 'credito';

export interface ExportacionResumen {
  id: string;
  numero: number;
  fecha: string;
  estado: 'emitida' | 'anulada';
  cliente: { id: string; razonSocial: string; pais: number | null; paisNombre: string | null };
  moneda: MonedaExportacion;
  tipoCambio: number;
  totalOrigen: number;
  total: number;
  saldoOrigen: number;
  saldo: number;
  condicion: CondicionExportacion;
  vencimiento: string;
  estadoCobro: 'pendiente' | 'pagada' | null;
  documento: { id: string; tipoDte: number; folio: number | null; estado: string; error: string | null } | null;
}

export interface ExportacionDetalle extends ExportacionResumen {
  sucursal: { id: string; nombre: string };
  cliente: ExportacionResumen['cliente'] & { identificadorFiscal: string | null; direccion: string | null };
  lineas: { linea: number; productoId: string; descripcion: string; cantidad: number; precioUnitario: number; totalOrigen: number; total: number; series: string[]; seriesPorAnotar: number }[];
  aduana: AduanaRespuesta;
  /** Saldo pendiente a su valor registrado en pesos (con los ajustes mensuales). */
  saldoRegistrado: number;
  cobros: {
    id: string;
    numero: number;
    fecha: string;
    estado: string;
    montoOrigen: number;
    tipoCambio: number;
    monto: number;
    montoRebajado: number;
    /** Positivo = ganancia, negativo = pérdida. */
    diferenciaCambio: number;
  }[];
  asientoId: string | null;
  nota: string | null;
  anulacion: { fecha: string; motivo: string } | null;
}

export const nombreExportacion = (e: { numero: number; documento?: { folio: number | null } | null }) =>
  e.documento?.folio ? `Factura de exportación N° ${e.documento.folio}` : `Exportación N° ${e.numero}`;
