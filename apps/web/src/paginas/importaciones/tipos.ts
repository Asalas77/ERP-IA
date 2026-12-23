/** Tipos y textos de las importaciones con DIN y su costeo (hito C7.2). */
import type { CodigoMoneda } from '../../formato';
import type { MonedaExtranjera } from '../monedas/tipos';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export type EstadoImportacion = 'abierta' | 'costeada' | 'anulada';

export const ESTADOS_IMPORTACION: Record<EstadoImportacion, { texto: string; tono: Tono }> = {
  abierta: { texto: 'Abierta', tono: 'practica' },
  costeada: { texto: 'Costeada', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export type CriterioProrrateo = 'valor' | 'cantidad' | 'peso';

export const CRITERIOS_PRORRATEO: { valor: CriterioProrrateo; texto: string; ayuda: string }[] = [
  { valor: 'valor', texto: 'Por valor', ayuda: 'Cada producto lleva los costos en proporción a su valor en origen.' },
  { valor: 'cantidad', texto: 'Por cantidad', ayuda: 'Cada unidad lleva la misma parte de los costos.' },
  { valor: 'peso', texto: 'Por peso', ayuda: 'Cada producto lleva los costos en proporción a su peso: indica el peso de cada línea.' },
];

/** Datos de la DIN (declaración de ingreso). fob, flete, seguro y cif en la moneda de la importación; el resto en pesos. */
export interface Din {
  numero: string | null;
  fechaAceptacion: string | null;
  /** Tipo de cambio de Aduana. */
  tipoCambio: number | null;
  fob: number;
  flete: number;
  seguro: number;
  cif: number;
  cifPesos: number;
  derechosPorcentaje: number;
  derechos: number;
  iva: number;
  otrosImpuestos: number;
  pago: { fecha: string; cuentaTesoreria: { id: string; nombre: string }; total: number; asientoId: string | null } | null;
}

/** GET /importaciones → { datos } */
export interface ImportacionResumen {
  id: string;
  numero: number;
  referencia: string;
  estado: EstadoImportacion;
  proveedor: { id: string; razonSocial: string; pais: string | null };
  moneda: MonedaExtranjera;
  sucursal: { id: string; nombre: string };
  criterio: CriterioProrrateo;
  dinNumero: string | null;
  dinPagada: boolean;
  /** Documentos vinculados (no anulados). */
  documentos: number;
  /** Costo total estimado (o el costeado), en pesos. */
  costoTotal: number;
  creadaEn: string;
  fechaCosteo: string | null;
}

export type ClaseDocumento = 'mercaderia' | 'gasto';

export interface DocumentoImportacion {
  compraId: string;
  clase: ClaseDocumento;
  tipo: string;
  etiqueta: string;
  folio: number | null;
  fechaEmision: string;
  estado: string;
  proveedor: { id: string; rut: string | null; razonSocial: string };
  moneda: CodigoMoneda;
  tipoCambio: number | null;
  totalOrigen: number | null;
  neto: number;
  exento: number;
  iva: number;
  total: number;
  /** Pesos que el documento carga a mercaderías en tránsito. */
  transito: number;
}

export interface ResumenCosto {
  mercaderia: number;
  otrosCargos: number;
  gastos: number;
  derechos: number;
  otrosImpuestos: number;
  total: number;
  ivaImportacion: number;
  transitoContabilizado: number;
}

export interface LineaProrrateo {
  compraId: string;
  linea: number;
  productoId: string;
  producto: { nombre: string; sku: string; unidad: string; controlLotes?: boolean; packCantidad?: number | null };
  /** Con qué lotes entrará al costear, en unidades del producto (M2). */
  lotes?: { codigo: string; vencimiento: string | null; cantidad: number }[];
  cantidad: number;
  peso: number | null;
  valorOrigen: number;
  costoFob: number;
  fleteSeguro: number;
  derechos: number;
  gastos: number;
  costoTotal: number;
  costoUnitario: number;
  costoUnitarioAnterior: number | null;
  /** Variación porcentual del costo unitario contra el anterior (null sin anterior). */
  variacion: number | null;
}

/** GET /importaciones/:id (y la respuesta de todas las acciones). */
export interface ImportacionDetalle extends Omit<ImportacionResumen, 'documentos' | 'dinNumero' | 'dinPagada'> {
  din: Din;
  documentos: DocumentoImportacion[];
  resumen: ResumenCosto;
  prorrateo: { criterio: CriterioProrrateo; lineas: LineaProrrateo[]; total: number };
  /** Qué falta para costear (vacío si se puede). */
  pendientes: string[];
  advertencias: string[];
  costeo: { fecha: string; asientoId: string | null; total: number } | null;
  anulacion: { fecha: string; motivo: string } | null;
  creadaPor: string;
}

export const nombreImportacion = (i: { numero: number }) => `Importación N° ${i.numero}`;
