import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { DetalleArrendamientos, DetalleIndemnizacion } from '../ifrs/DetallesAjuste';
import Modal from '../pos/Modal';
import {
  ESTADOS_AJUSTE,
  hoy,
  leerMonto,
  nombrePeriodo,
  nombreTramo,
  numeroAsiento,
  ORIGENES_TASA,
  TIPOS_AJUSTE,
  type AjusteIfrs,
  type BaseVacaciones,
  type DetalleDeterioro as TipoDetalleDeterioro,
  type DetalleImpuestosDiferidos,
  type DetalleIngresosDiferidos,
  type DetalleVacaciones as TipoDetalleVacaciones,
  type DetalleVnr as TipoDetalleVnr,
  type ParametrosAjustes,
  type ProductoVnr,
  type RespuestaAjustes,
  type TasaEfectiva,
  type TrabajadorVacaciones,
  type TramoAjuste,
} from './tipos';
import { useParametros } from '../../parametros';

/** Monto con signo: los negativos entre paréntesis. */
const monto = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  return n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n);
};
const porcentaje = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: 2 })} %`);
/** "12,5" -> 12.5; vacío o inválido -> NaN. */
const leerDecimal = (t: string) => (t.trim() ? Number(t.trim().replace(/\./g, '').replace(',', '.')) : NaN);
const textoDecimal = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 4, useGrouping: false });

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

/* ---------------------------------------------------------------- deterioro de deudores */

function DetalleDeterioro({ detalle, editable, alCambiar }: { detalle: TipoDetalleDeterioro; editable: boolean; alCambiar(): Promise<void> }) {
  const [error, setError] = useState('');
  const { deterioroMeses, deterioroMesesMinimo } = useParametros();
  const tramos = detalle.tramos;
  const estimacion = tramos.reduce((s, t) => s + t.estimacion, 0);
  return (
    <>
      <p className="tenue chico">
        Pérdida esperada: el saldo por cobrar de cada tramo de antigüedad por su tasa. La tasa histórica sale de los castigos de los últimos {deterioroMeses} meses sobre el saldo promedio
        del tramo ({plural(detalle.historiaMeses, 'mes', 'meses')} de historia; con menos de {deterioroMesesMinimo} se usan tasas por defecto). Una tasa manual no la reemplaza el cálculo.
      </p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead><tr><th>Tramo</th><th className="numero">Saldo</th><th>Tasa</th><th className="numero">Estimación</th></tr></thead>
          <tbody>
            {tramos.length === 0 && <tr><td colSpan={4} className="tenue centrado">Sin saldos por cobrar a la fecha.</td></tr>}
            {tramos.map((t) => (
              <tr key={t.tramo}>
                <td>{t.nombre || nombreTramo(t.tramo)}</td>
                <td className="numero">{monto(t.saldo)}</td>
                <td><TasaTramo tramo={t} editable={editable} alError={setError} alCambiar={alCambiar} /></td>
                <td className="numero">{monto(t.estimacion)}</td>
              </tr>
            ))}
          </tbody>
          {tramos.length > 0 && (
            <tfoot><tr><th>Total</th><th className="numero">{monto(detalle.totalSaldo)}</th><th /><th className="numero">{monto(estimacion)}</th></tr></tfoot>
          )}
        </table>
      </div>
    </>
  );
}

function TasaTramo({ tramo: t, editable, alError, alCambiar }: { tramo: TramoAjuste; editable: boolean; alError(e: string): void; alCambiar(): Promise<void> }) {
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState('');
  const [enviando, setEnviando] = useState(false);
  const nombre = t.nombre || nombreTramo(t.tramo);
  const origen = ORIGENES_TASA[t.origen] ?? ORIGENES_TASA.historica;
  const calculada = t.tasaHistoricaPct ?? t.tasaDefectoPct;
  const guardar = async (tasaPct: number | null) => {
    if (tasaPct !== null && (!Number.isFinite(tasaPct) || tasaPct < 0 || tasaPct > 100)) return alError(`${nombre}: la tasa debe estar entre 0 y 100 %`);
    alError('');
    setEnviando(true);
    try {
      await api.put('/contabilidad/ajustes/matriz-deterioro', { tramo: t.tramo, tasaPct });
      setEditando(false);
      await alCambiar();
    } catch (err) {
      alError(`${nombre}: ${mensajeError(err)}`);
    } finally {
      setEnviando(false);
    }
  };
  if (editando) {
    return (
      <form className="tasa-editable" onSubmit={(e) => { e.preventDefault(); void guardar(leerDecimal(valor)); }}>
        <label className="visualmente-oculto" htmlFor={`tasa-${t.tramo}`}>Tasa del tramo {nombre} (%)</label>
        <input id={`tasa-${t.tramo}`} inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} required disabled={enviando} />
        <span>%</span>
        <button className="boton primario chico" disabled={enviando}>Guardar</button>
        <button type="button" className="boton fantasma chico" onClick={() => setEditando(false)} disabled={enviando}>Cancelar</button>
      </form>
    );
  }
  return (
    <div className="tasa-editable">
      <span>{porcentaje(t.tasaPct)}</span>
      <span className={`insignia ${origen.tono}`}>{origen.texto}</span>
      {t.origen === 'manual' && <span className="tenue chico">calculada {porcentaje(calculada)}</span>}
      {editable && (
        <>
          <button type="button" className="boton fantasma chico" onClick={() => { setValor(textoDecimal(t.tasaPct)); setEditando(true); }} aria-label={`Cambiar la tasa del tramo ${nombre}`}>
            Cambiar
          </button>
          {t.origen === 'manual' && (
            <button type="button" className="boton fantasma chico" onClick={() => void guardar(null)} disabled={enviando}>Volver a la calculada</button>
          )}
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- valor neto realizable */

const unitario = (n: number) => `$${n.toLocaleString('es-CL', { maximumFractionDigits: 2 })}`;

function DetalleVnr({ detalle, editable, alCambiar }: { detalle: TipoDetalleVnr; editable: boolean; alCambiar(): Promise<void> }) {
  const [manual, setManual] = useState<ProductoVnr | null>(null);
  const productos = detalle.productos;
  return (
    <>
      <p className="tenue chico">
        VNR = precio de venta neto de IVA × (1 − gasto de venta {porcentaje(detalle.gastoVentaPct)}). Si el costo promedio supera el VNR, la diferencia por el stock es el
        ajuste. Los productos sin ventas en {detalle.diasSinRotacion} días no se ajustan solos: evalúa un ajuste manual. Se revisaron{' '}
        {plural(detalle.productosRevisados, 'producto con stock', 'productos con stock')}.
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr>
              <th>Producto</th><th className="numero">Stock</th><th className="numero">Costo unitario</th><th className="numero">Precio neto</th><th className="numero">VNR unitario</th>
              <th className="numero">Ajuste</th><th>Ajuste manual</th>
            </tr>
          </thead>
          <tbody>
            {productos.length === 0 && <tr><td colSpan={7} className="tenue centrado">Ningún producto con stock necesita ajuste.</td></tr>}
            {productos.map((p) => (
              <tr key={p.productoId}>
                <td>
                  {p.nombre}
                  {p.sku && <span className="tenue chico"> · {p.sku}</span>}
                  {p.sinRotacion && <> <span className="insignia practica">Sin rotación</span></>}
                </td>
                <td className="numero">{p.stock.toLocaleString('es-CL', { maximumFractionDigits: 3 })}</td>
                <td className="numero">{unitario(p.costo)}</td>
                <td className="numero">{unitario(p.precioNeto)}</td>
                <td className="numero">{unitario(p.vnr)}</td>
                <td className="numero">{monto(p.ajuste)}</td>
                <td>
                  {p.manual ? <>{monto(p.manual.monto)} <span className="tenue chico">· {p.manual.motivo}</span></> : <span className="tenue">—</span>}
                  {editable && (
                    <> <button type="button" className="boton fantasma chico" onClick={() => setManual(p)} aria-label={`Ajuste manual de ${p.nombre}`}>{p.manual ? 'Cambiar' : 'Agregar'}</button></>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {productos.length > 0 && (
            <tfoot>
              <tr><th colSpan={5}>Total</th><th className="numero">{monto(detalle.totalAutomatico)}</th><th>{monto(detalle.totalManual)}</th></tr>
            </tfoot>
          )}
        </table>
      </div>
      {manual && <DialogoVnrManual producto={manual} alCerrar={() => setManual(null)} alListo={alCambiar} />}
    </>
  );
}

function DialogoVnrManual({ producto, alCerrar, alListo }: { producto: ProductoVnr; alCerrar(): void; alListo(): Promise<void> }) {
  const [valor, setValor] = useState(producto.manual ? String(producto.manual.monto) : '');
  const [motivo, setMotivo] = useState(producto.manual?.motivo ?? '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const guardar = async (n: number) => {
    if (!Number.isFinite(n) || n < 0) return setError('Escribe un monto válido');
    if (n > 0 && motivo.trim().length < 3) return setError('Indica el motivo del ajuste');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/contabilidad/ajustes/vnr-manual/${producto.productoId}`, { monto: n, motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Ajuste manual: ${producto.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); void guardar(leerMonto(valor)); }}>
        <p className="tenue chico">Se suma al objetivo de la estimación de VNR. Úsalo para productos obsoletos, dañados o sin rotación. Un monto 0 lo elimina.</p>
        <Campo etiqueta="Monto del ajuste ($)" valor={valor} alCambiar={setValor} inputMode="numeric" required />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} maxLength={300} placeholder="Ej.: modelo descontinuado, se venderá con descuento" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          {producto.manual && <button type="button" className="boton peligro" onClick={() => void guardar(0)} disabled={enviando}>Quitar ajuste</button>}
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- vacaciones */

