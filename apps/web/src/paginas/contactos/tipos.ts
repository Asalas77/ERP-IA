export const USOS_CONTACTO = [
  { clave: 'ventas', texto: 'Ventas' },
  { clave: 'cobranza', texto: 'Cobranza' },
  { clave: 'compras', texto: 'Compras' },
  { clave: 'despacho', texto: 'Despacho' },
] as const;
export type UsoContacto = (typeof USOS_CONTACTO)[number]['clave'];

export interface Contacto {
  id?: string;
  nombre: string;
  cargo: string | null;
  correo: string | null;
  telefono: string | null;
  usos: UsoContacto[];
  activo: boolean;
}

export interface Direccion {
  id?: string;
  nombre: string;
  direccion: string;
  comuna: string | null;
  ciudad: string | null;
  contactoId: string | null;
  indicaciones: string | null;
  principal: boolean;
  activa: boolean;
}

export const MAX_CONTACTOS = 30;
export const MAX_DIRECCIONES = 100;
