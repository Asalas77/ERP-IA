import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { AvisoSinRespuesta, cadaCuanto, DetalleEstado, EstadoCorreo, NotaCorreo } from '../../componentes/Correos';
import { fechaDia, plural } from '../../formato';
import { useParametros } from '../../parametros';
import { Paginacion } from '../precios/Paginacion';
import NivelesAviso from './NivelesAviso';
import { type AvisoEnviado, type ConfiguracionAvisos, diaAviso, nombreVenta, type PropuestaAviso, textoAtraso } from './tipos';

const PESTANAS = [['', 'Por enviar'], ['enviados', 'Enviados'], ['niveles', 'Cuándo y qué se envía']] as const;

/** /cobranza/avisos: a quién corresponde avisarle hoy, lo que ya se envió y los textos de cada aviso. */
export default function Avisos() {
  const [parametros, setParametros] = useSearchParams();
  const ver = PESTANAS.find(([v]) => v === parametros.get('ver'))?.[0] ?? '';
  const config = useQuery({ queryKey: ['cobranza', 'avisos', 'configuracion'], queryFn: async () => (await api.get<ConfiguracionAvisos>('/cobranza/avisos/configuracion')).data });
  const c = config.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/cobranza">Cuentas por cobrar</Link></p>
        <h1>Avisos de cobranza</h1>
        <p className="tenue">Un correo a cada cliente con sus facturas por vencer o vencidas y su estado de cuenta. Una factura no se avisa dos veces en el mismo nivel.</p>
        <NotaCorreo que="los avisos" />
      </header>
      <div className="segmentos pestanas" role="tablist" aria-label="Avisos de cobranza">
        {PESTANAS.map(([v, texto]) => (
          <button key={v} type="button" role="tab" aria-selected={ver === v} className={ver === v ? 'activo' : ''} onClick={() => setParametros(v ? { ver: v } : {}, { replace: true })}>{texto}</button>
        ))}
      </div>
      {config.error && <Aviso tipo="error">{mensajeError(config.error)} <button type="button" className="enlace-boton" onClick={() => void config.refetch()}>Reintentar</button></Aviso>}
      {ver !== 'enviados' && <AvisoSinRespuesta />}
      {ver === '' && <PorEnviar config={c} />}
      {ver === 'enviados' && <Enviados />}
      {ver === 'niveles' && (c ? <NivelesAviso config={c} /> : !config.error && <p className="tenue" role="status">Cargando…</p>)}
    </div>
  );
}

const DIA = 24 * 60 * 60 * 1000;

