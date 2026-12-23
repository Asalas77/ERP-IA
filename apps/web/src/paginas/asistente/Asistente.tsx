import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import Partes from './Partes';
import { sugerenciasPara } from './sugerencias';
import { preguntar, PreguntaRechazada, type Conversacion, type ConversacionResumen, type Estado, type Parte } from './tipos';

const POR_PAGINA = 30;
const clave = (id: string) => ['asistente', 'conversacion', id];
const pedirConversacion = async (id: string) => (await api.get<Conversacion>(`/asistente/conversaciones/${id}`)).data;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** /asistente (conversación nueva) y /asistente/:id. */
export default function Asistente() {
  const { id } = useParams();
  const { key } = useLocation();
  const estado = useQuery({ queryKey: ['asistente', 'estado'], queryFn: async () => (await api.get<Estado>('/asistente/estado')).data });
  const [verLista, setVerLista] = useState(false);
  const e = estado.data;
  return (
    <div className="pagina asistente">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Asistente</h1>
          <p className="tenue">Pregunta por tus ventas, stock, compras y cuentas. Solo lee los datos que tú puedes ver.</p>
        </div>
        <div className="acciones">
          <button type="button" className="boton secundario solo-movil" aria-expanded={verLista} aria-controls="asistente-lista" onClick={() => setVerLista(!verLista)}>Conversaciones</button>
          <Link to="/asistente" className="boton secundario" onClick={() => setVerLista(false)}><IconoMas tam={16} /> Nueva</Link>
        </div>
      </header>
      {estado.error && <Aviso tipo="error">{mensajeError(estado.error)}</Aviso>}
      {e && <Falta estado={e} />}
      <div className="asistente-cuerpo">
        <Lista visible={verLista} alElegir={() => setVerLista(false)} />
        {/* Cada conversación parte de cero; salir de ella detiene su respuesta. */}
        <Charla key={id ?? key} id={id} puedePreguntar={!!e && e.disponible && e.activo && !e.agotado} />
      </div>
    </div>
  );
}

/** Qué falta para poder preguntar, y a quién pedírselo. */
function Falta({ estado: e }: { estado: Estado }) {
  const { puede } = useAuth();
  const configura = puede('configuracion.editar');
  if (!e.disponible) return <Aviso>El asistente todavía no está disponible: falta configurar su credencial en el servidor. Pídeselo a quien administra el sistema.</Aviso>;
  if (!e.activo) {
    return configura
      ? <Aviso>El asistente está apagado. <Link to="/configuracion/asistente">Revisa qué datos usa y actívalo</Link>.</Aviso>
      : <Aviso>El asistente está apagado en esta empresa. Pídele al dueño o a quien administra la configuración que lo active.</Aviso>;
  }
  if (e.agotado) {
    return <Aviso tipo="practica">Se alcanzó el tope de gasto de este mes. {configura ? <Link to="/configuracion/asistente">Cambiar el tope</Link> : 'Quien administra la configuración puede subirlo.'}</Aviso>;
  }
  return null;
}

function Lista({ visible, alElegir }: { visible: boolean; alElegir(): void }) {
  const lista = useInfiniteQuery({
    queryKey: ['asistente', 'lista'],
    queryFn: async ({ pageParam }) => (await api.get<{ datos: ConversacionResumen[]; total: number }>('/asistente/conversaciones', { params: { limite: POR_PAGINA, desde: pageParam } })).data,
    initialPageParam: 0,
    getNextPageParam: (ultima, todas) => (todas.length * POR_PAGINA < ultima.total ? todas.length * POR_PAGINA : undefined),
  });
  const datos = lista.data?.pages.flatMap((p) => p.datos) ?? [];
  return (
    <nav id="asistente-lista" className={`tarjeta asistente-lista ${visible ? 'abierta' : ''}`} aria-label="Conversaciones">
      <h2>Conversaciones</h2>
      {lista.isLoading && <p className="tenue chico">Cargando…</p>}
      {lista.error && <p className="texto-peligro chico">{mensajeError(lista.error)}</p>}
      {lista.data && !datos.length && <p className="tenue chico">Aquí quedan tus preguntas. Solo las ves tú.</p>}
      <ul>{datos.map((c) => <li key={c.id}><NavLink to={`/asistente/${c.id}`} title={c.titulo} onClick={alElegir}>{c.titulo}</NavLink></li>)}</ul>
      {lista.hasNextPage && <button type="button" className="boton fantasma chico" disabled={lista.isFetchingNextPage} onClick={() => lista.fetchNextPage()}>Ver más</button>}
    </nav>
  );
}

interface EnVivo {
  /** Turnos que ya había: el nuevo no se muestra dos veces cuando llega guardado. */
  previos: number;
  pregunta: string;
  partes: Parte[];
  buscando: string | null;
}

