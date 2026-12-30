import { type ImpuestoLinea, redondear } from './ventas';

/**
 * Precio de cada línea de una venta (hito M1): lista de precios, precio por cantidad y promociones. Son funciones puras
 * que usan la API (que es la que manda) y el POS (para mostrar el total antes de cobrar), así los dos calculan lo mismo.
 *
 * Reglas:
 * 1. La lista del cliente manda; si no tiene, la de la sucursal; si tampoco, el precio de góndola. En una lista, el
 *    precio propio del producto gana al ajuste de su categoría, y este al ajuste general.
 * 2. Con precio por cantidad se cobra el menor entre el de la lista y el del tramo alcanzado, contando todas las unidades
 *    del producto en la venta aunque estén en varias líneas.
 * 3. Las promociones no se suman entre sí ni con un descuento manual: en cada línea queda lo que más conviene al cliente.
 * 4. Los extras de los modificadores (doble queso) se cobran siempre: ni la lista ni las promociones los rebajan.
 */

export interface ListaPrecios {
  id: string;
  nombre: string;
  /** Ajuste general sobre el precio de góndola, en porcentaje: -10 rebaja un 10 %. */
  ajustePorcentaje: number;
  /** A cuántos pesos se redondea un precio ajustado: 1, 10, 50 o 100. */
  redondeo: number;
  /** Ajuste propio de cada categoría, por su id. */
  categorias: Record<string, number>;
  /** Precio propio de cada producto, por su id. */
  productos: Record<string, number>;
}

export interface PrecioPorCantidad {
  productoId: string;
  /** null: vale para todos los clientes. */
  listaId: string | null;
  desde: number;
  precio: number;
}

export type TipoPromocion = 'porcentaje' | 'precio_fijo' | 'lleva_paga';

export interface Promocion {
  id: string;
  nombre: string;
  tipo: TipoPromocion;
  porcentaje: number | null;
  precio: number | null;
  lleva: number | null;
  paga: number | null;
  /** En lleva_paga: junta unidades de distintos productos del alcance. */
  combinable: boolean;
  alcance: 'todo' | 'categorias' | 'productos';
  productoIds: string[];
  categoriaIds: string[];
  /** Vacío: en todas las sucursales. */
  sucursalIds: string[];
  /** Solo con esta lista de precios; null: para todos. */
  listaId: string | null;
  /** AAAA-MM-DD, ambos inclusive. */
  desde: string;
  hasta: string | null;
  /** 1 = lunes ... 7 = domingo; vacío: todos los días. */
  dias: number[];
  /** HH:MM en hora de Chile. Si `horaHasta` es menor que `horaDesde`, la franja cruza la medianoche. */
  horaDesde: string | null;
  horaHasta: string | null;
}

/** Fecha y hora en Chile. */
export interface Momento {
  /** AAAA-MM-DD. */
  fecha: string;
  /** HH:MM. */
  hora: string;
}

export function momentoEnChile(instante: Date = new Date()): Momento {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
      .formatToParts(instante)
      .map((x) => [x.type, x.value]),
  );
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}

/** Día de la semana de una fecha AAAA-MM-DD: 1 = lunes ... 7 = domingo. */
export function diaDeLaSemana(fecha: string): number {
  return new Date(`${fecha}T00:00:00Z`).getUTCDay() || 7;
}

function diaAnterior(fecha: string): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * ¿La promoción corre en este momento, en esta sucursal y con esta lista? Una franja que cruza la medianoche pertenece al
 * día en que empezó: "viernes de 22:00 a 02:00" sigue vigente el sábado a la 01:00.
 */
export function promocionVigente(p: Promocion, m: Momento, donde: { sucursalId: string; listaId: string | null }): boolean {
  if (p.sucursalIds.length && !p.sucursalIds.includes(donde.sucursalId)) return false;
  if (p.listaId && p.listaId !== donde.listaId) return false;
  let fecha = m.fecha;
  if (p.horaDesde && p.horaHasta) {
    const cruza = p.horaHasta < p.horaDesde;
    const dentro = cruza ? m.hora >= p.horaDesde || m.hora < p.horaHasta : m.hora >= p.horaDesde && m.hora < p.horaHasta;
    if (!dentro) return false;
    if (cruza && m.hora < p.horaHasta) fecha = diaAnterior(fecha);
  }
  if (fecha < p.desde || (p.hasta && fecha > p.hasta)) return false;
  return !p.dias.length || p.dias.includes(diaDeLaSemana(fecha));
}

