import { type FormEvent, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaHora } from '../formato';
import { Aviso, Campo } from './Campos';
import { useMarca } from './Marca';
import Modal from './Modal';

/** Lo que se envía desde un documento. Los avisos de cobranza y las alertas también quedan en el historial. */
export type TipoCorreo = 'documento' | 'cotizacion' | 'orden_compra' | 'estado_cuenta' | 'aviso_cobranza' | 'alerta' | 'solicitud_cotizacion';

export interface Correo {
  id: string;
  tipo: TipoCorreo;
  documentoId: string | null;
  para: string[];
  cc: string[];
  asunto: string;
  mensaje: string;
  adjuntos: string[];
  estado: 'pendiente' | 'enviado' | 'fallido';
  intentos: number;
  error: string | null;
  /** Lo envió la app sola, sin que nadie lo pidiera. */
  automatico: boolean;
  creadoPor: string | null;
  creadoEn: string;
  enviadoEn: string | null;
}

interface Borrador {
  disponible: boolean;
  para: string[];
  asunto: string;
  mensaje: string;
  adjuntos: string[];
}

export interface ListaCorreos {
  datos: Correo[];
  total: number;
}

const ESTADOS: Record<Correo['estado'], { texto: string; tono: 'exito' | 'practica' | 'peligro' }> = {
  pendiente: { texto: 'En camino', tono: 'practica' },
  enviado: { texto: 'Enviado', tono: 'exito' },
  fallido: { texto: 'No salió', tono: 'peligro' },
};
const MAX_DESTINATARIOS = 10;
type Rango = { desde: string; hasta: string };

/** Un correo en camino cambia solo: mientras haya alguno, la lista se vuelve a pedir. */
export const cadaCuanto = (correos: Correo[] | undefined) => (correos?.some((c) => c.estado === 'pendiente') ? 5_000 : false as const);

/** "a@b.cl, c@d.cl" -> las direcciones, y las que no parecen un correo. */
function leerCorreos(texto: string) {
  const correos = [...new Set(texto.split(/[\s,;]+/).filter(Boolean))];
  return { correos, malos: correos.filter((c) => !/^[^@\s]+@[^@\s]+\.[^@\s.]{2,}$/.test(c)) };
}

/**
 * Botón «Enviar por correo» de un documento, con su diálogo. No aparece si la instalación no envía correos: la nota que
 * lo explica es `NotaCorreo`, para ponerla una sola vez por página.
 */
export function BotonCorreo({ tipo, id, nombre, clase = 'secundario', texto = 'Enviar por correo', rango }: {
  tipo: TipoCorreo;
  /** El documento; en un estado de cuenta, el cliente. */
  id: string;
  /** Cómo se llama en el título: «Factura N° 12». */
  nombre: string;
  clase?: string;
  texto?: string;
  /** Las fechas de un estado de cuenta. Sin ellas, los últimos 90 días. */
  rango?: Rango;
}) {
  const { yo } = useAuth();
  const [abierto, setAbierto] = useState(false);
  if (!yo?.correoDisponible) return null;
  return (
    <>
      <button type="button" className={`boton ${clase}`} aria-label={`${texto}: ${nombre}`} onClick={() => setAbierto(true)}>{texto}</button>
      {/* Fuera de la tabla: dentro heredaría la alineación de la celda. */}
      {abierto && createPortal(<DialogoCorreo tipo={tipo} id={id} nombre={nombre} rango={rango} alCerrar={() => setAbierto(false)} />, document.body)}
    </>
  );
}

/** Para quien puede configurar, cuando la instalación no envía correos: dónde se explica cómo activarlo. */
export function NotaCorreo({ que = 'esto' }: { que?: string }) {
  const { yo, puede } = useAuth();
  if (yo?.correoDisponible !== false || !puede('configuracion.editar')) return null;
  return <p className="tenue chico no-imprimir">¿Quieres enviar {que} por correo? Mira cómo activarlo en <Link to="/configuracion/correos">Configuración › Correos</Link>.</p>;
}

/** Sin correo de respuesta, lo que contesten llega a la dirección de la instalación, que nadie lee. Los textos piden responder. */
export function AvisoSinRespuesta() {
  const { yo, puede } = useAuth();
  const { marca } = useMarca();
  if (!yo?.correoDisponible || !marca || marca.correoRespuesta) return null;
  return (
    <Aviso tipo="practica">
      Falta el correo de respuesta de la empresa: lo que te contesten no te va a llegar.{' '}
      {puede('configuracion.editar') ? <Link to="/configuracion/empresa#marca">Agregarlo</Link> : 'Pídele a quien administra la empresa que lo agregue.'}
    </Aviso>
  );
}

