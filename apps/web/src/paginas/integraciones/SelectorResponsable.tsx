import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import type { PersonaResponsable } from './tipos';

/** Las personas activas de la empresa y qué permisos de una llave cubre el rol de cada una. */
export const useResponsables = () =>
  useQuery({ queryKey: ['integraciones', 'responsables'], queryFn: async () => (await api.get<PersonaResponsable[]>('/integraciones/responsables')).data });

/** Quién responde por una llave: alguien activo, con un rol que pueda hacer lo mismo que ella. */
export default function SelectorResponsable({ permisos, valor, alCambiar, error }: { permisos: string[]; valor: string; alCambiar(id: string): void; error?: string }) {
  const id = useId();
  const { yo } = useAuth();
  const responsables = useResponsables();
  const personas = (responsables.data ?? []).map((p) => ({ ...p, alcanza: permisos.every((x) => p.permisos.includes(x)) }));
  const elegida = personas.find((p) => p.id === valor);
  const falla = error ?? (elegida && !elegida.alcanza ? `El rol de ${elegida.nombre} no puede hacer todo lo que marcaste. Elige a otra persona o quita permisos.` : responsables.error ? `No pudimos cargar a las personas. ${mensajeError(responsables.error)}` : '');
  return (
    <div className="campo">
      <label htmlFor={id}>Responsable</label>
      <select id={id} required value={elegida ? valor : ''} onChange={(e) => alCambiar(e.target.value)} aria-invalid={falla ? true : undefined} aria-describedby={`${id}-ayuda`}>
        <option value="" disabled>{responsables.isLoading ? 'Cargando…' : 'Elige una persona…'}</option>
        {personas.map((p) => <option key={p.id} value={p.id} disabled={!p.alcanza && p.id !== valor}>{p.nombre}{p.id === yo?.usuario.id ? ' (tú)' : ''} · {p.rol}{p.alcanza ? '' : ' · le faltan permisos'}</option>)}
      </select>
      <small id={`${id}-ayuda`} className={falla ? 'campo-error' : 'campo-ayuda'}>
        {falla || 'Lo que escriba la llave queda a su nombre, y no puede hacer más que esa persona. Si pierde el acceso a la empresa, la llave deja de escribir.'}
      </small>
    </div>
  );
}
