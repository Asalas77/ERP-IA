import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { BotonRelacionados } from '../../componentes/Relacionados';
import { useConfirmar } from '../../componentes/Confirmar';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { AvisoPorAprobar, EnEspera } from '../aprobaciones/piezas';
import { type Aprobacion, porAprobarDe } from '../aprobaciones/tipos';
import { CampoTipoCambio } from '../monedas/comun';
import { SelectorCuentaTesoreria } from '../tesoreria/comun';
import Modal from '../../componentes/Modal';
import { DialogoAnticipo, refrescarPagos, SaldoConProveedor } from './AnticiposProveedor';
import { hoy, identificacionProveedor, MEDIOS_PAGO, nombreCompra, TRAMOS, type Compra, type CuentasPorPagar as TCuentas, type Pago, type ProveedorCorto } from './tipos';

/** Lo que se debe a proveedores, por antigüedad, y el registro de los pagos. */
export default function CuentasPorPagar() {
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const qc = useQueryClient();
  const [pagando, setPagando] = useState<ProveedorCorto | null>(null);
  const [anticipando, setAnticipando] = useState(false);
  const [saldoDe, setSaldoDe] = useState<ProveedorCorto | null>(null);
  const [error, setError] = useState('');
  // Un pago que quedó por aprobar no está en la lista de pagos ni rebaja la deuda: se dice aquí.
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const resumen = useQuery({ queryKey: ['cuentas-por-pagar'], queryFn: async () => (await api.get<TCuentas>('/cuentas-por-pagar')).data });
  const pagos = useQuery({ queryKey: ['pagos-proveedores'], queryFn: async () => (await api.get<Pago[]>('/pagos-proveedores', { params: { limite: 20 } })).data });

  const refrescar = () => refrescarPagos(qc);
  const alRegistrar = async (solicitud: Aprobacion | null) => {
    setPagando(null);
    setAnticipando(false);
    setPorAprobar(solicitud);
    await refrescar();
  };
  const anular = async (p: Pago) => {
    const motivo = await preguntar({
      titulo: `¿Anular el pago N° ${p.numero} de ${formatearPesos(p.monto)}?`, detalle: p.anticipo ? `Se quitan los ${formatearPesos(p.anticipo)} que dejó a tu favor${p.anticipo < p.monto ? ' y la deuda vuelve a quedar pendiente' : ''}.` : 'La deuda vuelve a quedar pendiente.', etiqueta: 'Motivo', accion: 'Anular pago', peligro: true,
    });
    if (!motivo) return;
    setError('');
    try {
      await api.post(`/pagos-proveedores/${p.id}/anular`, { motivo });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const r = resumen.data;
  const aFavor = r?.totales.saldoAFavor ?? 0;
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Cuentas por pagar</h1>
          <p className="tenue">Documentos aceptados con saldo. La retención de honorarios no se le paga al proveedor: va al SII en el F29.</p>
        </div>
        {puede('pagos.crear') && <button type="button" className="boton secundario" onClick={() => setAnticipando(true)}>Registrar anticipo</button>}
      </header>
      {(error || resumen.error) && <Aviso tipo="error">{error || mensajeError(resumen.error)}</Aviso>}
      {porAprobar && <AvisoPorAprobar aprobacion={porAprobar} />}

      {r && (
        <section className="tarjeta cifras cifras-4">
          <div className="cifra"><span className="tenue chico">Total por pagar</span><strong>{formatearPesos(r.totales.saldo)}</strong></div>
          <div className="cifra"><span className="tenue chico">Vencido</span><strong className={r.totales.vencido ? 'texto-peligro' : undefined}>{formatearPesos(r.totales.vencido)}</strong></div>
          <div className="cifra"><span className="tenue chico">Vence en 7 días</span><strong>{formatearPesos(r.totales.venceEstaSemana)}</strong></div>
          <div className="cifra"><span className="tenue chico">Anticipos sin usar</span><strong>{formatearPesos(aFavor)}</strong></div>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {r && r.proveedores.length === 0 ? (
          <p className="vacio tenue">No se debe nada a proveedores.</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead>
                <tr>
                  <th scope="col">Proveedor</th>
                  {TRAMOS.map((t) => <th scope="col" key={t.clave} className="numero solo-escritorio">{t.texto}</th>)}
                  <th scope="col" className="numero">Saldo</th>
                  {aFavor > 0 && <th scope="col" className="numero">A favor</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {r?.proveedores.map((p) => (
                  <tr key={p.proveedor.id}>
                    <td>
                      <strong>{p.proveedor.razonSocial}</strong>
                      <div className="tenue chico">{identificacionProveedor(p.proveedor)}{p.proximoVencimiento ? ` · próximo vencimiento ${fechaDia(p.proximoVencimiento)}` : ''}</div>
                    </td>
                    {TRAMOS.map((t) => (
                      <td key={t.clave} className={`numero solo-escritorio${t.clave !== 'porVencer' && p.tramos[t.clave] > 0 ? ' texto-peligro' : ''}`}>
                        {p.tramos[t.clave] ? formatearPesos(p.tramos[t.clave]) : <span className="tenue">—</span>}
                      </td>
                    ))}
                    <td className="numero">
                      <strong>{formatearPesos(p.saldo)}</strong>
                      {p.saldosOrigen?.map((o) => <div key={o.moneda} className="tenue chico">{formatearMoneda(o.saldo, o.moneda)}</div>)}
                    </td>
                    {aFavor > 0 && (
                      <td className="numero">
                        {p.saldoAFavor > 0 ? <button type="button" className="enlace-boton" aria-label={`Ver el saldo a favor con ${p.proveedor.razonSocial}`} onClick={() => setSaldoDe(p.proveedor)}>{formatearPesos(p.saldoAFavor)}</button> : <span className="tenue">—</span>}
                      </td>
                    )}
                    <td className="numero">{puede('pagos.crear') && p.saldo > 0 && <button className="boton secundario chico" onClick={() => setPagando(p.proveedor)}>Pagar</button>}</td>
                  </tr>
                ))}
              </tbody>
              {r && r.proveedores.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    {TRAMOS.map((t) => <th role="cell" key={t.clave} className="numero solo-escritorio">{formatearPesos(r.totales.tramos[t.clave])}</th>)}
                    <th role="cell" className="numero">{formatearPesos(r.totales.saldo)}</th>
                    {aFavor > 0 && <th role="cell" className="numero">{formatearPesos(aFavor)}</th>}
                    <th />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </section>

      <EnEspera tipo="pago_proveedor" titulo="Pagos por aprobar" />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado"><h2>Pagos recientes</h2></div>
        {pagos.data && pagos.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay pagos registrados.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Pago</th><th scope="col">Proveedor</th><th scope="col" className="numero">Monto</th><th /></tr></thead>
            <tbody>
              {pagos.data?.map((p) => (
                <tr key={p.id} className={p.estado === 'anulado' ? 'inactiva' : undefined}>
                  <td>
                    <strong>N° {p.numero}</strong> {p.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}
                    <div className="tenue chico">{fechaDia(p.fecha)} · {MEDIOS_PAGO[p.medio] ?? p.medio}{p.referencia ? ` · ${p.referencia}` : ''}</div>
                  </td>
                  <td>{p.proveedor.razonSocial}</td>
                  <td className="numero">
                    {formatearPesos(p.monto)}
                    {!esPesos(p.moneda) && p.montoOrigen != null && (
                      <div className="tenue chico">
                        {formatearMoneda(p.montoOrigen, p.moneda)}{p.tipoCambio ? ` a ${textoTipoCambio(p.tipoCambio)}` : ''}
                        {p.diferenciaCambio ? ` · ${p.diferenciaCambio > 0 ? 'pérdida' : 'ganancia'} ${formatearPesos(Math.abs(p.diferenciaCambio))}` : ''}
                      </div>
                    )}
                    {p.anticipo > 0 && <div className="tenue chico">{p.anticipo === p.monto ? 'Anticipo' : `${formatearPesos(p.anticipo)} de anticipo`}{p.ordenCompra ? `, orden N° ${p.ordenCompra.numero}` : ''}</div>}
                  </td>
                  <td className="numero">
                    <div className="acciones-fila">
                      <BotonRelacionados tipo="pago" id={p.id} />
                      {p.anticipo > 0 && p.estado === 'vigente' && <button type="button" className="boton fantasma chico" onClick={() => setSaldoDe(p.proveedor)}>Usos del anticipo</button>}
                      {p.estado === 'vigente' && puede('pagos.crear') && <button className="boton fantasma chico" onClick={() => anular(p)}>Anular</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {pagando && <DialogoPago proveedor={pagando} saldoAFavor={r?.proveedores.find((p) => p.proveedor.id === pagando.id)?.saldoAFavor ?? 0} alCerrar={() => setPagando(null)} alPagar={alRegistrar} />}
      {anticipando && <DialogoAnticipo alCerrar={() => setAnticipando(false)} alListo={alRegistrar} />}
      {saldoDe && <SaldoConProveedor proveedor={saldoDe} alCerrar={() => setSaldoDe(null)} />}
    </div>
  );
}

/** Pago a un proveedor: se eligen los documentos (por defecto, los más antiguos primero) y cuánto se abona a cada uno. */
function DialogoPago({ proveedor, saldoAFavor, alCerrar, alPagar }: { proveedor: ProveedorCorto; saldoAFavor: number; alCerrar(): void; alPagar(porAprobar: Aprobacion | null): Promise<void> }) {
  const pendientes = useQuery({
    queryKey: ['cuentas-por-pagar', proveedor.id],
    queryFn: async () => (await api.get<Compra[]>(`/cuentas-por-pagar/${proveedor.id}`)).data.filter((c) => (c.saldo ?? 0) > 0),
  });
  const [montos, setMontos] = useState<Record<string, string>>({});
  const [medio, setMedio] = useState('transferencia');
  const [fecha, setFecha] = useState(hoy());
  const [referencia, setReferencia] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  // Moneda extranjera (C7.1): un pago es en una sola moneda, la de los documentos elegidos; los montos van en esa moneda.
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [cuentaId, setCuentaId] = useState('');
  const monedaDe = (c: Compra) => c.moneda ?? 'CLP';
  const elegidos = (pendientes.data ?? []).filter((c) => c.id in montos);
  const moneda = elegidos[0] ? monedaDe(elegidos[0]) : 'CLP';
  const enOrigen = !esPesos(moneda);
  const saldoDe = (c: Compra) => (esPesos(monedaDe(c)) ? c.saldo ?? 0 : c.saldoOrigen ?? 0);
  const total = Object.values(montos).reduce((t, m) => t + (enOrigen ? leerDecimalMoneda(m) || 0 : Number(m) || 0), 0);
  const totalOrigen = Math.round(total * 10_000) / 10_000;
  const pesosPago = enOrigen && tipoCambio > 0 ? aPesos(totalOrigen, tipoCambio) : null;
  // Diferencia estimada: lo que sale de la tesorería menos el valor registrado de lo que se rebaja (positivo = pérdida).
  const diferencia =
    pesosPago === null
      ? null
      : elegidos.reduce((t, c) => {
          const m = leerDecimalMoneda(montos[c.id]) || 0;
          return t + aPesos(m, tipoCambio) - (c.saldoOrigen ? Math.round((m * (c.saldo ?? 0)) / c.saldoOrigen) : 0);
        }, 0);

  const marcar = (c: Compra, si: boolean) => {
    const otros = { ...montos };
    if (si) otros[c.id] = String(saldoDe(c)).replace('.', esPesos(monedaDe(c)) ? '.' : ',');
    else delete otros[c.id];
    setMontos(otros);
  };
  const monedasPendientes = new Set((pendientes.data ?? []).map(monedaDe));
  const todo = () => setMontos(Object.fromEntries((pendientes.data ?? []).map((c) => [c.id, String(c.saldo)])));

  const pagar = async (e: FormEvent) => {
    e.preventDefault();
    if (enOrigen) {
      const aplicaciones = Object.entries(montos).map(([compraId, m]) => ({ compraId, montoOrigen: leerDecimalMoneda(m) })).filter((a) => a.montoOrigen > 0);
      if (!aplicaciones.length) return setError('Elige al menos un documento');
      if (!(tipoCambio > 0)) return setError('Indica el tipo de cambio del pago');
      setError('');
      setEnviando(true);
      try {
        const { data } = await api.post('/pagos-proveedores', {
          proveedorId: proveedor.id, fecha, medio, referencia: referencia.trim() || undefined, moneda, tipoCambio, cuentaTesoreriaId: cuentaId || undefined, aplicaciones,
        });
        await alPagar(porAprobarDe(data));
      } catch (err) {
        setError(mensajeError(err));
        setEnviando(false);
      }
      return;
    }
    const aplicaciones = Object.entries(montos).map(([compraId, m]) => ({ compraId, monto: Math.round(Number(m)) })).filter((a) => a.monto > 0);
    if (!aplicaciones.length) return setError('Elige al menos un documento');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post('/pagos-proveedores', { proveedorId: proveedor.id, fecha, medio, referencia: referencia.trim() || undefined, aplicaciones });
      await alPagar(porAprobarDe(data));
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Pagar a ${proveedor.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={pagar}>
        {saldoAFavor > 0 && <Aviso>Ya tienes {formatearPesos(saldoAFavor)} a favor con este proveedor. Antes de pagar de nuevo, puedes usarlo: cierra y toca el monto en «A favor».</Aviso>}
        <table className="tabla">
          <thead><tr><th /><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">A pagar</th></tr></thead>
          <tbody>
            {pendientes.data?.map((c) => {
              const otraMoneda = elegidos.length > 0 && monedaDe(c) !== moneda;
              const extranjera = !esPesos(monedaDe(c));
              return (
                <tr key={c.id} className={otraMoneda ? 'inactiva' : undefined}>
                  <td>
                    <input type="checkbox" aria-label={`Pagar ${nombreCompra(c.tipo, c.folio)}`} checked={c.id in montos} onChange={(e) => marcar(c, e.target.checked)}
                      disabled={otraMoneda} title={otraMoneda ? `Un pago es en una sola moneda: este documento está en ${siglaMoneda(monedaDe(c))}` : undefined} />
                  </td>
                  <td><Link to={`/compras/${c.id}`} target="_blank">{nombreCompra(c.tipo, c.folio)}</Link></td>
                  <td>{c.fechaVencimiento ? fechaDia(c.fechaVencimiento) : '—'}</td>
                  <td className="numero">
                    {extranjera ? formatearMoneda(c.saldoOrigen ?? 0, monedaDe(c)) : formatearPesos(c.saldo ?? 0)}
                    {extranjera && <div className="tenue chico">{formatearPesos(c.saldo ?? 0)} registrado</div>}
                  </td>
                  <td className="numero">
                    {c.id in montos && (extranjera ? (
                      <input inputMode="decimal" className="corto" aria-label={`Monto a pagar en ${siglaMoneda(monedaDe(c))}`} value={montos[c.id]} onChange={(e) => setMontos({ ...montos, [c.id]: e.target.value })} />
                    ) : (
                      <input type="number" className="corto" min={1} max={c.saldo} aria-label="Monto a pagar" value={montos[c.id]} onChange={(e) => setMontos({ ...montos, [c.id]: e.target.value })} />
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {pendientes.isLoading && <p className="tenue">Cargando documentos…</p>}
        {pendientes.error && <Aviso tipo="error">{mensajeError(pendientes.error)}</Aviso>}
        {pendientes.data && pendientes.data.length > 1 && monedasPendientes.size === 1 && !enOrigen && <button type="button" className="boton fantasma chico" onClick={todo}>Pagar todo</button>}
        {monedasPendientes.size > 1 && <p className="tenue chico">Este proveedor tiene documentos en distintas monedas: paga los de cada moneda por separado.</p>}
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Medio de pago</span>
            <select value={medio} onChange={(e) => setMedio(e.target.value)}>
              {Object.entries(MEDIOS_PAGO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta={medio === 'cheque' ? 'N° de cheque' : 'Referencia (opcional)'} valor={referencia} alCambiar={setReferencia} maxLength={60} required={medio === 'cheque'} />
          {enOrigen && <CampoTipoCambio moneda={moneda} fecha={fecha} etiqueta="Tipo de cambio del pago" alCambiar={setTipoCambio} />}
          {enOrigen && medio !== 'efectivo' && (
            <SelectorCuentaTesoreria etiqueta="Sale desde" valor={cuentaId} alCambiar={setCuentaId} opcional="La cuenta bancaria principal" />
          )}
        </div>
        {enOrigen && (
          <dl className="totales">
            <dt>Total en {siglaMoneda(moneda)}</dt><dd>{formatearMoneda(totalOrigen, moneda)}</dd>
            <dt>Equivalente en pesos</dt><dd>{pesosPago === null ? <span className="tenue">Falta el tipo de cambio</span> : formatearPesos(pesosPago)}</dd>
            {diferencia !== null && (
              <>
                <dt>Diferencia de cambio estimada</dt>
                <dd className={diferencia > 0 ? 'texto-peligro' : undefined}>
                  {diferencia === 0 ? formatearPesos(0) : `${diferencia > 0 ? 'Pérdida' : 'Ganancia'} de ${formatearPesos(Math.abs(diferencia))}`}
                </dd>
              </>
            )}
          </dl>
        )}
        {enOrigen && <p className="tenue chico">El proveedor se rebaja a su valor registrado en pesos; la diferencia con lo que sale de la tesorería queda como diferencia de cambio realizada.</p>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !total}>
            Registrar pago de {enOrigen ? `${formatearMoneda(totalOrigen, moneda)}${pesosPago !== null ? ` (${formatearPesos(pesosPago)})` : ''}` : formatearPesos(total)}
          </button>
        </div>
      </form>
    </Modal>
  );
}