function DialogoCorreo({ tipo, id, nombre, rango, alCerrar }: { tipo: TipoCorreo; id: string; nombre: string; rango?: Rango; alCerrar(): void }) {
  const qc = useQueryClient();
  const [enviado, setEnviado] = useState<Correo | null>(null);
  // Cada vez que se abre se pide de nuevo: el saldo o el correo del cliente pueden haber cambiado.
  const borrador = useQuery({
    queryKey: ['correos', 'borrador', tipo, id, rango], gcTime: 0, staleTime: Infinity,
    queryFn: async () => (await api.get<Borrador>('/correos/borrador', { params: { tipo, id, ...rango } })).data,
  });
  const b = borrador.data;

  return (
    <Modal titulo={`Enviar por correo: ${nombre}`} alCerrar={alCerrar} ancho>
      {borrador.error && (
        <>
          <Aviso tipo="error">{mensajeError(borrador.error, 'No pudimos preparar el correo')}</Aviso>
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
            <button type="button" className="boton primario" disabled={borrador.isFetching} onClick={() => void borrador.refetch()}>Reintentar</button>
          </div>
        </>
      )}
      {borrador.isLoading && <p className="tenue" role="status">Preparando el correo…</p>}
      {b && !b.disponible && (
        <>
          <Aviso>Esta instalación no puede enviar correos por ahora.</Aviso>
          <div className="acciones"><button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button></div>
        </>
      )}
      {b?.disponible && !enviado && (
        <>
          <AvisoSinRespuesta />
          <FormularioCorreo
            tipo={tipo} documentoId={id} borrador={b} rango={rango} alCancelar={alCerrar}
            alEnviar={(c) => { setEnviado(c); void qc.invalidateQueries({ queryKey: ['correos', 'lista'] }); }}
          />
        </>
      )}
      {enviado && (
        <>
          <Aviso tipo="exito">Listo: el correo es para {enviado.para.join(', ')}. Abajo ves cómo va; si cierras esta ventana, sale igual.</Aviso>
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => setEnviado(null)}>Enviar otro</button>
            <button type="button" className="boton primario" autoFocus onClick={alCerrar}>Cerrar</button>
          </div>
        </>
      )}
      <Historial tipo={tipo} id={id} />
    </Modal>
  );
}

function FormularioCorreo({ tipo, documentoId, borrador, rango, alCancelar, alEnviar }: {
  tipo: TipoCorreo; documentoId: string; borrador: Borrador; rango?: Rango; alCancelar(): void; alEnviar(c: Correo): void;
}) {
  // Si la respuesta se pierde y se envía de nuevo, la API reconoce el mismo correo y no lo duplica.
  const [id] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ para: borrador.para.join(', '), cc: '', asunto: borrador.asunto, mensaje: borrador.mensaje });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const [para, cc] = [leerCorreos(f.para), leerCorreos(f.cc)];
    const malos = (m: string[]) => (m.length ? `Revisa ${m.length === 1 ? 'esta dirección' : 'estas direcciones'}: ${m.join(', ')}` : '');
    const fallas = {
      para: !para.correos.length ? 'Escribe al menos un correo' : malos(para.malos) || (para.correos.length + cc.correos.length > MAX_DESTINATARIOS ? `Pueden ser hasta ${MAX_DESTINATARIOS} destinatarios, contando las copias` : ''),
      cc: malos(cc.malos),
    };
    setErrores(fallas);
    setError('');
    if (fallas.para || fallas.cc) return;
    setEnviando(true);
    try {
      alEnviar((await api.post<Correo>('/correos', { id, tipo, documentoId, ...rango, para: para.correos, ...(cc.correos.length ? { cc: cc.correos } : {}), asunto: f.asunto.trim(), mensaje: f.mensaje.trim() })).data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos enviar el correo. Inténtalo de nuevo: no se enviará dos veces.'));
      setEnviando(false);
    }
  };

  return (
    <form className="formulario" onSubmit={enviar}>
      <Campo etiqueta="Para" autoFocus inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={900} valor={f.para} alCambiar={(para) => setF({ ...f, para })} error={errores.para || undefined}
        ayuda={borrador.para.length ? 'Si son varios, sepáralos con comas.' : 'No tiene un correo en su ficha. Escríbelo aquí; si son varios, sepáralos con comas.'} />
      <Campo etiqueta="Copia (opcional)" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={900} valor={f.cc} alCambiar={(cc) => setF({ ...f, cc })} error={errores.cc || undefined} />
      <Campo etiqueta="Asunto" required maxLength={200} valor={f.asunto} alCambiar={(asunto) => setF({ ...f, asunto })} error={errores.asunto} />
      <div className="campo">
        <label htmlFor={`mensaje-${id}`}>Mensaje</label>
        <textarea id={`mensaje-${id}`} rows={8} required maxLength={5000} value={f.mensaje} onChange={(e) => setF({ ...f, mensaje: e.target.value })} aria-invalid={errores.mensaje ? true : undefined} />
        {errores.mensaje && <small className="campo-error">{errores.mensaje}</small>}
      </div>
      {borrador.adjuntos.length > 0 && <p className="chico correo-adjuntos"><strong>{borrador.adjuntos.length === 1 ? 'Archivo adjunto' : 'Archivos adjuntos'}:</strong> {borrador.adjuntos.join(', ')}</p>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar correo'}</button>
      </div>
    </form>
  );
}

