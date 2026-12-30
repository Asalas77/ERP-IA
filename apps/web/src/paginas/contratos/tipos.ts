export type TipoContrato = 'venta' | 'compra';

export interface LineaContrato {
  id: string;
  producto: { id: string; sku: string; nombre: string; unidad: string };
  cantidad: number | null;
  precio: number;
  reservado: number;
  consumido: number;
  disponible: number | null;
}

export interface Contrato {
  id: string;
  numero: number;
  tipo: TipoContrato;
  nombre: string;
  estado: string;
  desde: string;
  hasta: string;
  cliente: { id: string; rut: string | null; razonSocial: string } | null;
  proveedor: { id: string; rut: string | null; razonSocial: string } | null;
  sucursales: { id: string; nombre: string }[];
  alAgotar: 'precio_normal' | 'bloquear';
  condiciones: string | null;
  version: string;
  lineas: LineaContrato[];
  documentos?: { tipo: string; id: string; numero: number; fecha: string; cantidad: number; productoId: string }[];
}

export const ESTADOS_CONTRATO: Record<string, { texto: string; tono: 'exito' | 'neutra' | 'practica' | 'peligro' }> = {
  borrador: { texto: 'Borrador', tono: 'neutra' },
  vigente: { texto: 'Vigente', tono: 'exito' },
  terminado: { texto: 'Terminado', tono: 'neutra' },
  anulado: { texto: 'Anulado', tono: 'peligro' },
};

/** Lo usado de lo comprometido (reservado más consumido), en %. null si alguna línea no tiene tope. */
export function avanceContrato(lineas: LineaContrato[]): number | null {
  if (!lineas.length || lineas.some((l) => l.cantidad === null)) return null;
  const total = lineas.reduce((t, l) => t + l.cantidad!, 0);
  return total ? Math.round((lineas.reduce((t, l) => t + l.reservado + l.consumido, 0) / total) * 100) : 0;
}
