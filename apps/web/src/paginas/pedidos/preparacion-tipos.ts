export type EstadoPreparacion = 'por_preparar' | 'en_curso' | 'lista' | 'despachada' | 'anulada';

export const ESTADOS_PREPARACION: Record<EstadoPreparacion, { texto: string; tono: 'neutra' | 'practica' | 'exito' | 'peligro' }> = {
  por_preparar: { texto: 'Por preparar', tono: 'neutra' },
  en_curso: { texto: 'En curso', tono: 'practica' },
  lista: { texto: 'Lista', tono: 'practica' },
  despachada: { texto: 'Despachada', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'peligro' },
};

export interface LineaPreparacion {
  linea: number;
  pedidoId: string;
  pedidoNumero: number;
  producto: { id: string; sku: string; nombre: string; unidad: string; codigos: string[]; /** Id de la foto. */ foto: string | null; controlLotes: boolean; controlSeries: boolean };
  pedido: number;
  preparado: number | null;
  faltante: string | null;
  bulto: number | null;
  tomar: { ubicacion: string | null; lote: string | null; cantidad: number }[];
  lotes: { numero: string; cantidad: number }[];
  series: string[];
}

export interface Preparacion {
  id: string;
  numero: number;
  estado: EstadoPreparacion;
  sucursal: { id: string; nombre: string };
  responsable: { id: string; nombre: string } | null;
  creadaEn: string;
  avance: number;
  aviso: string | null;
  version: string;
  pedidos: { id: string; numero: number; cliente: string; entrega: string | null; despachoId: string | null; error: string | null }[];
  lineas: LineaPreparacion[];
  bultos: { numero: number; peso: number | null }[];
}

export interface PedidoPorPreparar {
  id: string;
  numero: number;
  cliente: string;
  entrega: string | null;
  lineas: { linea: number; productoId: string; descripcion: string; cantidad: number; alcanza: boolean }[];
  alcanza: boolean;
}
