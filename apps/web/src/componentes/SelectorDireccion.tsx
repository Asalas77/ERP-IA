import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Contacto, Direccion } from '../paginas/contactos/tipos';

/**
 * Elige una dirección guardada del cliente: sus datos se copian a los campos (cambiarla después no altera lo hecho).
 * «Escribir otra» deja los campos como estén para escribirlos a mano. Sin direcciones guardadas no muestra nada.
 */
export default function SelectorDireccion({ clienteId, direccion, alElegir }: {
  clienteId: string;
  direccion: string;
  alElegir(d: { direccion: string; comuna: string; ciudad: string }): void;
}) {
  const id = useId();
  const { data } = useQuery({ queryKey: ['direcciones', `/clientes/${clienteId}/direcciones`], queryFn: async () => (await api.get<Direccion[]>(`/clientes/${clienteId}/direcciones`)).data, retry: false });
  const contactos = useQuery({ queryKey: ['contactos', `/clientes/${clienteId}/contactos`], queryFn: async () => (await api.get<Contacto[]>(`/clientes/${clienteId}/contactos`)).data, retry: false });
  const activas = (data ?? []).filter((d) => d.activa);
  if (!activas.length) return null;
  const elegida = activas.find((d) => d.direccion === direccion);
  const recibe = contactos.data?.find((c) => c.id === elegida?.contactoId)?.nombre;
  return (
    <div className="campo">
      <label htmlFor={id}>Dirección guardada</label>
      <select
        id={id} value={elegida?.id ?? ''}
        onChange={(e) => {
          const d = activas.find((x) => x.id === e.target.value);
          alElegir({ direccion: d?.direccion ?? '', comuna: d?.comuna ?? '', ciudad: d?.ciudad ?? '' });
        }}
      >
        <option value="">Escribir otra</option>
        {activas.map((d) => <option key={d.id} value={d.id}>{d.nombre} · {d.direccion}</option>)}
      </select>
      {(recibe || elegida?.indicaciones) && <small className="campo-ayuda">{[recibe && `Recibe ${recibe}`, elegida?.indicaciones].filter(Boolean).join(' · ')}</small>}
    </div>
  );
}
