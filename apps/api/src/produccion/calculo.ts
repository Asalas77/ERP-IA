import { netoDesdeBruto, unidadAdmiteDecimales } from '@erpia/dominio';
import { redondearPedido, ventaDiaria } from '../reposicion/calculo';

/**
 * Reglas del hito C8.2 (recetas, producción y compras sugeridas) como funciones puras: consumo por unidad con merma y
 * rendimiento, costo recursivo de una receta con sus subrecetas, ciclos y niveles, separación de la variación de una
 * orden de producción y cálculo de las compras sugeridas. Los servicios juntan los datos (produccion/datos.ts) y estas
 * funciones deciden.
 */

/** Niveles máximos de subrecetas (una receta cuyos insumos no tienen receta es de nivel 1). */
export const MAX_NIVELES = 5;

export const redondear = (n: number, decimales: number) => {
  const f = 10 ** decimales;
  return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f;
};
export const redondear2 = (n: number) => redondear(n, 2);
export const redondear3 = (n: number) => redondear(n, 3);
export const redondear6 = (n: number) => redondear(n, 6);
/** Porcentaje con un decimal; null si la base es 0. */
export const porcentaje = (parte: number, base: number): number | null => (base === 0 ? null : Math.round((parte / base) * 1000) / 10);

/** Consumo real de un insumo por unidad del producto: cantidad ÷ (1 − merma) ÷ rendimiento. */
export function consumoPorUnidad(cantidad: number, mermaPct: number, rendimiento: number): number {
  if (rendimiento <= 0) throw new Error('El rendimiento debe ser mayor que cero');
  if (mermaPct < 0 || mermaPct >= 100) throw new Error('La merma va de 0 a 99 %');
  return cantidad / (1 - mermaPct / 100) / rendimiento;
}

/* ------------------------------------------------------------------ costo */

export interface InsumoGrafo {
  productoId: string;
  cantidad: number;
  mermaPct: number;
}

/** Lo que el costeo necesita de una receta. */
export interface RecetaGrafo {
  productoId: string;
  rendimiento: number;
  insumos: InsumoGrafo[];
}

export type OrigenCosto = 'promedio' | 'receta' | 'sin_costo';

export interface FuentesCosto {
  /** Recetas de producción vigentes, por producto (los elaborados). */
  produccion: Map<string, RecetaGrafo>;
  /** Costo promedio de cada producto (un pack, el de su base por su cantidad). */
  costos: Map<string, number>;
}

/**
 * Costo de hoy de una unidad de un insumo: su costo promedio; si es un elaborado sin costo promedio (nunca se produjo o
 * no tiene stock valorizado), el costo de su receta de producción, recursivo; si no, 0.
 */
export function costoInsumo(productoId: string, f: FuentesCosto, camino: string[] = []): { costo: number; origen: OrigenCosto } {
  const promedio = f.costos.get(productoId) ?? 0;
  if (promedio > 0) return { costo: promedio, origen: 'promedio' };
  const receta = f.produccion.get(productoId);
  // Un ciclo o más niveles de los permitidos no deberían existir (la API los rechaza); si aparecen, se corta con costo 0.
  if (receta && !camino.includes(productoId) && camino.length < MAX_NIVELES) {
    return { costo: costoReceta(receta, f, [...camino, productoId]).costo, origen: 'receta' };
  }
  return { costo: 0, origen: 'sin_costo' };
}

export interface LineaCosto extends InsumoGrafo {
  consumoPorUnidad: number;
  costoUnitario: number;
  origen: OrigenCosto;
  /** Costo por unidad del producto: consumo por unidad × costo unitario. */
  costoLinea: number;
}

/** Costo por unidad de una receta con los costos de hoy: la suma, por insumo, del consumo por unidad × su costo. */
export function costoReceta(receta: RecetaGrafo, f: FuentesCosto, camino: string[] = [receta.productoId]): { costo: number; lineas: LineaCosto[] } {
  const lineas = receta.insumos.map((i) => {
    const consumo = consumoPorUnidad(i.cantidad, i.mermaPct, receta.rendimiento);
    const { costo, origen } = costoInsumo(i.productoId, f, camino);
    return { ...i, consumoPorUnidad: consumo, costoUnitario: costo, origen, costoLinea: consumo * costo };
  });
  return { costo: lineas.reduce((t, l) => t + l.costoLinea, 0), lineas };
}

