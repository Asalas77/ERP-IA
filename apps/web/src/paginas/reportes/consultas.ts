import { api } from '../../api';
import type { BandejaContador } from './tipos';

/** Opciones de la bandeja del contador: compartida con el menú para decidir si se muestra el ítem. */
export const consultaBandeja = {
  queryKey: ['reportes', 'bandeja-contador'],
  queryFn: async () => (await api.get<BandejaContador>('/reportes/bandeja-contador')).data,
  staleTime: 5 * 60_000,
};
