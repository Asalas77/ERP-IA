import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** ¿Esta instalación recibe empresas nuevas? null mientras no se sabe. Sin respuesta se asume que sí: la API igual lo revisa. */
export function useRegistroAbierto(): boolean | null {
  const c = useQuery({ queryKey: ['auth', 'opciones'], queryFn: async () => (await api.get<{ registro: boolean }>('/auth/opciones')).data, staleTime: Infinity, retry: false });
  return c.isPending ? null : (c.data?.registro ?? true);
}
