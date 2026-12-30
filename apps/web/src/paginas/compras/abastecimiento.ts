export interface SucursalCorta { id: string; nombre: string }
export interface ProductoCorto { id: string; sku: string; nombre: string; unidad: string }

export interface SolicitudCompra {
  id: string;
  numero: number;
  estado: string;
  sucursal: SucursalCorta;
  para: string | null;
  motivo: string | null;
  solicitante: { id: string; nombre: string };
  creadaEn: string;
  motivoRechazo: string | null;
  lineas: { linea: number; producto: ProductoCorto | null; descripcion: string; cantidad: number }[];
  cotizacion: { id: string; numero: number } | null;
  ordenes: { id: string; numero: number }[];
}

export interface Oferta { linea: number; precio: number; cantidad: number; plazoDias: number | null }

export interface ProveedorInvitado {
  id: string;
  razonSocial: string;
  email: string | null;
  enviadaEn: string | null;
  respondida: boolean;
  validez: string | null;
  nota: string | null;
  total: number | null;
  ofertas: Oferta[];
}

export interface CotizacionCompra {
  id: string;
  numero: number;
  estado: string;
  sucursal: SucursalCorta;
  limite: string | null;
  nota: string | null;
  creadaEn: string;
  lineas: { linea: number; producto: ProductoCorto | null; descripcion: string; cantidad: number; ultimoCosto: number | null; solicitudId: string | null }[];
  proveedores: ProveedorInvitado[];
  solicitudes: { id: string; numero: number }[];
  ordenes: { id: string; numero: number; proveedorId: string }[];
  version: string;
}

type Insignia = { texto: string; tono: 'exito' | 'neutra' | 'practica' | 'peligro' };
export const ESTADOS_SOLICITUD: Record<string, Insignia> = {
  enviada: { texto: 'Enviada', tono: 'practica' },
  en_cotizacion: { texto: 'En cotización', tono: 'practica' },
  atendida: { texto: 'Atendida', tono: 'exito' },
  rechazada: { texto: 'Rechazada', tono: 'peligro' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};
export const ESTADOS_COTIZACION_COMPRA: Record<string, Insignia> = {
  borrador: { texto: 'Borrador', tono: 'neutra' },
  enviada: { texto: 'Enviada', tono: 'practica' },
  adjudicada: { texto: 'Adjudicada', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

/** Lo que se lleva a una cotización nueva desde una solicitud o las compras sugeridas. */
export interface LineaParaCotizar {
  producto: ProductoCorto | null;
  descripcion: string;
  cantidad: number;
  solicitudId?: string;
}
export interface PorCotizar {
  sucursalId: string;
  lineas: LineaParaCotizar[];
}
