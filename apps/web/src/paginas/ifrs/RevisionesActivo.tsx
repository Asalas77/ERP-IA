import { FormEvent, Fragment, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import type { ActivoDetalle } from '../activos/tipos';
import { hoy, leerMonto, numeroAsiento } from '../contabilidad/tipos';
import { ConfirmarEnLinea } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, finDeMes, leerDecimal, monto, NIVELES_VALOR_RAZONABLE, porcentaje, TIPOS_REVISION, valorPresente } from './comun';
import type { RevisionActivo, RevisionesActivo as TipoRevisiones } from './tipos';

/**
 * La revisión recién registrada, desde la respuesta del POST: la API devuelve el estado de revisiones del activo (o, si
 * cambiara, la revisión misma). Se toma la más reciente por fecha de creación.
 */
function revisionNueva(data: TipoRevisiones | RevisionActivo | null | undefined): RevisionActivo | null {
  if (!data) return null;
  if ('revisiones' in data) return [...data.revisiones].filter((x) => !x.anulada).sort((a, b) => b.creadoEn.localeCompare(a.creadoEn))[0] ?? null;
  return data;
}

/** Mes anterior al actual (AAAA-MM): las revisiones van a fin de mes, después de su depreciación. */
const mesAnterior = () => {
  const [a, m] = hoy().split('-').map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
};

/**
 * Sección «Deterioro, revaluación y vida útil» de la ficha de un activo (NIC 16 y 36; secciones 17 y 27): historial de
 * revisiones, prueba de deterioro, revaluación (si la política usa el modelo de revaluación), revisión de vida útil y
 * valor residual por componente, y anular la última. Todo va solo al libro IFRS.
 */
