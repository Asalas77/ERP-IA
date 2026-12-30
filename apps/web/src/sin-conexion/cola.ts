import { useSyncExternalStore } from 'react';
import type { AxiosError } from 'axios';
import { api, esSegundoFactorPendiente, mensajeError, sesionDelToken } from '../api';
import type { ComandaImprimible } from '../paginas/pos/ImpresionComandas';
import type { PagoCarrito } from '../paginas/pos/tipos';
import { borrarVenta, cambiarVenta, guardarVenta, leerVentas } from './almacen';
import { alCambiarCorte, esCorte, hayCorte, marcarCorte } from './red';

/** Una venta cobrada sin conexión, tal como se envía a `POST /ventas/sin-conexion`. */
export interface CuerpoSinConexion {
  id: string;
  cajaId: string;
  turnoId: string;
  vendedorId: string;
  clienteId: string | null;
  ocurridaEn: string;
  lineas: {
    productoId: string; descripcion: string; cantidad: number; precio: number; precioBase: number; descuentoPorcentaje: number; descuentoPromocion: number; exento: boolean;
    listaId: string | null; promocion: { id: string; nombre: string } | null; series: string[];
    modificadores: { id: string; nombre: string; precioExtra: number }[]; nota: string | null;
  }[];
  /** Garantías de envases, fuera de la boleta; `total` no las incluye, y tampoco la propina. */
  garantias: { productoId: string; descripcion: string; cantidad: number; precio: number }[];
  pagos: PagoCarrito[];
  total: number;
  propina: number;
  /** Restaurante: el número que dio esta caja y si sus comandas ya salieron en papel. */
  pedido: { serie: string; numero: number } | null;
  comandasImpresas: boolean;
}

export interface VentaPorSubir {
  id: string;
  empresaId: string;
  caja: string;
  cuerpo: CuerpoSinConexion;
  /** Lo que tiene que llegar a la cocina en papel mientras no haya conexión. */
  comandas?: ComandaImprimible[];
  /** El servidor la recibió y no pudo registrarla. No se reintenta sola, y no se borra. */
  error?: string;
}

/** Con este código queda en el comprobante, mientras no tiene número. */
export const referencia = (ventaId: string) => `SC-${ventaId.slice(0, 8).toUpperCase()}`;

let ventas: VentaPorSubir[] = [];
/** Por qué se detuvo la subida, si no fue por un corte (la sesión no puede vender, por ejemplo). */
let detenida = '';
const oyentes = new Set<() => void>();
const canal = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('erpia.ventas');

async function recargar(avisar = true) {
  ventas = (await leerVentas<VentaPorSubir>()).sort((a, b) => a.cuerpo.ocurridaEn.localeCompare(b.cuerpo.ocurridaEn));
  oyentes.forEach((f) => f());
  if (avisar) canal?.postMessage('cambio');
}
if (canal) canal.onmessage = () => void recargar(false).catch(() => undefined);

const suscribir = (f: () => void) => {
  oyentes.add(f);
  return () => {
    oyentes.delete(f);
  };
};
const todas = () => ventas;

/** Las que este equipo tiene por subir de una empresa. */
export function useVentasPorSubir(empresaId: string | undefined) {
  const lista = useSyncExternalStore(suscribir, todas);
  const motivo = useSyncExternalStore(suscribir, () => detenida);
  return { ventas: lista.filter((v) => v.empresaId === empresaId), detenida: motivo };
}

/** Todas las del equipo, de cualquier empresa (para avisar antes de salir). */
export const cuantasPorSubir = async () => (await leerVentas<VentaPorSubir>().catch(() => [])).length;
export const estaPorSubir = async (id: string) => (await leerVentas<VentaPorSubir>().catch(() => [])).some((v) => v.id === id);

/** La venta existe recién cuando esto termina: falla si el equipo no pudo guardarla. */
export async function dejarPorSubir(v: VentaPorSubir) {
  await guardarVenta(v);
  await recargar();
}

