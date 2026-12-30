import type { MedioPago } from '@erpia/dominio';
import type { Cliente, Producto } from '../../tipos';

export interface OpcionElegida {
  id: string;
  nombre: string;
  precioExtra: number;
}

export interface LineaCarrito {
  uid: string;
  producto: Producto;
  cantidad: number;
  descuentoPorcentaje: number;
  /** Restaurante: opciones elegidas y nota para la cocina. */
  modificadores?: OpcionElegida[];
  nota?: string;
  /** Números de serie de las unidades, si el producto los lleva. */
  series?: string[];
}

/** Lo que el POS usa del cliente de la venta. El crédito se vuelve a pedir al cobrar. */
export type ClienteVenta = Pick<Cliente, 'id' | 'razonSocial' | 'limiteCredito' | 'diasCredito' | 'bloqueado' | 'deuda' | 'saldoAFavor'>;

/** Mesón: la cotización que se está vendiendo y lo que ofreció por cada producto, que se respeta. */
export interface CotizacionEnVenta {
  id: string;
  numero: number;
  precios: Record<string, { precio: number; promocion: string | null }>;
}

/** Restaurante: la mesa que se está cobrando y los pedidos cargados. Si llega otro, la API pide volver a cargarla. */
export interface MesaEnVenta {
  cuentaId: string;
  nombre: string;
  pedidoIds: string[];
}

export interface PagoCarrito {
  medio: MedioPago;
  monto: number;
  recibido?: number;
}

export interface VentaEnEspera {
  /** El id con que se registrará: si un envío sin respuesta sí llegó, la API no la duplica. */
  id: string;
  creada: string;
  lineas: LineaCarrito[];
  /** Solo para reconocerla en la lista: al recuperarla se calcula con los precios del momento. */
  total: number;
  cliente: Pick<ClienteVenta, 'id' | 'razonSocial'> | null;
  tipoDocumento: 'boleta' | 'factura';
  cotizacion: CotizacionEnVenta | null;
  mesa?: MesaEnVenta | null;
}

export interface EstadoCaja {
  caja: { id: string; nombre: string; modoPos: string; activa: boolean; sinConexion: boolean; seriePedido?: string | null; sucursal: { id: string; nombre: string } };
  configuracion: {
    topeDescuento: number; formatoBalanza: 'peso' | 'precio';
    /** Los envases se cobran como garantía; y la caja los recibe de vuelta (también si quedaron de antes). */
    garantiaEnvases: boolean; recibeEnvases: boolean;
  };
  turno: null | {
    id: string;
    abiertoEn: string;
    abiertoPor: string;
    fondoInicial: number;
    ventas: number;
    movimientos: { tipo: string; monto: number; motivo: string; creadoEn: string }[];
    esperado?: Record<MedioPago, number>;
    totalVendido?: number;
  };
}

export interface VentaRegistrada {
  id: string;
  documento: { id: string; tipoDte: number; folio: number | null; estado: string; error: string | null } | null;
  numero: number;
  /** Hecha sin conexión: mientras no sube no tiene número, y se reconoce por este código. */
  referencia?: string;
  creadaEn: string;
  caja: string;
  sucursal: string;
  vendedor: string;
  lineas: {
    descripcion: string; cantidad: number; precioUnitario: number; descuento: number; total: number; nota: string | null; series?: string[];
    promocion: { id: string; nombre: string } | null;
  }[];
  totales: { descuento: number; neto: number; exento: number; iva: number; impuestoAdicional?: number; total: number };
  redondeo: number;
  propina: number;
  /** Garantías de envases: cobradas con la venta, fuera de la boleta. */
  garantias?: { descripcion: string; cantidad: number; precio: number; total: number }[];
  pedido: number | null;
  /** La letra de la caja, si el pedido se tomó sin conexión. */
  pedidoSerie?: string | null;
  comandas: { estacion: 'cocina' | 'bar'; lineas: { descripcion: string; cantidad: number; modificadores: string[]; nota: string | null }[] }[];
  totalCobrado: number;
  pagos: { medio: MedioPago; monto: number; recibido: number | null; vuelto: number | null }[];
  /** Venta a crédito (C3): lo que queda por cobrar y cuándo vence. */
  condicion?: 'contado' | 'credito';
  saldo?: number;
  vencimiento?: string | null;
  estadoCobro?: string | null;
}

export interface InformeTurno {
  id: string;
  caja: string;
  sucursal: string;
  abiertoPor: string;
  abiertoEn: string;
  cerradoPor: string | null;
  cerradoEn: string | null;
  fondoInicial: number;
  ventas: { cantidad: number; total: number; redondeo: number };
  propinas: number;
  garantias: number;
  ingresos: number;
  retiros: number;
  porMedio: { medio: MedioPago; esperado: number; declarado: number | null; diferencia: number | null }[];
  diferencia: number | null;
}
