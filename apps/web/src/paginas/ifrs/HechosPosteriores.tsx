import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import { leerMonto, numeroAsiento, type AsientoResumen } from '../contabilidad/tipos';
import { ConfirmarEnLinea, SelectorAnio, useAnio } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, monto } from './comun';
import type { HechoPosterior, HechosPosteriores as TipoHechos, PreguntaHechos } from './tipos';

type Respuesta = NonNullable<PreguntaHechos['respuesta']>;
const RESPUESTAS: { valor: Respuesta; texto: string }[] = [
  { valor: 'si', texto: 'Sí' },
  { valor: 'no', texto: 'No' },
  { valor: 'no_aplica', texto: 'No aplica' },
];

interface Borrador {
  respuesta: Respuesta | null;
  comentario: string;
}

/**
 * Hechos posteriores (NIC 10; sección 32): la revisión de lo ocurrido entre el cierre del ejercicio y la autorización
 * de los estados. Los hechos que ajustan se registran con un asiento en el año; los que no ajustan y se revelan salen
 * en la nota «Hechos posteriores».
 */
export default function HechosPosteriores() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.cerrar');
  const { anio, cambiar } = useAnio();
  const [borradores, setBorradores] = useState<Record<string, Borrador>>({});
  const [fechaAutorizacion, setFechaAutorizacion] = useState('');
  const [dialogo, setDialogo] = useState<{ actual?: HechoPosterior } | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [borrando, setBorrando] = useState('');
  const consulta = useQuery({
    queryKey: ['ifrs', 'hechos-posteriores', anio],
    queryFn: async () => (await api.get<TipoHechos>(`/hechos-posteriores/${anio}`)).data,
  });
  const d = consulta.data;

  // Al cargar (o cambiar de año) se parte de lo guardado.
  useEffect(() => {
    if (!d) return;
    setBorradores(Object.fromEntries(d.preguntas.map((p) => [p.clave, { respuesta: p.respuesta, comentario: p.comentario ?? '' }])));
    setFechaAutorizacion(d.fechaAutorizacion ?? '');
  }, [d]);

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['ifrs', 'hechos-posteriores', anio] });
    await qc.invalidateQueries({ queryKey: ['contabilidad', 'notas'] });
  };
  const respondidas = d ? d.preguntas.filter((p) => borradores[p.clave]?.respuesta).length : 0;
  const cambiarBorrador = (clave: string, p: Partial<Borrador>) =>
    setBorradores((b) => ({ ...b, [clave]: { respuesta: b[clave]?.respuesta ?? null, comentario: b[clave]?.comentario ?? '', ...p } }));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!d) return;
    if (fechaAutorizacion && fechaAutorizacion < `${anio}-12-31`) return setError(`La fecha de autorización debe ser el 31-12-${anio} o posterior`);
    setError('');
    setExito('');
    setGuardando(true);
    try {
      await api.put(`/hechos-posteriores/${anio}/revision`, {
        respuestas: d.preguntas
          .filter((p) => borradores[p.clave]?.respuesta)
          .map((p) => ({ clave: p.clave, respuesta: borradores[p.clave].respuesta, comentario: borradores[p.clave].comentario.trim() || null })),
        fechaAutorizacion: fechaAutorizacion || null,
      });
      setExito('Revisión guardada.');
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setGuardando(false);
    }
  };
  const borrar = async (h: HechoPosterior) => {
    setError('');
    setExito('');
    setBorrando(h.id);
    try {
      await api.delete(`/hechos-posteriores/hechos/${h.id}`);
      setExito('Hecho eliminado.');
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setBorrando('');
    }
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/cierre">Cierre</Link><Link to={`/contabilidad/notas?hasta=${anio}-12-31`}>Notas</Link></p>
          <h1>Hechos posteriores</h1>
          <p className="tenue">
            Lo ocurrido entre el 31 de diciembre y la fecha en que se autoriza la emisión de los estados. Si aporta evidencia de condiciones que ya existían al cierre, ajusta
            los estados; si no, solo se revela en la nota.
          </p>
        </div>
        <SelectorAnio anio={anio} alCambiar={(a) => { setExito(''); setError(''); cambiar({ anio: String(a) }); }} />
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {!d && !consulta.error && <p className="tenue">Cargando…</p>}

      {d && (
        <>
          <AdvertenciasIfrs advertencias={d.advertencias} nota="La clasificación de cada hecho (ajusta o solo se revela) es criterio profesional: confírmala con tu contador." />

          <form className="tarjeta formulario" onSubmit={guardar}>
            <div className="tarjeta-encabezado">
              <div>
                <h2>
                  Revisión del ejercicio {anio}{' '}
                  {d.completada ? <span className="insignia exito">Completada</span> : <span className="insignia practica">Pendiente</span>}
                </h2>
                <p className="tenue chico">
                  {respondidas} de {d.preguntas.length} preguntas respondidas
                  {d.revisadoEn ? ` · revisada ${d.revisadoPor ? `por ${d.revisadoPor} ` : ''}el ${fechaHora(d.revisadoEn)}` : ''}.
                </p>
              </div>
            </div>
            <fieldset className="fieldset-plano" disabled={!editable || guardando}>
              <legend className="visualmente-oculto">Lista de verificación</legend>
              <div className="tabla-desplazable">
                <table className="tabla compacta">
                  <thead><tr><th scope="col">Pregunta</th><th scope="col">Suele</th><th scope="col">Respuesta</th><th scope="col">Comentario</th></tr></thead>
                  <tbody>
                    {d.preguntas.map((p) => {
                      const b = borradores[p.clave];
                      return (
                        <tr key={p.clave}>
                          <td>{p.texto}</td>
                          <td><span className={`insignia ${p.sueleSer === 'ajusta' ? 'practica' : 'neutra'}`}>{p.sueleSer === 'ajusta' ? 'Ajustar' : 'Revelar'}</span></td>
                          <td>
                            <div className="segmentos" role="radiogroup" aria-label={`Respuesta: ${p.texto}`}>
                              {RESPUESTAS.map((r) => (
                                <button
                                  key={r.valor}
                                  type="button"
                                  role="radio"
                                  aria-checked={b?.respuesta === r.valor}
                                  className={b?.respuesta === r.valor ? 'activo' : ''}
                                  onClick={() => cambiarBorrador(p.clave, { respuesta: r.valor })}
                                >
                                  {r.texto}
                                </button>
                              ))}
                            </div>
                          </td>
                          <td>
                            <label className="visualmente-oculto" htmlFor={`comentario-${p.clave}`}>Comentario: {p.texto}</label>
                            <input id={`comentario-${p.clave}`} value={b?.comentario ?? ''} onChange={(e) => cambiarBorrador(p.clave, { comentario: e.target.value })} maxLength={500} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Campo
                etiqueta="Fecha de autorización de los estados"
                type="date"
                valor={fechaAutorizacion}
                alCambiar={setFechaAutorizacion}
                min={`${anio}-12-31`}
                ayuda="El día en que el directorio o el dueño autoriza su emisión: los hechos posteriores llegan hasta esa fecha y la nota la menciona."
              />
            </fieldset>
            {editable ? (
              <div className="acciones"><button className="boton primario" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar la revisión'}</button></div>
            ) : (
              <p className="tenue chico">Solo quien puede cerrar la contabilidad puede completar la revisión.</p>
            )}
          </form>

          <section className="tarjeta sin-relleno">
            <div className="tarjeta-encabezado">
              <div>
                <h2>Hechos</h2>
                <p className="tenue chico">Los que ajustan se registran con un asiento manual en {anio}; enlázalo aquí. Los que no ajustan y marcas «revelar» salen en la nota.</p>
              </div>
              {editable && <button className="boton secundario chico" onClick={() => { setExito(''); setDialogo({}); }}>Agregar hecho</button>}
            </div>
            {d.hechos.length === 0 ? (
              <p className="vacio tenue">No hay hechos posteriores registrados para {anio}.</p>
            ) : (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead><tr><th scope="col">Fecha</th><th scope="col">Descripción</th><th scope="col">Tipo</th><th scope="col" className="numero">Efecto estimado</th><th scope="col">Revelar</th><th scope="col">Asiento</th><th /></tr></thead>
                  <tbody>
                    {d.hechos.map((h) => (
                      <tr key={h.id}>
                        <td>{fechaDia(h.fechaHecho)}</td>
                        <td>{h.descripcion}</td>
                        <td><span className={`insignia ${h.tipo === 'ajusta' ? 'practica' : 'neutra'}`}>{h.tipo === 'ajusta' ? 'Ajusta' : 'No ajusta'}</span></td>
                        <td className="numero">{h.efectoEstimado === null ? <span className="tenue">—</span> : monto(h.efectoEstimado)}</td>
                        <td>{h.revelar ? 'Sí' : 'No'}</td>
                        <td>
                          {h.asiento ? (
                            <Link to={`/contabilidad/asientos/${h.asiento.id}`} title={h.asiento.glosa}>{numeroAsiento(h.asiento)}</Link>
                          ) : h.tipo === 'ajusta' ? (
                            <span className="insignia practica">Sin asiento</span>
                          ) : (
                            <span className="tenue">—</span>
                          )}
                        </td>
                        <td className="acciones-linea">
                          {editable && (
                            <>
                              <button type="button" className="boton fantasma chico" onClick={() => { setExito(''); setDialogo({ actual: h }); }}>Editar</button>
                              <ConfirmarEnLinea texto="Borrar" pregunta="¿Borrar el hecho?" ocupado={borrando === h.id} alConfirmar={() => void borrar(h)} />
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {dialogo && (
        <DialogoHecho
          anio={anio}
          actual={dialogo.actual}
          alCerrar={() => setDialogo(null)}
          alListo={async () => { setExito(dialogo.actual ? 'Hecho actualizado.' : 'Hecho agregado.'); await refrescar(); }}
        />
      )}
    </div>
  );
}

function DialogoHecho({ anio, actual, alCerrar, alListo }: { anio: number; actual?: HechoPosterior; alCerrar(): void; alListo(): Promise<void> }) {
  const [fechaHecho, setFechaHecho] = useState(actual?.fechaHecho ?? `${anio + 1}-01-15`);
  const [descripcion, setDescripcion] = useState(actual?.descripcion ?? '');
  const [tipo, setTipo] = useState<HechoPosterior['tipo']>(actual?.tipo ?? 'no_ajusta');
  const [efecto, setEfecto] = useState(actual?.efectoEstimado === null || actual?.efectoEstimado === undefined ? '' : String(actual.efectoEstimado));
  const [asientoId, setAsientoId] = useState(actual?.asiento?.id ?? '');
  const [revelar, setRevelar] = useState(actual?.revelar ?? true);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  // Asientos manuales del año, para enlazar el que registra un hecho que ajusta.
  const asientos = useQuery({
    queryKey: ['contabilidad', 'asientos', 'manuales', anio],
    queryFn: async () =>
      (await api.get<{ datos: AsientoResumen[]; total: number }>('/contabilidad/asientos', { params: { desde: `${anio}-01-01`, hasta: `${anio}-12-31`, tipo: 'manual', limite: 200 } })).data.datos,
    enabled: tipo === 'ajusta',
  });

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const nEfecto = efecto.trim() ? leerMonto(efecto) : null;
    if (descripcion.trim().length < 5) return setError('Describe el hecho (al menos 5 caracteres)');
    if (fechaHecho <= `${anio}-12-31`) return setError(`El hecho debe ser posterior al 31-12-${anio}`);
    if (nEfecto !== null && !Number.isFinite(nEfecto)) return setError('El efecto estimado debe ser un monto en pesos, o vacío');
    const cuerpo = {
      fechaHecho,
      descripcion: descripcion.trim(),
      tipo,
      efectoEstimado: nEfecto,
      asientoId: tipo === 'ajusta' && asientoId ? asientoId : null,
      revelar,
    };
    setError('');
    setEnviando(true);
    try {
      if (actual) await api.put(`/hechos-posteriores/hechos/${actual.id}`, cuerpo);
      else await api.post(`/hechos-posteriores/${anio}/hechos`, cuerpo);
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={actual ? 'Editar hecho posterior' : 'Agregar hecho posterior'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha del hecho" type="date" valor={fechaHecho} alCambiar={setFechaHecho} required min={`${anio + 1}-01-01`} />
          <div className="campo">
            <label htmlFor="hecho-tipo">Tipo</label>
            <select id="hecho-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as HechoPosterior['tipo'])}>
              <option value="no_ajusta">No ajusta (solo se revela)</option>
              <option value="ajusta">Ajusta los estados</option>
            </select>
          </div>
        </div>
        <div className="campo">
          <label htmlFor="hecho-descripcion">Descripción</label>
          <textarea id="hecho-descripcion" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} required minLength={5} maxLength={1000} rows={3} />
        </div>
        <div className="rejilla-2">
          <Campo etiqueta="Efecto estimado ($, opcional)" valor={efecto} alCambiar={setEfecto} inputMode="numeric" />
          <label className="casilla">
            <input type="checkbox" checked={revelar} onChange={(e) => setRevelar(e.target.checked)} />
            <span>Revelar en la nota</span>
          </label>
        </div>
        {tipo === 'ajusta' && (
          <div className="campo">
            <label htmlFor="hecho-asiento">Asiento que lo registra en {anio}</label>
            <select id="hecho-asiento" value={asientoId} onChange={(e) => setAsientoId(e.target.value)}>
              <option value="">{asientos.isLoading ? 'Cargando los asientos…' : 'Sin asiento todavía'}</option>
              {actual?.asiento && !asientos.data?.some((a) => a.id === actual.asiento!.id) && (
                <option value={actual.asiento.id}>{numeroAsiento(actual.asiento)} · {actual.asiento.glosa}</option>
              )}
              {asientos.data?.filter((a) => a.vigente).map((a) => (
                <option key={a.id} value={a.id}>{numeroAsiento(a)} · {fechaDia(a.fecha)} · {a.glosa}</option>
              ))}
            </select>
            <small className="campo-ayuda">
              Registra primero el ajuste en <Link to="/contabilidad/asientos/nuevo">un asiento manual</Link> con fecha en {anio} (el período debe estar abierto) y luego enlázalo.
            </small>
            {asientos.error && <small className="campo-error">{mensajeError(asientos.error)}</small>}
          </div>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
