import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import type { ClaseActivo } from '../activos/tipos';
import type { CategoriaGasto } from './tipos';

/** Lo que es una línea que no es mercadería: un gasto (categoría) o un activo fijo (clase). */
export interface Clasificacion {
  categoriaGastoId: string;
  claseActivoId: string;
}

/**
 * Las clases de activo fijo, para clasificar líneas de compra. Quien no puede ver la contabilidad no las recibe y
 * solo ve las categorías de gasto.
 */
export function useClasesActivo() {
  return useQuery({
    queryKey: ['activos', 'clases'],
    queryFn: async () => (await api.get<ClaseActivo[]>('/activos/clases')).data,
    staleTime: 60_000,
    retry: false,
  });
}

/** Un solo selector con dos grupos: «Gasto» (categorías) y «Activo fijo» (clases). Elegir uno borra el otro. */
export function SelectorClasificacion({
  valor,
  alCambiar,
  categorias,
  clases,
  vacio,
  requerido,
}: {
  valor: Clasificacion;
  alCambiar(c: Clasificacion): void;
  categorias: CategoriaGasto[] | undefined;
  clases: ClaseActivo[] | undefined;
  vacio: string;
  requerido?: boolean;
}) {
  const actual = valor.claseActivoId ? `a:${valor.claseActivoId}` : valor.categoriaGastoId ? `g:${valor.categoriaGastoId}` : '';
  const activas = (clases ?? []).filter((c) => c.activa || c.id === valor.claseActivoId);
  return (
    <select
      aria-label="Categoría de gasto o clase de activo fijo"
      value={actual}
      required={requerido}
      onChange={(e) => {
        const v = e.target.value;
        alCambiar({ categoriaGastoId: v.startsWith('g:') ? v.slice(2) : '', claseActivoId: v.startsWith('a:') ? v.slice(2) : '' });
      }}
    >
      <option value="">{vacio}</option>
      <optgroup label="Gasto">
        {categorias?.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.nombre}</option>)}
      </optgroup>
      {activas.length > 0 && (
        <optgroup label="Activo fijo">
          {activas.map((c) => <option key={c.id} value={`a:${c.id}`}>Activo fijo: {c.nombre}</option>)}
        </optgroup>
      )}
    </select>
  );
}
