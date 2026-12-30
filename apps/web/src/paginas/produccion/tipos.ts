/**
 * Tipos y textos del módulo de producción (hito C8.2): recetas con mermas y rendimiento, órdenes de producción,
 * estándar contra real y compras sugeridas. Las formas son las de la API (camelCase).
 */
import type { TipoProducto, Unidad } from '../../tipos';

export type ModoReceta = 'venta' | 'produccion';
export type EstadoOrdenProduccion = 'planificada' | 'en_proceso' | 'terminada' | 'anulada';
export type OrigenCosto = 'promedio' | 'receta' | 'sin_costo';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export interface ProductoCorto {
  id: string;
  sku: string;
  nombre: string;
  unidad: Unidad;
  tipo: TipoProducto;
}

/* ---------------------------------------------------------------- recetas */

/** GET /recetas?modo&buscar: solo las vigentes. */
export interface RecetaResumen {
  id: string;
  producto: ProductoCorto & { categoria: { id: string; nombre: string } | null; activo: boolean };
  modo: ModoReceta;
  version: number;
  rendimiento: number;
  costoEstandar: number;
  costoActual: number;
  variacionPct: number | null;
  insumos: number;
  costoCalculadoEn: string;
  precio: number;
  precioNeto: number | null;
  margenEstandar: number | null;
  margenEstandarPct: number | null;
  margenActual: number | null;
  margenActualPct: number | null;
}

export interface InsumoReceta {
  linea: number;
  producto: ProductoCorto;
  cantidad: number;
  mermaPct: number;
  consumoPorUnidad: number;
  costoUnitario: number;
  origenCosto: OrigenCosto;
  costoUnitarioEstandar: number;
  costoLinea: number;
  pctCosto: number | null;
  esElaborado: boolean;
  stock: number;
}

export interface VersionReceta {
  id: string;
  version: number;
  modo: ModoReceta;
  rendimiento: number;
  costoEstandar: number;
  vigente: boolean;
  nota: string | null;
  creadoPor: string;
  creadoEn: string;
  desactivadaEn: string | null;
  insumos: { producto: ProductoCorto; cantidad: number; mermaPct: number; costoUnitarioEstandar: number }[];
}

export interface NodoArbol {
  producto: ProductoCorto;
  consumoPorUnidad: number;
  costoUnitario: number;
  costoLinea: number;
  hijos: NodoArbol[];
}

/** GET /recetas/:productoId (receta null si no tiene una vigente). */
export interface RecetaDetalle {
  producto: ProductoCorto & {
    categoria: { id: string; nombre: string } | null;
    precio: number;
    precioNeto: number;
    exento: boolean;
    costoPromedio: number;
    stock: number;
  };
  receta: null | {
    id: string;
    version: number;
    modo: ModoReceta;
    rendimiento: number;
    costoEstandar: number;
    costoActual: number;
    variacionPct: number | null;
    costoCalculadoEn: string;
    nota: string | null;
    creadoPor: string;
    creadoEn: string;
    insumos: InsumoReceta[];
    margenEstandar: number | null;
    margenEstandarPct: number | null;
    margenActual: number | null;
    margenActualPct: number | null;
  };
  versiones: VersionReceta[];
  arbol: NodoArbol[];
  /** Para notar si otra persona la cambió. No es el número de la versión de la receta. */
  version?: string;
}

/** POST /recetas/recalcular */
export interface RespuestaRecalcular {
  actualizadas: number;
  recetas: {
    recetaId: string;
    producto: ProductoCorto;
    modo: ModoReceta;
    version: number;
    anterior: number;
    nuevo: number;
    variacion: number;
    variacionPct: number | null;
  }[];
}

/** GET /recetas/:productoId/donde-se-usa */
export interface DondeSeUsa {
  recetaId: string;
  producto: ProductoCorto;
  modo: ModoReceta;
  version: number;
  cantidad: number;
  mermaPct: number;
  consumoPorUnidad: number;
}

/* ---------------------------------------------------------------- órdenes de producción */

export interface ConsumoOrden {
  linea: number;
  producto: ProductoCorto;
  cantidadTeorica: number;
  cantidadReal: number | null;
  costoEstandarUnitario: number;
  costoUnitario: number | null;
  costoTeorico: number;
  costoReal: number | null;
  variacionConsumo: number | null;
  stock: number;
}

export interface OrdenProduccionResumen {
  id: string;
  numero: number;
  estado: EstadoOrdenProduccion;
  producto: ProductoCorto;
  receta: { id: string; version: number; rendimiento: number };
  sucursal: { id: string; nombre: string };
  cantidadPlanificada: number;
  cantidadProducida: number | null;
  fecha: string;
  costoEstandarUnitario: number;
  costoEstandar: number;
  costoReal: number | null;
  variacion: number | null;
  variacionPct: number | null;
  creadaPor: string;
  creadaEn: string;
}

export interface OrdenProduccionDetalle extends OrdenProduccionResumen {
  iniciadaEn: string | null;
  terminadaEn: string | null;
  anuladaEn: string | null;
  terminadaPor: string | null;
  nota: string | null;
  motivoAnulacion: string | null;
  costoRealUnitario: number | null;
  costoEstandarProducido: number | null;
  variaciones: { consumo: number; precio: number; rendimiento: number } | null;
  asientoId: string | null;
  /** Lote con que entra lo producido, si el producto los controla (M2). Antes de terminar es el propuesto, sin id. */
  lote?: { id: string | null; codigo: string; vencimiento: string | null } | null;
  consumos: ConsumoOrden[];
  advertencias?: string[];
}

