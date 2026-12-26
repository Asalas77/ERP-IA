import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import { hoy, type ConciliacionPatrimonio, type RespuestaTransicion } from './tipos';

const monto = (n: number) => (n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n));

type Paso = 1 | 2 | 3;
const PASOS: { paso: Paso; texto: string }[] = [
  { paso: 1, texto: 'Fecha y exenciones' },
  { paso: 2, texto: 'Ajustes propuestos' },
  { paso: 3, texto: 'Aplicar' },
];

/**
 * Transición a IFRS (primera adopción): a la fecha de transición se reconocen las estimaciones y provisiones que el
 * libro tributario no tiene, contra resultados acumulados, y se concilia el patrimonio tributario con el IFRS.
 */
export default function Transicion() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const consulta = useQuery({
    queryKey: ['contabilidad', 'transicion'],
    queryFn: async () => (await api.get<RespuestaTransicion>('/contabilidad/transicion')).data,
  });
  const t = consulta.data;
  const [paso, setPaso] = useState<Paso>(1);
  const actualizar = (r: RespuestaTransicion) => qc.setQueryData(['contabilidad', 'transicion'], r);

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/politicas">Políticas contables</Link></p>
        <h1>Transición a IFRS</h1>
        <p className="tenue">
          La primera adopción: a la fecha de transición se registran en el libro IFRS el deterioro de deudores, el valor neto realizable, las vacaciones y los impuestos
          diferidos, contra resultados acumulados. Se hace una sola vez; acuérdala con tu contador.
        </p>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {!t && !consulta.error && <p className="tenue">Cargando…</p>}
      {t?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}

      {t?.estado === 'aplicada' && <Aplicada t={t} />}

      {t?.estado === 'borrador' && (
        <>
          <nav className="segmentos pasos-transicion" aria-label="Pasos de la transición">
            {PASOS.map((p) => (
              <button key={p.paso} type="button" className={paso === p.paso ? 'activo' : ''} aria-current={paso === p.paso ? 'step' : undefined} onClick={() => setPaso(p.paso)}>
                {p.paso}. {p.texto}
              </button>
            ))}
          </nav>
          {paso === 1 && <PasoFecha t={t} editable={editable} alGuardar={(r) => { actualizar(r); setPaso(2); }} />}
          {paso === 2 && <PasoPropuesta t={t} alVolver={() => setPaso(1)} alSeguir={() => setPaso(3)} />}
          {paso === 3 && (
            <PasoAplicar
              t={t}
              editable={editable}
              alVolver={() => setPaso(2)}
              alAplicar={async (r) => {
                actualizar(r);
                await qc.invalidateQueries({ queryKey: ['contabilidad'], predicate: (q) => q.queryKey[1] !== 'transicion' });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function PasoFecha({ t, editable, alGuardar }: { t: RespuestaTransicion; editable: boolean; alGuardar(r: RespuestaTransicion): void }) {
  const [fecha, setFecha] = useState(t.fechaTransicion);
  const [elegidas, setElegidas] = useState<string[]>(t.exenciones.filter((e) => e.elegida).map((e) => e.clave));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    setFecha(t.fechaTransicion);
    setElegidas(t.exenciones.filter((e) => e.elegida).map((e) => e.clave));
  }, [t]);
  const cambiado = fecha !== t.fechaTransicion || elegidas.length !== t.exenciones.filter((e) => e.elegida).length || t.exenciones.some((e) => e.elegida !== elegidas.includes(e.clave));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!editable || (!cambiado && !t.porDefecto)) return alGuardar(t);
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.put<RespuestaTransicion>('/contabilidad/transicion', { fechaTransicion: fecha, exenciones: elegidas });
      alGuardar(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };
  const alternar = (clave: string, si: boolean) => setElegidas((x) => (si ? [...x.filter((c) => c !== clave), clave] : x.filter((c) => c !== clave)));

  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      <h2>1. Fecha de transición y exenciones</h2>
      <fieldset className="fieldset-plano" disabled={!editable || enviando}>
        <legend className="visualmente-oculto">Fecha y exenciones</legend>
        <Campo
          etiqueta="Fecha de transición"
          type="date"
          valor={fecha}
          alCambiar={setFecha}
          max={hoy()}
          required
          ayuda="Normalmente el inicio del primer año comparativo: el 1 de enero del año anterior a los primeros estados IFRS."
        />
        <fieldset className="lista-exenciones">
          <legend>Exenciones elegidas (informativas: se mencionan en la nota de bases de preparación)</legend>
          {t.exenciones.length === 0 && <p className="tenue chico">No hay exenciones en el catálogo.</p>}
          {t.exenciones.map((x) => (
            <label key={x.clave} className="casilla">
              <input type="checkbox" checked={elegidas.includes(x.clave)} onChange={(e) => alternar(x.clave, e.target.checked)} />
              <span>{x.descripcion}</span>
            </label>
          ))}
        </fieldset>
      </fieldset>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {!editable && <p className="tenue chico">Solo quien tiene el permiso de ajustes IFRS puede cambiar la transición.</p>}
      <div className="acciones">
        <button className="boton primario" disabled={enviando}>{enviando ? 'Calculando…' : editable && (cambiado || t.porDefecto) ? 'Guardar y ver la propuesta' : 'Ver la propuesta'}</button>
      </div>
    </form>
  );
}

function PasoPropuesta({ t, alVolver, alSeguir }: { t: RespuestaTransicion; alVolver(): void; alSeguir(): void }) {
  const p = t.propuesta;
  if (!p) return <section className="tarjeta"><p className="vacio tenue">No hay propuesta calculada. Vuelve al paso 1.</p></section>;
  const debe = p.lineas.reduce((s, l) => s + l.debe, 0);
  const haber = p.lineas.reduce((s, l) => s + l.haber, 0);
  return (
    <>
      <section className="tarjeta">
        <h2>2. Ajustes propuestos al {fechaDia(t.fechaTransicion)}</h2>
        <p className="tenue chico">Se calculan con las mismas reglas de los ajustes mensuales, con el saldo actual de cada estimación y provisión en cero.</p>
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Ajuste</th><th scope="col" className="numero">Efecto en el patrimonio</th></tr></thead>
            <tbody>
              {p.ajustes.length === 0 && <tr><td colSpan={2} className="tenue centrado">No hay ajustes que registrar.</td></tr>}
              {p.ajustes.map((a) => (
                <tr key={a.tipo}>
                  <td>
                    {a.titulo}
                    {a.advertencias.map((x, i) => <div key={i} className="tenue chico">{x}</div>)}
                  </td>
                  <td className="numero">{monto(a.efectoPatrimonio)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="tarjeta">
        <h2>Asiento que se registrará (solo libro IFRS)</h2>
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Cuenta</th><th scope="col" className="numero">Debe</th><th scope="col" className="numero">Haber</th></tr></thead>
            <tbody>
              {p.lineas.length === 0 && <tr><td colSpan={3} className="tenue centrado">Sin líneas: no hay diferencias a la fecha.</td></tr>}
              {p.lineas.map((l, i) => (
                <tr key={`${l.cuenta.id}-${i}`}>
                  <td><span className="codigo-cuenta">{l.cuenta.codigo}</span> {l.cuenta.nombre}</td>
                  <td className="numero">{l.debe ? formatearPesos(l.debe) : ''}</td>
                  <td className="numero">{l.haber ? formatearPesos(l.haber) : ''}</td>
                </tr>
              ))}
            </tbody>
            {p.lineas.length > 0 && (
              <tfoot><tr><th scope="row">Total</th><th role="cell" className="numero">{formatearPesos(debe)}</th><th role="cell" className="numero">{formatearPesos(haber)}</th></tr></tfoot>
            )}
          </table>
        </div>
      </section>

      <TablaConciliacion c={p.conciliacion} />

      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alVolver}>Volver</button>
        <button type="button" className="boton primario" onClick={alSeguir}>Continuar</button>
      </div>
    </>
  );
}

function TablaConciliacion({ c }: { c: ConciliacionPatrimonio }) {
  return (
    <section className="tarjeta">
      <h2>Conciliación del patrimonio al {fechaDia(c.fecha)}</h2>
      {!c.cuadra && <Aviso tipo="error">La conciliación no cuadra: revisa los ajustes con tu contador antes de aplicar.</Aviso>}
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-estado">
          <thead><tr><th scope="col">Concepto</th><th scope="col" className="numero col-monto-estado">Monto</th></tr></thead>
          <tbody>
            {c.filas.map((f, i) => {
              const total = i === 0 || i === c.filas.length - 1;
              return (
                <tr key={`${f.concepto}-${i}`} className={total ? 'fila-calculada' : undefined}>
                  <td>{f.concepto}</td>
                  <td className="numero">{monto(f.monto)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PasoAplicar({ t, editable, alVolver, alAplicar }: { t: RespuestaTransicion; editable: boolean; alVolver(): void; alAplicar(r: RespuestaTransicion): Promise<void> }) {
  const [revisado, setRevisado] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const p = t.propuesta;
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaTransicion>('/contabilidad/transicion/aplicar', {});
      await alAplicar(data);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      <h2>3. Aplicar la transición</h2>
      <ul className="lista-advertencias">
        <li>Se registra un asiento de ajuste al {fechaDia(t.fechaTransicion)}, solo en el libro IFRS, contra resultados acumulados. El libro tributario no cambia.</li>
        <li>La fecha suele caer en un período cerrado: el asiento se registra igual, con el permiso especial del cierre.</li>
        <li>Se guarda la conciliación del patrimonio y la nota de bases de preparación la menciona.</li>
        <li>Se aplica una sola vez. Para corregirla después, reversa el asiento y registra ajustes manuales.</li>
      </ul>
      {p && <p>Patrimonio tributario {monto(p.conciliacion.patrimonioTributario)} → patrimonio IFRS <strong>{monto(p.conciliacion.patrimonioIfrs)}</strong>.</p>}
      {editable ? (
        <>
          <label className="casilla">
            <input type="checkbox" checked={revisado} onChange={(e) => setRevisado(e.target.checked)} />
            <span>Revisé la propuesta y la conciliación con mi contador</span>
          </label>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alVolver}>Volver</button>
            <button className="boton primario" disabled={!revisado || enviando || !p || !p.conciliacion.cuadra}>{enviando ? 'Aplicando…' : 'Aplicar la transición'}</button>
          </div>
        </>
      ) : (
        <p className="tenue chico">Solo quien tiene el permiso de ajustes IFRS puede aplicar la transición.</p>
      )}
    </form>
  );
}

function Aplicada({ t }: { t: RespuestaTransicion }) {
  const elegidas = t.exenciones.filter((e) => e.elegida);
  return (
    <>
      <Aviso tipo="exito">Transición a IFRS aplicada al {fechaDia(t.fechaTransicion)}.</Aviso>
      <section className="tarjeta">
        <div className="datos-fijos">
          <div><span className="tenue chico">Fecha de transición</span><strong>{fechaDia(t.fechaTransicion)}</strong></div>
          {t.aplicadaEn && <div><span className="tenue chico">Aplicada</span><strong>{fechaHora(t.aplicadaEn)}</strong>{t.aplicadaPor && <span className="tenue chico">por {t.aplicadaPor}</span>}</div>}
          {t.asientoId && <div><span className="tenue chico">Asiento</span><Link to={`/contabilidad/asientos/${t.asientoId}`}>Ver el asiento de transición</Link></div>}
        </div>
        <h3>Exenciones elegidas</h3>
        {elegidas.length ? (
          <ul className="lista-advertencias">{elegidas.map((e) => <li key={e.clave}>{e.descripcion}</li>)}</ul>
        ) : (
          <p className="tenue chico">Ninguna.</p>
        )}
      </section>
      {t.conciliacion && <TablaConciliacion c={t.conciliacion} />}
    </>
  );
}
