import { useSyncExternalStore } from 'react';
import type { AxiosError } from 'axios';
import { api, mensajeError, sesionDelToken } from '../api';
import type { PagoCarrito } from '../paginas/pos/tipos';
import { borrarVenta, guardarVenta, leerVentas } from './almacen';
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
  }[];
  /** Garantías de envases, fuera de la boleta; `total` no las incluye. */
  garantias: { productoId: string; descripcion: string; cantidad: number; precio: number }[];
  pagos: PagoCarrito[];
  total: number;
}

export interface VentaPorSubir {
  id: string;
  empresaId: string;
  caja: string;
  cuerpo: CuerpoSinConexion;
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
        detenida = estado === 403 ? 'Tu usuario no puede vender en esta empresa: entra con otro para subirlas.' : mensajeError(e);
        break;
      }
      await guardarVenta({ ...v, error: mensajeError(e) });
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
