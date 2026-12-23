import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaHora } from '../../formato';

interface Solicitud {
  id: string;
  detalle: string;
  estado: 'pendiente' | 'aprobada' | 'rechazada' | 'cancelada' | 'vencida' | 'usada';
  solicitante: string;
  decididaPor: string | null;
  conPin: boolean;
  creadaEn: string;
}
const ESTADOS: Record<Solicitud['estado'], string> = {
  pendiente: 'Pendiente', aprobada: 'Aprobada, sin usar', usada: 'Aprobada', rechazada: 'Rechazada', cancelada: 'Cancelada', vencida: 'Sin respuesta',
};

/** Lo que otras personas piden autorizar, y lo que se autorizó hace poco. */
export default function Autorizaciones() {
  const qc = useQueryClient();
  const lista = useQuery({
    queryKey: ['autorizaciones', 'lista'],
    queryFn: async () => (await api.get<{ pendientes: Solicitud[]; recientes: Solicitud[] }>('/autorizaciones')).data,
    refetchInterval: 10_000,
    staleTime: 0,
  });
  const responder = useMutation({
    mutationFn: ({ id, aprobar }: { id: string; aprobar: boolean }) => api.post(`/autorizaciones/${id}/responder`, { aprobar }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['autorizaciones', 'lista'] }),
  });
  const error = responder.error ?? lista.error;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Autorizaciones</h1>
        <p className="tenue">Lo que tu equipo te pide aprobar. Cada autorización sirve para una sola operación. Para autorizar en la misma caja, crea tu PIN en <Link to="/mi-cuenta">Mi cuenta</Link>. Los montos que no necesitan autorización están en <Link to="/configuracion/empresa#autorizacion">Empresa</Link>.</p>
      </header>
      {error && <Aviso tipo="error">{mensajeError(error)}</Aviso>}
      <section className="tarjeta">
        <h2>Esperan tu respuesta</h2>
        {lista.isLoading && <p className="tenue">Cargando…</p>}
        {lista.data?.pendientes.length === 0 && <p className="tenue">No hay solicitudes pendientes.</p>}
        <ul className="lista-simple">
          {lista.data?.pendientes.map((a) => (
            <li key={a.id}>
              <span><strong>{a.detalle}</strong><br /><span className="tenue chico">{a.solicitante} · {fechaHora(a.creadaEn)}</span></span>
              <span className="acciones">
                <button className="boton secundario chico" aria-label={`Rechazar: ${a.detalle}`} disabled={responder.isPending} onClick={() => responder.mutate({ id: a.id, aprobar: false })}>Rechazar</button>
                <button className="boton primario chico" aria-label={`Aprobar: ${a.detalle}`} disabled={responder.isPending} onClick={() => responder.mutate({ id: a.id, aprobar: true })}>Aprobar</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      {!!lista.data?.recientes.length && (
        <section className="tarjeta">
          <h2>Recientes</h2>
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Qué</th><th scope="col">Pidió</th><th scope="col">Resultado</th><th scope="col">Cuándo</th></tr></thead>
              <tbody>
                {lista.data.recientes.map((a) => (
                  <tr key={a.id}>
                    <td>{a.detalle}</td>
                    <td>{a.solicitante}</td>
                    <td>{ESTADOS[a.estado]}{a.decididaPor && <div className="tenue chico">{a.decididaPor}{a.conPin ? ', con PIN' : ''}</div>}</td>
                    <td>{fechaHora(a.creadaEn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