/** Agrega lo que llega; los trozos de texto se unen al anterior. */
function agregar(partes: Parte[], nueva: Parte): Parte[] {
  const ultima = partes[partes.length - 1];
  return nueva.tipo === 'texto' && ultima?.tipo === 'texto' ? [...partes.slice(0, -1), { tipo: 'texto', texto: ultima.texto + nueva.texto }] : [...partes, nueva];
}

function Charla({ id, puedePreguntar }: { id?: string; puedePreguntar: boolean }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const { yo, puede } = useAuth();
  const { confirmar, preguntar: pedirTexto } = useConfirmar();
  const [idNuevo] = useState(() => crypto.randomUUID());
  const conversacionId = id ?? idNuevo;
  const consulta = useQuery({ queryKey: clave(conversacionId), queryFn: () => pedirConversacion(conversacionId), enabled: !!id, refetchInterval: (q) => (q.state.data?.respondiendo ? 2000 : false) });
  const [vivo, setVivo] = useState<EnVivo | null>(null);
  /** El buscador trae la pregunta escrita: la persona decide si la envía. */
  const [parametros] = useSearchParams();
  const [texto, setTexto] = useState(() => (id ? '' : (parametros.get('pregunta') ?? '').slice(0, 4000)));
  const [error, setError] = useState('');
  const [anuncio, setAnuncio] = useState('');
  const corte = useRef<AbortController | null>(null);
  const montada = useRef(true);
  const final = useRef<HTMLDivElement>(null);
  const turnos = consulta.data?.turnos ?? [];

  useEffect(() => {
    montada.current = true;
    return () => {
      montada.current = false;
      corte.current?.abort();
    };
  }, []);

  // Sigue la respuesta solo si la persona está mirando el final.
  const seguir = useCallback((siempre = false) => {
    if (siempre || window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 240) requestAnimationFrame(() => final.current?.scrollIntoView({ block: 'end' }));
  }, []);
  const cargada = !!consulta.data;
  useEffect(() => seguir(true), [cargada, seguir]);
  useEffect(() => seguir(), [vivo, seguir]);

  /** Muestra lo que quedó guardado. Si se detuvo, espera a que el servidor termine de cerrar la respuesta. */
  const recargar = async () => {
    let c = await qc.fetchQuery({ queryKey: clave(conversacionId), queryFn: () => pedirConversacion(conversacionId), staleTime: 0 });
    for (let i = 0; i < 10 && c.respondiendo; i++) {
      await pausa(300);
      c = await qc.fetchQuery({ queryKey: clave(conversacionId), queryFn: () => pedirConversacion(conversacionId), staleTime: 0 });
    }
  };

  const enviar = async (pregunta: string) => {
    if (!pregunta || vivo) return;
    const control = new AbortController();
    corte.current = control;
    setError('');
    setTexto('');
    setAnuncio('Buscando la respuesta');
    setVivo({ previos: turnos.length, pregunta, partes: [], buscando: 'Pensando' });
    seguir(true);
    const sumar = (parte: Parte) => setVivo((v) => v && { ...v, partes: agregar(v.partes, parte), buscando: null });
    let cerrada = '';
    try {
      // Una petición corta con `api` renueva la sesión si venció: el flujo no podría hacerlo a mitad de camino.
      await api.get('/asistente/estado', { signal: control.signal });
      await preguntar(conversacionId, pregunta, control.signal, (evento, datos) => {
        if (evento === 'texto') sumar({ tipo: 'texto', texto: datos.texto });
        else if (evento === 'consulta') setVivo((v) => v && { ...v, buscando: datos.texto });
        else if (evento === 'reporte' || evento === 'propuesta') sumar({ tipo: evento, ...datos });
        else if (evento === 'error') cerrada = datos.mensaje;
      });
    } catch (e) {
      if (!montada.current) return;
      const enviada = !(e instanceof PreguntaRechazada) && !(e as { isAxiosError?: boolean }).isAxiosError;
      if (!enviada && !control.signal.aborted) {
        setError(e instanceof PreguntaRechazada ? e.message : mensajeError(e));
        setTexto(pregunta);
        setVivo(null);
        setAnuncio('');
        void qc.invalidateQueries({ queryKey: ['asistente', 'estado'] });
        return;
      }
      cerrada = control.signal.aborted ? 'La respuesta se detuvo antes de terminar.' : 'Se cortó la conexión antes de terminar la respuesta.';
    }
    if (!montada.current) return;
    setAnuncio(cerrada || 'Respuesta lista');
    void qc.invalidateQueries({ queryKey: ['asistente', 'lista'] });
    void qc.invalidateQueries({ queryKey: ['asistente', 'estado'] });
    try {
      await recargar();
      if (!montada.current) return;
      setVivo(null);
      if (!id) navegar(`/asistente/${conversacionId}`, { replace: true });
    } catch (e) {
      if (!montada.current) return;
      // Se detuvo antes de llegar al servidor: no quedó nada guardado.
      if ((e as { response?: { status?: number } }).response?.status === 404) {
        setVivo(null);
        setTexto(pregunta);
      } else {
        setVivo((v) => v && { ...v, partes: agregar(v.partes, { tipo: 'aviso', texto: cerrada || mensajeError(e) }), buscando: null });
      }
    }
  };

  const renombrar = async () => {
    const titulo = await pedirTexto({ titulo: 'Cambiar el nombre', etiqueta: 'Nombre', valor: consulta.data?.titulo.slice(0, 120), accion: 'Guardar nombre' });
    if (!titulo) return;
    try {
      await api.patch(`/asistente/conversaciones/${conversacionId}`, { titulo: titulo.slice(0, 120) });
      await Promise.all([qc.invalidateQueries({ queryKey: clave(conversacionId) }), qc.invalidateQueries({ queryKey: ['asistente', 'lista'] })]);
    } catch (e) {
      setError(mensajeError(e));
    }
  };
  const eliminar = async () => {
    if (!(await confirmar({ titulo: '¿Eliminar esta conversación?', detalle: 'Se borran sus preguntas y respuestas. No se puede deshacer.', accion: 'Eliminar conversación', peligro: true }))) return;
    try {
      await api.delete(`/asistente/conversaciones/${conversacionId}`);
      void qc.invalidateQueries({ queryKey: ['asistente', 'lista'] });
      navegar('/asistente', { replace: true });
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  if (id && !consulta.data) {
    return <section className="asistente-charla">{consulta.error ? <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso> : <p className="tenue">Cargando…</p>}</section>;
  }
  const guardados = vivo ? turnos.slice(0, vivo.previos) : turnos;
  const ocupada = !!vivo || !!consulta.data?.respondiendo;
  const sugerencias = yo ? sugerenciasPara(yo.empresa.rubro, puede) : [];
  const alEnviar = (e: FormEvent) => {
    e.preventDefault();
    if (!ocupada && puedePreguntar) void enviar(texto.trim());
  };
  const alTeclear = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) alEnviar(e);
  };

  return (
    <section className="asistente-charla" aria-label="Conversación">
      {consulta.data && (
        <div className="asistente-titulo">
          <h2>{consulta.data.titulo}</h2>
          <button type="button" className="boton fantasma chico" onClick={renombrar}>Cambiar nombre</button>
          <button type="button" className="boton fantasma chico" disabled={ocupada} onClick={eliminar}>Eliminar</button>
        </div>
      )}
      {!id && !vivo && (
        <div className="tarjeta asistente-inicio">
          <h2>¿Qué quieres saber?</h2>
          <p className="tenue">Escribe tu pregunta como se la harías a una persona{sugerencias.length > 0 && ', o parte por una de estas'}.</p>
          {sugerencias.length > 0 && <ul>{sugerencias.map((s) => <li key={s}><button type="button" disabled={!puedePreguntar} onClick={() => enviar(s)}>{s}</button></li>)}</ul>}
        </div>
      )}
      {guardados.map((t) => <Turno key={t.id} pregunta={t.pregunta} partes={t.partes} />)}
      {vivo && <Turno pregunta={vivo.pregunta} partes={vivo.partes} buscando={vivo.buscando} />}
      {!vivo && consulta.data?.respondiendo && <p className="tenue asistente-buscando">Terminando la respuesta…</p>}
      {/* Se anuncia el comienzo y el final, no cada trozo de texto. */}
      <p className="visualmente-oculto" role="status">{anuncio}</p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <form className="asistente-pregunta" onSubmit={alEnviar}>
        <label className="visualmente-oculto" htmlFor="pregunta">Tu pregunta</label>
        <textarea id="pregunta" rows={2} maxLength={4000} value={texto} disabled={!puedePreguntar} placeholder="Escribe tu pregunta" onChange={(e) => setTexto(e.target.value)} onKeyDown={alTeclear} />
        {vivo ? (
          <button type="button" className="boton secundario" onClick={() => corte.current?.abort()}>Detener</button>
        ) : (
          <button type="submit" className="boton primario" disabled={!puedePreguntar || ocupada || !texto.trim()}>Preguntar</button>
        )}
      </form>
      <p className="tenue chico asistente-nota">Puede equivocarse: revisa las cifras importantes en su tabla. No reemplaza a tu contador.</p>
      <div ref={final} />
    </section>
  );
}

function Turno({ pregunta, partes, buscando }: { pregunta: string; partes: Parte[]; buscando?: string | null }) {
  return (
    <article className="asistente-turno">
      <p className="asistente-burbuja"><span className="visualmente-oculto">Tú preguntaste: </span>{pregunta}</p>
      <Partes partes={partes} />
      {buscando && <p className="tenue asistente-buscando">{buscando}…</p>}
    </article>
  );
}
