import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaHora, plural } from '../../formato';
import { Paginacion } from '../precios/Paginacion';
import { BotonCopiar, ESTADOS_ENVIO } from './comun';
import { type Entrega, nombreEvento } from './tipos';

const POR_PAGINA = 20;
const FILTROS: [string, string][] = [['', 'Todos'], ['pendiente', 'Por enviar'], ['entregado', 'Entregados'], ['muerto', 'Sin entregar']];

/** Un envío que sale en menos de un minuto: la lista se vuelve a pedir sola hasta saber cómo le fue. */
const porSalir = (e: Entrega) => e.estado === 'pendiente' && (!e.proximoIntentoEn || new Date(e.proximoIntentoEn).getTime() < Date.now() + 60_000);

/** Lo que se envió a un webhook, con su contenido y cómo respondió el otro sistema. */
export default function EntregasWebhook({ suscripcionId, pausada }: { suscripcionId: string; pausada: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, setEstado] = useState('');
  const [desde, setDesde] = useState(0);
  const lista = useQuery({
    queryKey: ['integraciones', 'suscripciones', suscripcionId, 'entregas', estado, desde],
    queryFn: async () => (await api.get<{ datos: Entrega[]; total: number }>(`/integraciones/suscripciones/${suscripcionId}/entregas`, { params: { estado: estado || undefined, limite: POR_PAGINA, desde } })).data,
    enabled: abierto,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (!pausada && q.state.data?.datos.some(porSalir) ? 5_000 : false),
  });
  const l = lista.data;
  return (
    <details className="eventos-integracion" onToggle={(e) => e.target === e.currentTarget && setAbierto(e.currentTarget.open)}>
      <summary>Historial de entregas</summary>
      {abierto && (
        <div className="entregas">
          <label className="campo entregas-filtro">
            <span className="etiqueta">Mostrar</span>
            <select value={estado} onChange={(e) => { setEstado(e.target.value); setDesde(0); }}>{FILTROS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          </label>
          {lista.error && <Aviso tipo="error">{mensajeError(lista.error)} <button type="button" className="enlace-boton" onClick={() => void lista.refetch()}>Reintentar</button></Aviso>}
          {lista.isLoading && <p className="tenue chico" role="status">Cargando…</p>}
          {l?.datos.length === 0 && <p className="tenue chico">{estado ? 'No hay entregas en ese estado.' : 'Todavía no se ha enviado nada. Presiona «Probar» para enviar un aviso de prueba.'}</p>}
          {!!l?.datos.length && <ul className="lista-entregas" aria-busy={lista.isPlaceholderData}>{l.datos.map((e) => <FilaEntrega key={e.id} entrega={e} suscripcionId={suscripcionId} pausada={pausada} />)}</ul>}
          {l && <Paginacion desde={desde} porPagina={POR_PAGINA} total={l.total} alCambiar={setDesde} />}
        </div>
      )}
    </details>
  );
}

function FilaEntrega({ entrega: e, suscripcionId, pausada }: { entrega: Entrega; suscripcionId: string; pausada: boolean }) {
  const nombre = nombreEvento(e.evento);
  const qc = useQueryClient();
  const [abierta, setAbierta] = useState(false);
  const [error, setError] = useState('');
  const [reenviado, setReenviado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const contenido = abierta ? JSON.stringify(e.cuerpo, null, 2) : '';
  const reenviar = async () => {
    setError('');
    setReenviado(false);
    setOcupado(true);
    try {
      await api.post(`/integraciones/suscripciones/${suscripcionId}/entregas/${e.id}/reenviar`);
      setReenviado(true);
      await qc.invalidateQueries({ queryKey: ['integraciones', 'suscripciones'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };
  return (
    <li>
      <details onToggle={(x) => { x.stopPropagation(); setAbierta(x.currentTarget.open); }}>
        <summary>
          <span className="entrega-nombre">{nombre}<small className="tenue">{fechaHora(e.creadoEn)}</small></span>
          <span className={`insignia ${ESTADOS_ENVIO[e.estado]?.clase ?? 'neutra'}`}>{e.estado === 'muerto' ? 'Sin entregar' : ESTADOS_ENVIO[e.estado]?.texto ?? e.estado}</span>
        </summary>
        {abierta && (
          <div className="entrega-detalle">
            <p className="chico">
              {[
                e.intentos === 0 ? 'Todavía no se intenta' : plural(e.intentos, 'intento'),
                e.entregadoEn && `Entregado el ${fechaHora(e.entregadoEn)}`,
                e.estado === 'pendiente' && e.intentos > 0 && e.proximoIntentoEn && !pausada && `Se vuelve a intentar el ${fechaHora(e.proximoIntentoEn)}`,
                e.ultimoCodigo !== null && `El otro sistema respondió ${e.ultimoCodigo}`,
              ].filter(Boolean).join(' · ')}
            </p>
            {e.estado !== 'entregado' && e.ultimoError && <p className="chico texto-peligro">{e.ultimoError}</p>}
            <pre tabIndex={0} aria-label={`Contenido enviado: ${nombre}`}>{contenido}</pre>
            {error && <Aviso tipo="error">{error}</Aviso>}
            {reenviado && <p className="chico" role="status">Va en camino otra vez.</p>}
            <div className="acciones-tarjeta">
              <button type="button" className="boton secundario chico" disabled={ocupado || pausada} onClick={() => void reenviar()}>{ocupado ? 'Reenviando…' : 'Reenviar'}</button>
              <BotonCopiar valor={contenido} texto="Copiar contenido" clase="fantasma" />
              {pausada && <span className="tenue chico">Reanuda el webhook para reenviar.</span>}
            </div>
          </div>
        )}
      </details>
    </li>
  );
}
