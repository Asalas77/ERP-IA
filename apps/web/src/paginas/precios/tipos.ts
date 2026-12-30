/** Listas de precios, precios por cantidad y promociones (hito M1). Las formas son las de la API. */
import { netoDesdeBruto, parsearNumero, resumenPromocion, type TipoPromocion } from '@erpia/dominio';
import { fechaDia, plural } from '../../formato';
import type { Unidad } from '../../tipos';

export interface ListaResumen {
  id: string;
  nombre: string;
  ajustePorcentaje: number;
  redondeo: number;
  activa: boolean;
  clientes: number;
  sucursales: number;
  preciosPropios: number;
}

export interface ListaDetalle extends ListaResumen {
  categorias: { categoriaId: string; nombre: string; ajustePorcentaje: number }[];
  version?: string;
}

export interface ProductoEnLista {
  id: string;
  sku: string;
  nombre: string;
  unidad: Unidad;
  precio: number;
  exento: boolean;
  categoria: string | null;
  precioLista: number;
  precioPropio: number | null;
  /** Solo para quien ve costos; null si todavía no se conoce. */
  costo?: number | null;
  margenPct?: number | null;
}

export interface CambioMasivo {
  aplicado: false;
  total: number;
  sinCambio: number;
  bajoCosto?: number;
  datos: { id: string; sku: string; nombre: string; precio: number; precioNuevo: number; costo?: number | null; margenPct?: number | null }[];
}

export type EstadoPromocion = 'vigente' | 'programada' | 'terminada' | 'inactiva';

export interface Promo {
  id: string;
  nombre: string;
  tipo: TipoPromocion;
  porcentaje: number | null;
  precio: number | null;
  lleva: number | null;
  paga: number | null;
  combinable: boolean;
  alcance: 'todo' | 'categorias' | 'productos';
  sucursales: { id: string; nombre: string }[];
  lista: { id: string; nombre: string } | null;
  desde: string;
  hasta: string | null;
  dias: number[];
  horaDesde: string | null;
  horaHasta: string | null;
  activa: boolean;
  estado: EstadoPromocion;
}

export interface PromoResumen extends Promo {
  incluye: { total: number; nombres: string[] };
}

export interface PromoDetalle extends Promo {
  productos: { id: string; sku: string; nombre: string; unidad: Unidad }[];
  categorias: { id: string; nombre: string }[];
  /** Tiene ventas, cotizaciones o pedidos: ya no se elimina. */
  usada: boolean;
  ignorados: { total: number; nombres: string[] };
  version?: string;
}

export interface Simulacion {
  resumen: string;
  productos: number;
  sinRebaja: number;
  ignorados: { total: number; nombres: string[] };
  ejemplo: string | null;
  bajoCosto?: { total: number; datos: { id: string; sku: string; nombre: string; precio: number; precioPromocion: number; netoPorUnidad: number; costo: number }[] };
  sinCosto?: number;
}

interface Tramo {
  desde: string;
  hasta: string;
  dias: number;
  unidades: number;
  porDia: number;
}

export interface Resultados {
  ventas: number;
  unidades: number;
  neto: number;
  descuento: number;
  costo?: number;
  margen?: number;
  margenPct?: number | null;
  comparacion: { antes: Tramo | null; durante: Tramo | null };
  totalProductos: number;
  productos: {
    id: string; sku: string; nombre: string; unidad: Unidad; unidades: number; neto: number; descuento: number; costo?: number; margen?: number; margenPct?: number | null;
    antesPorDia: number | null; durantePorDia: number | null;
  }[];
}

export interface FichaPrecios {
  precio: number;
  margenPct?: number | null;
  listas: { id: string; nombre: string; precio: number; precioPropio: number | null; margenPct?: number | null }[];
  tramos: { listaId: string | null; lista: string | null; desde: number; precio: number; margenPct?: number | null }[];
  promociones: Promo[];
}

export const REDONDEOS = [1, 10, 50, 100];
export const textoRedondeo = (r: number) => (r === 1 ? 'Al peso' : `A los $${r} más cercanos`);

/** "-10" se lee "10 % menos"; "5", "5 % más". */
export const textoAjuste = (pct: number) => (pct ? `${Math.abs(pct).toLocaleString('es-CL')} % ${pct < 0 ? 'menos' : 'más'}` : 'igual que en góndola');

/** ¿El precio con IVA, sin su IVA, queda por debajo de lo que costó? Con costo desconocido no se afirma nada. */
export const bajoElCosto = (precio: number, exento: boolean, costo: number | null | undefined, tasaIva: number) => !!costo && (exento ? precio : netoDesdeBruto(precio, tasaIva)) < costo;

export const ESTADOS_PROMOCION: Record<EstadoPromocion, { texto: string; tono: string }> = {
  vigente: { texto: 'Vigente', tono: 'exito' },
  programada: { texto: 'Programada', tono: 'practica' },
  terminada: { texto: 'Terminada', tono: 'neutra' },
  inactiva: { texto: 'Inactiva', tono: 'neutra' },
};

export const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

const enumerar = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

/** "los lunes, de 14:00 a 17:00, del 1 ene 2027 al 31 ene 2027, solo en Local centro". */
export function cuandoCorre(p: Pick<Promo, 'desde' | 'hasta' | 'dias' | 'horaDesde' | 'horaHasta' | 'sucursales' | 'lista'>): string {
  return [
    p.dias.length && p.dias.length < 7 ? `los ${enumerar(p.dias.map((d) => (d > 5 ? `${DIAS[d - 1]}s` : DIAS[d - 1])))}` : 'todos los días',
    p.horaDesde && p.horaHasta && `de ${p.horaDesde} a ${p.horaHasta}${p.horaHasta < p.horaDesde ? ' del día siguiente' : ''}`,
    p.hasta ? `del ${fechaDia(p.desde)} al ${fechaDia(p.hasta)}` : `desde el ${fechaDia(p.desde)}, sin fecha de término`,
    p.sucursales.length > 0 && `solo en ${enumerar(p.sucursales.map((s) => s.nombre))}`,
    p.lista && `solo con la lista ${p.lista.nombre}`,
  ].filter(Boolean).join(', ');
}

/** Todo lo que hará la promoción, en una frase. */
export function fraseDe(p: Omit<Promo, 'id' | 'nombre' | 'activa' | 'estado'>, cantidad: { productos: number; categorias: string[] }): string {
  const donde = p.alcance === 'todo' ? 'todos los productos' : p.alcance === 'categorias' ? enumerar(cantidad.categorias) : plural(cantidad.productos, 'producto');
  const mezcla = p.tipo === 'lleva_paga' && p.combinable ? ' (se pueden mezclar)' : '';
  const frase = `${resumenPromocion(p)} en ${donde}${mezcla}, ${cuandoCorre(p)}.`;
  return frase[0].toUpperCase() + frase.slice(1);
}

/** Porcentaje escrito con coma o punto; NaN si no es un número. */
export const leerPorcentaje = (texto: string) => parsearNumero(texto.replace('%', '')) ?? NaN;
