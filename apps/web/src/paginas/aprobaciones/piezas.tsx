import { type FormEvent, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoCheck } from '../../componentes/Iconos';
import Modal from '../../componentes/Modal';
import { fechaHora, plural } from '../../formato';
import { pedirAprobaciones, refrescarTodo, useUsaAprobaciones } from './consultas';
import { type Aprobacion, avanceDe, enCurso, ESTADOS_APROBACION, type EstadoEtapa, etapaPendiente, faltanEn, type TipoAprobacion, TIPOS_APROBACION } from './tipos';

const enumerar = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} o ${xs[xs.length - 1]}`);
const faltan = (n: number) => (n === 1 ? 'falta 1 aprobación' : `faltan ${n} aprobaciones`);

export function InsigniaAprobacion({ estado }: { estado: Aprobacion['estado'] }) {
  const { texto, tono } = ESTADOS_APROBACION[estado];
  return <span className={`insignia ${tono}`}>{texto}</span>;
}

/** La operación no se hizo: espera aprobación. Va en el lugar del «registrado» de siempre, y nunca se parece a un éxito. */
export function AvisoPorAprobar({ aprobacion: a }: { aprobacion: Aprobacion }) {
  const etapa = etapaPendiente(a);
  return (
    <Aviso tipo="practica">
      <strong>Quedó por aprobar.</strong> {TIPOS_APROBACION[a.tipo].espera}{' '}
      {etapa && etapa.aprobadores.length > 0 && <>Ahora le toca a {enumerar(etapa.aprobadores)}. </>}
      <Link to={`/aprobaciones/${a.id}`}>Ver la solicitud N° {a.numero}</Link>
    </Aviso>
  );
}

const TEXTO_ETAPA: Record<EstadoEtapa, string> = { completa: 'Completa', rechazada: 'Rechazada', actual: 'En esta etapa', espera: 'Viene después' };

/** La línea de etapas: quién aprobó, quién falta y qué dijo cada uno. */
export function Etapas({ aprobacion: a }: { aprobacion: Aprobacion }) {
  const avance = avanceDe(a);
  return (
    <ol className="etapas" aria-label="Etapas de la aprobación">
      {a.etapas.map((e, i) => {
        const toca = avance[i] === 'actual' || (avance[i] === 'espera' && a.estado === 'pendiente');
        return (
          <li key={i} className={avance[i]} aria-current={avance[i] === 'actual' ? 'step' : undefined}>
            <span className="etapa-marca" aria-hidden="true">{avance[i] === 'completa' ? <IconoCheck tam={16} /> : avance[i] === 'rechazada' ? '×' : i + 1}</span>
            <div className="etapa-texto">
              <strong>{e.nombre}</strong>
              <span className="tenue chico">
                {avance[i] === 'actual' ? `${faltan(faltanEn(e)).replace(/^f/, 'F')}${e.minimo > 1 ? ` de ${e.minimo}` : ''}` : avance[i] === 'espera' && !toca ? 'No se alcanzó a decidir' : TEXTO_ETAPA[avance[i]]}
              </span>
              {toca && e.aprobadores.length > 0 && <span className="chico">Puede aprobar: {enumerar(e.aprobadores)}</span>}
              {e.decisiones.length > 0 && (
                <ul>
                  {e.decisiones.map((d, j) => (
                    <li key={j}>
                      <strong>{d.por}</strong> {d.decision === 'aprobada' ? 'aprobó' : 'rechazó'} <span className="tenue">el {fechaHora(d.en)}</span>
                      {d.comentario && <span className="etapa-comentario">«{d.comentario}»</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type Mensaje = { tipo: 'exito' | 'info' | 'error'; texto: string } | null;

/** Qué pasó después de decidir o reintentar. Aprobar la última etapa no siempre termina bien: puede faltar stock. */
function resultadoDe(a: Aprobacion): Mensaje {
  if (a.estado === 'aprobada') return { tipo: 'exito', texto: `Aprobada. ${TIPOS_APROBACION[a.tipo].hecha}` };
  if (a.estado === 'con_error') return { tipo: 'error', texto: 'Tiene todas las aprobaciones, pero no se pudo completar. Abajo está el motivo.' };
  if (a.estado === 'rechazada') return { tipo: 'info', texto: `Rechazaste la solicitud. Le avisamos a ${a.solicitante.nombre}.` };
  const etapa = etapaPendiente(a);
  return { tipo: 'info', texto: `Tu aprobación quedó anotada.${etapa ? ` En «${etapa.nombre}» ${faltan(faltanEn(etapa))}.` : ''}` };
}

/**
 * En qué va una solicitud y lo que esta persona puede hacer con ella: aprobar, rechazar, reintentar o cancelar. Sirve en su
 * página y dentro de la ficha del documento.
 */
export function PanelAprobacion({ aprobacion: a }: { aprobacion: Aprobacion }) {
  const { yo, puede } = useAuth();
  const { confirmar } = useConfirmar();
  const qc = useQueryClient();
  const [decidiendo, setDecidiendo] = useState<'aprobar' | 'rechazar' | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const esSuya = a.solicitante.id === yo?.usuario.id;
  const administra = enCurso(a) && (esSuya || puede('configuracion.editar'));
  const decide = a.puedoDecidir && a.estado === 'pendiente';

  const alResponder = async (nueva: Aprobacion) => {
    setDecidiendo(null);
    setMensaje(resultadoDe(nueva));
    await refrescarTodo(qc);
  };
  const accion = async (ruta: 'cancelar' | 'reintentar') => {
    if (ruta === 'cancelar' && !(await confirmar({ titulo: `¿Cancelar la solicitud N° ${a.numero}?`, detalle: `${a.titulo}. Ya no se podrá aprobar.`, accion: 'Cancelar solicitud', peligro: true }))) return;
    setMensaje(null);
    setOcupado(true);
    try {
      const { data } = await api.post<Aprobacion>(`/aprobaciones/${a.id}/${ruta}`);
      setMensaje(ruta === 'cancelar' ? { tipo: 'info', texto: 'Solicitud cancelada.' } : resultadoDe(data));
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      await refrescarTodo(qc);
      setOcupado(false);
    }
  };

  return (
    <div className="panel-aprobacion">
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {a.estado === 'con_error' && <Aviso tipo="error"><strong>No se pudo completar:</strong> {a.error ?? 'el servidor no dijo por qué.'}{administra && ' Corrige el motivo y vuelve a intentarlo.'}</Aviso>}
      <Etapas aprobacion={a} />
      {(decide || administra) && (
        <div className="acciones acciones-aprobacion">
          {administra && <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void accion('cancelar')}>Cancelar solicitud</button>}
          {administra && a.estado === 'con_error' && <button type="button" className="boton primario" disabled={ocupado} onClick={() => void accion('reintentar')}>{ocupado ? 'Reintentando…' : 'Reintentar'}</button>}
          {decide && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => { setMensaje(null); setDecidiendo('rechazar'); }}>Rechazar</button>}
          {decide && <button type="button" className="boton primario" disabled={ocupado} onClick={() => { setMensaje(null); setDecidiendo('aprobar'); }}>Aprobar</button>}
        </div>
      )}
      {decidiendo && <DialogoDecision aprobacion={a} aprobar={decidiendo === 'aprobar'} alCerrar={() => setDecidiendo(null)} alResponder={alResponder} />}
    </div>
  );
}

function DialogoDecision({ aprobacion: a, aprobar, alCerrar, alResponder }: { aprobacion: Aprobacion; aprobar: boolean; alCerrar(): void; alResponder(nueva: Aprobacion): Promise<void> }) {
  const qc = useQueryClient();
  const id = useId();
  const [texto, setTexto] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const campo = aprobar ? 'comentario' : 'motivo';
  // Con esta aprobación se completa todo: el pago, la merma o la confirmación se hacen en ese momento.
  const etapa = etapaPendiente(a);
  const ultima = aprobar && !!etapa && a.etapas.indexOf(etapa) === a.etapas.length - 1 && faltanEn(etapa) === 1;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const limpio = texto.trim();
    if (!aprobar && !limpio) return setErrores({ motivo: 'Escribe por qué la rechazas' });
    setErrores({});
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post<Aprobacion>(`/aprobaciones/${a.id}/${aprobar ? 'aprobar' : 'rechazar'}`, limpio ? { [campo]: limpio } : {});
      await alResponder(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={aprobar ? '¿Aprobar esta solicitud?' : '¿Rechazar esta solicitud?'} alCerrar={() => { alCerrar(); if (error) void refrescarTodo(qc); }} descripcion={`${id}-que`}>
      <form className="formulario" onSubmit={enviar} noValidate>
        <p id={`${id}-que`}>
          <strong>{a.titulo}</strong><br />
          <span className="tenue">{formatearPesos(a.monto)} · la pidió {a.solicitante.nombre}.{ultima && ' Es la última aprobación que falta: al darla, se hace de inmediato.'}{!aprobar && ' Con un rechazo la solicitud termina.'}</span>
        </p>
        <div className="campo">
          <label htmlFor={id}>{aprobar ? 'Comentario (opcional)' : 'Motivo'}</label>
          <textarea id={id} rows={3} maxLength={300} autoFocus={!aprobar} required={!aprobar} value={texto} onChange={(e) => setTexto(e.target.value)} aria-invalid={errores[campo] ? true : undefined} aria-describedby={`${id}-ayuda`} />
          <small id={`${id}-ayuda`} className={errores[campo] ? 'campo-error' : 'campo-ayuda'}>{errores[campo] ?? `Lo verá ${a.solicitante.nombre}.`}</small>
        </div>
        {error && !errores[campo] && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones acciones-aprobacion">
          <button type="button" className="boton secundario" onClick={() => { alCerrar(); if (error) void refrescarTodo(qc); }}>Volver</button>
          <button className={`boton ${aprobar ? 'primario' : 'peligro-solido'}`} disabled={ocupado}>{ocupado ? 'Guardando…' : aprobar ? 'Aprobar' : 'Rechazar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Dentro de la ficha de un documento: en curso, a la vista; terminada, plegada. */
export function AprobacionDeFicha({ aprobacion }: { aprobacion: Aprobacion }) {
  return <Ficha key={aprobacion.id} aprobacion={aprobacion} />;
}

function Ficha({ aprobacion: a }: { aprobacion: Aprobacion }) {
  // Según cómo se abrió: si se decide aquí mismo, sigue a la vista con su resultado.
  const [plegada] = useState(a.estado === 'aprobada' || a.estado === 'cancelada');
  const titulo = <>Aprobación <InsigniaAprobacion estado={a.estado} /></>;
  const cuerpo = (
    <>
      <p className="tenue chico">
        La pidió {a.solicitante.nombre} el {fechaHora(a.creadaEn)}. <Link to={`/aprobaciones/${a.id}`}>Solicitud N° {a.numero}</Link>
      </p>
      <PanelAprobacion aprobacion={a} />
    </>
  );
  if (plegada) return <details className="tarjeta aprobacion-ficha no-imprimir"><summary>{titulo}</summary>{cuerpo}</details>;
  return (
    <section className="tarjeta aprobacion-ficha no-imprimir">
      <h2>{titulo}</h2>
      {a.estado === 'pendiente' && <p>{TIPOS_APROBACION[a.tipo].espera}</p>}
      {cuerpo}
    </section>
  );
}

/**
 * Lo que está esperando aprobación y por eso todavía no aparece en su lista: pagos y movimientos de stock. Quien configura la
 * empresa ve lo de todos; los demás, lo que pidieron. Sin nada en espera no se ve.
 */
export function EnEspera({ tipo, titulo, documentoId }: { tipo: TipoAprobacion; titulo: string; documentoId?: string }) {
  const { puede } = useAuth();
  const usa = useUsaAprobaciones();
  const vista = puede('configuracion.editar') ? 'todas' : 'mias';
  const lista = useQuery({
    queryKey: ['aprobaciones', 'en-espera', vista, tipo],
    queryFn: async () => (await Promise.all(['con_error', 'pendiente'].map((estado) => pedirAprobaciones({ vista, tipo, estado, limite: 50, desde: 0 })))).flatMap((r) => r.datos),
    enabled: usa,
    retry: false,
  });
  const datos = lista.data?.filter((a) => !documentoId || a.documento?.id === documentoId) ?? [];
  if (!datos.length) return null;
  return (
    <section className="tarjeta en-espera">
      <h2>{titulo}</h2>
      <p className="tenue chico">{plural(datos.length, 'solicitud', 'solicitudes')} sin completar. {TIPOS_APROBACION[tipo].espera}</p>
      <ListaSolicitudes solicitudes={datos} />
    </section>
  );
}

/** Solicitudes como tarjetas que se tocan enteras: así se leen igual en el celular. */
export function ListaSolicitudes({ solicitudes, conTipo }: { solicitudes: Aprobacion[]; conTipo?: boolean }) {
  return (
    <ul className="lista-solicitudes">
      {solicitudes.map((a) => {
        const etapa = etapaPendiente(a);
        return (
          <li key={a.id}>
            <Link to={`/aprobaciones/${a.id}`}>
              <span className="solicitud-que">
                <strong>{a.titulo}</strong>
                <span className="tenue chico">
                  {[`N° ${a.numero}`, conTipo && TIPOS_APROBACION[a.tipo].nombre, a.solicitante.nombre, fechaHora(a.creadaEn), a.sucursal?.nombre].filter(Boolean).join(' · ')}
                </span>
                {etapa && <span className="chico">{etapa.nombre}: {faltan(faltanEn(etapa))}</span>}
              </span>
              <span className="solicitud-monto"><strong>{formatearPesos(a.monto)}</strong><InsigniaAprobacion estado={a.estado} /></span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
