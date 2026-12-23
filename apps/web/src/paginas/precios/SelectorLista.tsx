import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useAuth } from '../../auth';
import type { ListaResumen } from './tipos';

/** Las listas de precios, para quien puede editarlas (los demás no las ven). */
export function useListasPrecios() {
  const { puede } = useAuth();
  return useQuery({
    queryKey: ['precios', 'listas'],
    queryFn: async () => (await api.get<ListaResumen[]>('/precios/listas')).data,
    enabled: puede('precios.editar'),
  });
}

/** Lista de precios de un cliente o una sucursal. No aparece sin el permiso de precios ni si el negocio no usa listas. */
export function SelectorLista({ valor, alCambiar, sinLista, ayuda, error }: {
  valor: string | null;
  alCambiar(id: string | null): void;
  /** Qué precio corre si no se elige una. */
  sinLista: string;
  ayuda?: string;
  error?: string;
}) {
  const id = useId();
  const listas = useListasPrecios().data?.filter((l) => l.activa || l.id === valor) ?? [];
  if (!listas.length) return null;
  return (
    <div className="campo">
      <label htmlFor={id}>Lista de precios</label>
      <select id={id} value={valor ?? ''} onChange={(e) => alCambiar(e.target.value || null)} aria-invalid={error ? true : undefined}>
        <option value="">{sinLista}</option>
        {listas.map((l) => <option key={l.id} value={l.id}>{l.nombre}{l.activa ? '' : ' (inactiva)'}</option>)}
      </select>
      {error ? <small className="campo-error">{error}</small> : ayuda ? <small className="campo-ayuda">{ayuda}</small> : null}
    </div>
  );
}
