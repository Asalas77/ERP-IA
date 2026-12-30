import type { Unidad } from '../../tipos';
import type { Aprobacion } from '../aprobaciones/tipos';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export interface DocumentoBreve {
  id: string;
  tipoDte: number;
  folio: number | null;
  estado: string;
  error: string | null;
}

export interface PedidoResumen {
  id: string;
  numero: number;
  estado: 'borrador' | 'confirmado' | 'cerrado' | 'anulado';
  estadoEntrega: 'pendiente' | 'parcial' | 'entregado';
  estadoFacturacion: 'pendiente' | 'parcial' | 'facturado';
  cliente: { id: string; rut: string; razonSocial: string };
  sucursal: string;
  vendedor: string;
  condicion: 'contado' | 'credito';
  fechaEntrega: string | null;
  /** Confirmado, sin entregar completo y con la fecha de entrega pasada. */
  atrasado: boolean;
  ordenCliente: string | null;
  total: number;
  creadoEn: string;
}

/** De dónde salió el precio y cuánto hay para entregar: lo común a una línea calculada y a una guardada. */
export interface PrecioLinea {
  /** Precio de góndola; null si no se guardó. */
  precioBase: number | null;
  precioUnitario: number;
  lista: { id: string; nombre: string } | null;
  promocion: { id: string; nombre: string } | null;
  contrato?: { id: string; numero: number } | null;
  /** Existencias en la sucursal; null si el producto no lleva stock. `comprometido` es de otros pedidos. */
  stock: number | null;
  comprometido: number | null;
  disponible: number | null;
  falta: number;
}

export interface Totales {
  descuento: number;
  neto: number;
  exento: number;
  iva: number;
  impuestoAdicional?: number;
  total: number;
}

export interface LineaCalculada extends PrecioLinea {
  productoId: string;
  total: number;
  /** Solo viene si la persona puede ver costos. */
  bajoCosto?: boolean;
}

export interface LineaPedido extends PrecioLinea {
  linea: number;
  productoId: string;
  sku: string;
  unidad: Unidad;
  descripcion: string;
  cantidad: number;
  despachada: number;
  facturada: number;
  pendiente: number;
  /** Números de serie por cada unidad; 0 si el producto no los lleva. */
  seriesPorUnidad: number;
  descuentoPorcentaje: number;
  descuento: number;
  total: number;
  exento: boolean;
}

interface Hito {
  en: string;
  por: string | null;
}

export interface PedidoDetalle extends PedidoResumen {
  cliente: PedidoResumen['cliente'] & { giro: string | null; direccion: string | null; comuna: string | null; ciudad: string | null; facturable: boolean };
  sucursalId: string;
  cotizacion: { id: string; numero: number } | null;
  entrega: { direccion: string | null; comuna: string | null; ciudad: string | null };
  nota: string | null;
  confirmacion: Hito | null;
  cierre: (Hito & { motivo: string | null }) | null;
  anulacion: (Hito & { motivo: string | null }) | null;
  electronica: boolean;
  lineas: LineaPedido[];
  totales: Totales;
  guias: { id: string; numero: number; fecha: string; estado: DespachoResumen['estado']; total: number; documento: DocumentoBreve | null }[];
  facturas: { id: string; numero: number; fecha: string; total: number; saldo: number; vencimiento: string | null; estadoCobro: string | null; documento: DocumentoBreve | null }[];
  /** Cobros que dejaron saldo a favor por este pedido. */
  anticipos: { cobroId: string; numero: number; fecha: string; anticipo: number; disponible: number }[];
  /** Todo el saldo a favor del cliente; null si la persona no ve la cobranza. */
  saldoAFavor: number | null;
  /** La solicitud de aprobación de su confirmación, si calzó con una regla. Mientras espera sigue en borrador y no se edita. */
  aprobacion?: Aprobacion | null;
  version?: string;
}

export interface DespachoResumen {
  id: string;
  numero: number;
  tipo: 'venta' | 'traslado' | 'devolucion';
  estado: 'emitido' | 'facturado' | 'anulado';
  fecha: string;
  cliente: { id: string; rut: string; razonSocial: string } | null;
  pedido: { id: string; numero: number } | null;
  traslado: { id: string; numero: number; destino: string } | null;
  /** La devolución que acompaña y el proveedor que la recibe. */
  devolucionProveedor: { id: string; numero: number; proveedor: { id: string; rut: string | null; razonSocial: string } } | null;
  total: number;
  /** null: nota de entrega interna, hecha sin facturación electrónica. */
  documento: DocumentoBreve | null;
}