/** Cómo se anuncia una promoción: "15 % menos", "a $990", "3x2". */
export function resumenPromocion(p: Pick<Promocion, 'tipo' | 'porcentaje' | 'precio' | 'lleva' | 'paga'>): string {
  if (p.tipo === 'porcentaje') return `${String(p.porcentaje).replace('.', ',')} % menos`;
  if (p.tipo === 'precio_fijo') return `a $${Number(p.precio).toLocaleString('es-CL')}`;
  return `${p.lleva}x${p.paga}`;
}

/** Precio de un producto en una lista, sin contar los tramos por cantidad. */
export function precioDeLista(producto: { id: string; categoriaId: string | null; precio: number }, lista: ListaPrecios | null): number {
  if (!lista) return producto.precio;
  const propio = lista.productos[producto.id];
  if (propio !== undefined) return propio;
  const ajuste = (producto.categoriaId ? lista.categorias[producto.categoriaId] : undefined) ?? lista.ajustePorcentaje;
  if (!ajuste) return producto.precio;
  // Un solo redondeo, desde el valor exacto: pasar antes por el peso entero subiría 904,5 a 905 y de ahí a 910.
  const exacto = (producto.precio * (100 + ajuste)) / 100;
  const redondeado = redondear(exacto / lista.redondeo) * lista.redondeo;
  // Un producto muy barato no queda gratis por el redondeo.
  return redondeado > 0 || producto.precio === 0 ? redondeado : Math.max(1, redondear(exacto));
}

export interface LineaPorPreciar {
  productoId: string;
  categoriaId: string | null;
  /** Precio de góndola, sin extras. */
  precio: number;
  /** Extras de los modificadores, por unidad. */
  extras?: number;
  cantidad: number;
  /** Se vende por unidades enteras: solo así entra en un "lleva 3, paga 2". */
  porUnidad: boolean;
  /** Descuento manual pedido por quien vende, de 0 a 100. */
  descuentoPorcentaje?: number;
  /** Precio ya ofrecido en una cotización: se respeta, sin listas ni promociones. */
  precioOfrecido?: number;
  /** Precio pactado en un contrato marco: reemplaza listas, tramos y promociones (lo pone `repartirContrato`). */
  contrato?: LineaContrato;
}

/** La línea de un contrato de venta vigente que corresponde a un producto. */
export interface LineaContrato {
  lineaId: string;
  contratoId: string;
  numero: number;
  /** Con IVA, como la ficha del producto. */
  precio: number;
  /** Lo que queda por usar; null: sin tope. */
  disponible: number | null;
  alAgotar: 'precio_normal' | 'bloquear';
}

export interface LineaPreciada {
  /** Precio de góndola más los extras. */
  precioBase: number;
  /** Precio unitario que se cobra (antes del descuento), con los extras. */
  precioUnitario: number;
  listaId: string | null;
  promocion: { id: string; nombre: string } | null;
  /** Descuento de la promoción en pesos, para toda la línea. Si es mayor que cero, `descuentoPorcentaje` es cero. */
  descuentoPromocion: number;
  /** Descuento en porcentaje que quedó: el manual, o el de la promoción en modo unitario. */
  descuentoPorcentaje: number;
  /** Solo en las líneas a precio de contrato. */
  contrato?: { lineaId: string; contratoId: string; numero: number };
}

export interface ContextoPrecios {
  lista: ListaPrecios | null;
  tramos: PrecioPorCantidad[];
  promociones: Promocion[];
  sucursalId: string;
  momento: Momento;
  /** Impuesto adicional de cada producto (por id) si el cliente compra para revender: se suma a su factura. */
  impuestos?: Record<string, ImpuestoLinea>;
  /** Contratos vigentes del cliente, por producto. Sin cliente o sin contratos, no viene. */
  contratos?: Record<string, LineaContrato>;
}

/**
 * Reparte las líneas entre el precio de contrato y el normal: lo que cabe en lo que queda del contrato lleva `contrato`; el
 * resto, si se agota a precio normal, va en otra línea. Con `bloquear`, pasarse lanza RangeError. Lo usan la API y la caja
 * antes de `preciar`. `indice`: la línea de donde salió cada una.
 */
export function repartirContrato<T extends { productoId: string; cantidad: number; porUnidad?: boolean }>(
  lineas: T[], contratos: Record<string, LineaContrato> | undefined,
): { linea: T & { contrato?: LineaContrato }; indice: number }[] {
  const usado = new Map<string, number>();
  return lineas.flatMap((l, indice) => {
    const c = contratos?.[l.productoId];
    if (!c) return [{ linea: l, indice }];
    const antes = usado.get(c.lineaId) ?? 0;
    let queda = c.disponible === null ? l.cantidad : Math.max(0, Math.round((c.disponible - antes) * 1000) / 1000);
    if (l.porUnidad) queda = Math.floor(queda);
    const dentro = Math.min(l.cantidad, queda);
    if (dentro < l.cantidad && c.alAgotar === 'bloquear') {
      throw new RangeError(`El contrato N° ${c.numero} no alcanza: quedan ${queda.toLocaleString('es-CL')} y se piden ${l.cantidad.toLocaleString('es-CL')}`);
    }
    usado.set(c.lineaId, antes + dentro);
    if (dentro >= l.cantidad) return [{ linea: { ...l, contrato: c }, indice }];
    if (dentro <= 0) return [{ linea: l, indice }];
    return [
      { linea: { ...l, cantidad: dentro, contrato: c }, indice },
      { linea: { ...l, cantidad: Math.round((l.cantidad - dentro) * 1000) / 1000 }, indice },
    ];
  });
}