/** Los correos que ya salieron por este documento, con su estado. */
function Historial({ tipo, id }: { tipo: TipoCorreo; id: string }) {
  const envios = useQuery({
    queryKey: ['correos', 'lista', tipo, id],
    // Un estado de cuenta no es un documento: sus envíos se buscan por el cliente.
    queryFn: async () => (await api.get<ListaCorreos>('/correos', { params: { tipo, ...(tipo === 'estado_cuenta' ? { clienteId: id } : { documentoId: id }), limite: 10 } })).data,
    refetchInterval: (q) => cadaCuanto(q.state.data?.datos),
  });
  if (envios.error) return <Aviso tipo="error">No pudimos leer los envíos anteriores. {mensajeError(envios.error)}</Aviso>;
  if (!envios.data?.datos.length) return null;
  return (
    <section className="correo-historial" aria-label="Envíos anteriores">
      <h3>Envíos</h3>
      <ul className="lista-simple">
        {envios.data.datos.map((c) => (
          <li key={c.id}>
            <div className="adjunto-datos">
              <div>{c.para.join(', ')}{c.cc.length > 0 && <span className="tenue"> · copia a {c.cc.join(', ')}</span>}</div>
              <div className="tenue chico">{fechaHora(c.enviadoEn ?? c.creadoEn)} · {quien(c)}</div>
              <DetalleEstado correo={c} />
            </div>
            <EstadoCorreo correo={c} />
          </li>
        ))}
      </ul>
      {envios.data.total > envios.data.datos.length && <p className="tenue chico">Se muestran los últimos {envios.data.datos.length} de {envios.data.total}.</p>}
    </section>
  );
}

/** Quién lo envió: una persona, o la app sola. */
export const quien = (c: Correo) => (c.automatico ? 'Automático' : c.creadoPor ?? 'Sin autor');

export function EstadoCorreo({ correo: c }: { correo: Correo }) {
  const e = ESTADOS[c.estado];
  return <span className={`insignia ${e.tono}`}>{e.texto}</span>;
}

/** Por qué no ha salido y, si ya no se va a intentar solo, el botón para volver a intentarlo. */
export function DetalleEstado({ correo: c }: { correo: Correo }) {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  if (c.estado === 'enviado') return null;
  const reintentar = async () => {
    setError('');
    setOcupado(true);
    try {
      await api.post(`/correos/${c.id}/reintentar`);
      await Promise.all([qc.invalidateQueries({ queryKey: ['correos', 'lista'] }), qc.invalidateQueries({ queryKey: ['cobranza', 'avisos'] })]);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  if (c.estado === 'pendiente') return c.error && c.intentos > 0 ? <div className="tenue chico">No ha salido todavía ({c.error}). Se vuelve a intentar solo.</div> : null;
  return (
    <div className="chico">
      <span className="texto-peligro">{error || c.error || 'El servidor de correo lo rechazó.'}</span>{' '}
      <button type="button" className="enlace-boton" disabled={ocupado} onClick={() => void reintentar()}>{ocupado ? 'Reintentando…' : 'Volver a intentar'}</button>
    </div>
  );
}
