import type { Frecuencia } from '@erpia/dominio';

export type Genera = 'pedido' | 'factura' | 'orden_compra' | 'orden_servicio';
export const GENERA: Record<Genera, string> = { pedido: 'Pedido', factura: 'Factura', orden_compra: 'Orden de compra', orden_servicio: 'Orden de servicio' };

export interface Recurrente {
  id: string;
  nombre: string;
  genera: Genera;
  cliente: { id: string; razonSocial: string } | null;
  proveedor: { id: string; razonSocial: string } | null;
  sucursal: { id: string; nombre: string };
  frecuencia: Frecuencia;
  cada: number;
  dia: number;
  desde: string;
  hasta: string | null;
  veces: number | null;
  proxima: string | null;
  generadas: number;
  modo: 'borrador' | 'automatico';
  estado: 'activa' | 'pausada' | 'terminada';
  condicion: 'contado' | 'credito';
  nota: string | null;
  equipo: string | null;
  problema: string | null;
  version?: string;
  lineas: { producto: { id: string; sku: string; nombre: string; unidad: string }; cantidad: number; precio: number | null }[];
  historial?: { fecha: string; documento: { tipo: string; id: string; numero: number | null } | null; motivo: string | null }[];
}