/**
 * 'venta': el descuento de la promoción queda en pesos por línea y admite "lleva N, paga M".
 * 'unitario': cotizaciones y pedidos, que se venden o entregan por partes. La promoción queda dentro del precio unitario
 * o del porcentaje de descuento, y las de "lleva N, paga M" no se aplican.
 */
export type ModoPrecio = 'venta' | 'unitario';

const enAlcance = (p: Promocion, l: LineaPorPreciar) =>
  p.alcance === 'todo' ||
  (p.alcance === 'productos' ? p.productoIds.includes(l.productoId) : l.categoriaId !== null && p.categoriaIds.includes(l.categoriaId));

/** Reparte un monto entero en proporción a los pesos; los pesos que sobran van a los restos mayores. */
function repartir(monto: number, pesos: number[]): number[] {
  const suma = pesos.reduce((t, p) => t + p, 0);
  if (!(suma > 0)) return pesos.map(() => 0);
  const exactos = pesos.map((p) => (monto * p) / suma);
  const partes = exactos.map(Math.floor);
  let resto = monto - partes.reduce((t, p) => t + p, 0);
  const orden = exactos.map((e, i) => ({ i, f: e - partes[i] })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of orden) {
    if (resto <= 0) break;
    partes[i]++;
    resto--;
  }
  return partes;
}

interface Oferta {
  promocion: Promocion;
  monto: number;
}

/**
 * Descuento de un "lleva N, paga M" sobre un grupo de líneas: las unidades se ordenan de la más cara a la más barata, se
 * arman grupos de N y en cada uno son gratis las N-M más baratas (lo mismo que obtendría el cliente comprando en boletas
 * separadas). El descuento se reparte entre todas las unidades que participan, en proporción a su precio: así, si después
 * devuelve una, se le devuelve lo que de verdad pagó por ella.
 */
function descuentoLlevaPaga(p: Promocion, lineas: { indice: number; precio: number; cantidad: number }[]): Map<number, number> {
  const lleva = p.lleva!;
  const gratis = lleva - p.paga!;
  const orden = [...lineas].sort((a, b) => b.precio - a.precio || a.indice - b.indice);
  const participan = Math.floor(orden.reduce((t, l) => t + l.cantidad, 0) / lleva) * lleva;
  if (!participan) return new Map();
  /** Unidades gratis entre las primeras `n` de la fila. */
  const gratisHasta = (n: number) => Math.floor(n / lleva) * gratis + Math.max(0, (n % lleva) - p.paga!);
  let posicion = 0;
  let monto = 0;
  const valores: number[] = [];
  for (const l of orden) {
    const desde = Math.min(posicion, participan);
    const hasta = Math.min(posicion + l.cantidad, participan);
    monto += (gratisHasta(hasta) - gratisHasta(desde)) * l.precio;
    valores.push((hasta - desde) * l.precio);
    posicion += l.cantidad;
  }
  const partes = repartir(monto, valores);
  return new Map(orden.map((l, i) => [l.indice, partes[i]] as const).filter(([, m], i) => m > 0 || valores[i] > 0));
}

