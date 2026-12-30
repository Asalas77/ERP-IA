import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { alFaltarSegundoFactor, api } from './api';
import { useAuth } from './auth';
import { useCorte } from './sin-conexion/red';

export interface EstadoSegundoFactor {
  activo: boolean;
  activadoEn: string | null;
  respaldosRestantes: number;
  /** Su rol en esta empresa se lo exige. */
  exigido: boolean;
  /** Hasta cuándo puede usar la app sin activarlo. */
  venceGracia: string | null;
  /** En cuántos equipos no se le pide el código. */
  equipos: number;
}

const CLAVE = ['segundo-factor'];

/** El segundo factor es de la persona, y vale en todas sus empresas; que se lo exijan depende de su rol en cada una. */
export function useSegundoFactor() {
  const { yo } = useAuth();
  return useQuery({
    queryKey: CLAVE,
    queryFn: async () => (await api.get<EstadoSegundoFactor>('/auth/segundo-factor')).data,
    enabled: !!yo && !yo.usuario.debeCambiarClave,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function useRefrescarSegundoFactor() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: CLAVE }), [qc]);
}

/** Seis números, aunque se peguen con espacios o con un guion al medio. */
export const soloCodigo = (texto: string) => texto.replace(/\D/g, '').slice(0, 6);

/**
 * La API ya no atiende esta sesión hasta que la persona active el segundo factor: porque venció su plazo, o porque una
 * petición volvió rechazada por eso. Durante un corte de internet nunca: la caja tiene que seguir vendiendo.
 */
export function useSegundoFactorPendiente(): {
  pendiente: boolean;
  /** Ya se activó, pero se están mostrando los códigos de respaldo: la pantalla no se puede ir sola. */
  retener(): void;
  resolver(): Promise<void>;
} {
  const { yo } = useAuth();
  const corte = useCorte();
  const refrescar = useRefrescarSegundoFactor();
  const estado = useSegundoFactor().data;
  const sesion = yo ? `${yo.usuario.id}:${yo.empresa.id}` : '';
  const [rechazada, setRechazada] = useState('');
  const [retenida, setRetenida] = useState(false);
  useEffect(() => {
    if (!sesion) return;
    alFaltarSegundoFactor(() => setRechazada(sesion));
    return () => alFaltarSegundoFactor(null);
  }, [sesion]);
  const vencida = !!estado?.exigido && !estado.activo && !!estado.venceGracia && Date.parse(estado.venceGracia) <= Date.now();
  return {
    pendiente: !!sesion && (retenida || (!corte && (vencida || rechazada === sesion))),
    retener: () => setRetenida(true),
    async resolver() {
      await refrescar();
      setRechazada('');
      setRetenida(false);
    },
  };
}
