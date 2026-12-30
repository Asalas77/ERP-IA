import { unidadAdmiteDecimales } from '@erpia/dominio';
import { diasEntre, sumarDias } from '../comun/fechas';
import { redondear, redondearCompra } from '../produccion/calculo';

/**
 * Reglas de la reposición como funciones puras: mínimo y múltiplo de compra, días sin stock, qué pronóstico manda cada día
 * y cuándo se acaba lo que hay. Las fechas son AAAA-MM-DD de Chile.
 */

/** Lo que se pide: al menos la compra mínima y en múltiplos (en unidad base). Si no falta nada, nada. */
export function redondearPedido(necesidad: number, unidad: string, minimo: number | null, multiplo: number | null): number {
  const base = redondearCompra(necesidad, unidad);
  if (base <= 0) return 0;
  const cantidad = Math.max(base, minimo ?? 0);
  if (!multiplo) return redondearCompra(cantidad, unidad);
  const veces = Math.ceil(redondear(cantidad / multiplo, 6));
  return redondear(veces * multiplo, unidadAdmiteDecimales(unidad) ? 3 : 6);
}

export interface DiaStock {
  /** El mayor saldo que hubo ese día después de un movimiento. */
  maximo: number;
  /** El saldo al terminar el día. */
  cierre: number;
  /** Salió mercadería (venta, consumo o merma). */
  salida: boolean;
}

/**
 * Días sin stock entre dos fechas (incluidas): no hubo nada en todo el día ni salió mercadería. `apertura`: el saldo antes
 * del primer día, o null si el producto todavía no tenía movimientos (esos días no cuentan como quiebre).
 */
export function diasSinStock(apertura: number | null, dias: Map<string, DiaStock>, desde: string, hasta: string): number {
  let saldo = apertura;
  let n = 0;
  for (let f = desde; f <= hasta; f = sumarDias(f, 1)) {
    const d = dias.get(f);
    if (d) {
      if (!d.salida && Math.max(saldo ?? 0, d.maximo) <= 0) n++;
      saldo = d.cierre;
    } else if (saldo !== null && saldo <= 0) n++;
  }
  return n;
}

/** Venta diaria: las salidas entre los días en que hubo qué vender. */
export function ventaDiaria(salidas: number, historico: number, sinStock: number): number {
  const dias = historico - sinStock;
  return dias > 0 ? Math.max(0, salidas) / dias : 0;
}

export interface Pronostico {
  productoId: string | null;
  categoriaId: string | null;
  sucursalId: string | null;
  desde: string;
  hasta: string;
  tipo: 'porcentaje' | 'cantidad';
  valor: number;
}

/**
 * Los que tocan a un producto, del más específico al más general: primero los del producto, después los de su categoría y de
 * las superiores (la más cercana primero); a igualdad, el de una sucursal antes que el de todas.
 */
export function pronosticosDe(todos: Pronostico[], productoId: string, categorias: string[]): Pronostico[] {
  const nivel = (p: Pronostico) => (p.productoId ? 0 : 1 + categorias.indexOf(p.categoriaId!)) * 2 + (p.sucursalId ? 0 : 1);
  return todos.filter((p) => p.productoId === productoId || (p.categoriaId !== null && categorias.includes(p.categoriaId))).sort((a, b) => nivel(a) - nivel(b));
}

/** Una parte de la venta: la de una sucursal. `peso` es su parte en la venta de toda la empresa. */
export interface Segmento {
  sucursalId: string;
  base: number;
  peso: number;
}

/**
 * La venta esperada de un día: en cada sucursal manda un solo pronóstico, no se suman. Un porcentaje se aplica sobre la venta
 * normal; una cantidad fija se reparte entre los días del período (la de todas las sucursales, según lo que vende cada una).
 */
export function demandaDelDia(fecha: string, segmentos: Segmento[], suyos: Pronostico[]): number {
  return segmentos.reduce((total, s) => {
    const p = suyos.find((x) => (x.sucursalId === null || x.sucursalId === s.sucursalId) && x.desde <= fecha && fecha <= x.hasta);
    if (!p) return total + s.base;
    if (p.tipo === 'porcentaje') return total + s.base * (1 + p.valor / 100);
    return total + (p.valor / (diasEntre(p.desde, p.hasta) + 1)) * (p.sucursalId ? 1 : s.peso);
  }, 0);
}

/** Cuánto agrega (o quita) el pronóstico a la venta normal de `dias` días desde `hoy`. */
export function extraPronostico(hoy: string, dias: number, venta: number, segmentos: Segmento[], suyos: Pronostico[]): number {
  if (!suyos.length) return 0;
  const normal = segmentos.reduce((t, s) => t + s.base, 0) || venta;
  let extra = 0;
  for (let i = 0; i < dias; i++) extra += demandaDelDia(sumarDias(hoy, i), segmentos, suyos) - normal;
  return redondear(extra, 6);
}

/** Hasta dónde se busca el día en que se acaba. */
export const HORIZONTE_AGOTAMIENTO = 365;

/** El primer día en que lo disponible no alcanza, o null si dura más que el horizonte o no se vende. */
export function seAgotaEl(hoy: string, disponible: number, demanda: (fecha: string) => number): string | null {
  let saldo = disponible;
  for (let i = 0; i < HORIZONTE_AGOTAMIENTO; i++) {
    const f = sumarDias(hoy, i);
    const d = demanda(f);
    if (d <= 0) continue;
    saldo -= d;
    if (saldo <= 1e-9) return f;
  }
  return null;
}

/** Cuándo pedir para que llegue a tiempo, y el aviso si ya no alcanza. */
export function cuandoPedir(hoy: string, agota: string | null, plazoDias: number): { pedirAntesDe: string | null; aviso: string | null } {
  if (!agota) return { pedirAntesDe: null, aviso: null };
  const limite = sumarDias(agota, -plazoDias);
  return {
    pedirAntesDe: limite < hoy ? hoy : limite,
    aviso: limite < hoy ? `Se agotará antes de que llegue (demora ${plazoDias} ${plazoDias === 1 ? 'día' : 'días'})` : null,
  };
}

/** La misma fecha un año después; el 29 de febrero pasa al 28. */
export function unAnioDespues(fecha: string): string {
  const [a, resto] = [Number(fecha.slice(0, 4)), fecha.slice(4)];
  return `${a + 1}${resto === '-02-29' ? '-02-28' : resto}`;
}