export type DatoTransporte = 'transportista' | 'choferRut' | 'choferNombre' | 'patente' | 'fechaSalida';

export interface Transporte {
  categoria: 'autogestionado' | 'tercerizado';
  transportista?: { rut: string };
  chofer?: { rut?: string; nombre?: string };
  patente?: string;
  patenteCarro?: string;
  fechaSalida?: string;
  horaSalida?: string;
  sinDato?: DatoTransporte[];
}

export interface DespachoDetalle extends DespachoResumen {
  sucursal: { nombre: string; direccion: string | null; comuna: string | null };
  ordenCliente: string | null;
  destino: { direccion: string; comuna: string; ciudad: string | null };
  transporte: Partial<Transporte>;
  nota: string | null;
  factura: { numero: number; folio: number | null; documentoId: string | null } | null;
  emision: { en: string; por: string };
  anulacion: { en: string; por: string | null; motivo: string } | null;
  lineas: { linea: number; productoId: string; sku: string; unidad: Unidad; descripcion: string; cantidad: number; precioUnitario: number; descuentoPorcentaje: number; total: number; exento: boolean; series: string[] }[];
  totales: Omit<Totales, 'descuento'>;
}

export interface GrupoPorFacturar {
  /** Mes de la entrega, AAAA-MM. */
  mes: string;
  plazo: { estado: 'este_mes' | 'mes_anterior' | 'vencido'; finDeMes: string; limite: string; dias: number; impedimento: string | null };
  cliente: { id: string; rut: string; razonSocial: string; diasCredito: number };
  sucursal: { id: string; nombre: string };
  total: number;
  guias: {
    id: string; numero: number; fecha: string; total: number; documento: DocumentoBreve | null; pedido: { id: string; numero: number }; ordenCliente: string | null; condicion: 'contado' | 'credito';
  }[];
}

export interface LibroGuias {
  mes: string;
  datos: {
    id: string; folio: number | null; numero: number; fecha: string; rut: string; cliente: string; tipo: 'venta' | 'traslado' | 'devolucion'; neto: number; exento: number; iva: number; total: number;
    estado: 'vigente' | 'anulada'; factura: { numero: number; folio: number | null } | null;
  }[];
  totales: { vigentes: number; anuladas: number; neto: number; exento: number; iva: number; total: number };
}

export const ESTADOS_PEDIDO: Record<PedidoResumen['estado'], { texto: string; tono: Tono }> = {
  borrador: { texto: 'Borrador', tono: 'practica' },
  confirmado: { texto: 'Confirmado', tono: 'exito' },
  cerrado: { texto: 'Cerrado', tono: 'neutra' },
  anulado: { texto: 'Anulado', tono: 'neutra' },
};
export const ENTREGAS: Record<PedidoResumen['estadoEntrega'], string> = { pendiente: 'Sin entregar', parcial: 'Entregado en parte', entregado: 'Entregado' };
export const FACTURACIONES: Record<PedidoResumen['estadoFacturacion'], string> = { pendiente: 'Sin facturar', parcial: 'Facturado en parte', facturado: 'Facturado' };
export const ESTADOS_DESPACHO: Record<DespachoResumen['estado'], { texto: string; tono: Tono }> = {
  emitido: { texto: 'Por facturar', tono: 'practica' },
  facturado: { texto: 'Facturada', tono: 'exito' },
  anulado: { texto: 'Anulada', tono: 'neutra' },
};
export const TIPOS_DESPACHO: Record<DespachoResumen['tipo'], string> = { venta: 'Venta', traslado: 'Traslado interno', devolucion: 'Devolución a proveedor' };

/** La guía de un traslado interno o de una devolución no se factura: vigente es solo «Emitida». */
export const estadoDespacho = (d: { tipo?: DespachoResumen['tipo']; estado: DespachoResumen['estado'] }) =>
  d.tipo && d.tipo !== 'venta' && d.estado === 'emitido' ? { texto: 'Emitida', tono: 'exito' as Tono } : ESTADOS_DESPACHO[d.estado];

/** Lo que se usa de la venta que devuelve la API al facturar. */
export interface FacturaEmpresa {
  id: string;
  numero: number;
  totales: Totales;
  documento: DocumentoBreve | null;
}
