import { useSyncExternalStore } from 'react';
import type { AxiosError } from 'axios';
import { sesionDelToken } from '../api';
import { equipoPreparado, guardarCopia, leerCopia } from './almacen';

/**
 * Cuándo hay corte. No se le cree a `navigator.onLine`, que dice «conectado» con el router encendido y sin internet: hay
 * corte cuando el servidor no contesta, y termina cuando vuelve a contestar.
 */

/** Cuánto se espera al servidor antes de seguir sin él. */
export const ESPERA = 8_000;
const CADA_CUANTO_SE_PRUEBA = 10_000;

let corte = false;
let reloj: ReturnType<typeof setTimeout> | undefined;
const oyentes = new Set<() => void>();

/** ¿El servidor no contestó? Un error que sí respondió la API (con su mensaje) no es un corte. */
export function esCorte(e: unknown): boolean {
  const ax = e as AxiosError<{ mensaje?: string }>;
  if (!ax?.isAxiosError || ax.code === 'ERR_CANCELED') return false;
  if (!ax.response) return true;
  // La web responde pero la API no: el proxy contesta por ella.
  return ax.response.status >= 500 && !ax.response.data?.mensaje;
}

export const hayCorte = () => corte;

export function marcarCorte() {
  if (corte) return;
  cambiar(true);
  reloj = setTimeout(probar, CADA_CUANTO_SE_PRUEBA);
}

async function probar() {
  clearTimeout(reloj);
  if (!corte) return;
  try {
    const r = await fetch('/api/salud', { cache: 'no-store', signal: AbortSignal.timeout(ESPERA) });
    if (r.ok) return cambiar(false);
  } catch {
    // Sigue el corte.
  }
  reloj = setTimeout(probar, CADA_CUANTO_SE_PRUEBA);
}

function cambiar(valor: boolean) {
  corte = valor;
  oyentes.forEach((f) => f());
}

export function alCambiarCorte(f: () => void) {
  oyentes.add(f);
  return () => {
    oyentes.delete(f);
  };
}

export const useCorte = () => useSyncExternalStore(alCambiarCorte, hayCorte);

if (typeof window !== 'undefined') window.addEventListener('online', () => void probar());

/**
 * Lee del servidor y guarda una copia; si no contesta, entrega la última copia. Solo en los equipos con una caja que vende
 * sin conexión: en los demás es la lectura de siempre.
 */
export async function conCopia<T>(que: string, pedir: (timeout?: number) => Promise<T>, espera = ESPERA): Promise<T> {
  const sesion = sesionDelToken();
  if (!sesion) return pedir();
  // Cada persona ve sus propias copias: lo que trae el servidor depende de sus permisos.
  const clave = `${sesion.empresaId}:${sesion.usuarioId}:${que}`;
  if (!equipoPreparado()) {
    const datos = await pedir();
    // El equipo pudo prepararse mientras el servidor contestaba: sin esto, esta lectura no quedaría guardada.
    if (equipoPreparado()) void guardarCopia(clave, datos).catch(() => undefined);
    return datos;
  }
  if (corte) {
    const copia = await leerCopia<T>(clave);
    if (copia !== undefined) return copia;
  }
  try {
    const datos = await pedir(espera);
    void guardarCopia(clave, datos).catch(() => undefined);
    return datos;
  } catch (e) {
    if (!esCorte(e)) throw e;
    marcarCorte();
    const copia = await leerCopia<T>(clave);
    if (copia === undefined) throw e;
    return copia;
  }
}