function PorEnviar({ config }: { config: ConfiguracionAvisos | undefined }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  const minimo = useParametros().cobranzaDiasEntreAvisos;
  const propuesta = useQuery({ queryKey: ['cobranza', 'avisos', 'propuesta'], queryFn: async () => (await api.get<{ datos: PropuestaAviso[] }>('/cobranza/avisos/propuesta')).data.datos });
  // Mientras nadie marca, van todos los que se pueden avisar.
  const [marcados, setMarcados] = useState<string[] | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [resultado, setResultado] = useState<{ encolados: number; omitidos: string[] } | null>(null);
  const datos = propuesta.data ?? [];
  const conPermiso = puede('cobros.crear') && !!config?.disponible;

  /** Se le avisó hace poco: solo se repite si la persona lo confirma. */
  const seguido = (p: PropuestaAviso) => !!p.ultimoAviso && Date.now() - new Date(p.ultimoAviso).getTime() < minimo * DIA;
  const sePuede = (p: PropuestaAviso) => !p.impedimento || seguido(p);
  const posibles = datos.filter(sePuede);
  const elegidos = marcados ? posibles.filter((p) => marcados.includes(p.cliente.id)) : posibles.filter((p) => !p.impedimento && !seguido(p));
  const ids = elegidos.map((p) => p.cliente.id);
  const marcar = (id: string, si: boolean) => setMarcados(si ? [...ids, id] : ids.filter((x) => x !== id));

  const enviar = async () => {
    const repetidos = elegidos.filter(seguido);
    const seguro = await confirmar({
      titulo: `¿Enviar ${plural(elegidos.length, 'aviso')} de cobranza?`,
      detalle: repetidos.length
        ? `Hace menos de ${plural(minimo, 'día')} ya se le avisó a ${repetidos.slice(0, 5).map((p) => p.cliente.razonSocial).join(', ')}${repetidos.length > 5 ? ` y ${repetidos.length - 5} más` : ''}. Recibirán otro correo.`
        : 'Sale un correo a cada cliente, con sus facturas y su estado de cuenta.',
      accion: repetidos.length ? 'Enviar de todas formas' : elegidos.length === 1 ? 'Enviar aviso' : 'Enviar avisos',
    });
    if (!seguro) return;
    setError('');
    setResultado(null);
    setEnviando(true);
    try {
      const { data } = await api.post<{ encolados: number; omitidos: { clienteId: string; motivo: string }[] }>('/cobranza/avisos/enviar', { clienteIds: ids, ...(repetidos.length ? { confirmarSeguidos: true } : {}) });
      setResultado({ encolados: data.encolados, omitidos: data.omitidos.map((o) => `${datos.find((p) => p.cliente.id === o.clienteId)?.cliente.razonSocial ?? 'Un cliente'}: ${o.motivo}`) });
      setMarcados(null);
      await qc.invalidateQueries({ queryKey: ['cobranza', 'avisos'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      {config?.disponible && (
        <p className="tenue">
          {config.automatica
            ? `Los avisos salen solos de lunes a viernes a las ${config.hora}:00. Aquí puedes adelantarlos.`
            : 'Los avisos automáticos están apagados: solo salen los que envíes aquí.'}
        </p>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {resultado && (
        <Aviso tipo={resultado.encolados ? 'exito' : 'practica'}>
          {resultado.encolados ? `${plural(resultado.encolados, 'aviso')} en camino. Revisa cómo van en «Enviados».` : 'No salió ningún aviso.'}
          {resultado.omitidos.length > 0 && <ul className="avisos-omitidos">{resultado.omitidos.map((o, i) => <li key={i}>{o}</li>)}</ul>}
        </Aviso>
      )}
      <section className="tarjeta sin-relleno">
        {propuesta.error && <div className="saldo-favor-aviso"><Aviso tipo="error">{mensajeError(propuesta.error)} <button type="button" className="enlace-boton" onClick={() => void propuesta.refetch()}>Reintentar</button></Aviso></div>}
        {propuesta.isLoading && <p className="cargando tenue">Buscando a quién avisarle…</p>}
        {propuesta.data?.length === 0 && <p className="vacio tenue">Hoy no hay avisos que enviar. Un cliente aparece aquí cuando una de sus facturas llega a un nuevo nivel de aviso.</p>}
        {datos.length > 0 && (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla">
              <thead>
                <tr>
                  {conPermiso && (
                    <th scope="col" className="celda-marca">
                      <input type="checkbox" aria-label="Marcar todos" disabled={!posibles.length || enviando} checked={posibles.length > 0 && elegidos.length === posibles.length} onChange={(e) => setMarcados(e.target.checked ? posibles.map((p) => p.cliente.id) : [])} />
                    </th>
                  )}
                  <th scope="col">Cliente</th><th scope="col">Aviso</th><th scope="col">Facturas</th><th scope="col" className="numero">Total</th>
                </tr>
              </thead>
              <tbody>
                {datos.map((p) => (
                  <tr key={p.cliente.id}>
                    {conPermiso && (
                      <td className="celda-marca"><input type="checkbox" aria-label={`Avisar a ${p.cliente.razonSocial}`} disabled={!sePuede(p) || enviando} checked={ids.includes(p.cliente.id)} onChange={(e) => marcar(p.cliente.id, e.target.checked)} /></td>
                    )}
                    <td>
                      <Link to={`/cobranza/clientes/${p.cliente.id}`}><strong>{p.cliente.razonSocial}</strong></Link>
                      {p.cliente.email && <div className="tenue chico correo-largo">{p.cliente.email}</div>}
                      {p.impedimento && <div className="chico texto-peligro">{p.impedimento}</div>}
                    </td>
                    <td>{p.nivel.nombre}<div className="tenue chico">{p.ultimoAviso ? `Último aviso: ${diaAviso(p.ultimoAviso)}` : 'Es su primer aviso'}</div></td>
                    <td>
                      <details className="aviso-facturas">
                        <summary>{plural(p.facturas.length, 'factura')}</summary>
                        <ul>{p.facturas.map((v) => <li key={v.ventaId}>{nombreVenta(v)}: {formatearPesos(v.saldo)}<div className="tenue chico">{fechaDia(v.vence)}, {textoAtraso(v.diasAtraso)}</div></li>)}</ul>
                      </details>
                    </td>
                    <td className="numero"><strong>{formatearPesos(p.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {conPermiso && datos.length > 0 && (
        <div className="acciones">
          <button type="button" className="boton primario" disabled={enviando || !elegidos.length} onClick={() => void enviar()}>
            {enviando ? 'Enviando…' : elegidos.length ? `Enviar ${plural(elegidos.length, 'aviso')}` : 'Marca a quién avisar'}
          </button>
        </div>
      )}
    </>
  );
}

const POR_PAGINA = 30;

function Enviados() {
  const [desde, setDesde] = useState(0);
  return (
    <section className="tarjeta sin-relleno">
      <HistorialAvisos desde={desde} porPagina={POR_PAGINA} alCambiar={setDesde} vacio="Todavía no se ha enviado ningún aviso." />
    </section>
  );
}

/** Los avisos que salieron, de todos los clientes o de uno, con el estado de su correo. */
export function HistorialAvisos({ clienteId, desde, porPagina, vacio, alCambiar }: { clienteId?: string; desde: number; porPagina: number; vacio: string; alCambiar(desde: number): void }) {
  const lista = useQuery({
    queryKey: ['cobranza', 'avisos', 'enviados', clienteId ?? '', desde, porPagina],
    queryFn: async () => (await api.get<{ datos: AvisoEnviado[]; total: number }>('/cobranza/avisos', { params: { clienteId, limite: porPagina, desde } })).data,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => cadaCuanto(q.state.data?.datos.map((a) => a.correo)),
  });
  const l = lista.data;
  if (lista.error) return <div className="saldo-favor-aviso"><Aviso tipo="error">{mensajeError(lista.error)} <button type="button" className="enlace-boton" onClick={() => void lista.refetch()}>Reintentar</button></Aviso></div>;
  if (!l) return <p className="cargando tenue">Cargando…</p>;
  if (!l.datos.length) return <p className="vacio tenue">{vacio}</p>;
  return (
    <>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla">
          <thead><tr><th scope="col">{clienteId ? 'Aviso' : 'Cliente'}</th><th scope="col">Facturas</th><th scope="col">Correo</th></tr></thead>
          <tbody>
            {l.datos.map((a) => (
              <tr key={a.id}>
                <td>
                  {clienteId ? <strong>{a.nivel.nombre}</strong> : <Link to={`/cobranza/clientes/${a.cliente.id}`}><strong>{a.cliente.razonSocial}</strong></Link>}
                  <div className="tenue chico">{!clienteId && `${a.nivel.nombre} · `}{diaAviso(a.fecha)} · {a.automatico ? 'Automático' : a.correo.creadoPor ?? 'Enviado a mano'}</div>
                </td>
                <td>{plural(a.facturas, 'factura')}<div className="tenue chico">{formatearPesos(a.total)}</div></td>
                <td><EstadoCorreo correo={a.correo} /><div className="tenue chico correo-largo">{a.correo.para.join(', ')}</div><DetalleEstado correo={a.correo} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {l.total > porPagina && <div className="avisos-paginacion"><Paginacion desde={desde} porPagina={porPagina} total={l.total} alCambiar={alCambiar} /></div>}
    </>
  );
}
