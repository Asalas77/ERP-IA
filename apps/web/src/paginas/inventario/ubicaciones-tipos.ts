export type TipoUbicacion = 'venta' | 'reserva' | 'recepcion' | 'danado';

export const TIPOS_UBICACION: Record<TipoUbicacion, string> = { venta: 'Venta', reserva: 'Reserva', recepcion: 'Recepción', danado: 'Dañado' };

export interface Ubicacion {
  id: string;
  codigo: string;
  zona: string | null;
  descripcion: string | null;
  tipo: TipoUbicacion;
  orden: number;
  activa: boolean;
  productos: number;
  unidades: number;
}

export interface ProductoUbicado {
  id: string;
  sku: string;
  nombre: string;
  unidad: string;
  controlLotes?: boolean;
  controlSeries?: boolean;
}

export interface LoteRef {
  id: string;
  codigo: string;
  vencimiento?: string | null;
}

export interface ContenidoUbicacion {
  producto: ProductoUbicado;
  lote: LoteRef | null;
  cantidad: number;
  habitual: boolean;
}

export interface MovimientoUbicacion {
  id: string;
  creadoEn: string;
  tipo: string;
  cantidad: number;
  producto: { nombre: string };
  usuario?: string | null;
}

export interface DetalleUbicacion extends Ubicacion {
  sucursalId: string;
  contenido: ContenidoUbicacion[];
  movimientos: MovimientoUbicacion[];
}

export interface UbicacionesDeProducto {
  sinUbicar: number;
  ubicaciones: {
    ubicacion: { id: string; codigo: string; tipo: TipoUbicacion };
    lote: LoteRef | null;
    cantidad: number;
    habitual: boolean;
    minimo: number | null;
    maximo: number | null;
  }[];
}

export interface PorReponer {
  producto: ProductoUbicado;
  habitual: { id: string; codigo: string };
  cantidad: number;
  minimo: number;
  maximo: number | null;
  sugerido: number;
  desde: { ubicacion: { id: string; codigo: string }; cantidad: number }[];
}

export interface EtiquetaUbicacion {
  id: string;
  codigo: string;
  zona?: string | null;
  descripcion?: string | null;
  qr?: string;
}