/** Precio y descuento de cada línea, en el mismo orden en que llegaron. */
export function preciar(lineas: LineaPorPreciar[], c: ContextoPrecios, modo: ModoPrecio = 'venta'): LineaPreciada[] {
  const listaId = c.lista?.id ?? null;
  const vigentes = c.promociones
    .filter((p) => promocionVigente(p, c.momento, { sucursalId: c.sucursalId, listaId }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));

  // 1. Precio de lista y por cantidad (cuenta el producto en todas sus líneas).
  const unidades = new Map<string, number>();
  for (const l of lineas) if (l.precioOfrecido === undefined) unidades.set(l.productoId, (unidades.get(l.productoId) ?? 0) + l.cantidad);
  const precios = lineas.map((l) => {
    if (l.precioOfrecido !== undefined) return l.precioOfrecido;
    if (l.contrato) return l.contrato.precio;
    let precio = precioDeLista({ id: l.productoId, categoriaId: l.categoriaId, precio: l.precio }, c.lista);
    for (const t of c.tramos) {
      const alcanza = t.productoId === l.productoId && (t.listaId === null || t.listaId === listaId) && unidades.get(l.productoId)! + 1e-9 >= t.desde;
      if (alcanza && t.precio < precio) precio = t.precio;
    }
    return precio;
  });

  // 2. La mejor promoción por unidad de cada línea.
  const ofertas: (Oferta | null)[] = lineas.map((l, i) => {
    if (l.precioOfrecido !== undefined || l.contrato) return null;
    const bruto = redondear(l.cantidad * precios[i]);
    let mejor: Oferta | null = null;
    for (const p of vigentes) {
      if (p.tipo === 'lleva_paga' || !enAlcance(p, l)) continue;
      const monto = p.tipo === 'porcentaje' ? redondear((bruto * p.porcentaje!) / 100) : bruto - redondear(l.cantidad * p.precio!);
      if (monto > 0 && monto > (mejor?.monto ?? 0)) mejor = { promocion: p, monto };
    }
    return mejor;
  });

  // 3. "Lleva N, paga M": se aplica primero el grupo que más conviene frente a lo que ya tenían sus líneas.
  if (modo === 'venta') {
    const nxm = vigentes.filter((p) => p.tipo === 'lleva_paga');
    const libres = new Set(lineas.map((l, i) => (l.precioOfrecido === undefined && !l.contrato && l.porUnidad && Number.isInteger(l.cantidad) ? i : -1)).filter((i) => i >= 0));
    while (nxm.length && libres.size) {
      let mejor: { promocion: Promocion; reparto: Map<number, number>; ganancia: number } | null = null;
      for (const p of nxm) {
        const grupos = new Map<string, number[]>();
        for (const i of libres) {
          if (!enAlcance(p, lineas[i])) continue;
          const clave = p.combinable ? '' : lineas[i].productoId;
          grupos.set(clave, [...(grupos.get(clave) ?? []), i]);
        }
        for (const indices of grupos.values()) {
          const reparto = descuentoLlevaPaga(p, indices.map((i) => ({ indice: i, precio: precios[i], cantidad: lineas[i].cantidad })));
          let ganancia = 0;
          for (const [i, monto] of reparto) ganancia += monto - (ofertas[i]?.monto ?? 0);
          if (ganancia > 0 && ganancia > (mejor?.ganancia ?? 0)) mejor = { promocion: p, reparto, ganancia };
        }
      }
      if (!mejor) break;
      for (const [i, monto] of mejor.reparto) {
        ofertas[i] = monto > 0 ? { promocion: mejor.promocion, monto } : null;
        libres.delete(i);
      }
    }
  }

  // 4. El descuento manual reemplaza a la promoción solo si rebaja más.
  return lineas.map((l, i) => {
    const extras = l.precioOfrecido === undefined ? (l.extras ?? 0) : 0;
    const precioUnitario = precios[i] + extras;
    const pct = l.descuentoPorcentaje ?? 0;
    const manual = pct > 0 ? redondear((redondear(l.cantidad * precioUnitario) * pct) / 100) : 0;
    const contrato = l.precioOfrecido === undefined && l.contrato ? { contrato: { lineaId: l.contrato.lineaId, contratoId: l.contrato.contratoId, numero: l.contrato.numero } } : {};
    const base = { precioBase: l.precio + extras, precioUnitario, listaId: l.precioOfrecido === undefined && !l.contrato ? listaId : null, ...contrato };
    const oferta = ofertas[i];
    if (!oferta || manual > oferta.monto) return { ...base, promocion: null, descuentoPromocion: 0, descuentoPorcentaje: pct };
    const promocion = { id: oferta.promocion.id, nombre: oferta.promocion.nombre };
    if (modo === 'venta') return { ...base, promocion, descuentoPromocion: oferta.monto, descuentoPorcentaje: 0 };
    if (oferta.promocion.tipo === 'porcentaje') return { ...base, promocion, descuentoPromocion: 0, descuentoPorcentaje: oferta.promocion.porcentaje! };
    return { ...base, precioUnitario: oferta.promocion.precio! + extras, promocion, descuentoPromocion: 0, descuentoPorcentaje: 0 };
  });
}

/**
 * Parte del descuento de una línea que corresponde a lo devuelto ahora, si antes ya se devolvieron `previa` unidades. Se
 * calcula sobre el acumulado, así varias devoluciones parciales suman exactamente lo que costó la línea.
 */
export function descuentoDevuelto(descuento: number, vendida: number, previa: number, ahora: number): number {
  const hasta = (cantidad: number) => redondear((descuento * Math.min(cantidad, vendida)) / vendida);
  return hasta(previa + ahora) - hasta(previa);
}