const nombreMes = (periodo: string) => {
  const [a, m] = periodo.split('-').map(Number);
  return nombrePeriodo(a, m).toLowerCase();
};

function DetalleVacaciones({ periodo, detalle, editable, alCambiar }: { periodo: string; detalle: TipoDetalleVacaciones; editable: boolean; alCambiar(): Promise<void> }) {
  const [cargando, setCargando] = useState(false);
  const trabajadores = detalle.trabajadores ?? [];
  return (
    <>
      <p className="tenue chico">
        Hasta la integración con RRHH (C6), la base se ingresa a mano: los días de vacaciones pendientes de cada trabajador y su remuneración diaria, o un monto total.
      </p>
      {!detalle.periodoBase ? (
        <p className="vacio tenue">No hay base de vacaciones cargada.</p>
      ) : (
        <>
          <p className="chico">Base de {nombreMes(detalle.periodoBase)}{detalle.nota ? ` · ${detalle.nota}` : ''}</p>
          {trabajadores.length > 0 ? (
            <div className="tabla-desplazable">
              <table className="tabla compacta tabla-ajuste">
                <thead><tr><th>Trabajador</th><th className="numero">Días pendientes</th><th className="numero">Remuneración diaria</th><th className="numero">Provisión</th></tr></thead>
                <tbody>
                  {trabajadores.map((t, i) => (
                    <tr key={`${t.nombre}-${i}`}>
                      <td>{t.nombre}</td>
                      <td className="numero">{t.diasPendientes.toLocaleString('es-CL')}</td>
                      <td className="numero">{monto(t.remuneracionDiaria)}</td>
                      <td className="numero">{monto(t.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="chico">Monto total: <strong>{monto(detalle.montoTotal)}</strong></p>
          )}
        </>
      )}
      {editable && !cargando && (
        <div><button type="button" className="boton secundario chico" onClick={() => setCargando(true)}>
          {detalle.periodoBase === periodo ? 'Editar' : 'Cargar'} la base de {nombreMes(periodo)}
        </button></div>
      )}
      {cargando && <FormVacaciones periodo={periodo} alCerrar={() => setCargando(false)} alListo={alCambiar} />}
    </>
  );
}

interface FilaTrabajador {
  nombre: string;
  dias: string;
  diaria: string;
}
const filaVacia = (): FilaTrabajador => ({ nombre: '', dias: '', diaria: '' });

function FormVacaciones({ periodo, alCerrar, alListo }: { periodo: string; alCerrar(): void; alListo(): Promise<void> }) {
  const qc = useQueryClient();
  const consulta = useQuery({
    queryKey: ['contabilidad', 'ajustes-vacaciones', periodo],
    queryFn: async () => (await api.get<BaseVacaciones>(`/contabilidad/ajustes/vacaciones/${periodo}`)).data,
  });
  const [modo, setModo] = useState<'detalle' | 'total'>('detalle');
  const [filas, setFilas] = useState<FilaTrabajador[]>([filaVacia()]);
  const [total, setTotal] = useState('');
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  // Parte de la base del período; si no tiene, de la última anterior, para no tipear todo de nuevo.
  useEffect(() => {
    const b = consulta.data?.base ?? consulta.data?.usada;
    if (!b) return;
    if (b.trabajadores?.length) {
      setModo('detalle');
      setFilas(b.trabajadores.map((t) => ({ nombre: t.nombre, dias: textoDecimal(t.diasPendientes), diaria: String(t.remuneracionDiaria) })));
    } else if (b.montoTotal !== null) {
      setModo('total');
      setTotal(String(b.montoTotal));
    }
    setNota(b.nota ?? '');
  }, [consulta.data]);

  const cambiarFila = (i: number, p: Partial<FilaTrabajador>) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, ...p } : f)));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    let cuerpo: { trabajadores?: TrabajadorVacaciones[]; montoTotal?: number; nota?: string };
    if (modo === 'detalle') {
      const usadas = filas.filter((f) => f.nombre.trim() || f.dias.trim() || f.diaria.trim());
      if (!usadas.length) return setError('Agrega al menos un trabajador');
      const trabajadores: TrabajadorVacaciones[] = [];
      for (const f of usadas) {
        const diasPendientes = leerDecimal(f.dias);
        const remuneracionDiaria = leerMonto(f.diaria);
        if (!f.nombre.trim()) return setError('Cada trabajador necesita un nombre');
        if (!Number.isFinite(diasPendientes) || diasPendientes < 0) return setError(`${f.nombre}: revisa los días pendientes`);
        if (!Number.isFinite(remuneracionDiaria) || remuneracionDiaria < 0) return setError(`${f.nombre}: revisa la remuneración diaria`);
        trabajadores.push({ nombre: f.nombre.trim(), diasPendientes, remuneracionDiaria });
      }
      cuerpo = { trabajadores };
    } else {
      const montoTotal = leerMonto(total);
      if (!Number.isFinite(montoTotal) || montoTotal < 0) return setError('Escribe un monto total válido');
      cuerpo = { montoTotal };
    }
    if (nota.trim()) cuerpo.nota = nota.trim();
    setError('');
    setEnviando(true);
    try {
      await api.put(`/contabilidad/ajustes/vacaciones/${periodo}`, cuerpo);
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes-vacaciones'] });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  const totalDetalle = filas.reduce((s, f) => {
    const d = leerDecimal(f.dias);
    const r = leerMonto(f.diaria);
    return s + (Number.isFinite(d) && Number.isFinite(r) ? Math.round(d * r) : 0);
  }, 0);
  const desdeAnterior = !consulta.data?.base && consulta.data?.usada;

  return (
    <form className="formulario tarjeta" onSubmit={enviar}>
      <h3>Base de vacaciones de {nombreMes(periodo)}</h3>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}
      {desdeAnterior && <p className="tenue chico">Se parte de la base de {nombreMes(consulta.data!.usada!.periodo)}: actualiza los días y remuneraciones.</p>}
      <div className="segmentos" role="radiogroup" aria-label="Forma de la base">
        <button type="button" role="radio" aria-checked={modo === 'detalle'} className={modo === 'detalle' ? 'activo' : ''} onClick={() => setModo('detalle')}>Por trabajador</button>
        <button type="button" role="radio" aria-checked={modo === 'total'} className={modo === 'total' ? 'activo' : ''} onClick={() => setModo('total')}>Monto total</button>
      </div>
      {modo === 'detalle' ? (
        <>
          {filas.map((f, i) => (
            <div key={i} className="trabajador-base">
              <Campo etiqueta="Trabajador" valor={f.nombre} alCambiar={(nombre) => cambiarFila(i, { nombre })} maxLength={120} />
              <Campo etiqueta="Días pendientes" valor={f.dias} alCambiar={(dias) => cambiarFila(i, { dias })} inputMode="decimal" />
              <Campo etiqueta="Remuneración diaria ($)" valor={f.diaria} alCambiar={(diaria) => cambiarFila(i, { diaria })} inputMode="numeric" />
              <button type="button" className="boton fantasma chico" onClick={() => setFilas((fs) => (fs.length > 1 ? fs.filter((_, j) => j !== i) : [filaVacia()]))} aria-label={`Quitar la fila ${i + 1}`}>
                Quitar
              </button>
            </div>
          ))}
          <div className="acciones-linea">
            <button type="button" className="boton secundario chico" onClick={() => setFilas((fs) => [...fs, filaVacia()])}>Agregar trabajador</button>
            <span className="tenue chico">Provisión: {monto(totalDetalle)}</span>
          </div>
        </>
      ) : (
        <Campo etiqueta="Monto total de la provisión ($)" valor={total} alCambiar={setTotal} inputMode="numeric" required />
      )}
      <Campo etiqueta="Nota" valor={nota} alCambiar={setNota} maxLength={300} placeholder="Ej.: según planilla de vacaciones de RR. HH." />
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario" disabled={enviando || consulta.isLoading}>{enviando ? 'Guardando…' : 'Guardar la base'}</button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- ingresos diferidos */

function DetalleIngresos({ detalle }: { detalle: DetalleIngresosDiferidos }) {
  const ingresos = detalle.ingresos;
  return (
    <>
      <p className="tenue chico">
        Reconoce como ingreso lo que corresponde al mes de cada anticipo o tarjeta de regalo. Es la única excepción a «solo IFRS»: va en ambos libros, porque el ingreso se
        devenga igual en los dos; valídalo con tu contador. <Link to="/contabilidad/ingresos-diferidos">Administrar ingresos diferidos</Link>
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr><th>Ingreso diferido</th><th className="numero">Monto</th><th className="numero">Reconocido</th><th className="numero">A reconocer hasta el mes</th><th className="numero">En este período</th></tr>
          </thead>
          <tbody>
            {ingresos.length === 0 && <tr><td colSpan={5} className="tenue centrado">No hay ingresos diferidos vigentes.</td></tr>}
            {ingresos.map((i) => (
              <tr key={i.id}>
                <td>{i.descripcion}{i.cliente && <span className="tenue chico"> · {i.cliente.razonSocial}</span>}</td>
                <td className="numero">{monto(i.monto)}</td>
                <td className="numero">{monto(i.reconocido)}</td>
                <td className="numero">{monto(i.reconocerHasta)}</td>
                <td className="numero">{monto(i.reconocerEnPeriodo)}</td>
              </tr>
            ))}
          </tbody>
          {ingresos.length > 0 && <tfoot><tr><th colSpan={4}>Total a reconocer</th><th className="numero">{monto(detalle.totalReconocer)}</th></tr></tfoot>}
        </table>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- impuestos diferidos */

function TablaDiferencias({ detalle }: { detalle: DetalleImpuestosDiferidos }) {
  const diferencias = detalle.diferencias;
  return (
    <div className="tabla-desplazable">
      <table className="tabla compacta tabla-ajuste">
        <thead>
          <tr>
            <th>Cuenta</th><th className="numero">Base IFRS</th><th className="numero">Base tributaria</th><th className="numero">Diferencia</th><th className="numero">Tasa</th>
            <th>Genera</th><th className="numero">Impuesto diferido</th>
          </tr>
        </thead>
        <tbody>
          {diferencias.length === 0 && <tr><td colSpan={7} className="tenue centrado">No hay diferencias temporarias a la fecha.</td></tr>}
          {diferencias.map((x) => (
            <tr key={x.cuenta.id}>
              <td><span className="codigo-cuenta">{x.cuenta.codigo}</span> {x.cuenta.nombre}</td>
              <td className="numero">{monto(x.baseIfrs)}</td>
              <td className="numero">{monto(x.baseTributaria)}</td>
              <td className="numero">{monto(x.diferencia)}</td>
              <td className="numero">{porcentaje(x.tasa)}</td>
              <td>{x.activoPasivo === 'activo' ? 'Activo' : 'Pasivo'}</td>
              <td className="numero">{monto(x.monto)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th colSpan={6}>Activo por impuestos diferidos (saldo actual {monto(detalle.saldoActivo)})</th><th className="numero">{monto(detalle.objetivoActivo)}</th></tr>
          <tr><th colSpan={6}>Pasivo por impuestos diferidos (saldo actual {monto(detalle.saldoPasivo)})</th><th className="numero">{monto(detalle.objetivoPasivo)}</th></tr>
        </tfoot>
      </table>
    </div>
  );
}

function DetalleImpuestos({ detalle, tasaEfectiva: t }: { detalle: DetalleImpuestosDiferidos; tasaEfectiva: TasaEfectiva | undefined }) {
  return (
    <>
      <p className="tenue chico">
        Diferencia entre el saldo IFRS y el tributario de cada cuenta de balance, por la tasa del impuesto a la renta ({porcentaje(detalle.tasa)}). Se calcula después de los
        otros ajustes del mes{detalle.incluyePendientes ? ', suponiendo registrados los que siguen pendientes' : ''}. El activo y el pasivo se presentan sin compensar.
      </p>
      <TablaDiferencias detalle={detalle} />
      {t && <ConciliacionTasa t={t} />}
    </>
  );
}

function ConciliacionTasa({ t }: { t: TasaEfectiva }) {
  return (
    <div className="tabla-desplazable">
      <table className="tabla compacta tabla-ajuste">
        <thead>
          <tr><th>Conciliación de la tasa efectiva, del {fechaDia(t.desde)} al {fechaDia(t.hasta)} (informativa)</th><th className="numero">Monto</th></tr>
        </thead>
        <tbody>
          <tr><td>Resultado antes de impuestos (IFRS)</td><td className="numero">{monto(t.resultadoAntesImpuestos)}</td></tr>
          <tr><td>Impuesto teórico a la tasa legal ({porcentaje(t.tasaLegalPct)})</td><td className="numero">{monto(t.impuestoTeorico)}</td></tr>
          <tr><td>Gasto (ingreso) por impuestos diferidos registrado</td><td className="numero">{monto(t.impuestoDiferido)}</td></tr>
          <tr><td>Impuesto corriente</td><td className="numero">{t.impuestoCorriente === null ? <span className="tenue">{t.impuestoCorrienteEstado || 'pendiente (C9)'}</span> : monto(t.impuestoCorriente)}</td></tr>
          <tr><td>Diferencia (teórico − registrado)</td><td className="numero">{monto(t.diferencia)}</td></tr>
          <tr className="fila-calculada"><td>Tasa efectiva</td><td className="numero">{porcentaje(t.tasaEfectivaPct)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}
