import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import type { Indicador, Indicadores as RespuestaIndicadores, Semaforo } from './tipos';

const SEMAFOROS: Record<NonNullable<Semaforo>, { texto: string; clase: string }> = {
  bien: { texto: 'Bien', clase: 'exito' },
  atencion: { texto: 'Atención', clase: 'practica' },
  mal: { texto: 'Revisar', clase: 'peligro' },
};

/** Valor de un indicador según su unidad: 1,52 veces, 34,5 %, 45 días, $1.234.567. */
export function valorIndicador(valor: number | null, unidad: Indicador['unidad']): string {
  if (valor === null) return '—';
  switch (unidad) {
    case 'pesos':
      return formatearPesos(valor);
    case '%':
      return `${valor.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %`;
    case 'dias':
      return `${Math.round(valor).toLocaleString('es-CL')} días`;
    default:
      return `${valor.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} veces`;
  }
}

/**
 * Indicadores financieros: liquidez, endeudamiento, rentabilidad y actividad, calculados sobre los mismos saldos de los
 * estados financieros, con el valor al mismo día del año anterior y un semáforo orientativo.
 */
export default function Indicadores() {
  const [parametros, setParametros] = useSearchParams();
  const hasta = parametros.get('hasta') || hoy();
  const libro = parametros.get('libro') === 'tributario' ? 'tributario' : 'ifrs';
  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  const consulta = useQuery({
    queryKey: ['reportes', 'indicadores', hasta, libro],
    queryFn: async () => (await api.get<RespuestaIndicadores>('/reportes/indicadores', { params: { hasta, libro } })).data,
    placeholderData: keepPreviousData,
  });
  const d = consulta.data;
  // Fecha de comparación: la que informa la API o, mientras carga, el mismo día del año anterior.
  const anteriorAl = d?.anteriorAl ?? `${Number(hasta.slice(0, 4)) - 1}${hasta.slice(4)}`;
  const sinIndicadores = d && d.grupos.every((g) => g.indicadores.length === 0);

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/">Inicio</Link></p>
        <h1>Indicadores financieros</h1>
        <p className="tenue">
          Al {fechaDia(hasta)}, libro {libro === 'ifrs' ? 'IFRS' : 'tributario'}, comparados con el {fechaDia(anteriorAl)}. Los resultados van del {fechaDia(d?.desde ?? `${hasta.slice(0, 4)}-01-01`)} a esa fecha. Se calculan con los saldos
          de los <Link to={`/contabilidad/estados?hasta=${hasta}${libro === 'tributario' ? '&libro=tributario' : ''}`}>estados financieros</Link>. Los
          semáforos son orientativos: cada rubro tiene sus propios rangos sanos.
        </p>
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Al</span>
          <input type="date" value={hasta} max={hoy()} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} required />
        </label>
        <label className="filtro-fecha">
          <span>Libro</span>
          <select value={libro} onChange={(ev) => cambiar({ libro: ev.target.value === 'tributario' ? 'tributario' : '' })}>
            <option value="ifrs">IFRS</option>
            <option value="tributario">Tributario</option>
          </select>
        </label>
        {consulta.isFetching && d && <span className="tenue chico">Actualizando…</span>}
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {d?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}
      {sinIndicadores && (
        <div className="tarjeta vacio">
          <strong>Aún no hay indicadores</strong>
          <span className="tenue">Aparecen cuando la contabilidad tiene movimientos hasta esta fecha.</span>
        </div>
      )}

      {d && !sinIndicadores && (
        <div className="grupos-indicadores">
          {d.grupos.map((g) => (
            <section key={g.clave} className="tarjeta">
              <h2>{g.titulo}</h2>
              <ul className="lista-indicadores">
                {g.indicadores.map((ind) => (
                  <FilaIndicador key={ind.clave} ind={ind} anteriorAl={anteriorAl} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function FilaIndicador({ ind, anteriorAl }: { ind: Indicador; anteriorAl: string }) {
  const s = ind.semaforo ? SEMAFOROS[ind.semaforo] : null;
  return (
    <li className="indicador">
      <div className="indicador-cabeza">
        <span className="indicador-nombre">{ind.nombre}</span>
        {s && <span className={`insignia ${s.clase}`}>{s.texto}</span>}
      </div>
      <div className="indicador-valores">
        <strong className="numero">{valorIndicador(ind.valor, ind.unidad)}</strong>
        <span className="tenue chico numero">
          Al {fechaDia(anteriorAl)}: {valorIndicador(ind.anterior, ind.unidad)}
        </span>
      </div>
      <details className="indicador-detalle">
        <summary>Cómo se calcula</summary>
        <p className="chico"><span className="tenue">Fórmula:</span> {ind.formula}</p>
        <p className="chico">{ind.interpretacion}</p>
      </details>
    </li>
  );
}