/* ------------------------------------------------------------------ ciclos y niveles */

/** Grafo de recetas vigentes: producto → sus insumos. */
export type Grafo = Map<string, string[]>;

/**
 * Busca un ciclo que pase por `productoId` si su receta pasa a usar `insumos` (A usa B y B usa A, aunque sea
 * indirecto). Devuelve el camino [A, B, ..., A] o null.
 */
export function buscarCiclo(productoId: string, insumos: string[], grafo: Grafo): string[] | null {
  const g = new Map(grafo);
  g.set(productoId, insumos);
  const visitados = new Set<string>();
  const buscar = (nodo: string, camino: string[]): string[] | null => {
    for (const hijo of g.get(nodo) ?? []) {
      if (hijo === productoId) return [...camino, hijo];
      if (visitados.has(hijo)) continue;
      visitados.add(hijo);
      const ciclo = buscar(hijo, [...camino, hijo]);
      if (ciclo) return ciclo;
    }
    return null;
  };
  return buscar(productoId, [productoId]);
}

/** Nivel de cada receta del grafo (sin ciclos): 1 si ningún insumo tiene receta; si no, 1 + el mayor de sus insumos. */
export function niveles(grafo: Grafo): Map<string, number> {
  const memo = new Map<string, number>();
  const nivel = (nodo: string, camino: Set<string>): number => {
    if (memo.has(nodo)) return memo.get(nodo)!;
    const hijos = grafo.get(nodo);
    if (!hijos) return 0;
    if (camino.has(nodo)) return Infinity;
    camino.add(nodo);
    const n = 1 + Math.max(0, ...hijos.map((h) => nivel(h, camino)));
    camino.delete(nodo);
    memo.set(nodo, n);
    return n;
  };
  for (const nodo of grafo.keys()) nivel(nodo, new Set());
  return memo;
}

/* ------------------------------------------------------------------ variación de una orden de producción */

export interface ConsumoVariacion {
  cantidadTeorica: number;
  cantidadReal: number;
  /** Costo unitario del kardex al consumir. */
  costoUnitario: number;
}

export interface Variacion {
  /** Costo real en pesos: la suma de los consumos reales al costo del kardex. */
  costoReal: number;
  /** Costo estándar de lo producido: costo estándar unitario × cantidad producida (pesos). */
  costoEstandarProducido: number;
  /** costoReal − costoEstandarProducido (> 0 desfavorable). */
  variacion: number;
  /** Σ (real − teórica) × costo del kardex: se usó más o menos insumo que lo teórico. */
  consumo: number;
  /** Σ teórica × costo del kardex − costo estándar planificado: los insumos costaron distinto que el estándar. */
  precio: number;
  /** Costo estándar unitario × (planificada − producida): salió menos (o más) de lo planificado. */
  rendimiento: number;
}

/**
 * Separa la variación contra el estándar de una orden terminada. Las tres partes suman la variación total, en pesos; el
 * redondeo de las partes queda en la de precio.
 */
export function separarVariacion(o: { costoEstandarUnitario: number; cantidadPlanificada: number; cantidadProducida: number; consumos: ConsumoVariacion[] }): Variacion {
  const costoReal = Math.round(o.consumos.reduce((t, c) => t + c.cantidadReal * c.costoUnitario, 0));
  const costoEstandarProducido = Math.round(o.costoEstandarUnitario * o.cantidadProducida);
  const variacion = costoReal - costoEstandarProducido;
  const consumo = Math.round(o.consumos.reduce((t, c) => t + (c.cantidadReal - c.cantidadTeorica) * c.costoUnitario, 0));
  const rendimiento = Math.round(o.costoEstandarUnitario * (o.cantidadPlanificada - o.cantidadProducida));
  return { costoReal, costoEstandarProducido, variacion, consumo, precio: variacion - consumo - rendimiento, rendimiento };
}

/* ------------------------------------------------------------------ precio y margen */

