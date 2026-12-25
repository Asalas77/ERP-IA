import {
  calcularTotales, type ContextoPrecios, type LineaPreciada, type ModoDocumento, type ModoPrecio, type Momento, momentoEnChile, preciar, precioDeLista, redondear,
  unidadAdmiteDecimales,
} from '@erpia/dominio';
import type { Cotizacion, Producto } from '../../tipos';
import type { CotizacionEnVenta, LineaCarrito } from './tipos';

/**
 * Precios del carrito. Son funciones puras y arman las líneas igual que la API al registrar la venta (`caja/lineas.ts`):
 * así el total que ve quien vende es el que se cobra.
 */

/** Cuánto adelanta el reloj del servidor al de este equipo, en milisegundos (negativo si atrasa). */
export const desfaseReloj = (ahoraServidor: string, ahoraEquipo: number) => Date.parse(ahoraServidor) - ahoraEquipo;

/** Fecha y hora en Chile según el servidor, aunque el reloj o la zona horaria de este equipo estén mal puestos. */
export const momentoCorregido = (desfase: number, ahoraEquipo: number): Momento => momentoEnChile(new Date(ahoraEquipo + desfase));

export interface DatosPrecios {
  /** Lista, precios por cantidad y promociones de la sucursal y el cliente. Mientras no llegan, precio de góndola. */
  contexto: ContextoPrecios | undefined;
  /** Productos y extras de hoy, por id: una línea que esperó puede traer un precio antiguo. */
  productos: Map<string, Producto>;
  extras: Map<string, number>;
  cotizacion: CotizacionEnVenta | null;
  documento: ModoDocumento;
  /** Los envases retornables se cobran como garantía: al precio del producto y fuera de la boleta. */
  garantiaEnvases?: boolean;
  /** Tasa de IVA (%) de hoy. */
  tasaIva: number;
}

export interface LineaMostrada extends LineaPreciada {
  /** Lo que valdría la línea a precio de góndola. */
  gondola: number;
  total: number;
  descuento: number;
  /** Garantía de un envase: no es parte de la boleta. */
  garantia: boolean;
  ahorro: number;
  /** De dónde sale el precio, si no es el de góndola: la promoción, la lista, la cantidad o la cotización. */
  motivo: string | null;
}

const SIN_PRECIOS: ContextoPrecios = { lista: null, tramos: [], promociones: [], sucursalId: '', momento: { fecha: '', hora: '' } };

/** Precio de un producto suelto para la lista que corresponde: el de la grilla y el buscador. */
export const precioEnLista = (p: Producto, contexto: ContextoPrecios | undefined) =>
  precioDeLista({ id: p.id, categoriaId: p.categoria?.id ?? null, precio: p.precio }, contexto?.lista ?? null);

/** Lo que se cobra: la boleta o factura con sus totales y, aparte, las garantías de envases. */
export function preciarCarrito(carrito: LineaCarrito[], d: DatosPrecios, modo: ModoPrecio = 'venta') {
  const envase = (l: LineaCarrito) => {
    const p = d.productos.get(l.producto.id) ?? l.producto;
    return d.garantiaEnvases && p.esEnvase ? p : null;
  };
  const venta = preciarVenta(carrito.filter((l) => !envase(l)), d, modo);
  let i = 0;
  const lineas = carrito.map((l): LineaMostrada => {
    const p = envase(l);
    if (!p) return venta.lineas[i++];
    const total = p.precio * l.cantidad;
    return {
      precioUnitario: p.precio, precioBase: p.precio, listaId: null, promocion: null, descuentoPromocion: 0, descuentoPorcentaje: 0,
      gondola: total, total, descuento: 0, garantia: true, ahorro: 0, motivo: 'Garantía: se devuelve con el envase',
    };
  });
  const garantias = lineas.reduce((t, l) => t + (l.garantia ? l.total : 0), 0);
  return { ...venta, lineas, garantias, aCobrar: venta.totales.total + garantias };
}

function preciarVenta(lineas: LineaCarrito[], d: DatosPrecios, modo: ModoPrecio) {
  const contexto = d.contexto ?? SIN_PRECIOS;
  const datos = lineas.map((l) => ({
    producto: d.productos.get(l.producto.id) ?? l.producto,
    extras: (l.modificadores ?? []).reduce((t, o) => t + (d.extras.get(o.id) ?? o.precioExtra), 0),
    // Lo cotizado vale para todas las líneas de ese producto, también las que se agregan después.
    cotizado: l.modificadores?.length ? undefined : d.cotizacion?.precios[l.producto.id],
  }));
  const precios = preciar(
    lineas.map((l, i) => {
      const { producto: p, extras, cotizado } = datos[i];
      return {
        productoId: p.id, categoriaId: p.categoria?.id ?? null, precio: p.precio, extras, cantidad: l.cantidad, porUnidad: !unidadAdmiteDecimales(p.unidad),
        descuentoPorcentaje: l.descuentoPorcentaje, precioOfrecido: cotizado?.precio,
      };
    }),
    contexto,
    modo,
  );
  const totales = calcularTotales(
    precios.map((p, i) => ({
      cantidad: lineas[i].cantidad, precioUnitario: p.precioUnitario, descuentoPorcentaje: p.descuentoPorcentaje, descuentoMonto: p.descuentoPromocion,
      exento: datos[i].producto.exento, impuesto: contexto.impuestos?.[datos[i].producto.id],
    })),
    d.documento,
    d.tasaIva,
  );
  const detalle = precios.map((p, i): LineaMostrada => {
    const { producto, extras, cotizado } = datos[i];
    const gondola = redondear(p.precioBase * lineas[i].cantidad);
    const { total, descuento } = totales.lineas[i];
    let motivo: string | null = null;
    if (cotizado) motivo = cotizado.promocion ?? 'Precio cotizado';
    else if (p.promocion) motivo = p.promocion.nombre;
    else if (p.precioUnitario < precioEnLista(producto, contexto) + extras) motivo = 'Precio por cantidad';
    else if (p.precioUnitario !== p.precioBase) motivo = contexto.lista?.nombre ?? null;
    return { ...p, gondola, total, descuento, garantia: false, ahorro: Math.max(0, gondola - total), motivo };
  });
  return { lineas: detalle, totales, ahorro: detalle.reduce((t, l) => t + l.ahorro, 0) };
}

/** Lo que el POS necesita de una cotización para venderla: qué se ofreció por cada producto. */
export const cotizacionEnVenta = (c: Cotizacion): CotizacionEnVenta => ({
  id: c.id, numero: c.numero,
  precios: Object.fromEntries(c.lineas.map((l) => [l.productoId, { precio: l.precioUnitario, promocion: l.promocion?.nombre ?? null }])),
});
