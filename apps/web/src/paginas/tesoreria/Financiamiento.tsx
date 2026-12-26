import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { CampoTipoCambio } from '../monedas/comun';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { aEntero, SelectorCuentaTesoreria } from './comun';
import { BANCOS, ESTADOS_FINANCIAMIENTO, nombreBanco, tablaDe, TIPOS_INVERSION, type Credito, type CreditoDetalle, type Cuota, type Inversion, type MonedaCredito } from './tipos';

const numeroDecimal = (t: string) => Number(t.replace(',', '.')) || 0;

/** Créditos bancarios con su tabla de cuotas, e inversiones (depósitos a plazo y fondos mutuos). */
export default function Financiamiento() {
  const { puede } = useAuth();
  const gestionar = puede('tesoreria.gestionar');
  const qc = useQueryClient();
  const creditos = useQuery({ queryKey: ['tesoreria', 'creditos'], queryFn: async () => (await api.get<{ datos: Credito[] }>('/tesoreria/creditos')).data.datos });
  const inversiones = useQuery({ queryKey: ['tesoreria', 'inversiones'], queryFn: async () => (await api.get<{ datos: Inversion[] }>('/tesoreria/inversiones')).data.datos });
  const [abierto, setAbierto] = useState<string | null>(null);
  const [dialogo, setDialogo] = useState<null | 'credito' | 'inversion' | { rescatar: Inversion }>(null);
  const refrescar = () => qc.invalidateQueries({ queryKey: ['tesoreria'] });
  const listo = async () => {
    setDialogo(null);
    await refrescar();
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
        <h1>Créditos e inversiones</h1>
        <p className="tenue">Préstamos bancarios con su tabla de cuotas (sistema francés: cuota fija) y el dinero invertido en depósitos a plazo o fondos mutuos.</p>
      </header>
      {(creditos.error || inversiones.error) && <Aviso tipo="error">{mensajeError(creditos.error || inversiones.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <h2>Créditos bancarios</h2>
          {gestionar && <button className="boton primario chico" onClick={() => setDialogo('credito')}><IconoMas tam={14} /> Nuevo crédito</button>}
        </div>
        {creditos.data && creditos.data.length === 0 ? (
          <p className="vacio tenue">No hay créditos registrados.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Crédito</th><th scope="col" className="numero">Capital</th><th scope="col" className="numero solo-escritorio">Tasa mensual</th><th scope="col" className="numero">Cuotas</th><th scope="col">Estado</th><th /></tr></thead>
            <tbody>
              {creditos.data?.map((c) => {
                const e = ESTADOS_FINANCIAMIENTO[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
                const verCuotas = abierto === c.id;
                return [
                  <tr key={c.id}>
                    <td>
                      <strong>{nombreBanco(c.banco) || 'Crédito'}{c.numero ? ` N° ${c.numero}` : ''}</strong>
                      {!esPesos(c.moneda) && <> <span className="insignia neutra">{siglaMoneda(c.moneda)}</span></>}
                      <div className="tenue chico">Desde el {fechaDia(c.fechaInicio)} · paga el día {c.diaPago}{c.cuentaTesoreria ? ` · ${c.cuentaTesoreria.nombre}` : ''}</div>
                    </td>
                    {esPesos(c.moneda) ? (
                      <td className="numero">
                        {formatearPesos(c.capital)}
                        {c.saldoCapital !== undefined && c.estado === 'vigente' && <div className="tenue chico">Saldo {formatearPesos(c.saldoCapital)}</div>}
                      </td>
                    ) : (
                      <td className="numero">
                        {formatearMoneda(c.capitalOrigen ?? 0, c.moneda)}
                        <div className="tenue chico">{formatearPesos(c.capital)}{c.tipoCambio ? ` a ${textoTipoCambio(c.tipoCambio)}` : ''}</div>
                        {c.estado === 'vigente' && c.saldoCapitalOrigen != null && (
                          <div className="tenue chico">Saldo {formatearMoneda(c.saldoCapitalOrigen, c.moneda)}{c.saldoCapital !== undefined ? ` · ${formatearPesos(c.saldoCapital)}` : ''}</div>
                        )}
                      </td>
                    )}
                    <td className="numero solo-escritorio">{c.tasaMensual.toLocaleString('es-CL')} %</td>
                    <td className="numero">{c.cuotasPagadas !== undefined ? `${c.cuotasPagadas} de ${c.cuotas}` : c.cuotas}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    <td className="numero"><button className="boton fantasma chico" aria-expanded={verCuotas} onClick={() => setAbierto(verCuotas ? null : c.id)}>{verCuotas ? 'Ocultar cuotas' : 'Ver cuotas'}</button></td>
                  </tr>,
                  verCuotas && (
                    <tr key={`${c.id}-cuotas`} className="fila-detalle">
                      <td colSpan={6}><TablaCuotas creditoId={c.id} moneda={c.moneda ?? 'CLP'} gestionar={gestionar && c.estado === 'vigente'} alPagar={refrescar} /></td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <h2>Inversiones</h2>
          {gestionar && <button className="boton primario chico" onClick={() => setDialogo('inversion')}><IconoMas tam={14} /> Nueva inversión</button>}
        </div>
        {inversiones.data && inversiones.data.length === 0 ? (
          <p className="vacio tenue">No hay inversiones registradas.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Inversión</th><th scope="col" className="numero">Monto</th><th scope="col">Vence</th><th scope="col" className="numero">Al vencer</th><th scope="col">Estado</th><th /></tr></thead>
            <tbody>
              {inversiones.data?.map((i) => {
                const e = ESTADOS_FINANCIAMIENTO[i.estado] ?? { texto: i.estado, tono: 'neutra' as const };
                return (
                  <tr key={i.id}>
                    <td>
                      <strong>{TIPOS_INVERSION[i.tipo] ?? i.tipo}</strong> · {i.institucion}
                      <div className="tenue chico">Desde el {fechaDia(i.fechaInicio)}{i.tasaPeriodo ? ` · tasa ${i.tasaPeriodo.toLocaleString('es-CL')} %` : ''}</div>
                    </td>
                    <td className="numero">{formatearPesos(i.monto)}</td>
                    <td>{i.fechaVencimiento ? fechaDia(i.fechaVencimiento) : <span className="tenue">Sin plazo</span>}</td>
                    <td className="numero">{i.montoAlVencer ? formatearPesos(i.montoAlVencer) : '—'}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    <td className="numero">{gestionar && i.estado === 'vigente' && <button className="boton secundario chico" onClick={() => setDialogo({ rescatar: i })}>Rescatar</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {dialogo === 'credito' && <NuevoCredito alCerrar={() => setDialogo(null)} alGuardar={listo} />}
      {dialogo === 'inversion' && <NuevaInversion alCerrar={() => setDialogo(null)} alGuardar={listo} />}
      {dialogo && typeof dialogo === 'object' && <Rescatar inversion={dialogo.rescatar} alCerrar={() => setDialogo(null)} alGuardar={listo} />}
    </div>
  );
}

function TablaCuotas({ creditoId, moneda, gestionar, alPagar }: { creditoId: string; moneda: MonedaCredito; gestionar: boolean; alPagar(): Promise<void> }) {
  const enOrigen = !esPesos(moneda);
  const [pagandoOrigen, setPagandoOrigen] = useState<Cuota | null>(null);
  const { confirmar } = useConfirmar();
  const detalle = useQuery({ queryKey: ['tesoreria', 'credito', creditoId], queryFn: async () => (await api.get<CreditoDetalle>(`/tesoreria/creditos/${creditoId}`)).data });
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [pagando, setPagando] = useState<number | null>(null);
  if (detalle.error) return <Aviso tipo="error">{mensajeError(detalle.error)}</Aviso>;
  if (!detalle.data) return <p className="tenue">Cargando cuotas…</p>;
  const cuotas = tablaDe(detalle.data);
  const proxima = cuotas.find((q) => !q.pagadaEn)?.numero;

  const pagar = async (n: number, monto: number) => {
    if (enOrigen) return setPagandoOrigen(cuotas.find((q) => q.numero === n) ?? null);
    if (!(await confirmar({ titulo: `¿Registrar el pago de la cuota ${n}?`, detalle: `Son ${formatearPesos(monto)}, con fecha ${fechaDia(fecha)}.`, accion: 'Registrar pago' }))) return;
    setError('');
    setPagando(n);
    try {
      await api.post(`/tesoreria/creditos/${creditoId}/cuotas/${n}/pagar`, { fecha });
      await alPagar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setPagando(null);
    }
  };

  return (
    <div className="tabla-cuotas">
      {gestionar && proxima !== undefined && (
        <label className="filtro-fecha"><span>Fecha de pago</span><input type="date" value={fecha} max={hoy()} onChange={(e) => e.target.value && setFecha(e.target.value)} /></label>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <table className="tabla compacta">
        <thead>
          <tr>
            <th scope="col" className="numero">N°</th><th scope="col">Vence</th>
            <th scope="col" className="numero">Capital{enOrigen ? ` (${siglaMoneda(moneda)})` : ''}</th>
            <th scope="col" className="numero">Interés{enOrigen ? ` (${siglaMoneda(moneda)})` : ''}</th>
            <th scope="col" className="numero">Cuota{enOrigen ? ` (${siglaMoneda(moneda)})` : ''}</th>
            {enOrigen && <th scope="col" className="numero">En pesos</th>}
            <th scope="col">Pagada</th>
          </tr>
        </thead>
        <tbody>
          {cuotas.map((q) => (
            <tr key={q.numero}>
              <td className="numero">{q.numero}</td>
              <td className={!q.pagadaEn && q.vencimiento < hoy() ? 'texto-peligro' : undefined}>{fechaDia(q.vencimiento)}</td>
              {enOrigen ? (
                <>
                  <td className="numero">{formatearMoneda(q.capitalOrigen ?? 0, moneda)}</td>
                  <td className="numero">{formatearMoneda(q.interesOrigen ?? 0, moneda)}</td>
                  <td className="numero"><strong>{formatearMoneda(q.cuotaOrigen ?? 0, moneda)}</strong></td>
                  <td className="numero">
                    {formatearPesos(q.cuota)}
                    <div className="tenue chico">
                      {q.pagadaEn ? (q.tipoCambio ? `a ${textoTipoCambio(q.tipoCambio)}` : '') : 'estimado'}
                      {q.reajuste ? ` · ${moneda === 'CLF' ? 'reajuste' : 'dif. de cambio'} ${formatearPesos(q.reajuste)}` : ''}
                    </div>
                  </td>
                </>
              ) : (
                <>
                  <td className="numero">{formatearPesos(q.capital)}</td>
                  <td className="numero">{formatearPesos(q.interes)}</td>
                  <td className="numero"><strong>{formatearPesos(q.cuota)}</strong></td>
                </>
              )}
              <td>
                {q.pagadaEn ? (
                  <>
                    <span className="insignia exito">{fechaDia(q.pagadaEn.slice(0, 10))}</span>
                    {q.pagoAsientoId && <> <Link to={`/contabilidad/asientos/${q.pagoAsientoId}`} className="chico">asiento</Link></>}
                  </>
                ) : gestionar && q.numero === proxima ? (
                  <button className="boton primario chico" onClick={() => pagar(q.numero, q.cuota)} disabled={pagando !== null}>{pagando === q.numero ? 'Pagando…' : 'Pagar cuota'}</button>
                ) : (
                  <span className="tenue">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {enOrigen ? (
            <tr>
              <th scope="row" colSpan={2}>Total</th>
              <th role="cell" className="numero">{formatearMoneda(cuotas.reduce((t, q) => t + (q.capitalOrigen ?? 0), 0), moneda)}</th>
              <th role="cell" className="numero">{formatearMoneda(cuotas.reduce((t, q) => t + (q.interesOrigen ?? 0), 0), moneda)}</th>
              <th role="cell" className="numero">{formatearMoneda(cuotas.reduce((t, q) => t + (q.cuotaOrigen ?? 0), 0), moneda)}</th>
              <th />
              <th />
            </tr>
          ) : (
            <tr>
              <th scope="row" colSpan={2}>Total</th>
              <th role="cell" className="numero">{formatearPesos(cuotas.reduce((t, q) => t + q.capital, 0))}</th>
              <th role="cell" className="numero">{formatearPesos(cuotas.reduce((t, q) => t + q.interes, 0))}</th>
              <th role="cell" className="numero">{formatearPesos(cuotas.reduce((t, q) => t + q.cuota, 0))}</th>
              <th />
            </tr>
          )}
        </tfoot>
      </table>
      {pagandoOrigen && (
        <DialogoPagoCuota
          creditoId={creditoId}
          cuota={pagandoOrigen}
          moneda={moneda}
          fecha={fecha}
          alCerrar={() => setPagandoOrigen(null)}
          alPagar={async () => {
            setPagandoOrigen(null);
            await alPagar();
          }}
        />
      )}
    </div>
  );
}

/** Cuota fija del sistema francés, solo para mostrar una estimación antes de guardar. */
function cuotaFrancesa(capital: number, tasaMensual: number, n: number) {
  if (!capital || !n) return 0;
  const i = tasaMensual / 100;
  return Math.round(i === 0 ? capital / n : (capital * i) / (1 - (1 + i) ** -n));
}

/** Cuota fija en la moneda del crédito (UF o dólares), con 4 decimales. */
function cuotaFrancesaOrigen(capital: number, tasaMensual: number, n: number) {
  if (!capital || !n) return 0;
  const i = tasaMensual / 100;
  const c = i === 0 ? capital / n : (capital * i) / (1 - (1 + i) ** -n);
  return Math.round(c * 10_000) / 10_000;
}

/** Pago de una cuota en UF o dólares: se paga en pesos al valor del día; la diferencia del capital va a reajuste o diferencia de cambio. */
function DialogoPagoCuota({ creditoId, cuota, moneda, fecha: fechaInicial, alCerrar, alPagar }: {
  creditoId: string; cuota: Cuota; moneda: MonedaCredito; fecha: string; alCerrar(): void; alPagar(): Promise<void>;
}) {
  const [fecha, setFecha] = useState(fechaInicial);
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const cuotaOrigen = cuota.cuotaOrigen ?? 0;
  const pesos = tipoCambio > 0 ? aPesos(cuotaOrigen, tipoCambio) : null;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!(tipoCambio > 0)) return setError('Indica el valor del día de pago');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/tesoreria/creditos/${creditoId}/cuotas/${cuota.numero}/pagar`, { fecha, tipoCambio });
      await alPagar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Pagar la cuota ${cuota.numero}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          Cuota de <strong>{formatearMoneda(cuotaOrigen, moneda)}</strong> (capital {formatearMoneda(cuota.capitalOrigen ?? 0, moneda)} e interés{' '}
          {formatearMoneda(cuota.interesOrigen ?? 0, moneda)}), que vence el {fechaDia(cuota.vencimiento)}.
        </p>
        <Campo etiqueta="Fecha de pago" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        <CampoTipoCambio moneda={moneda} fecha={fecha} etiqueta="Valor del día" alCambiar={setTipoCambio} />
        <dl className="totales">
          <dt><strong>Se paga en pesos</strong></dt>
          <dd><strong>{pesos === null ? <span className="tenue">Falta el valor del día</span> : formatearPesos(pesos)}</strong></dd>
        </dl>
        <p className="tenue chico">
          El capital se rebaja a su valor registrado en pesos; la diferencia con el valor del día va a {moneda === 'CLF' ? 'resultado por unidades de reajuste' : 'diferencia de cambio'}. El interés
          va en pesos al valor del día.
        </p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Pagando…' : 'Pagar cuota'}</button>
        </div>
      </form>
    </Modal>
  );
}

function NuevoCredito({ alCerrar, alGuardar }: { alCerrar(): void; alGuardar(): Promise<void> }) {
  const [cuentaId, setCuentaId] = useState('');
  const [banco, setBanco] = useState('');
  const [numero, setNumero] = useState('');
  const [capital, setCapital] = useState('');
  const [tasa, setTasa] = useState('');
  const [cuotas, setCuotas] = useState('12');
  const [fechaInicio, setFechaInicio] = useState(hoy());
  const [diaPago, setDiaPago] = useState('5');
  const [moneda, setMoneda] = useState<MonedaCredito>('CLP');
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enOrigen = !esPesos(moneda);
  const capitalOrigen = leerDecimalMoneda(capital);
  const estimada = cuotaFrancesa(aEntero(capital), numeroDecimal(tasa), Number(cuotas) || 0);
  const estimadaOrigen = enOrigen && capitalOrigen > 0 ? cuotaFrancesaOrigen(capitalOrigen, numeroDecimal(tasa), Number(cuotas) || 0) : 0;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post('/tesoreria/creditos', {
        cuentaTesoreriaId: cuentaId,
        banco,
        numero: numero.trim(),
        capital: enOrigen ? capitalOrigen : aEntero(capital),
        ...(enOrigen ? { moneda, tipoCambio: tipoCambio > 0 ? tipoCambio : undefined } : {}),
        tasaMensual: numeroDecimal(tasa),
        cuotas: Number(cuotas),
        fechaInicio,
        diaPago: Number(diaPago),
      });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nuevo crédito bancario" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue chico">Se registra el abono del préstamo en la cuenta elegida y se genera la tabla de cuotas.</p>
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Banco</span>
            <select value={banco} onChange={(e) => setBanco(e.target.value)} required>
              <option value="" disabled>Elige el banco…</option>
              {Object.entries(BANCOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <Campo etiqueta="N° de operación" valor={numero} alCambiar={setNumero} required maxLength={40} />
          <SelectorCuentaTesoreria etiqueta="Se abona en" valor={cuentaId} alCambiar={setCuentaId} />
          <label className="campo">
            <span className="etiqueta">Moneda del crédito</span>
            <select value={moneda} onChange={(e) => setMoneda(e.target.value as MonedaCredito)}>
              <option value="CLP">Pesos</option>
              <option value="CLF">Unidad de fomento (UF)</option>
              <option value="USD">Dólares</option>
            </select>
            {enOrigen && <small className="campo-ayuda">La tabla de cuotas se calcula en {siglaMoneda(moneda)}; cada cuota se paga en pesos al valor del día de pago.</small>}
          </label>
          {enOrigen ? (
            <Campo etiqueta={`Capital (${siglaMoneda(moneda)})`} inputMode="decimal" valor={capital} alCambiar={setCapital} required
              ayuda={tipoCambio > 0 && capitalOrigen > 0 ? `Se abonan ${formatearPesos(aPesos(capitalOrigen, tipoCambio))} al valor del desembolso` : undefined} />
          ) : (
            <Campo etiqueta="Capital" inputMode="numeric" valor={capital} alCambiar={setCapital} required />
          )}
          {enOrigen && <CampoTipoCambio moneda={moneda} fecha={fechaInicio} etiqueta="Valor al desembolso" alCambiar={setTipoCambio} />}
          <Campo etiqueta="Tasa de interés mensual (%)" inputMode="decimal" valor={tasa} alCambiar={setTasa} required placeholder="1,2" />
          <Campo etiqueta="Número de cuotas" type="number" min={1} max={360} valor={cuotas} alCambiar={setCuotas} required />
          <Campo etiqueta="Fecha del préstamo" type="date" valor={fechaInicio} alCambiar={setFechaInicio} required />
          <Campo etiqueta="Día de pago de cada mes" type="number" min={1} max={28} valor={diaPago} alCambiar={setDiaPago} required />
        </div>
        {!enOrigen && estimada > 0 && <p className="tenue">Cuota estimada: <strong>{formatearPesos(estimada)}</strong> al mes.</p>}
        {enOrigen && estimadaOrigen > 0 && (
          <p className="tenue">
            Cuota estimada: <strong>{formatearMoneda(estimadaOrigen, moneda)}</strong> al mes
            {tipoCambio > 0 ? ` (hoy, unos ${formatearPesos(aPesos(estimadaOrigen, tipoCambio))})` : ''}.
          </p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar crédito</button>
        </div>
      </form>
    </Modal>
  );
}

function NuevaInversion({ alCerrar, alGuardar }: { alCerrar(): void; alGuardar(): Promise<void> }) {
  const [cuentaId, setCuentaId] = useState('');
  const [tipo, setTipo] = useState<'deposito_plazo' | 'fondo_mutuo'>('deposito_plazo');
  const [institucion, setInstitucion] = useState('');
  const [monto, setMonto] = useState('');
  const [tasa, setTasa] = useState('');
  const [fechaInicio, setFechaInicio] = useState(hoy());
  const [fechaVencimiento, setFechaVencimiento] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post('/tesoreria/inversiones', {
        cuentaTesoreriaId: cuentaId,
        tipo,
        institucion: institucion.trim(),
        monto: aEntero(monto),
        tasaPeriodo: tasa ? numeroDecimal(tasa) : undefined,
        fechaInicio,
        fechaVencimiento: fechaVencimiento || undefined,
      });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva inversión" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Tipo</span>
            <select value={tipo} onChange={(e) => setTipo(e.target.value as typeof tipo)}>
              {Object.entries(TIPOS_INVERSION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <Campo etiqueta="Institución" valor={institucion} alCambiar={setInstitucion} required maxLength={80} placeholder="BancoEstado" />
          <SelectorCuentaTesoreria etiqueta="Sale desde" valor={cuentaId} alCambiar={setCuentaId} />
          <Campo etiqueta="Monto invertido" inputMode="numeric" valor={monto} alCambiar={setMonto} required />
          <Campo etiqueta="Tasa del período (%)" inputMode="decimal" valor={tasa} alCambiar={setTasa} required={tipo === 'deposito_plazo'} ayuda={tipo === 'deposito_plazo' ? 'La tasa por todo el plazo, no anual' : 'Opcional'} />
          <Campo etiqueta="Fecha de inicio" type="date" valor={fechaInicio} alCambiar={setFechaInicio} required />
          <Campo etiqueta={tipo === 'deposito_plazo' ? 'Fecha de vencimiento' : 'Fecha de vencimiento (opcional)'} type="date" min={fechaInicio} valor={fechaVencimiento} alCambiar={setFechaVencimiento} required={tipo === 'deposito_plazo'} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar inversión</button>
        </div>
      </form>
    </Modal>
  );
}

function Rescatar({ inversion, alCerrar, alGuardar }: { inversion: Inversion; alCerrar(): void; alGuardar(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [monto, setMonto] = useState(String(inversion.montoAlVencer ?? inversion.monto));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const recibido = aEntero(monto);
  const interes = recibido - inversion.monto;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/tesoreria/inversiones/${inversion.id}/rescatar`, { fecha, montoRecibido: recibido });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Rescatar ${TIPOS_INVERSION[inversion.tipo] ?? 'inversión'}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue">{inversion.institucion} · invertido {formatearPesos(inversion.monto)}</p>
        <Campo etiqueta="Fecha del rescate" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        <Campo etiqueta="Monto recibido en el banco" inputMode="numeric" valor={monto} alCambiar={setMonto} required
          ayuda={recibido > 0 ? (interes >= 0 ? `Ganancia: ${formatearPesos(interes)}` : `Pérdida: ${formatearPesos(-interes)}`) : undefined} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar rescate</button>
        </div>
      </form>
    </Modal>
  );
}
