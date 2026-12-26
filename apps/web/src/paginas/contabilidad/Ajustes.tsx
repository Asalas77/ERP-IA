import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, leerDecimal, plural } from '../../formato';
import { DetalleArrendamientos, DetalleIndemnizacion } from '../ifrs/DetallesAjuste';
import Modal from '../../componentes/Modal';
import {
  ESTADOS_AJUSTE,
  hoy,
  nombrePeriodo,
  numeroAsiento,
  TIPOS_AJUSTE,
  type AjusteIfrs,
  type ParametrosAjustes,
  type RespuestaAjustes,
  type TasaEfectiva,
} from './tipos';
import { DetalleDeterioro } from './AjustesDeterioro';
import { DetalleImpuestos, DetalleIngresos } from './AjustesImpuestos';
import { monto, textoDecimal } from './AjustesPiezas';
import { DetalleVacaciones } from './AjustesVacaciones';
import { DetalleVnr } from './AjustesVnr';

const periodoValido = (p: string | null) => !!p && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const tituloTipo = (a: AjusteIfrs) => a.titulo || TIPOS_AJUSTE.find((t) => t.valor === a.tipo)?.texto || a.tipo;

/** Qué hace el asiento según el signo: ajuste = objetivo − saldo actual. */
function efectoAjuste(a: AjusteIfrs): string {
  if (a.ajuste === 0) return '';
  if (a.tipo === 'ingresos_diferidos') return 'reconoce ingreso';
  if (a.tipo === 'impuestos_diferidos') return a.ajuste > 0 ? 'ingreso por impuesto diferido' : 'gasto por impuesto diferido';
  if (a.tipo === 'arrendamientos') return 'derecho de uso, pasivo, depreciación e interés';
  if (a.tipo === 'indemnizacion') return a.ajuste > 0 ? 'aumenta la provisión' : 'libera la provisión';
  return a.ajuste > 0 ? 'aumenta la estimación' : 'libera la estimación';
}

/**
 * Ajustes IFRS del mes: deterioro de deudores, valor neto realizable, vacaciones, ingresos diferidos, arrendamientos,
 * indemnización por años de servicio e impuestos diferidos. Cada uno se calcula contra el saldo IFRS actual y registra solo la diferencia, en el libro IFRS.
 */
export default function Ajustes() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [parametros, setParametros] = useSearchParams();
  const periodoParam = parametros.get('periodo');
  const periodo = periodoValido(periodoParam) ? periodoParam! : hoy().slice(0, 7);
  const [confirmando, setConfirmando] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');

  const consulta = useQuery({
    queryKey: ['contabilidad', 'ajustes', periodo],
    queryFn: async () => (await api.get<RespuestaAjustes>(`/contabilidad/ajustes/${periodo}`)).data,
  });
  const d = consulta.data;
  const pendientes = (d?.ajustes ?? []).filter((a) => a.estado === 'pendiente' && a.ajuste !== 0);

  const cambiarPeriodo = (p: string) => {
    if (!periodoValido(p)) return;
    setError('');
    setExito('');
    setParametros({ periodo: p }, { replace: true });
  };
  const refrescar = () => qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes'] });

  const [anio, mes] = periodo.split('-').map(Number);

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/estados">Estados financieros</Link></p>
          <h1>Ajustes IFRS</h1>
          <p className="tenue">
            Estimaciones y provisiones que exige la norma y no la ley tributaria. Cada ajuste registra solo la diferencia con el saldo IFRS actual, al último día del mes, y no
            toca el libro tributario. <Link to="/contabilidad/ingresos-diferidos">Ingresos diferidos</Link> ·{' '}
            <Link to="/contabilidad/arrendamientos">Arrendamientos</Link> · <Link to="/contabilidad/indemnizaciones">Indemnizaciones</Link>
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button
              className="boton primario"
              onClick={() => setConfirmando(true)}
              disabled={!d || d.periodoCerrado || pendientes.length === 0}
              title={d?.periodoCerrado ? 'El período está cerrado' : d && !pendientes.length ? 'No hay ajustes pendientes' : undefined}
            >
              Registrar ajustes
            </button>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Período</span>
          <input type="month" value={periodo} max={hoy().slice(0, 7)} onChange={(e) => cambiarPeriodo(e.target.value)} required />
        </label>
        {d && <span className="tenue chico">Ajustes al {fechaDia(d.fecha)}</span>}
      </section>

      <Parametros editable={editable} alCambiar={refrescar} />

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {d?.periodoCerrado && pendientes.length > 0 && (
        <Aviso tipo="practica">{nombrePeriodo(anio, mes)} está cerrado: para registrar sus ajustes, reábrelo en <Link to="/contabilidad/cierre">Cierre de mes</Link>.</Aviso>
      )}
      {!d && !consulta.error && <p className="tenue">Calculando los ajustes de {nombrePeriodo(anio, mes).toLowerCase()}…</p>}

      {d && (
        <div className="tarjetas-ajustes">
          {d.ajustes.length === 0 && <p className="vacio tenue">No hay ajustes para este período.</p>}
          {d.ajustes.map((a) => (
            <TarjetaAjuste key={a.tipo} ajuste={a} periodo={periodo} tasaEfectiva={d.tasaEfectiva} editable={editable} alCambiar={refrescar} />
          ))}
        </div>
      )}

      {confirmando && d && (
        <DialogoRegistrar
          periodo={periodo}
          pendientes={pendientes}
          alCerrar={() => setConfirmando(false)}
          alListo={async (r) => {
            qc.setQueryData(['contabilidad', 'ajustes', periodo], r);
            const registrados = r.registrados?.length ?? r.ajustes.filter((a) => a.estado === 'registrado' && pendientes.some((p) => p.tipo === a.tipo)).length;
            setExito(`${plural(registrados, 'ajuste registrado', 'ajustes registrados')} en ${nombrePeriodo(anio, mes).toLowerCase()}.`);
            setError('');
            await qc.invalidateQueries({ queryKey: ['contabilidad'], predicate: (q) => q.queryKey[1] !== 'ajustes' });
          }}
        />
      )}
    </div>
  );
}

