import type { MedioPago } from '@erpia/dominio';
import type { Producto } from '../../tipos';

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
  /** Mesón: precio ofrecido en la cotización que se está vendiendo. */
  precioCotizado?: number;
}

/** Precio unitario de una línea: el cotizado, o el del producto más sus extras. */
export const precioLinea = (l: LineaCarrito) => l.precioCotizado ?? l.producto.precio + (l.modificadores ?? []).reduce((t, o) => t + o.precioExtra, 0);

export interface PagoCarrito {
  medio: MedioPago;
  monto: number;
  recibido?: number;
}

export interface VentaEnEspera {
  id: string;
  creada: string;
  lineas: LineaCarrito[];
}

export interface EstadoCaja {
  caja: { id: string; nombre: string; modoPos: string; activa: boolean; sucursal: { id: string; nombre: string } };
  configuracion: { topeDescuento: number; formatoBalanza: 'peso' | 'precio' };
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
  creadaEn: string;
  caja: string;
  sucursal: string;
  vendedor: string;
  lineas: { descripcion: string; cantidad: number; precioUnitario: number; descuento: number; total: number; nota: string | null }[];
  totales: { descuento: number; neto: number; exento: number; iva: number; total: number };
  redondeo: number;
  propina: number;
  pedido: number | null;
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
  ingresos: number;
  retiros: number;
  porMedio: { medio: MedioPago; esperado: number; declarado: number | null; diferencia: number | null }[];
  diferencia: number | null;
}
