import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia } from '../../formato';
import { nombreOrigen, numeroAsiento, ORIGENES, TIPOS_ASIENTO, type AsientoResumen, type Recurrente } from './tipos';

const POR_PAGINA = 50;

/** Todos los asientos, del más reciente al más antiguo, con filtros por fecha, tipo, origen y texto. */
export default function Asientos() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [tipo, setTipo] = useState('');
  const [origen, setOrigen] = useState('');
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [inicio, setInicio] = useState(0);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  useEffect(() => setInicio(0), [desde, hasta, tipo, origen, buscar]);

  const lista = useQuery({
    queryKey: ['contabilidad', 'asientos', desde, hasta, tipo, origen, buscar, inicio],
    queryFn: async () =>
      (
        await api.get<{ datos: AsientoResumen[]; total: number }>('/contabilidad/asientos', {
          params: { desde: desde || undefined, hasta: hasta || undefined, tipo: tipo || undefined, origen: origen || undefined, buscar: buscar || undefined, limite: POR_PAGINA, desde_n: inicio },
        })
      ).data,
    placeholderData: keepPreviousData,
  });
  const total = lista.data?.total ?? 0;
  const hayFiltros = !!(desde || hasta || tipo || origen || buscar);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Asientos</h1>
          <p className="tenue">Los automáticos nacen de las ventas, compras, pagos y movimientos. Un asiento no se edita ni se borra: se reversa.</p>
        </div>
        {puede('contabilidad.asientos') && (
          <div className="acciones-linea">
            <Link to="/contabilidad/asientos/nuevo" className="boton primario"><IconoMas tam={16} /> Nuevo asiento</Link>
          </div>
        )}
      </header>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por glosa o número…" aria-label="Buscar asientos" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label className="filtro-fecha"><span>Desde</span><input type="date" value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} /></label>
        <label className="filtro-fecha"><span>Hasta</span><input type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} /></label>
        <select aria-label="Tipo de asiento" value={tipo} onChange={(e) => setTipo(e.target.value)}>
          <option value="">Todos los tipos</option>
          {Object.entries(TIPOS_ASIENTO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <select aria-label="Origen" value={origen} onChange={(e) => setOrigen(e.target.value)}>
          <option value="">Todos los orígenes</option>
          {Object.entries(ORIGENES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </section>

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.datos.length === 0 ? (
          <p className="vacio tenue">{hayFiltros ? 'No hay asientos con esos filtros.' : 'Todavía no hay asientos.'}</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Asiento</th><th scope="col">Glosa</th><th scope="col" className="solo-escritorio">Tipo</th><th scope="col" className="numero">Total</th></tr>
            </thead>
            <tbody>
              {lista.data?.datos.map((a) => (
                <tr key={a.id} className={`fila-enlace${a.vigente ? '' : ' inactiva'}`} onClick={() => navegar(`/contabilidad/asientos/${a.id}`)}>
                  <td>
                    <Link to={`/contabilidad/asientos/${a.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{numeroAsiento(a)}</strong></Link>
                    <div className="tenue chico">{fechaDia(a.fecha)}</div>
                  </td>
                  <td>
                    {a.glosa}
                    {a.origen && <div className="tenue chico">{nombreOrigen(a.origen)}</div>}
                  </td>
                  <td className="solo-escritorio">
                    <span className={`insignia ${TIPOS_ASIENTO[a.tipo]?.tono ?? 'neutra'}`}>{TIPOS_ASIENTO[a.tipo]?.texto ?? a.tipo}</span>
                    {a.reversadoPor && <> <span className="insignia neutra">Reversado</span></>}
                  </td>
                  <td className="numero">{formatearPesos(a.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {total > POR_PAGINA && (
        <div className="paginacion">
          <span className="tenue">{inicio + 1}–{Math.min(inicio + POR_PAGINA, total)} de {total.toLocaleString('es-CL')}</span>
          <button className="boton secundario chico" disabled={inicio === 0} onClick={() => setInicio(Math.max(inicio - POR_PAGINA, 0))}>Anterior</button>
          <button className="boton secundario chico" disabled={inicio + POR_PAGINA >= total} onClick={() => setInicio(inicio + POR_PAGINA)}>Siguiente</button>
        </div>
      )}

      <Recurrentes />
    </div>
  );
}

/** Asientos que se generan solos cada mes (arriendo, sueldos fijos, depreciación…). */
function Recurrentes() {
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const lista = useQuery({ queryKey: ['contabilidad', 'recurrentes'], queryFn: async () => (await api.get<Recurrente[]>('/contabilidad/recurrentes')).data });
  const activos = lista.data?.filter((r) => r.activo) ?? [];
  if (!activos.length) return null;

  const desactivar = async (r: Recurrente) => {
    const seguir = await confirmar({ titulo: `¿Dejar de generar «${r.glosa}» cada mes?`, detalle: 'Los asientos ya generados se mantienen.', accion: 'Dejar de generar', peligro: true });
    if (!seguir) return;
    setError('');
    try {
      await api.post(`/contabilidad/recurrentes/${r.id}/desactivar`);
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'recurrentes'] });
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado"><h2>Se repiten cada mes</h2></div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <table className="tabla">
        <thead><tr><th scope="col">Glosa</th><th scope="col">Próximo</th><th scope="col" className="numero">Total</th><th /></tr></thead>
        <tbody>
          {activos.map((r) => (
            <tr key={r.id}>
              <td>
                {r.glosa}
                <div className="tenue chico">El día {r.diaMes} de cada mes{r.hasta ? `, hasta el ${fechaDia(r.hasta)}` : ''}</div>
              </td>
              <td>{fechaDia(r.proximo)}</td>
              <td className="numero">{formatearPesos(r.total)}</td>
              <td className="numero">{puede('contabilidad.asientos') && <button className="boton fantasma chico" onClick={() => desactivar(r)}>Desactivar</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
