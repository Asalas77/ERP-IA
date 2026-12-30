import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import type { Sucursal } from './tipos';

export const consultaSucursales = { queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data };

/**
 * A qué sucursales tiene acceso esta persona. Sin límite, `permitida` siempre dice que sí y nada cambia.
 * Es para no ofrecer lo que la API rechazaría: quien decide es ella.
 */
export function useAccesoSucursales() {
  const permitidas = useAuth().yo?.sucursales ?? null;
  const permitida = useCallback((id: string | null | undefined) => !permitidas || (!!id && permitidas.includes(id)), [permitidas]);
  const limitado = permitidas !== null;
  return { limitado, permitida, textoTodas: limitado ? 'Todas mis sucursales' : 'Todas las sucursales' };
}

/**
 * Las sucursales que esta persona puede elegir. Con `todas`, también las demás: el destino de un traslado puede ser cualquiera.
 */
export function useSucursales({ todas = false }: { todas?: boolean } = {}) {
  const { permitida } = useAccesoSucursales();
  const select = useCallback((lista: Sucursal[]) => (todas ? lista : lista.filter((s) => permitida(s.id))), [todas, permitida]);
  return useQuery({ ...consultaSucursales, select });
}
