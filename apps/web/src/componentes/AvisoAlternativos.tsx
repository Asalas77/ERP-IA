import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../api';
import { cantidad } from '../formato';

export interface Alternativo {
  producto: { id: string; sku: string; nombre: string; unidad: string };
  precio: number;
  disponible: number | null;
}

/**
 * Cuando no alcanza el stock, ofrece los alternativos que sí tienen. Se pide recién al mostrarse y, si no hay ninguno o
 * falla, no aparece nada: nunca frena la venta.
 */
export default function AvisoAlternativos({ productoId, sucursalId, clienteId, alElegir }: {
  productoId: string;
  sucursalId: string;
  clienteId?: string | null;
  alElegir?(a: Alternativo): void;
}) {
  const [abierto, setAbierto] = useState(false);
  const consulta = useQuery({
    queryKey: ['alternativos', 'disponibles', productoId, sucursalId, clienteId ?? ''],
    queryFn: async () => {
      const { data } = await api.get<Alternativo[] | { datos: Alternativo[] }>(`/productos/${productoId}/alternativos/disponibles`, { params: { sucursalId, clienteId: clienteId || undefined } });
      return Array.isArray(data) ? data : data.datos;
    },
    enabled: !!sucursalId,
    retry: false,
    staleTime: 30_000,
  });
  const lista = consulta.data ?? [];
  if (!lista.length) return null;
  return (
    <div className="chico" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="enlace-boton" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>No alcanza: hay {lista.length === 1 ? 'un alternativo' : `${lista.length} alternativos`}</button>
      {abierto && (
        <ul className="lista-simple">
          {lista.map((a) => (
            <li key={a.producto.id}>
              <span>{a.producto.nombre} · {formatearPesos(a.precio)}{a.disponible !== null && <span className="tenue"> · hay {cantidad(a.disponible, a.producto.unidad)}</span>}</span>
              {alElegir && <button type="button" className="boton secundario chico" onClick={() => alElegir(a)}>Agregar</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
