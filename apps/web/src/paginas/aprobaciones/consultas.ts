import { useEffect } from 'react';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useAuth } from '../../auth';
import type { Aprobacion, Flujo } from './tipos';

export interface ListaAprobaciones {
  datos: Aprobacion[];
  total: number;
}
export const pedirAprobaciones = async (params: Record<string, string | number | undefined>) => (await api.get<ListaAprobaciones>('/aprobaciones', { params })).data;

export const consultaFlujos = { queryKey: ['aprobaciones', 'flujos'], queryFn: async () => (await api.get<Flujo[]>('/aprobaciones/flujos')).data };

/** Cuántas solicitudes esperan la decisión de esta persona. */
export function usePorDecidir(): number {
  const { yo } = useAuth();
  return useQuery({
    queryKey: ['aprobaciones', 'pendientes'],
    queryFn: async () => (await api.get<{ cantidad: number }>('/aprobaciones/pendientes')).data.cantidad,
    enabled: !!yo,
    refetchInterval: 60_000,
    refetchOnWindowFocus: 'always',
    retry: false,
  }).data ?? 0;
}

const leida = (clave: string) => {
  try {
    return localStorage.getItem(clave) === 'si';
  } catch {
    return false;
  }
};

/**
 * Si esta persona tiene algo que ver con las aprobaciones: decide, pidió algo o configura las reglas. Una empresa que no las
 * usa no ve nada nuevo. Este navegador lo recuerda, para que la página no desaparezca del menú al decidir la última.
 */
export function useUsaAprobaciones(): boolean {
  const { yo, puede } = useAuth();
  const porDecidir = usePorDecidir();
  const propias = useQuery({ queryKey: ['aprobaciones', 'propias'], queryFn: () => pedirAprobaciones({ vista: 'mias', limite: 1, desde: 0 }), enabled: !!yo, retry: false, staleTime: 5 * 60_000 });
  const flujos = useQuery({ ...consultaFlujos, enabled: puede('configuracion.editar'), retry: false, staleTime: 5 * 60_000 });
  const usa = porDecidir > 0 || (propias.data?.total ?? 0) > 0 || (flujos.data?.length ?? 0) > 0;
  const clave = `erpia.aprobaciones.${yo?.usuario.id}.${yo?.empresa.id}`;
  useEffect(() => {
    if (!usa) return;
    try {
      localStorage.setItem(clave, 'si');
    } catch {
      // Sin almacenamiento, la página aparece mientras haya algo que ver.
    }
  }, [usa, clave]);
  return usa || leida(clave);
}

/** Una decisión puede registrar un pago, mover stock o confirmar un pedido: se vuelve a leer todo lo que está a la vista. */
export const refrescarTodo = (qc: QueryClient) => qc.invalidateQueries();
export const refrescarAprobaciones = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ['aprobaciones'] });