export function SeccionRevisiones({ activo, gestionar }: { activo: ActivoDetalle; gestionar: boolean }) {
  const qc = useQueryClient();
  const [dialogo, setDialogo] = useState<'deterioro' | 'revaluacion' | 'vida_util' | null>(null);
  const [abierta, setAbierta] = useState('');
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [anulando, setAnulando] = useState('');
  const consulta = useQuery({
    queryKey: ['activos', 'revisiones', activo.id],
    queryFn: async () => (await api.get<TipoRevisiones>(`/activos/${activo.id}/revisiones`)).data,
  });
  const r = consulta.data;
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['activos'] });
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };
  const anular = async (rev: RevisionActivo) => {
    setError('');
    setExito('');
    setAnulando(rev.id);
    try {
      await api.post(`/activos/revisiones/${rev.id}/anular`);
      setExito(`Revisión del ${fechaDia(rev.fecha)} anulada${rev.asiento ? ': su asiento quedó reversado' : ''}.`);
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setAnulando('');
    }
  };
  const revaluacion = r?.modeloPpe === 'revaluacion';

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>Deterioro, revaluación y vida útil</h2>
          <p className="tenue chico">Solo en el libro IFRS: la depreciación tributaria no cambia. Desde el mes siguiente a una revisión, la depreciación IFRS parte de la nueva base.</p>
        </div>
        {gestionar && r && (
          <div className="acciones-linea">
            <button className="boton secundario chico" onClick={() => { setExito(''); setDialogo('deterioro'); }}>Prueba de deterioro</button>
            {revaluacion && <button className="boton secundario chico" onClick={() => { setExito(''); setDialogo('revaluacion'); }}>Revaluar</button>}
            <button className="boton secundario chico" onClick={() => { setExito(''); setDialogo('vida_util'); }}>Revisar vida útil</button>
          </div>
        )}
      </div>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {!r && !consulta.error && <p className="tenue">Cargando…</p>}

      {r && (
        <>
          <AdvertenciasIfrs advertencias={r.advertencias} nota="Las pruebas de deterioro, las revaluaciones y los cambios de vida útil son estimaciones: documéntalas y valídalas con tu contador." />
          <div className="cifras">
            <div><span className="tenue chico">Modelo de PPE</span><strong>{revaluacion ? 'Revaluación' : 'Costo'}</strong></div>
            <div><span className="tenue chico">Valor libros IFRS hoy</span><strong>{monto(r.valorLibrosIfrs)}</strong></div>
            <div><span className="tenue chico">Deterioro acumulado</span><strong>{monto(r.deterioroAcumulado)}</strong></div>
            {revaluacion && <div><span className="tenue chico">Superávit de revaluación</span><strong>{monto(r.superavit)}</strong></div>}
          </div>
          {!revaluacion && (
            <p className="tenue chico">
              La revaluación no está disponible porque la política contable usa el modelo del costo. Para revaluar, cambia el modelo en{' '}
              <Link to="/contabilidad/politicas">Políticas contables</Link> (es una decisión para toda la clase de activos: consúltala con tu contador).
            </p>
          )}

          {r.revisiones.length === 0 ? (
            <p className="vacio tenue">Sin revisiones: la depreciación IFRS sigue los componentes del alta.</p>
          ) : (
            <div className="tabla-desplazable">
              <table className="tabla compacta">
                <thead>
                  <tr>
                    <th scope="col">Fecha</th><th scope="col">Tipo</th><th scope="col" className="numero">Libros antes</th><th scope="col" className="numero">Valor nuevo</th><th scope="col" className="numero">Diferencia</th>
                    <th scope="col" className="numero">A resultado</th><th scope="col" className="numero">A superávit</th><th scope="col">Asiento</th><th />
                  </tr>
                </thead>
                <tbody>
                  {r.revisiones.map((rev) => {
                    const tipo = TIPOS_REVISION[rev.tipo] ?? { texto: rev.tipo, tono: 'neutra' as const };
                    const expandida = abierta === rev.id;
                    return (
                      <Fragment key={rev.id}>
                        <tr className={rev.anulada ? 'inactiva' : undefined}>
                          <td>{fechaDia(rev.fecha)}</td>
                          <td>
                            <span className={`insignia ${tipo.tono}`}>{tipo.texto}</span>
                            {rev.anulada && <> <span className="insignia neutra">Anulada</span></>}
                          </td>
                          <td className="numero">{monto(rev.valorLibrosAntes)}</td>
                          <td className="numero">{monto(rev.valorNuevo)}</td>
                          <td className="numero">{monto(rev.diferencia)}</td>
                          <td className="numero">{monto(rev.aResultado)}</td>
                          <td className="numero">{monto(rev.aSuperavit)}</td>
                          <td>{rev.asiento ? <Link to={`/contabilidad/asientos/${rev.asiento.id}`}>{numeroAsiento(rev.asiento)}</Link> : <span className="tenue">—</span>}</td>
                          <td className="acciones-linea">
                            <button type="button" className="boton fantasma chico" aria-expanded={expandida} onClick={() => setAbierta(expandida ? '' : rev.id)}>
                              {expandida ? 'Ocultar' : 'Detalle'}
                            </button>
                            {gestionar && rev.anulable && (
                              <ConfirmarEnLinea texto="Anular" pregunta="¿Anular la revisión?" ocupado={anulando === rev.id} alConfirmar={() => void anular(rev)} />
                            )}
                          </td>
                        </tr>
                        {expandida && (
                          <tr>
                            <td colSpan={9}><DetalleRevision revision={rev} /></td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {dialogo === 'deterioro' && r && (
        <DialogoDeterioro activo={activo} revisiones={r} alCerrar={() => setDialogo(null)} alListo={async (m) => { setExito(m); await refrescar(); }} />
      )}
      {dialogo === 'revaluacion' && r && (
        <DialogoRevaluacion activo={activo} revisiones={r} alCerrar={() => setDialogo(null)} alListo={async (m) => { setExito(m); await refrescar(); }} />
      )}
      {dialogo === 'vida_util' && r && (
        <DialogoVidaUtil activo={activo} revisiones={r} alCerrar={() => setDialogo(null)} alListo={async (m) => { setExito(m); await refrescar(); }} />
      )}
    </section>
  );
}

function DetalleRevision({ revision: rev }: { revision: RevisionActivo }) {
  return (
    <div className="ajuste-detalle">
      {(rev.importeRecuperable !== null || rev.valorRazonableMenosCostos !== null || rev.valorEnUso !== null) && (
        <p className="chico">
          Valor razonable menos costos de venta: <strong>{monto(rev.valorRazonableMenosCostos)}</strong> · valor en uso: <strong>{monto(rev.valorEnUso)}</strong>
          {rev.tasaDescuento !== null && ` (tasa ${porcentaje(rev.tasaDescuento)})`} · importe recuperable: <strong>{monto(rev.importeRecuperable)}</strong>
        </p>
      )}
      {rev.flujos && rev.flujos.length > 0 && <p className="chico">Flujos: {rev.flujos.map((f) => `año ${f.anio}: ${monto(f.monto)}`).join(' · ')}</p>}
      {rev.indicios.length > 0 && (
        <div className="chico">
          Indicios:
          <ul className="lista-advertencias">{rev.indicios.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </div>
      )}
      {(rev.nivelValorRazonable !== null || rev.fuente) && (
        <p className="chico">{rev.nivelValorRazonable !== null ? `Nivel ${rev.nivelValorRazonable}` : ''}{rev.nivelValorRazonable !== null && rev.fuente ? ' · ' : ''}{rev.fuente ? `Fuente: ${rev.fuente}` : ''}</p>
      )}
      {rev.observacion && <p className="chico">{rev.observacion}</p>}
      {rev.componentes.length > 0 && (
        <table className="tabla compacta">
          <thead><tr><th scope="col">Componente</th><th scope="col" className="numero">Libros antes</th><th scope="col" className="numero">Valor nuevo</th><th scope="col" className="numero">Meses restantes</th><th scope="col" className="numero">Valor residual</th></tr></thead>
          <tbody>
            {rev.componentes.map((c) => (
              <tr key={c.componenteId}>
                <td>{c.nombre}</td>
                <td className="numero">{monto(c.librosAntes)}</td>
                <td className="numero">{monto(c.valorNuevo)}</td>
                <td className="numero">{c.mesesRestantes}</td>
                <td className="numero">{monto(c.valorResidual)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="tenue chico">Registrada {rev.creadoPor ? `por ${rev.creadoPor} ` : ''}el {fechaHora(rev.creadoEn)}.</p>
    </div>
  );
}

/** Campo de mes (la revisión se fecha a fin de mes). */
function CampoMes({ id, valor, alCambiar, minimo }: { id: string; valor: string; alCambiar(v: string): void; minimo?: string }) {
  return (
    <div className="campo">
      <label htmlFor={id}>Mes de la revisión</label>
      <input id={id} type="month" value={valor} min={minimo} max={hoy().slice(0, 7)} onChange={(e) => e.target.value && alCambiar(e.target.value)} required />
      <small className="campo-ayuda">Se fecha al {fechaDia(finDeMes(valor))}, después de la depreciación de ese mes.</small>
    </div>
  );
}

interface FilaFlujo {
  anio: string;
  monto: string;
}

function DialogoDeterioro({ activo, revisiones, alCerrar, alListo }: { activo: ActivoDetalle; revisiones: TipoRevisiones; alCerrar(): void; alListo(m: string): Promise<void> }) {
  const [mes, setMes] = useState(mesAnterior() < activo.fechaAlta.slice(0, 7) ? hoy().slice(0, 7) : mesAnterior());
  const [indicios, setIndicios] = useState<string[]>([]);
  const [otroIndicio, setOtroIndicio] = useState('');
  const [vrmc, setVrmc] = useState('');
  const [modoUso, setModoUso] = useState<'flujos' | 'directo' | 'ninguno'>('flujos');
  const [flujos, setFlujos] = useState<FilaFlujo[]>([{ anio: '1', monto: '' }, { anio: '2', monto: '' }, { anio: '3', monto: '' }]);
  const [tasa, setTasa] = useState('');
  const [valorEnUsoDirecto, setValorEnUsoDirecto] = useState('');
  const [fuente, setFuente] = useState('');
  const [observacion, setObservacion] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const nVrmc = vrmc.trim() ? leerMonto(vrmc) : null;
  const flujosLeidos = flujos
    .filter((f) => f.anio.trim() && f.monto.trim())
    .map((f) => ({ anio: Number(f.anio), monto: leerMonto(f.monto) }));
  const flujosValidos = flujosLeidos.every((f) => Number.isInteger(f.anio) && f.anio >= 1 && Number.isFinite(f.monto));
  const nTasa = leerDecimal(tasa);
  const valorEnUso =
    modoUso === 'flujos' && flujosLeidos.length && flujosValidos && Number.isFinite(nTasa) && nTasa > -100
      ? valorPresente(flujosLeidos, nTasa)
      : modoUso === 'directo' && valorEnUsoDirecto.trim() && Number.isFinite(leerMonto(valorEnUsoDirecto))
        ? leerMonto(valorEnUsoDirecto)
        : null;
  const candidatos = [nVrmc, valorEnUso].filter((x): x is number => x !== null && Number.isFinite(x));
  const recuperable = candidatos.length ? Math.max(...candidatos) : null;
  const libros = revisiones.valorLibrosIfrs;
  const perdida = recuperable === null ? null : Math.max(0, libros - recuperable);
  const posibleReversion = recuperable !== null && recuperable > libros && revisiones.deterioroAcumulado > 0;

  const alternarIndicio = (t: string) => setIndicios((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (nVrmc !== null && (!Number.isFinite(nVrmc) || nVrmc < 0)) return setError('El valor razonable menos costos debe ser un monto en pesos');
    if (modoUso === 'flujos' && flujosLeidos.length && !flujosValidos) return setError('Revisa los flujos: cada uno necesita un año (1, 2, 3…) y un monto');
    if (modoUso === 'flujos' && flujosLeidos.length && (!Number.isFinite(nTasa) || nTasa <= 0 || nTasa >= 100)) return setError('Indica la tasa de descuento (mayor que 0 y menor que 100 %)');
    if (recuperable === null) return setError('Indica el valor razonable menos costos de venta, el valor en uso o ambos');
    const todos = [...indicios, ...(otroIndicio.trim() ? [otroIndicio.trim()] : [])];
    setError('');
    setEnviando(true);
    try {
      const { data: respuesta } = await api.post<TipoRevisiones | RevisionActivo>(`/activos/${activo.id}/deterioro`, {
        fecha: finDeMes(mes),
        indicios: todos,
        valorRazonableMenosCostos: nVrmc,
        valorEnUso: modoUso === 'directo' ? valorEnUso : null,
        flujos: modoUso === 'flujos' && flujosLeidos.length ? flujosLeidos : null,
        tasaDescuento: modoUso === 'flujos' && flujosLeidos.length ? nTasa : null,
        fuente: fuente.trim() || null,
        observacion: observacion.trim() || null,
      });
      const data = revisionNueva(respuesta);
      await alListo(
        data?.tipo === 'reversion'
          ? `Reversión de deterioro registrada por ${monto(data.diferencia)}.`
          : data && data.diferencia < 0
            ? `Pérdida por deterioro registrada por ${monto(-data.diferencia)}.`
            : 'Prueba guardada: no hay deterioro (sin asiento).',
      );
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Prueba de deterioro: ${activo.codigo}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue chico">
          Importe recuperable = el mayor entre el valor razonable menos los costos de venta y el valor en uso (flujos futuros descontados). Si es menor que el valor libros, la
          diferencia es pérdida por deterioro; si es mayor y hubo deterioro antes, se revierte (con tope).
        </p>
        <CampoMes id="deterioro-mes" valor={mes} alCambiar={setMes} minimo={activo.fechaAlta.slice(0, 7)} />

        <fieldset className="fieldset-plano">
          <legend>Indicios de deterioro</legend>
          {revisiones.indiciosSugeridos.map((t) => (
            <label key={t} className="casilla">
              <input type="checkbox" checked={indicios.includes(t)} onChange={() => alternarIndicio(t)} />
              <span>{t}</span>
            </label>
          ))}
          <Campo etiqueta="Otro indicio" valor={otroIndicio} alCambiar={setOtroIndicio} maxLength={300} />
        </fieldset>

        <Campo etiqueta="Valor razonable menos costos de venta ($)" valor={vrmc} alCambiar={setVrmc} inputMode="numeric" ayuda="Tasación o cotización, menos lo que costaría venderlo. Déjalo vacío si no se conoce." />

        <fieldset className="fieldset-plano">
          <legend>Valor en uso</legend>
          <div className="segmentos" role="radiogroup" aria-label="Valor en uso">
            <button type="button" role="radio" aria-checked={modoUso === 'flujos'} className={modoUso === 'flujos' ? 'activo' : ''} onClick={() => setModoUso('flujos')}>Calcular con flujos</button>
            <button type="button" role="radio" aria-checked={modoUso === 'directo'} className={modoUso === 'directo' ? 'activo' : ''} onClick={() => setModoUso('directo')}>Ingresar el valor</button>
            <button type="button" role="radio" aria-checked={modoUso === 'ninguno'} className={modoUso === 'ninguno' ? 'activo' : ''} onClick={() => setModoUso('ninguno')}>Sin valor en uso</button>
          </div>
          {modoUso === 'flujos' && (
            <>
              <Campo etiqueta="Tasa de descuento anual (%)" valor={tasa} alCambiar={setTasa} inputMode="decimal" ayuda="Antes de impuestos, que refleje el riesgo del activo." />
              {flujos.map((f, i) => (
                <div key={i} className="trabajador-base">
                  <Campo etiqueta="Año" type="number" min={1} step={1} valor={f.anio} alCambiar={(anio) => setFlujos((l) => l.map((x, j) => (j === i ? { ...x, anio } : x)))} />
                  <Campo etiqueta="Flujo neto ($)" valor={f.monto} alCambiar={(m) => setFlujos((l) => l.map((x, j) => (j === i ? { ...x, monto: m } : x)))} inputMode="numeric" />
                  <button type="button" className="boton fantasma chico" onClick={() => setFlujos((l) => (l.length > 1 ? l.filter((_, j) => j !== i) : l))} aria-label={`Quitar el año ${f.anio}`}>Quitar</button>
                </div>
              ))}
              <div>
                <button type="button" className="boton secundario chico" onClick={() => setFlujos((l) => [...l, { anio: String((Number(l[l.length - 1]?.anio) || 0) + 1), monto: '' }])}>
                  Agregar año
                </button>
              </div>
            </>
          )}
          {modoUso === 'directo' && <Campo etiqueta="Valor en uso ($)" valor={valorEnUsoDirecto} alCambiar={setValorEnUsoDirecto} inputMode="numeric" />}
        </fieldset>

        <div className="rejilla-2">
          <Campo etiqueta="Fuente" valor={fuente} alCambiar={setFuente} maxLength={200} placeholder="Ej.: tasación de …, presupuesto de la sucursal" />
          <Campo etiqueta="Observación" valor={observacion} alCambiar={setObservacion} maxLength={500} />
        </div>

        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <tbody>
              <tr><td>Valor libros IFRS hoy</td><td className="numero">{monto(libros)}</td></tr>
              <tr><td>Valor razonable menos costos de venta</td><td className="numero">{monto(nVrmc)}</td></tr>
              <tr><td>Valor en uso{modoUso === 'flujos' && Number.isFinite(nTasa) ? ` (Σ flujo / (1 + ${porcentaje(nTasa)})^año)` : ''}</td><td className="numero">{monto(valorEnUso)}</td></tr>
              <tr className="fila-calculada"><td>Importe recuperable</td><td className="numero">{monto(recuperable)}</td></tr>
              <tr className="fila-calculada">
                <td>{posibleReversion ? 'Posible reversión (con tope del deterioro acumulado, la calcula el servidor)' : 'Pérdida por deterioro'}</td>
                <td className="numero">{posibleReversion ? monto(Math.min(recuperable! - libros, revisiones.deterioroAcumulado)) : monto(perdida)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="tenue chico">El cálculo de arriba usa el valor libros de hoy; el servidor lo rehace con el valor libros al fin del mes elegido. La pérdida se reparte entre los componentes según su valor libros.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar la prueba'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoRevaluacion({ activo, revisiones, alCerrar, alListo }: { activo: ActivoDetalle; revisiones: TipoRevisiones; alCerrar(): void; alListo(m: string): Promise<void> }) {
  const [mes, setMes] = useState(mesAnterior() < activo.fechaAlta.slice(0, 7) ? hoy().slice(0, 7) : mesAnterior());
  const [valor, setValor] = useState('');
  const [nivel, setNivel] = useState<1 | 2 | 3>(2);
  const [fuente, setFuente] = useState('');
  const [observacion, setObservacion] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const nValor = leerMonto(valor);
  const diferencia = valor.trim() && Number.isFinite(nValor) ? nValor - revisiones.valorLibrosIfrs : null;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!Number.isFinite(nValor) || nValor < 0) return setError('El valor razonable debe ser un monto en pesos');
    if (fuente.trim().length < 2) return setError('Indica la fuente del valor (tasador, cotización…)');
    setError('');
    setEnviando(true);
    try {
      const { data: respuesta } = await api.post<TipoRevisiones | RevisionActivo>(`/activos/${activo.id}/revaluacion`, {
        fecha: finDeMes(mes),
        valorRazonable: nValor,
        nivel,
        fuente: fuente.trim(),
        observacion: observacion.trim() || null,
      });
      const data = revisionNueva(respuesta);
      await alListo(`Revaluación registrada: ${monto(data?.aSuperavit ?? 0)} a superávit y ${monto(data?.aResultado ?? 0)} a resultado.`);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Revaluar ${activo.codigo}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue chico">
          Un aumento va al superávit de revaluación (otros resultados integrales), salvo la parte que revierte una disminución anterior reconocida en resultado. Una disminución
          se carga primero al superávit de este activo y el resto a resultado.
        </p>
        <CampoMes id="revaluacion-mes" valor={mes} alCambiar={setMes} minimo={activo.fechaAlta.slice(0, 7)} />
        <div className="rejilla-2">
          <Campo etiqueta="Valor razonable ($)" valor={valor} alCambiar={setValor} inputMode="numeric" required />
          <div className="campo">
            <label htmlFor="revaluacion-nivel">Nivel de la jerarquía</label>
            <select id="revaluacion-nivel" value={nivel} onChange={(e) => setNivel(Number(e.target.value) as 1 | 2 | 3)}>
              {NIVELES_VALOR_RAZONABLE.map((n) => <option key={n.valor} value={n.valor}>{n.texto}</option>)}
            </select>
            <small className="campo-ayuda">{NIVELES_VALOR_RAZONABLE.find((n) => n.valor === nivel)?.ayuda}</small>
          </div>
        </div>
        <Campo etiqueta="Fuente" valor={fuente} alCambiar={setFuente} required maxLength={200} placeholder="Ej.: tasación de … del 30-11" />
        <Campo etiqueta="Observación" valor={observacion} alCambiar={setObservacion} maxLength={500} />
        {diferencia !== null && (
          <p className="chico">Valor libros IFRS hoy {monto(revisiones.valorLibrosIfrs)} → {diferencia >= 0 ? 'aumento' : 'disminución'} estimado de <strong>{monto(Math.abs(diferencia))}</strong>.</p>
        )}
        <Aviso tipo="practica">El impuesto diferido de la revaluación debería ir a otros resultados integrales; el ajuste de impuestos diferidos lo lleva a resultado. Revísalo con tu contador.</Aviso>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar la revaluación'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Meses restantes y residual sugeridos por componente: desde la última revisión vigente, o desde el alta. */
function sugerencias(activo: ActivoDetalle, revisiones: TipoRevisiones) {
  const ultima = revisiones.revisiones.filter((x) => !x.anulada).sort((a, b) => b.fecha.localeCompare(a.fecha))[0];
  const realesDesde = (componenteId: string, desde: string | null) => {
    const periodos = new Set(
      activo.depreciaciones
        .filter((f) => f.libro === 'ifrs' && !f.proyeccion && (!f.componenteId || f.componenteId === componenteId) && (!desde || f.periodo > desde))
        .map((f) => f.periodo),
    );
    return periodos.size;
  };
  return activo.componentes.map((c) => {
    const base = ultima?.componentes.find((x) => x.componenteId === c.id);
    const meses = base ? base.mesesRestantes - realesDesde(c.id, ultima!.fecha.slice(0, 7)) : c.vidaUtilFinancieraMeses - realesDesde(c.id, null);
    return { id: c.id, nombre: c.nombre, meses: Math.max(1, meses), residual: base ? base.valorResidual : c.valorResidual };
  });
}

function DialogoVidaUtil({ activo, revisiones, alCerrar, alListo }: { activo: ActivoDetalle; revisiones: TipoRevisiones; alCerrar(): void; alListo(m: string): Promise<void> }) {
  const sugeridas = sugerencias(activo, revisiones);
  const [mes, setMes] = useState(mesAnterior() < activo.fechaAlta.slice(0, 7) ? hoy().slice(0, 7) : mesAnterior());
  const [filas, setFilas] = useState(sugeridas.map((s) => ({ ...s, mesesTexto: String(s.meses), residualTexto: String(s.residual) })));
  const [observacion, setObservacion] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const componentes = filas.map((f) => ({ componenteId: f.id, mesesRestantes: Number(f.mesesTexto), valorResidual: leerMonto(f.residualTexto) }));
    if (componentes.some((c) => !Number.isInteger(c.mesesRestantes) || c.mesesRestantes < 1)) return setError('Los meses restantes deben ser un número entero mayor que 0');
    if (componentes.some((c) => !Number.isFinite(c.valorResidual) || c.valorResidual < 0)) return setError('El valor residual debe ser un monto en pesos (0 o más)');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/activos/${activo.id}/vida-util`, { fecha: finDeMes(mes), componentes, observacion: observacion.trim() || null });
      await alListo('Vida útil revisada: la depreciación IFRS cambia desde el mes siguiente.');
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Revisar vida útil: ${activo.codigo}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue chico">
          Es un cambio de estimación: no hay asiento y no se corrige lo ya depreciado. Desde el mes siguiente, la depreciación de cada componente será (valor libros − residual) /
          meses restantes. Los valores propuestos salen de la vida útil y la depreciación ya generada.
        </p>
        <CampoMes id="vida-mes" valor={mes} alCambiar={setMes} minimo={activo.fechaAlta.slice(0, 7)} />
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Componente</th><th scope="col">Meses restantes</th><th scope="col">Valor residual ($)</th></tr></thead>
            <tbody>
              {filas.map((f, i) => (
                <tr key={f.id}>
                  <td>{f.nombre}<div className="tenue chico">sugerido: {f.meses} meses · {monto(f.residual)}</div></td>
                  <td>
                    <label className="visualmente-oculto" htmlFor={`meses-${f.id}`}>Meses restantes de {f.nombre}</label>
                    <input id={`meses-${f.id}`} type="number" min={1} step={1} value={f.mesesTexto} onChange={(e) => setFilas((l) => l.map((x, j) => (j === i ? { ...x, mesesTexto: e.target.value } : x)))} required />
                  </td>
                  <td>
                    <label className="visualmente-oculto" htmlFor={`residual-${f.id}`}>Valor residual de {f.nombre}</label>
                    <input id={`residual-${f.id}`} inputMode="numeric" value={f.residualTexto} onChange={(e) => setFilas((l) => l.map((x, j) => (j === i ? { ...x, residualTexto: e.target.value } : x)))} required />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Campo etiqueta="Observación" valor={observacion} alCambiar={setObservacion} maxLength={500} placeholder="Ej.: informe técnico de mantención indica 3 años más de uso" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || filas.length === 0}>{enviando ? 'Guardando…' : 'Guardar la revisión'}</button>
        </div>
      </form>
    </Modal>
  );
}
