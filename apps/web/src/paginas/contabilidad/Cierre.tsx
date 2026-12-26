import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaHora, plural } from '../../formato';
import Modal from '../../componentes/Modal';
import {
  ESTADOS_VERIFICACION,
  hoy,
  nombrePeriodo,
  type CierreMes,
  type Ejercicio,
  type Periodo,
  type ResultadoCierreEjercicio,
  type Verificacion,
} from './tipos';

/**
 * Cierre de mes: los 12 meses del año y, para el mes elegido, la lista de verificación con un semáforo. Un mes cerrado
 * no admite asientos nuevos con fecha en él. Abajo, el cierre del ejercicio (asientos de cierre y de apertura).
 */
export default function Cierre() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const anioActual = Number(hoy().slice(0, 4));
  const mesActual = Number(hoy().slice(5, 7));
  const [anio, setAnio] = useState(anioActual);
  const [mes, setMes] = useState<number | null>(null);
  const [reabriendo, setReabriendo] = useState<Periodo | null>(null);
  const [confirmando, setConfirmando] = useState<Verificacion[] | null>(null);
  const [error, setError] = useState('');
  const [avisos, setAvisos] = useState<string[]>([]);
  const [ocupado, setOcupado] = useState(false);

  const periodos = useQuery({
    queryKey: ['contabilidad', 'periodos', anio],
    queryFn: async () => (await api.get<Periodo[]>('/contabilidad/periodos', { params: { anio } })).data,
  });
  const esFuturo = (p: { anio: number; mes: number }) => p.anio > anioActual || (p.anio === anioActual && p.mes > mesActual);

  // Al cambiar de año (o al cargar), se elige el primer mes abierto que ya empezó; si no hay, el último que empezó.
  useEffect(() => {
    if (!periodos.data) return;
    if (mes !== null && periodos.data.some((p) => p.mes === mes)) return;
    const pasados = periodos.data.filter((p) => !esFuturo(p));
    const abierto = pasados.find((p) => p.estado === 'abierto');
    setMes(abierto?.mes ?? pasados[pasados.length - 1]?.mes ?? 1);
  }, [periodos.data]);

  const cierre = useQuery({
    queryKey: ['contabilidad', 'cierre', anio, mes],
    queryFn: async () => (await api.get<CierreMes>(`/contabilidad/cierre/${anio}/${mes}`)).data,
    enabled: mes !== null,
  });
  const c = cierre.data;
  const periodo = periodos.data?.find((p) => p.mes === mes) ?? null;

  const cambiarAnio = (a: number) => {
    setAnio(a);
    setMes(null);
    setError('');
    setAvisos([]);
  };
  const elegirMes = (m: number) => {
    setMes(m);
    setError('');
    setAvisos([]);
  };
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };

  const cerrarMes = async () => {
    if (!periodo) return;
    setConfirmando(null);
    setError('');
    setAvisos([]);
    setOcupado(true);
    try {
      const { data } = await api.post<Periodo & { advertencias?: string[] }>(`/contabilidad/periodos/${periodo.anio}/${periodo.mes}/cerrar`);
      setAvisos(data?.advertencias ?? []);
    } catch (e) {
      // 409: alguna verificación que bloquea no está lista; la lista se vuelve a pedir para mostrarla al día.
      setError(mensajeError(e));
    } finally {
      await refrescar();
      setOcupado(false);
    }
  };
  const pedirCierre = () => {
    const advertencias = (c?.verificaciones ?? []).filter((v) => v.estado === 'advertencia');
    if (advertencias.length) setConfirmando(advertencias);
    else void cerrarMes();
  };

  const enCurso = (p: { anio: number; mes: number }) => p.anio === anioActual && p.mes === mesActual;
  const puedeCerrarMes = !!c && !!periodo && c.estado === 'abierto' && !esFuturo(periodo) && !enCurso(periodo) && puede('contabilidad.cerrar');

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Cierre de mes</h1>
          <p className="tenue">Revisa la lista de cada mes y ciérralo cuando esté listo: así nada cambia los saldos ya informados. Los meses se cierran en orden.</p>
        </div>
        <div className="acciones-linea selector-anio">
          <button className="boton fantasma chico" onClick={() => cambiarAnio(anio - 1)} aria-label="Año anterior">←</button>
          <strong aria-live="polite">{anio}</strong>
          <button className="boton fantasma chico" onClick={() => cambiarAnio(anio + 1)} disabled={anio >= anioActual} aria-label="Año siguiente">→</button>
        </div>
      </header>
      {periodos.error && <Aviso tipo="error">{mensajeError(periodos.error)}</Aviso>}

      <div className="cierre-columnas">
        <section className="tarjeta sin-relleno">
          {!periodos.data ? (
            <p className="cargando tenue">{periodos.isLoading ? 'Cargando…' : ''}</p>
          ) : (
            <table className="tabla compacta tabla-meses">
              <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Asientos</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {periodos.data.map((p) => {
                  const elegido = p.mes === mes;
                  return (
                    <tr key={p.mes} className={`fila-enlace${elegido ? ' fila-elegida' : ''}${esFuturo(p) ? ' inactiva' : ''}`} onClick={() => elegirMes(p.mes)}>
                      <td>
                        <button type="button" className="enlace-boton" aria-pressed={elegido} onClick={(e) => { e.stopPropagation(); elegirMes(p.mes); }}>
                          {nombrePeriodo(p.anio, p.mes)}
                        </button>
                        {p.anio === anioActual && p.mes === mesActual && <span className="tenue chico"> · en curso</span>}
                      </td>
                      <td className="numero">{p.asientos ? p.asientos.toLocaleString('es-CL') : <span className="tenue">—</span>}</td>
                      <td>{p.estado === 'cerrado' ? <span className="insignia neutra">Cerrado</span> : <span className="insignia exito">Abierto</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <section className="tarjeta">
          {mes === null ? (
            <p className="vacio tenue">Elige un mes.</p>
          ) : (
            <>
              <div className="tarjeta-encabezado">
                <div>
                  <h2>
                    {nombrePeriodo(anio, mes)}{' '}
                    {c && (c.estado === 'cerrado' ? <span className="insignia neutra">Cerrado</span> : <span className="insignia exito">Abierto</span>)}
                  </h2>
                  {periodo?.estado === 'cerrado' && periodo.cerradoEn && (
                    <p className="tenue chico">Cerrado por {periodo.cerradoPor ?? '—'} el {fechaHora(periodo.cerradoEn)}</p>
                  )}
                </div>
                <div className="acciones-linea">
                  {puedeCerrarMes && (
                    <button
                      className="boton primario"
                      onClick={pedirCierre}
                      disabled={ocupado || !c.puedeCerrar}
                      title={c.puedeCerrar ? undefined : 'Resuelve primero lo que está en rojo'}
                    >
                      {ocupado ? 'Cerrando…' : 'Cerrar el mes'}
                    </button>
                  )}
                  {periodo?.estado === 'cerrado' && puede('contabilidad.reabrir') && (
                    <button className="boton secundario" onClick={() => setReabriendo(periodo)}>Reabrir</button>
                  )}
                </div>
              </div>
              {error && <Aviso tipo="error">{error}</Aviso>}
              {avisos.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
              {cierre.error && <Aviso tipo="error">{mensajeError(cierre.error)}</Aviso>}
              {!c && !cierre.error && <p className="tenue">Cargando la lista de verificación…</p>}
              {c && periodo && c.estado === 'abierto' && enCurso(periodo) && puede('contabilidad.cerrar') && (
                <p className="tenue chico">El mes en curso se podrá cerrar cuando termine. Mientras tanto puedes revisar la lista y dejarla lista.</p>
              )}
              {c && periodo && c.estado === 'abierto' && !enCurso(periodo) && !c.puedeCerrar && puede('contabilidad.cerrar') && (
                <p className="tenue chico">Para cerrar el mes, resuelve lo que está en rojo. Lo amarillo es un aviso: no impide cerrar.</p>
              )}
              {c && <ListaVerificacion verificaciones={c.verificaciones} periodo={`${c.anio}-${String(c.mes).padStart(2, '0')}`} />}
            </>
          )}
        </section>
      </div>

      {periodos.data && (
        <p className="tenue chico">{plural(periodos.data.filter((p) => p.estado === 'cerrado').length, 'mes cerrado', 'meses cerrados')} en {anio}.</p>
      )}

      <CierreEjercicio anio={anio} periodos={periodos.data} alListo={refrescar} />

      {reabriendo && <DialogoReabrir periodo={reabriendo} alCerrar={() => setReabriendo(null)} alListo={refrescar} />}
      {confirmando && periodo && (
        <Modal titulo={`Cerrar ${nombrePeriodo(periodo.anio, periodo.mes)}`} alCerrar={() => setConfirmando(null)}>
          <div className="formulario">
            <p>Quedan estos avisos. Puedes cerrar igual, pero revísalos:</p>
            <ul className="lista-advertencias">
              {confirmando.map((v) => (
                <li key={v.clave}><strong>{v.titulo}</strong>{v.detalle ? `: ${v.detalle}` : ''}</li>
              ))}
            </ul>
            <p className="tenue chico">Con el mes cerrado no se podrán registrar ventas, compras ni asientos con fecha en él hasta reabrirlo.</p>
            <div className="acciones">
              <button type="button" className="boton secundario" onClick={() => setConfirmando(null)}>Cancelar</button>
              <button type="button" className="boton primario" onClick={() => void cerrarMes()}>Cerrar igual</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Lista de verificación con semáforo: verde listo, amarillo advertencia, rojo pendiente y gris no aplica. */
function ListaVerificacion({ verificaciones, periodo }: { verificaciones: Verificacion[]; periodo: string }) {
  if (!verificaciones.length) return <p className="vacio tenue">No hay verificaciones para este mes.</p>;
  return (
    <ul className="lista-verificacion">
      {verificaciones.map((v) => {
        const e = ESTADOS_VERIFICACION[v.estado] ?? ESTADOS_VERIFICACION.no_aplica;
        // Las diferencias de cambio (C7.1) se revisan en su página, aunque la API no traiga el enlace.
        const enlace = v.enlace ?? ((v.clave === 'tipo_cambio' || v.clave.startsWith('diferencias_cambio')) ? `/contabilidad/diferencias-cambio?periodo=${periodo}` : null);
        return (
          <li key={v.clave} className={e.clase}>
            <span className="semaforo" aria-hidden="true" />
            <div className="verificacion-texto">
              <strong>{v.titulo}</strong>
              <span className="tenue chico">
                {e.texto}
                {v.bloquea && v.estado === 'pendiente' ? ' · impide cerrar' : ''}
              </span>
              {v.detalle && <span className="chico">{v.detalle}</span>}
            </div>
            {enlace && v.estado !== 'ok' && v.estado !== 'no_aplica' && (
              <Link to={enlace} className="boton fantasma chico">Revisar</Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Cierre del ejercicio: salda los resultados contra el resultado del ejercicio y abre el año siguiente. */
function CierreEjercicio({ anio, periodos, alListo }: { anio: number; periodos: Periodo[] | undefined; alListo(): Promise<void> }) {
  const { puede } = useAuth();
  const [dialogo, setDialogo] = useState<'cerrar' | 'reabrir' | null>(null);
  const [resultado, setResultado] = useState<ResultadoCierreEjercicio | null>(null);
  const ejercicios = useQuery({
    queryKey: ['contabilidad', 'ejercicios'],
    queryFn: async () => (await api.get<Ejercicio[]>('/contabilidad/ejercicios')).data,
  });
  useEffect(() => setResultado(null), [anio]);
  const e = ejercicios.data?.find((x) => x.anio === anio);
  const cerrado = e?.estado === 'cerrado';
  // La API cierra en el mismo acto los meses sin asientos: basta con que los que tienen asientos estén cerrados.
  const pendientes = (periodos ?? []).filter((p) => p.estado !== 'cerrado' && p.asientos > 0);
  const listo = !!periodos && periodos.length === 12 && pendientes.length === 0;
  const anioActual = Number(hoy().slice(0, 4));

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>
            Cierre del ejercicio {anio}{' '}
            {ejercicios.data && (cerrado ? <span className="insignia neutra">Cerrado</span> : <span className="insignia exito">Abierto</span>)}
          </h2>
          <p className="tenue chico">
            Salda las cuentas de resultado contra «Resultado del ejercicio» al 31 de diciembre y abre {anio + 1} con los saldos de balance. El resultado pasa a resultados acumulados.
            {' '}Antes de emitir los estados, completa la revisión de <Link to={`/contabilidad/hechos-posteriores?anio=${anio}`}>hechos posteriores</Link>.
          </p>
        </div>
        <div className="acciones-linea">
          {!cerrado && puede('contabilidad.cerrar') && anio <= anioActual && (
            <button
              className="boton primario"
              onClick={() => setDialogo('cerrar')}
              disabled={!listo || !ejercicios.data}
              title={listo ? undefined : 'Cierra primero los 12 meses del año'}
            >
              Cerrar el ejercicio
            </button>
          )}
          {cerrado && puede('contabilidad.reabrir') && (
            <button className="boton secundario" onClick={() => setDialogo('reabrir')}>Reabrir el ejercicio</button>
          )}
        </div>
      </div>
      {ejercicios.error && <Aviso tipo="error">{mensajeError(ejercicios.error)}</Aviso>}
      {!cerrado && periodos && pendientes.length > 0 && (
        <p className="tenue chico">
          Para cerrar el ejercicio faltan {plural(pendientes.length, 'mes', 'meses')} con asientos: {pendientes.map((p) => nombrePeriodo(p.anio, p.mes)).join(', ')}.
        </p>
      )}
      {resultado && (
        <Aviso tipo="exito">
          Ejercicio {anio} cerrado.
          {resultado.resultadoIfrs !== undefined && <> Resultado IFRS: {formatearPesos(resultado.resultadoIfrs)}.</>}
          {resultado.resultadoTributario !== undefined && <> Resultado tributario: {formatearPesos(resultado.resultadoTributario)}.</>}
          {resultado.cuentas !== undefined && <> {plural(resultado.cuentas, 'cuenta saldada', 'cuentas saldadas')}.</>}
        </Aviso>
      )}
      {cerrado && e && (
        <div className="datos-fijos">
          {e.cerradoEn && <div><span className="tenue chico">Cerrado</span><strong>{fechaHora(e.cerradoEn)}</strong>{e.cerradoPor && <span className="tenue chico">por {e.cerradoPor}</span>}</div>}
          {e.asientoCierreId && <div><span className="tenue chico">Asiento de cierre</span><Link to={`/contabilidad/asientos/${e.asientoCierreId}`}>Ver asiento al 31-12-{anio}</Link></div>}
          {e.asientoAperturaId && <div><span className="tenue chico">Asiento de apertura</span><Link to={`/contabilidad/asientos/${e.asientoAperturaId}`}>Ver asiento al 01-01-{anio + 1}</Link></div>}
        </div>
      )}

      {dialogo === 'cerrar' && (
        <DialogoCerrarEjercicio
          anio={anio}
          alCerrar={() => setDialogo(null)}
          alListo={async (r) => { setResultado(r); await alListo(); }}
        />
      )}
      {dialogo === 'reabrir' && (
        <DialogoReabrirEjercicio anio={anio} alCerrar={() => setDialogo(null)} alListo={async () => { setResultado(null); await alListo(); }} />
      )}
    </section>
  );
}

function DialogoCerrarEjercicio({ anio, alCerrar, alListo }: { anio: number; alCerrar(): void; alListo(r: ResultadoCierreEjercicio): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (ev: FormEvent) => {
    ev.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ResultadoCierreEjercicio>(`/contabilidad/ejercicios/${anio}/cerrar`);
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Cerrar el ejercicio ${anio}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>Se generan dos asientos:</p>
        <ul className="lista-advertencias">
          <li><strong>Cierre</strong> al 31-12-{anio}: salda los ingresos, costos y gastos contra «Resultado del ejercicio».</li>
          <li><strong>Apertura</strong> al 01-01-{anio + 1}: trae los saldos de activo, pasivo y patrimonio, y pasa el resultado a resultados acumulados.</li>
        </ul>
        <p className="tenue chico">Los meses sin asientos que sigan abiertos se cierran en el mismo acto. Si hace falta corregir algo, se puede reabrir el ejercicio mientras enero de {anio + 1} esté abierto.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Cerrando…' : 'Cerrar el ejercicio'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoReabrirEjercicio({ anio, alCerrar, alListo }: { anio: number; alCerrar(): void; alListo(): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (ev: FormEvent) => {
    ev.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/contabilidad/ejercicios/${anio}/reabrir`, { motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Reabrir el ejercicio ${anio}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">
          Se reversan los asientos de cierre y de apertura. Los meses siguen cerrados: luego reabre el que necesites corregir. Queda registrado en la auditoría.
        </p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} placeholder="Ej.: ajuste de auditoría en diciembre" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando || motivo.trim().length < 5}>{enviando ? 'Reabriendo…' : 'Reabrir el ejercicio'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoReabrir({ periodo, alCerrar, alListo }: { periodo: Periodo; alCerrar(): void; alListo(): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/contabilidad/periodos/${periodo.anio}/${periodo.mes}/reabrir`, { motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      // 409 si el ejercicio está cerrado: «Reabre primero el ejercicio AAAA».
      setError(isAxiosError(err) && err.response?.status === 409 ? mensajeError(err, `Reabre primero el ejercicio ${periodo.anio}`) : mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Reabrir ${nombrePeriodo(periodo.anio, periodo.mes)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Al reabrirlo se podrán registrar o reversar asientos en ese mes, y cambiarán saldos que quizás ya se informaron. Queda registrado en la auditoría.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={200} placeholder="Ej.: faltó registrar una factura de proveedor" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Reabriendo…' : 'Reabrir'}</button>
        </div>
      </form>
    </Modal>
  );
}
