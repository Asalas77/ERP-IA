import { mensajeError } from '../api';
import { Aviso } from './Campos';

/** Lo que se muestra mientras una consulta no entrega datos: cargando, o el error con su reintento. */
export function EstadoConsulta({ consulta }: { consulta: { error: unknown; isFetching: boolean; refetch(): unknown } }) {
  if (!consulta.error) return <p className="vacio tenue" role="status">Cargando…</p>;
  return (
    <Aviso tipo="error">
      {mensajeError(consulta.error)}{' '}
      <button type="button" className="enlace-boton" disabled={consulta.isFetching} onClick={() => void consulta.refetch()}>Reintentar</button>
    </Aviso>
  );
}