/** POST /produccion/ordenes/simular */
export interface SimulacionOrden {
  producto: ProductoCorto;
  receta: { id: string; version: number; rendimiento: number };
  cantidad: number;
  costoEstandarUnitario: number;
  costoEstandar: number;
  consumos: Pick<ConsumoOrden, 'linea' | 'producto' | 'cantidadTeorica' | 'costoEstandarUnitario' | 'costoTeorico' | 'stock'>[];
}

/* ---------------------------------------------------------------- estándar contra real */

export type SentidoVariacion = 'favorable' | 'desfavorable' | 'sin_variacion';

export interface FilaVariacion {
  producto: ProductoCorto;
  ordenes: number;
  cantidadPlanificada: number;
  cantidadProducida: number;
  rendimientoPct: number | null;
  costoEstandar: number;
  costoReal: number;
  variacion: number;
  variacionPct: number | null;
  consumo: number;
  precio: number;
  rendimiento: number;
  sentido: SentidoVariacion;
}

export interface RespuestaVariaciones {
  desde: string;
  hasta: string;
  filas: FilaVariacion[];
  totales: Omit<FilaVariacion, 'producto' | 'rendimientoPct' | 'cantidadPlanificada' | 'cantidadProducida'>;
}

/* ---------------------------------------------------------------- compras sugeridas */

export interface FilaCompraSugerida {
  producto: ProductoCorto;
  stock: number;
  stockMinimo: number;
  consumoDiario: number;
  diasCobertura: number | null;
  comprometido: number;
  enCamino: number;
  necesidad: number;
  sugerido: number;
  proveedor: { id: string; razonSocial: string } | null;
  costoUnitario: number;
  costoEstimado: number;
  plazoDias: number | null;
  minimo: number | null;
  multiplo: number | null;
  preferido: boolean;
  /** Cuánto del cálculo viene del pronóstico. */
  pronostico: number;
  pedirAntesDe: string | null;
  seAgotaEl: string | null;
  aviso: string | null;
}

export interface GrupoProveedor {
  proveedor: { id: string; razonSocial: string } | null;
  filas: FilaCompraSugerida[];
  total: number;
}

export interface RespuestaComprasSugeridas {
  sucursalId: string | null;
  dias: number;
  historico: number;
  grupos: GrupoProveedor[];
  total: number;
}

/* ---------------------------------------------------------------- textos */

export const MODOS_RECETA: Record<ModoReceta, { texto: string; ayuda: string }> = {
  venta: { texto: 'Venta', ayuda: 'Plato o trago: se arma al venderlo, descuenta sus insumos y no tiene stock propio.' },
  produccion: { texto: 'Producción', ayuda: 'Elaborado (salsa, masa, pan): se fabrica con una orden de producción y queda en stock.' },
};

export const ESTADOS_ORDEN_PRODUCCION: Record<EstadoOrdenProduccion, { texto: string; tono: Tono }> = {
  planificada: { texto: 'Planificada', tono: 'neutra' },
  en_proceso: { texto: 'En proceso', tono: 'practica' },
  terminada: { texto: 'Terminada', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export const SENTIDOS: Record<SentidoVariacion, { texto: string; icono: string; clase: string }> = {
  desfavorable: { texto: 'Desfavorable', icono: '▲', clase: 'variacion-desfavorable' },
  favorable: { texto: 'Favorable', icono: '▼', clase: 'variacion-favorable' },
  sin_variacion: { texto: 'Sin variación', icono: '●', clase: 'tenue' },
};

/** Sentido de una variación en pesos: más costo que el estándar es desfavorable. */
export const sentidoDe = (variacion: number): SentidoVariacion => (variacion > 0 ? 'desfavorable' : variacion < 0 ? 'favorable' : 'sin_variacion');

/** Número desde lo que se escribe: "1,5" o "1.5". NaN si está vacío o no es número. */
export function leerNumero(texto: string): number {
  const t = texto.trim().replace(',', '.');
  if (!t) return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

/** Consumo real por unidad del producto: cantidad ÷ (1 − merma) ÷ rendimiento (la fórmula de la API). */
export function consumoPorUnidad(cantidad: number, mermaPct: number, rendimiento: number): number {
  if (!(cantidad > 0) || !(rendimiento > 0) || !(mermaPct >= 0) || mermaPct >= 100) return 0;
  return cantidad / (1 - mermaPct / 100) / rendimiento;
}

/** Costo unitario con decimales: los unitarios pueden traer centavos (un gramo de sal). */
export function pesosUnitarios(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const texto = abs.toLocaleString('es-CL', { minimumFractionDigits: 0, maximumFractionDigits: abs < 100 && abs % 1 !== 0 ? 2 : 0 });
  return `${n < 0 ? '−' : ''}$${texto}`;
}

/** Porcentaje con un decimal: 62.5 -> "62,5 %"; null -> "—". */
export const porcentaje = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %`);

/** Cantidad sin la unidad, con hasta `decimales` decimales. */
export const numero = (n: number, decimales = 3) => n.toLocaleString('es-CL', { maximumFractionDigits: decimales });

/** Variación con signo explícito: +$1.234 o −$560. */
export const pesosConSigno = (n: number, formatear: (x: number) => string) => (n > 0 ? `+${formatear(n)}` : n < 0 ? `−${formatear(-n)}` : formatear(0));

/** Umbral de margen bajo sugerido por rubro (el restaurante trabaja con márgenes brutos altos). */
export const umbralMargenPorRubro = (rubro: string | undefined) => (rubro === 'restaurante' ? 60 : 30);
