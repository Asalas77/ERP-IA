type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';
export type EstadoServicio = 'recibida' | 'por_aprobar' | 'en_reparacion' | 'lista' | 'entregada' | 'anulada';

export const ESTADOS_SERVICIO: Record<EstadoServicio, { texto: string; tono: Tono }> = {
  recibida: { texto: 'Recibida', tono: 'practica' },
  por_aprobar: { texto: 'Espera aprobación', tono: 'practica' },
  en_reparacion: { texto: 'En reparación', tono: 'practica' },
  lista: { texto: 'Lista para entregar', tono: 'exito' },
  entregada: { texto: 'Entregada', tono: 'neutra' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};
export const ABIERTOS = ['recibida', 'por_aprobar', 'en_reparacion', 'lista'] as const;

export const COBROS = { sin_cobro: '', por_enviar: 'Por cobrar', en_caja: 'En la caja', cobrada: 'Cobrada' };
export const RESULTADOS = { reparado: 'Reparado', sin_reparar: 'Sin reparar' };

export interface OrdenResumen {
  id: string;
  numero: number;
  estado: EstadoServicio;
  cliente: { id: string; razonSocial: string } | null;
  contacto: string;
  telefono: string | null;
  equipo: string;
  numeroSerie: string | null;
  enGarantia: boolean;
  tecnico: { id: string; nombre: string } | null;
  comprometidaPara: string | null;
  atrasada: boolean;
  creadaEn: string;
  total: number;
  cobro: keyof typeof COBROS;
}

export interface LineaServicio {
  productoId: string;
  sku: string;
  descripcion: string;
  tipo: string;
  unidad: string;
  cantidad: number;
  cubre: 'cliente' | 'garantia';
  precioUnitario: number;
  descuentoPorcentaje: number;
  total: number;
  costo: number | null;
}

export interface OrdenDetalle extends OrdenResumen {
  sucursal: { id: string; nombre: string; direccion: string | null };
  accesorios: string | null;
  problema: string;
  diagnostico: string | null;
  recibidaPor: string | null;
  serie: { id: string; numero: string; ventaNumero: number | null; garantiaHasta: string | null; vigenteAlRecibir: boolean } | null;
  cotizacion: { id: string; numero: number } | null;
  venta: { id: string; numero: number } | null;
  resultado: keyof typeof RESULTADOS | null;
  entregadaA: string | null;
  entregadaEn: string | null;
  lineas: LineaServicio[];
  eventos: { id: string; estado: EstadoServicio; nota: string | null; fecha: string; usuario: string | null }[];
}
