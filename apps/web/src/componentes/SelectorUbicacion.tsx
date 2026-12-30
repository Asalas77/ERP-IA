import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { TIPOS_UBICACION, type Ubicacion } from '../paginas/inventario/ubicaciones-tipos';
import { useSucursales } from '../sucursales';

/** Si la sucursal lleva ubicaciones. Sin ellas, las pantallas quedan como siempre. */
export function useUsaUbicaciones(sucursalId: string | null | undefined): boolean {
  const sucursales = useSucursales({ todas: true });
  return !!sucursales.data?.find((s) => s.id === sucursalId)?.usaUbicaciones;
}

export function useUbicaciones(sucursalId: string, activo = true) {
  return useQuery({
    queryKey: ['ubicaciones', 'todas', sucursalId],
    queryFn: async () => (await api.get<{ datos: Ubicacion[] }>('/ubicaciones', { params: { sucursalId, limite: 2000 } })).data.datos,
    enabled: activo && !!sucursalId,
  });
}

/** Elegir una ubicación de la sucursal. No muestra nada si la sucursal no las usa. */
export default function SelectorUbicacion({ sucursalId, valor, alCambiar, etiqueta = 'Ubicación (opcional)', vacio = 'La que corresponda', compacto }: {
  sucursalId: string;
  valor: string;
  alCambiar(id: string): void;
  etiqueta?: string;
  vacio?: string;
  /** En una tabla: la etiqueta queda solo para el lector de pantalla. */
  compacto?: boolean;
}) {
  const id = useId();
  const usa = useUsaUbicaciones(sucursalId);
  const lista = useUbicaciones(sucursalId, usa);
  if (!usa) return null;
  return (
    <div className="campo">
      <label htmlFor={id} className={compacto ? 'visualmente-oculto' : undefined}>{etiqueta}</label>
      <select id={id} value={valor} onChange={(e) => alCambiar(e.target.value)} disabled={!lista.data}>
        <option value="">{lista.error ? 'No pudimos cargar las ubicaciones' : vacio}</option>
        {lista.data?.filter((u) => u.activa || u.id === valor).map((u) => <option key={u.id} value={u.id}>{u.codigo} · {TIPOS_UBICACION[u.tipo]}</option>)}
      </select>
    </div>
  );
}
