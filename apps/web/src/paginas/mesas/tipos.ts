import type { OpcionElegida } from '../pos/tipos';

export interface ProductoCarta {
  id: string;
  nombre: string;
  descripcion: string | null;
  foto: string | null;
  categoriaId: string | null;
  esAlcohol: boolean;
  agotado: boolean;
  grupos: string[];
  precio: number;
}
export interface Carta {
  categorias: { id: string; nombre: string }[];
  grupos: { id: string; nombre: string; obligatorio: boolean; maximo: number; opciones: OpcionElegida[] }[];
  productos: ProductoCarta[];
}

/** Una línea del pedido que se está armando, antes de enviarlo. */
export interface LineaNueva {
  uid: string;
  productoId: string;
  nombre: string;
  cantidad: number;
  modificadores: OpcionElegida[];
  nota: string;
  precio: number;
}

export type Avance = 'por_aprobar' | 'por_pagar' | 'en_preparacion' | 'listo' | 'rechazado' | 'anulado';

export interface PedidoMesa {
  id: string;
  origen: 'comensal' | 'mozo';
  avance: Avance;
  comensal: string | null;
  numero: number | null;
  motivo: string | null;
  resueltoPor: string | null;
  creadoEn: string;
  cobrado: boolean;
  conAlcohol: boolean;
  lineas: { productoId: string; descripcion: string; cantidad: number; modificadores: OpcionElegida[]; nota: string | null; precio: number }[];
}

export interface CuentaMesa {
  id: string;
  estado: 'abierta' | 'cerrada';
  mesa: { id: string; nombre: string };
  sucursalId: string;
  abiertaEn: string;
  comensales: number | null;
  mozo: { id: string; nombre: string } | null;
  puedoAtender: boolean;
  llamado: 'mozo' | 'cuenta' | null;
  pago: 'al_final' | 'al_pedir';
  total: number;
  pedidos: PedidoMesa[];
}

export interface ConfiguracionMesas {
  pago: 'al_final' | 'al_pedir';
  mozos: 'todas' | 'propias';
  pedidosQr: boolean;
  qrAbreMesa: boolean;
}

export interface ListaMesas {
  configuracion: ConfiguracionMesas;
  mesas: {
    id: string;
    nombre: string;
    cuenta: null | {
      id: string;
      abiertaEn: string;
      comensales: number | null;
      mozo: { id: string; nombre: string } | null;
      puedoAtender: boolean;
      llamado: 'mozo' | 'cuenta' | null;
      porAprobar: number;
      listos: number;
      total: number;
    };
  }[];
}

/** Identificador al azar. `crypto.randomUUID` solo existe con https, y un celular puede entrar por la red del local sin él. */
export function nuevoId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const totalNuevo = (lineas: LineaNueva[]) => lineas.reduce((t, l) => t + l.precio * l.cantidad, 0);
export const unidadesDe = (lineas: { cantidad: number }[]) => lineas.reduce((t, l) => t + l.cantidad, 0);
/** Lo que se envía a la API. */
export const cuerpoDe = (lineas: LineaNueva[]) =>
  lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, modificadores: l.modificadores.map((m) => m.id), ...(l.nota ? { nota: l.nota } : {}) }));