function DialogoRegistrar({ periodo, pendientes, alCerrar, alListo }: { periodo: string; pendientes: AjusteIfrs[]; alCerrar(): void; alListo(r: RespuestaAjustes): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaAjustes>(`/contabilidad/ajustes/${periodo}/registrar`, { tipos: pendientes.map((p) => p.tipo) });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Registrar ajustes IFRS" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>Se registra un asiento por ajuste, solo en el libro IFRS:</p>
        <ul className="lista-advertencias">
          {pendientes.map((a) => (
            <li key={a.tipo}><strong>{tituloTipo(a)}</strong>: {monto(a.ajuste)} ({efectoAjuste(a)})</li>
          ))}
        </ul>
        <p className="tenue chico">Los impuestos diferidos se registran al final, porque los otros ajustes crean diferencias. Para rehacer un ajuste ya registrado, reversa su asiento y vuelve a registrarlo.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Gasto de venta % (para el VNR) y días sin rotación, en un bloque plegable. */
function Parametros({ editable, alCambiar }: { editable: boolean; alCambiar(): Promise<void> }) {
  const qc = useQueryClient();
  const [abierto, setAbierto] = useState(false);
  const consulta = useQuery({
    queryKey: ['contabilidad', 'ajustes-parametros'],
    queryFn: async () => (await api.get<ParametrosAjustes>('/contabilidad/ajustes/parametros')).data,
    enabled: abierto,
  });
  const [gasto, setGasto] = useState('');
  const [dias, setDias] = useState('');
  const [error, setError] = useState('');
  const [guardado, setGuardado] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    if (!consulta.data) return;
    setGasto(textoDecimal(consulta.data.gastoVentaPct));
    setDias(String(consulta.data.diasSinRotacion));
  }, [consulta.data]);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const gastoVentaPct = leerDecimal(gasto);
    const diasSinRotacion = Number(dias);
    if (!Number.isFinite(gastoVentaPct) || gastoVentaPct < 0 || gastoVentaPct >= 100) return setError('El gasto de venta debe estar entre 0 y 100 %');
    if (!Number.isInteger(diasSinRotacion) || diasSinRotacion < 1) return setError('Los días sin rotación deben ser un número entero mayor que 0');
    setError('');
    setGuardado('');
    setEnviando(true);
    try {
      await api.put('/contabilidad/ajustes/parametros', { gastoVentaPct, diasSinRotacion });
      setGuardado('Parámetros guardados.');
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes-parametros'] });
      await alCambiar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta">
      <details onToggle={(e) => setAbierto((e.target as HTMLDetailsElement).open)}>
        <summary>Parámetros de los ajustes</summary>
        <div className="parametros-ajustes">
          {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
          {abierto && !consulta.data && !consulta.error && <p className="tenue">Cargando…</p>}
          {consulta.data && (
            <form className="formulario" onSubmit={enviar}>
              <fieldset className="fieldset-plano" disabled={!editable || enviando}>
                <legend className="visualmente-oculto">Parámetros</legend>
                <div className="rejilla-2">
                  <Campo
                    etiqueta="Gasto de venta (%)"
                    valor={gasto}
                    alCambiar={setGasto}
                    inputMode="decimal"
                    required
                    ayuda="Lo que cuesta vender (comisiones, despacho). El VNR es el precio neto de IVA menos este porcentaje."
                  />
                  <Campo
                    etiqueta="Días sin rotación"
                    valor={dias}
                    alCambiar={setDias}
                    type="number"
                    min={1}
                    step={1}
                    required
                    ayuda="Un producto sin ventas en este plazo se marca para que el contador evalúe un ajuste manual."
                  />
                </div>
              </fieldset>
              {error && <Aviso tipo="error">{error}</Aviso>}
              {guardado && <Aviso tipo="exito">{guardado}</Aviso>}
              {editable ? (
                <div className="acciones"><button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar parámetros'}</button></div>
              ) : (
                <p className="tenue chico">Solo quien tiene el permiso de ajustes IFRS puede cambiarlos.</p>
              )}
            </form>
          )}
        </div>
      </details>
    </section>
  );
}

function TarjetaAjuste({ ajuste: a, periodo, tasaEfectiva, editable, alCambiar }: { ajuste: AjusteIfrs; periodo: string; tasaEfectiva: TasaEfectiva | undefined; editable: boolean; alCambiar(): Promise<void> }) {
  const [abierta, setAbierta] = useState(false);
  const estado = ESTADOS_AJUSTE[a.estado] ?? ESTADOS_AJUSTE.pendiente;
  const registrado = a.estado === 'registrado';
  const detalle = a.detalle;
  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>{tituloTipo(a)} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h2>
          {registrado && a.asientoId && (
            <p className="chico">
              <Link to={`/contabilidad/asientos/${a.asientoId}`}>Ver el asiento{a.asiento ? ` ${numeroAsiento(a.asiento)}` : ' registrado'}</Link>
            </p>
          )}
        </div>
        <div className="acciones-linea">
          <button type="button" className="boton secundario chico" aria-expanded={abierta} onClick={() => setAbierta(!abierta)}>
            {abierta ? 'Ocultar detalle' : 'Ver detalle'}
          </button>
        </div>
      </div>
      <div className="cifras ajuste-cifras">
        <div><span className="tenue chico">Saldo objetivo</span><strong>{monto(a.objetivo)}</strong></div>
        <div><span className="tenue chico">Saldo IFRS actual</span><strong>{monto(a.saldoActual)}</strong></div>
        <div>
          <span className="tenue chico">{registrado ? 'Diferencia sin registrar' : 'Ajuste'}{efectoAjuste(a) ? ` · ${efectoAjuste(a)}` : ''}</span>
          <strong>{monto(a.ajuste)}</strong>
        </div>
      </div>
      {a.advertencias.map((t, i) => <Aviso key={i} tipo="practica">{t}</Aviso>)}
      {abierta && (
        <div className="ajuste-detalle">
          {detalle?.tipo === 'deterioro_deudores' && <DetalleDeterioro detalle={detalle} editable={editable} alCambiar={alCambiar} />}
          {detalle?.tipo === 'vnr' && <DetalleVnr detalle={detalle} editable={editable} alCambiar={alCambiar} />}
          {detalle?.tipo === 'vacaciones' && <DetalleVacaciones periodo={periodo} detalle={detalle} editable={editable} alCambiar={alCambiar} />}
          {detalle?.tipo === 'ingresos_diferidos' && <DetalleIngresos detalle={detalle} />}
          {detalle?.tipo === 'arrendamientos' && <DetalleArrendamientos detalle={detalle} />}
          {detalle?.tipo === 'indemnizacion' && <DetalleIndemnizacion detalle={detalle} />}
          {detalle?.tipo === 'impuestos_diferidos' && <DetalleImpuestos detalle={detalle} tasaEfectiva={tasaEfectiva} />}
        </div>
      )}
    </section>
  );
}
