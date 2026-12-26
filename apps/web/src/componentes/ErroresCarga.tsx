import { useSyncExternalStore } from 'react';
import { type Query, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { useLocation } from 'react-router';
import { mensajeError } from '../api';
import { equipoPreparado } from '../sin-conexion/almacen';
import { useCorte } from '../sin-conexion/red';

/** Lo que la API rechaza a propósito (sin permiso, no existe, datos malos) no se arregla reintentando: lo explica la página. */
const sePuedeReintentar = (e: unknown) => {
  const estado = (e as AxiosError)?.response?.status;
  return !estado || estado >= 500 || estado === 408 || estado === 429;
};

/** Lecturas de la página abierta que fallaron y no tienen nada que mostrar. */
const fallida = (q: Query) => q.state.status === 'error' && q.state.data === undefined && q.isActive() && sePuedeReintentar(q.state.error);

/**
 * Aviso cuando algo de la página no se pudo leer, con un botón para reintentar. Vale para todas las páginas: sin él, una
 * tabla que falló se ve igual que una vacía.
 */
export default function ErroresCarga() {
  const qc = useQueryClient();
  const cache = qc.getQueryCache();
  const error = useSyncExternalStore(
    (avisar) => cache.subscribe(avisar),
    () => cache.getAll().find(fallida)?.state.error ?? null,
  );
  const corte = useCorte();
  const { pathname } = useLocation();
  // La caja preparada sigue vendiendo con su copia, y su propia franja ya avisa del corte.
  if (!error || (corte && equipoPreparado() && pathname.startsWith('/pos'))) return null;
  return (
    <div className="errores-carga no-imprimir" role="alert">
      <span><strong>Una parte de esta página no se pudo cargar.</strong> {mensajeError(error, 'El servidor tuvo un problema.')}</span>
      <button type="button" className="boton secundario chico" onClick={() => void qc.refetchQueries({ predicate: fallida })}>Reintentar</button>
    </div>
  );
}
