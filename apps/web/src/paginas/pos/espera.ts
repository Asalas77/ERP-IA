import { totalConIva } from '@erpia/dominio';
import type { Producto } from '../../tipos';
import type { CotizacionEnVenta, LineaCarrito, OpcionElegida, VentaEnEspera } from './tipos';

/**
 * Lee las ventas en espera guardadas en este equipo. Pueden venir de una versión anterior de la app (sin cliente, documento
 * ni total) o estar dañadas: la que no se entiende completa se descarta, porque recuperarla sin una línea sería cobrar de
 * menos sin que nadie lo note.
 */
export function leerEspera(texto: string | null): VentaEnEspera[] {
  try {
    const datos: unknown = JSON.parse(texto ?? '[]');
    return Array.isArray(datos) ? datos.map(leerVenta).filter((v) => v !== null) : [];
  } catch {
    return [];
  }
}

/** Pasado este tiempo, la venta que quedó a medias ya no se recupera. */
const DURACION_BORRADOR = 12 * 3_600_000;

/** La venta en curso que quedó guardada en este equipo, si sirve todavía. */
export function leerBorrador(clave: string): VentaEnEspera | null {
  const [v] = leerEspera(`[${localStorage.getItem(clave) ?? ''}]`);
  return v && Date.now() - Date.parse(v.creada) < DURACION_BORRADOR ? v : null;
}

const esObjeto = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const esTexto = (x: unknown): x is string => typeof x === 'string' && x !== '';
const esNumero = (x: unknown, minimo: number, maximo = Infinity): x is number => typeof x === 'number' && Number.isFinite(x) && x >= minimo && x <= maximo;

function leerVenta(v: unknown): VentaEnEspera | null {
  if (!esObjeto(v) || !esTexto(v.id) || !esTexto(v.creada) || Number.isNaN(Date.parse(v.creada)) || !Array.isArray(v.lineas) || !v.lineas.length) return null;
  const lineas = v.lineas.map(leerLinea).filter((l) => l !== null);
  if (lineas.length !== v.lineas.length) return null;
  const { cliente = null, cotizacion = null, mesa = null } = v;
  if (cliente !== null && !(esObjeto(cliente) && esTexto(cliente.id) && esTexto(cliente.razonSocial))) return null;
  if (cotizacion !== null && !esCotizacion(cotizacion)) return null;
  if (mesa !== null && !(esObjeto(mesa) && esTexto(mesa.cuentaId) && esTexto(mesa.nombre) && Array.isArray(mesa.pedidoIds) && mesa.pedidoIds.every(esTexto))) return null;
  return {
    id: v.id, creada: v.creada, lineas, cotizacion,
    mesa: mesa && { cuentaId: mesa.cuentaId as string, nombre: mesa.nombre as string, pedidoIds: mesa.pedidoIds as string[] },
    cliente: cliente && { id: cliente.id as string, razonSocial: cliente.razonSocial as string },
    tipoDocumento: v.tipoDocumento === 'factura' && cliente ? 'factura' : 'boleta',
    total: esNumero(v.total, 0) ? v.total : totalDeGondola(lineas),
  };
}

function leerLinea(l: unknown): LineaCarrito | null {
  if (!esObjeto(l) || !esObjeto(l.producto)) return null;
  const { producto, cantidad, descuentoPorcentaje = 0, modificadores = [], nota } = l;
  if (!esTexto(producto.id) || !esTexto(producto.nombre) || !esTexto(producto.unidad) || !esNumero(producto.precio, 0)) return null;
  if (!esNumero(cantidad, 0) || cantidad === 0 || !esNumero(descuentoPorcentaje, 0, 100)) return null;
  if (!Array.isArray(modificadores) || !modificadores.every(esOpcion)) return null;
  // `precioCotizado`, del formato anterior, se ignora: no quedó guardado de qué cotización era.
  return {
    uid: esTexto(l.uid) ? l.uid : crypto.randomUUID(), producto: producto as unknown as Producto, cantidad, descuentoPorcentaje,
    ...(modificadores.length ? { modificadores } : {}), ...(esTexto(nota) ? { nota } : {}),
    ...(Array.isArray(l.series) && l.series.every(esTexto) && l.series.length ? { series: l.series } : {}),
  };
}

const esOpcion = (o: unknown): o is OpcionElegida => esObjeto(o) && esTexto(o.id) && esTexto(o.nombre) && esNumero(o.precioExtra, 0);

const esCotizacion = (c: unknown): c is CotizacionEnVenta =>
  esObjeto(c) && esTexto(c.id) && esNumero(c.numero, 1) && esObjeto(c.precios) &&
  Object.values(c.precios).every((p) => esObjeto(p) && esNumero(p.precio, 0) && (p.promocion === null || esTexto(p.promocion)));

const totalDeGondola = (lineas: LineaCarrito[]) =>
  totalConIva(
    lineas.map((l) => ({
      cantidad: l.cantidad, descuentoPorcentaje: l.descuentoPorcentaje,
      precioUnitario: l.producto.precio + (l.modificadores ?? []).reduce((t, o) => t + o.precioExtra, 0),
    })),
  );
