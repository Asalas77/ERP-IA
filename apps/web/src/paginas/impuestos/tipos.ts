/** Tipos y textos del módulo de impuestos mensuales: libros de compras y ventas, F29, cuadratura con el RCV y honorarios. */

import { MESES } from '../contabilidad/tipos';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

/* ------------------------------------------------------------------ períodos */

/** "2026-11" -> "Noviembre 2026". */
export const nombreMes = (periodo: string) => `${MESES[Number(periodo.slice(5, 7)) - 1] ?? periodo.slice(5, 7)} ${periodo.slice(0, 4)}`;

function moverMes(periodo: string, meses: number): string {
  const [a, m] = periodo.split('-').map(Number);
  const d = new Date(a, m - 1 + meses, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** "2026-01" -> "2025-12". */
export const mesAnterior = (periodo: string) => moverMes(periodo, -1);
export const mesSiguiente = (periodo: string) => moverMes(periodo, 1);

export const esPeriodo = (t: string | null | undefined): t is string => !!t && /^\d{4}-(0[1-9]|1[0-2])$/.test(t);

/* ------------------------------------------------------------------ libros (punto 3) */

export type TipoLibro = 'compras' | 'ventas';

export interface DocumentoLibro {
  id: string | null;
  tipoDte: number | null;
  folio: number | null;
  /** AAAA-MM-DD */
  fecha: string | null;
  rut: string | null;
  razonSocial: string | null;
  exento: number;
  neto: number;
  iva: number;
  ivaNoRecuperable: number;
  otrosImpuestos: number;
  retencion: number;
  total: number;
  /** Ruta dentro de ERP-IA a la venta, la compra o el documento. */
  enlace: string | null;
  /** Compras: si da crédito fiscal. */
  credito?: boolean;
  /** Boletas resumidas por día. */
  cantidad?: number;
  folioDesde?: number | null;
  folioHasta?: number | null;
}

export interface TotalesLibro {
  cantidad?: number;
  exento: number;
  neto: number;
  iva: number;
  ivaNoRecuperable: number;
  otrosImpuestos: number;
  retencion: number;
  total: number;
}

export interface SeccionLibro {
  clave: string;
  titulo: string;
  documentos: DocumentoLibro[];
  totales: TotalesLibro;
}

export interface LibroImpuestos {
  periodo: string;
  tipo: TipoLibro;
  secciones: SeccionLibro[];
  totales: TotalesLibro;
  advertencias: string[];
}

export interface ResultadoLibroElectronico {
  libroId: string;
  estado: string;
}

/* ------------------------------------------------------------------ F29 (punto 4) */

export type EstadoDeclaracion = 'borrador' | 'presentada' | 'pagada' | 'rectificada';

export const ESTADOS_DECLARACION: Record<EstadoDeclaracion, { texto: string; tono: Tono }> = {
  borrador: { texto: 'Propuesta', tono: 'practica' },
  presentada: { texto: 'Presentada', tono: 'neutra' },
  pagada: { texto: 'Pagada', tono: 'exito' },
  rectificada: { texto: 'Rectificada', tono: 'neutra' },
};

export interface DocumentoLineaF29 {
  id: string;
  /** 'venta', 'compra' o 'documento'. */
  tipo: string;
  tipoDte: number | null;
  folio: number | null;
  monto: number;
  /** Datos que la API puede agregar en el detalle completo. */
  fecha?: string | null;
  rut?: string | null;
  razonSocial?: string | null;
  enlace?: string | null;
}

export interface LineaF29 {
  codigo: number | null;
  clave?: 'uso_comun_porcentaje' | 'uso_comun_sin_credito' | 'ila_porcentaje' | 'ila_credito';
  /** Sección del formulario; las del ILA se agrupan por aquí porque sus códigos se configuran. */
  seccion?: string;
  glosa: string;
  monto: number;
  cantidad?: number;
  /** Código del F29 donde va la cantidad (503 para la línea 502, etc.). */
  codigoCantidad?: number;
  origen: { tipo: 'documentos' | 'calculo' | 'manual'; detalle?: string };
  documentos?: DocumentoLineaF29[];
}

export interface ResumenF29 {
  periodo: string;
  estado: EstadoDeclaracion | null;
  ivaDeterminado: number | null;
  remanente: number | null;
  totalAPagar: number | null;
  folio: string | number | null;
  presentadaEn: string | null;
  pagadaEn: string | null;
}

export interface DeclaracionF29 {
  periodo: string;
  estado: EstadoDeclaracion;
  lineas: LineaF29[];
  advertencias: (string | { mensaje?: string; texto?: string })[];
  calculadaEn: string | null;
  folio: string | number | null;
  presentadaEn: string | null;
  presentadaPor: string | null;
  pagadaEn: string | null;
  montoPagado: number | null;
  asientoId: string | null;
  rectificaId: string | null;
  /** Devolución de IVA anticipado que pide el F29 presentado y lo que ya depositó el SII. */
  devolucionAnticipo: {
    solicitada: number;
    recibida: number;
    pendiente: number;
    reembolsos: { id: string; fecha: string; monto: number; reajuste: number; cuenta: string; asientoId: string | null }[];
  } | null;
}

/** Las advertencias se guardan en jsonb: se aceptan textos u objetos con mensaje. */
export const textoAdvertencia = (a: DeclaracionF29['advertencias'][number]) => (typeof a === 'string' ? a : a.mensaje ?? a.texto ?? JSON.stringify(a));

/**
 * Secciones del formulario 29, en el orden del papel. Cada código de monto lleva al lado el código donde el SII pide
 * la cantidad de documentos (502 junto a 503, etc.). `restan` marca las líneas que se descuentan del total.
 */
export const SECCIONES_F29: { titulo: string; codigos: (number | null)[]; seccion?: string }[] = [
  { titulo: 'Débitos', codigos: [503, 502, 110, 111, 512, 513, 510, 509, 538] },
  { titulo: 'Créditos', codigos: [519, 520, 524, 525, 527, 528, 531, 532, 504, null, 537] },
  { titulo: 'Determinación del IVA', codigos: [89, 77] },
  { titulo: 'IVA anticipado (cambio de sujeto)', codigos: [556, 557, 558, 543, 598, 573] },
  { titulo: 'Impuesto adicional a las bebidas (ILA)', codigos: [], seccion: 'ila' },
  { titulo: 'PPM', codigos: [563, 115, 62] },
  { titulo: 'Retenciones', codigos: [151, 39, 48] },
  { titulo: 'Total', codigos: [91] },
];

/** Código del monto -> código de la cantidad. */
export const CODIGO_CANTIDAD: Record<number, number> = { 502: 503, 111: 110, 513: 512, 509: 510, 520: 519, 525: 524, 528: 527, 532: 531 };
export const CODIGOS_QUE_RESTAN = new Set([509, 528, 546, 559]);
export const CODIGOS_TOTAL = new Set([538, 537, 89, 77, 543, 602, 603, 506, 507, 62, 91]);
export const CODIGO_TASA_PPM = 115;
export const CODIGO_TOTAL_A_PAGAR = 91;

/* ------------------------------------------------------------------ RCV (punto 5) */

export interface RcvDoc {
  id?: string;
  tipoDte: number;
  rutContraparte?: string | null;
  rut?: string | null;
  razonSocial: string | null;
  folio: number | null;
  fecha: string | null;
  exento: number;
  neto: number;
  iva: number;
  ivaNoRecuperable?: number;
  total: number;
  estadoSii?: string | null;
  cantidad?: number | null;
  mensaje?: string;
}

export interface DocErp {
  id: string;
  tipoDte: number | null;
  tipo?: string;
  rut?: string | null;
  rutContraparte?: string | null;
  razonSocial: string | null;
  folio: number | null;
  fecha: string | null;
  exento?: number;
  neto: number;
  iva: number;
  total: number;
  /** Estado en ERP-IA (en compras: por_revisar, aceptada…). */
  estado?: string | null;
  enlace?: string | null;
  mensaje?: string;
}

export interface CifrasRcv {
  cantidad: number;
  iva: number;
  total: number;
}

export interface ResultadoCuadratura {
  resumen: { sii: CifrasRcv; erp: CifrasRcv; coinciden: number; soloSii: number; soloErp: number; distintos: number };
  soloSii: RcvDoc[];
  soloErp: DocErp[];
  distintos: { sii: RcvDoc; erp: DocErp; diferencias: { campo: string; sii: unknown; erp: unknown }[]; mensaje?: string }[];
  boletas: { tipoDte: number; dia: string | null; sii: { cantidad: number; total: number }; erp: { cantidad: number; total: number } }[];
}

/** La cuadratura guardada (con su fecha) o solo el resultado: se aceptan ambas formas. */
export interface CuadraturaRcv {
  id?: string;
  tipo?: TipoLibro;
  periodo?: string;
  importacionId?: string | null;
  calculadaEn?: string | null;
  nombreArchivo?: string | null;
  resultado: ResultadoCuadratura;
}

export const CAMPOS_RCV: Record<string, string> = {
  fecha: 'Fecha',
  exento: 'Exento',
  neto: 'Neto',
  iva: 'IVA',
  ivaNoRecuperable: 'IVA no recuperable',
  total: 'Total',
  rut: 'RUT',
  razonSocial: 'Razón social',
  estado: 'Estado',
};

/* ------------------------------------------------------------------ honorarios (punto 6) */

export interface BoletaReportada {
  fila?: number;
  numero?: number | string;
  folio?: number | string;
  rut?: string;
  nombre?: string;
  razonSocial?: string;
  compraId?: string | null;
  mensaje?: string;
  diferencias?: { campo: string; archivo?: unknown; sii?: unknown; erp?: unknown }[];
}

export interface ResultadoHonorarios {
  filas: number;
  nuevas: number;
  existentes: number;
  distintas: BoletaReportada[];
  anuladas: BoletaReportada[];
  ignoradas: { fila: number; motivo: string }[];
}

/* ------------------------------------------------------------------ configuración */

export type RegimenTributario = 'pro_pyme_general' | 'pro_pyme_transparente' | 'semi_integrado';

export const REGIMENES: { valor: RegimenTributario; texto: string; ayuda: string }[] = [
  { valor: 'pro_pyme_general', texto: 'Pro Pyme general (14 D N° 3)', ayuda: 'El más común en pymes: los dueños tributan por los retiros.' },
  { valor: 'pro_pyme_transparente', texto: 'Pro Pyme transparente (14 D N° 8)', ayuda: 'La empresa no paga impuesto de primera categoría: los dueños tributan por todo el resultado.' },
  { valor: 'semi_integrado', texto: 'Semi integrado (14 A)', ayuda: 'Para empresas grandes o que no cumplen los requisitos Pro Pyme.' },
];

export interface ConfiguracionTributaria {
  regimenTributario: RegimenTributario;
  /** En porcentaje: 0.25 es 0,25 %. */
  tasaPpm: number;
}

export interface Utm {
  periodo: string;
  valor: number;
}