/** Precio neto (sin IVA) de un precio con IVA, como lo calcula la boleta. */
export const precioNeto = (precio: number, exento: boolean, tasaIva: number) => (exento ? precio : netoDesdeBruto(precio, tasaIva));

/** Margen por unidad (precio neto − costo, con 2 decimales) y su porcentaje sobre el precio neto. */
export function margen(neto: number, costo: number): { margen: number; margenPct: number | null } {
  const m = redondear2(neto - costo);
  return { margen: m, margenPct: porcentaje(neto - costo, neto) };
}

/* ------------------------------------------------------------------ compras sugeridas (MRP simple) */

export interface DatosMrp {
  unidad: string;
  /** Stock actual (puede ser negativo). */
  stock: number;
  stockMinimo: number;
  /** Salidas netas del período histórico (ventas − devoluciones + consumos de producción + mermas), en positivo. */
  salidas: number;
  /** Consumos teóricos de las órdenes de producción planificadas o en proceso, más lo que falta entregar de pedidos confirmados. */
  comprometido: number;
  /** Pedido y no recibido en órdenes de compra aprobadas, más lo que viene de otra sucursal. */
  enCamino: number;
  costoUnitario: number;
  /** Días del histórico en que no hubo qué vender: no bajan la venta diaria. */
  diasSinStock?: number;
  /** Lo que el pronóstico agrega (o quita) a la venta normal del período. */
  pronostico?: number;
  compraMinima?: number | null;
  multiplo?: number | null;
}

export interface SugerenciaMrp {
  consumoDiario: number;
  diasCobertura: number | null;
  necesidad: number;
  sugerido: number;
  costoEstimado: number;
}

/** Redondea hacia arriba: a entero si la unidad no admite decimales; si no, a 3 decimales (un gramo). */
export function redondearCompra(cantidad: number, unidad: string): number {
  if (cantidad <= 0) return 0;
  const limpia = redondear(cantidad, 6);
  return unidadAdmiteDecimales(unidad) ? Math.ceil(limpia * 1000) / 1000 : Math.ceil(limpia);
}

/**
 * Necesidad = consumo diario × días + comprometido + stock mínimo − stock − en camino; se sugiere comprarla
 * redondeada hacia arriba. El consumo diario es el promedio de las salidas de los días del histórico.
 */
export function sugerirCompra(d: DatosMrp, dias: number, historico: number): SugerenciaMrp {
  const consumoDiario = ventaDiaria(d.salidas, historico, d.diasSinStock ?? 0);
  const necesidad = consumoDiario * dias + (d.pronostico ?? 0) + d.comprometido + d.stockMinimo - d.stock - d.enCamino;
  const sugerido = redondearPedido(necesidad, d.unidad, d.compraMinima ?? null, d.multiplo ?? null);
  return {
    consumoDiario: redondear3(consumoDiario),
    diasCobertura: consumoDiario > 0 ? redondear(Math.max(0, d.stock) / consumoDiario, 1) : null,
    necesidad: redondear3(necesidad),
    sugerido,
    costoEstimado: Math.round(sugerido * d.costoUnitario),
  };
}

export interface ConProveedor {
  proveedor: { id: string; razonSocial: string } | null;
  nombre: string;
  costoEstimado: number;
}

/** Agrupa las filas por proveedor (por razón social; «sin proveedor» al final), con las filas por nombre y el total. */
export function agruparPorProveedor<F extends ConProveedor>(filas: F[]): { proveedor: F['proveedor']; filas: F[]; total: number }[] {
  const grupos = new Map<string, { proveedor: F['proveedor']; filas: F[]; total: number }>();
  for (const f of filas) {
    const k = f.proveedor?.id ?? '';
    let g = grupos.get(k);
    if (!g) grupos.set(k, (g = { proveedor: f.proveedor, filas: [], total: 0 }));
    g.filas.push(f);
    g.total += f.costoEstimado;
  }
  for (const g of grupos.values()) g.filas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return [...grupos.values()].sort((a, b) => {
    if (!a.proveedor || !b.proveedor) return a.proveedor ? -1 : b.proveedor ? 1 : 0;
    return a.proveedor.razonSocial.localeCompare(b.proveedor.razonSocial, 'es');
  });
}