/** A la cocina no le ha llegado este pedido: ni en papel ni, porque no ha subido, a su pantalla. */
export const faltaComanda = (v: VentaPorSubir) => Boolean(v.comandas?.length) && !v.cuerpo.comandasImpresas;

/** Ya salieron en papel: al subir la venta no aparecerán como pendientes en la pantalla de cocina. */
export async function comandasImpresas(id: string) {
  await cambiarVenta<VentaPorSubir>(id, (v) => ({ ...v, cuerpo: { ...v.cuerpo, comandasImpresas: true } }));
  await recargar();
}

/**
 * El número siguiente de los pedidos de una caja, que parte de 1 cada día. Se toma antes de guardar la venta: si no se
 * alcanza a guardar, ese número se salta, pero no se repite.
 */
export function siguientePedido(cajaId: string, fecha: string): number {
  const clave = `erpia.pedidos.${cajaId}`;
  const [dia, n] = (localStorage.getItem(clave) ?? '').split(':');
  const numero = dia === fecha ? Number(n) + 1 : 1;
  localStorage.setItem(clave, `${fecha}:${numero}`);
  return numero;
}

export async function reintentar(id: string) {
  const v = ventas.find((x) => x.id === id);
  if (!v) return;
  await guardarVenta({ ...v, error: undefined });
  await recargar();
  void subir(v.empresaId);
}

/** Los rechazos que dependen de la venta. Los demás (sesión, permisos, demasiadas peticiones) detienen la subida entera. */
const DE_LA_VENTA = [400, 404, 409, 413, 422];

async function subirTodas(empresaId: string): Promise<number> {
  let subidas = 0;
  detenida = '';
  for (const v of (await leerVentas<VentaPorSubir>()).sort((a, b) => a.cuerpo.ocurridaEn.localeCompare(b.cuerpo.ocurridaEn))) {
    if (v.empresaId !== empresaId || v.error) continue;
    if (hayCorte() || sesionDelToken()?.empresaId !== empresaId) break;
    try {
      await api.post('/ventas/sin-conexion', v.cuerpo, { timeout: 30_000 });
      await borrarVenta(v.id);
      subidas++;
    } catch (e) {
      if (esCorte(e)) {
        marcarCorte();
        break;
      }
      const estado = (e as AxiosError).response?.status ?? 0;
      if (!DE_LA_VENTA.includes(estado)) {
        detenida = estado === 403 && !esSegundoFactorPendiente(e) ? 'Tu usuario no puede vender en esta empresa: entra con otro para subirlas.' : mensajeError(e);
        break;
      }
      await cambiarVenta<VentaPorSubir>(v.id, (x) => ({ ...x, error: mensajeError(e) }));
    }
    await recargar();
  }
  await recargar();
  return subidas;
}

/**
 * Sube las ventas pendientes, en orden y de a una. Entre pestañas trabaja una sola; si aun así una sube dos veces, el
 * servidor la reconoce por su id. Entrega cuántas subió.
 */
export async function subir(empresaId: string): Promise<number> {
  if (hayCorte()) return 0;
  if (!navigator.locks) return subirTodas(empresaId);
  return navigator.locks.request('erpia.subir-ventas', { ifAvailable: true }, (candado) => (candado ? subirTodas(empresaId) : 0));
}

/** Mantiene la cola al día mientras hay una sesión: al partir, al volver la conexión y cada minuto si algo quedó. */
export function vigilarCola(empresaId: string, alSubir: () => void): () => void {
  const intentar = () => void subir(empresaId).then((n) => n && alSubir()).catch(() => undefined);
  void recargar(false).then(intentar).catch(() => undefined);
  const cada = setInterval(() => ventas.some((v) => v.empresaId === empresaId && !v.error) && intentar(), 60_000);
  const dejar = alCambiarCorte(() => !hayCorte() && intentar());
  return () => {
    clearInterval(cada);
    dejar();
  };
}
