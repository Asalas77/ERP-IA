import type { AxiosError } from 'axios';

/** Tipos y textos de traslados, lotes y vencimientos (hito M2). */
interface Corto {
  id: string;
  nombre: string;
}
export interface ProductoCorto extends Corto {
  sku: string;
  unidad: string;
}
export type EstadoTraslado = 'borrador' | 'en_transito' | 'recibido' | 'anulado';

export const ESTADOS_TRASLADO: Record<EstadoTraslado, { texto: string; tono: 'exito' | 'neutra' | 'practica' }> = {
  borrador: { texto: 'Borrador', tono: 'neutra' },
  en_transito: { texto: 'En camino', tono: 'practica' },
  recibido: { texto: 'Recibido', tono: 'exito' },
  anulado: { texto: 'Anulado', tono: 'neutra' },
};

/** Fila de GET /inventario/traslados. */
export interface TrasladoResumen {
  id: string;
  numero: number;
  estado: EstadoTraslado;
  origen: Corto;
  destino: Corto;
  productos: number;
  conDiferencia: boolean;
  nota: string | null;
  creadoEn: string;
  enviadoEn: string | null;
  recibidoEn: string | null;
  anuladoEn: string | null;
}

export interface LoteCantidad {
  id: string;
  codigo: string;
  vencimiento: string | null;
  cantidad: number;
}

export interface LineaTraslado {
  linea: number;
  producto: ProductoCorto;
  cantidad: number;
  recibida: number | null;
  motivoDiferencia: string | null;
  costoUnitario: number | null;
  stockOrigen: number;
  lotes: LoteCantidad[];
  /** Los números de serie que viajan; `llego` es null hasta recibirlo. */
  series: { numero: string; llego: boolean | null }[];
}

interface Lugar extends Corto {
  direccion: string | null;
  comuna: string | null;
}

/** GET /inventario/traslados/:id (y la respuesta de cada acción). */
export interface TrasladoDetalle {
  id: string;
  numero: number;
  estado: EstadoTraslado;
  nota: string | null;
  origen: Lugar;
  destino: Lugar;
  creadoEn: string;
  creadoPor: string;
  enviadoEn: string | null;
  enviadoPor: string | null;
  recibidoEn: string | null;
  recibidoPor: string | null;
  anuladoEn: string | null;
  anuladoPor: string | null;
  motivoAnulacion: string | null;
  /** Al costo con que salió; null si todavía no sale o si la persona no ve costos. */
  valor: number | null;
  lineas: LineaTraslado[];
}

export interface Sugerencias {
  destino: Corto;
  dias: number;
  /** Días de historia con que se calcula lo que sale. */
  historico: number;
  grupos: {
    origen: Corto;
    lineas: {
      producto: ProductoCorto;
      cantidad: number;
      stockDestino: number;
      enCamino: number;
      comprometido: number;
      salidaDiaria: number;
      stockOrigen: number;
      salidaDiariaOrigen: number;
    }[];
  }[];
}

interface TotalVencimiento {
  lotes: number;
  valor: number;
  valorSobrante: number;
}
export interface Vencimiento {
  id: string;
  codigo: string;
  vencimiento: string;
  dias: number;
  diasAviso: number;
  producto: ProductoCorto;
  sucursal: Corto;
  cantidad: number;
  salidaDiaria: number;
  sobrante: number;
  valor: number;
  valorSobrante: number;
}
export interface Vencimientos {
  total: number;
  totales: { vencidos: TotalVencimiento; porVencer: TotalVencimiento };
  datos: Vencimiento[];
}

/** GET /inventario/lotes?productoId= */
export interface LotesProducto {
  productoId: string;
  unidad: string;
  controlLotes: boolean;
  sucursales: (Corto & { stock: number; sinLote: number; lotes: (LoteCantidad & { dias: number | null })[] })[];
}

export interface MovimientoLote {
  id: string;
  fecha: string;
  tipo: string;
  cantidad: number;
  motivo: string | null;
  sucursal: Corto;
  usuario: string | null;
  /** El plato vendido que usó este insumo. */
  plato: string | null;
  origen: { tipo: string; id: string } | null;
  documento: { id: string; tipoDte: number; folio: number | null } | null;
  cliente: { id: string; nombre: string; rut: string | null; telefono: string | null; email: string | null } | null;
  proveedor: { id: string; nombre: string; rut: string | null } | null;
  /** En una producción: los lotes que salieron de este insumo, o los insumos con que se hizo este lote. */
  lotesProduccion: { id: string; codigo: string; producto: string }[];
}
export interface LoteDetalle {
  id: string;
  codigo: string;
  vencimiento: string | null;
  dias: number | null;
  producto: ProductoCorto;
  existencias: { sucursal: Corto; cantidad: number }[];
  enCamino: { trasladoId: string; numero: number; destino: Corto; cantidad: number }[];
  vendido: number;
  vendidoSinCliente: number;
  clientes: number;
  total: number;
  movimientos: MovimientoLote[];
}

export const NOMBRE_MOVIMIENTO: Record<string, string> = {
  inicial: 'Stock inicial', ingreso: 'Ingreso', ajuste: 'Ajuste', merma: 'Merma', venta: 'Venta', devolucion: 'Devolución', devolucion_proveedor: 'Devolución a proveedor', produccion_consumo: 'Consumo de producción',
  produccion_ingreso: 'Ingreso de producción', traslado_salida: 'Salida por traslado', traslado_entrada: 'Entrada por traslado', asignacion: 'Cambio de lote a mano',
};

/** «Vencido hace 3 días», «Vence hoy», «Vence en 5 días». */
export function textoVencimiento(dias: number): string {
  if (dias === 0) return 'Vence hoy';
  if (dias === 1) return 'Vence mañana';
  if (dias === -1) return 'Venció ayer';
  return dias > 0 ? `Vence en ${dias} días` : `Venció hace ${-dias} días`;
}

/** Los datos con que la API acompaña un 409, para distinguirlo. */
export const datosError = <T,>(e: unknown) => (e as AxiosError<{ codigo?: string } & Partial<T>>)?.response?.data;

/** 2.5 -> "2,5": una cantidad para escribirla en un campo. */
export const aCampo = (n: number) => String(n).replace('.', ',');

export interface Serie {
  id: string;
  numero: string;
  estado: 'disponible' | 'vendida' | 'baja' | 'en_camino' | 'entregada';
  producto: { id: string; nombre: string; sku: string };
  sucursal: { id: string; nombre: string };
  venta: { id: string; numero: number; fecha: string; cliente: { id: string; razonSocial: string } | null } | null;
  /** La guía con que se entregó, mientras no se factura. */
  guia: { id: string; numero: number; fecha: string; cliente: { id: string; razonSocial: string } | null } | null;
  garantia: { hasta: string; vigente: boolean } | null;
}

export interface SerieDetalle extends Serie {
  historia: { id: string; tipo: string; motivo: string | null; fecha: string; sucursal: string; usuario: string | null; ventaNumero: number | null; guiaNumero: number | null }[];
}

export const ESTADO_SERIE: Record<Serie['estado'], { texto: string; tono: string; detalle: string }> = {
  disponible: { texto: 'Disponible', tono: 'exito', detalle: 'En stock' },
  vendida: { texto: 'Vendida', tono: 'neutra', detalle: 'Vendida' },
  entregada: { texto: 'Entregada', tono: 'neutra', detalle: 'Entregada, por facturar' },
  en_camino: { texto: 'En camino', tono: 'practica', detalle: 'En un traslado' },
  baja: { texto: 'De baja', tono: 'peligro', detalle: 'Fuera de uso' },
};
