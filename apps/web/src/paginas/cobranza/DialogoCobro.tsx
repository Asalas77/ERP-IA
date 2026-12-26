import { FormEvent, useState, type ReactNode } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, type CodigoMoneda } from '../../formato';
import { CampoTipoCambio } from '../monedas/comun';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { aEntero, SelectorCuentaTesoreria } from '../tesoreria/comun';
import { BANCOS, type Cheque } from '../tesoreria/tipos';
import { MEDIOS_COBRO, nombreVenta, type MedioCobro, type VentaCredito } from './tipos';

interface Partida {
  clave: string;
  ventaId?: string;
  chequeId?: string;
  texto: string;
  fecha: string;
  saldo: number;
}

/** Reparte un monto entre las partidas, de la más antigua a la más nueva. */
function repartir(partidas: Partida[], monto: number): Record<string, string> {
  const r: Record<string, string> = {};
  let resto = monto;
  for (const p of partidas) {
    if (resto <= 0) break;
    const aplica = Math.min(resto, p.saldo);
    r[p.clave] = String(aplica);
    resto -= aplica;
  }
  return r;
}

/**
 * Registrar un cobro a un cliente: medio, cuenta, monto y a qué facturas (o cheques protestados) se aplica.
 * Por defecto se aplica a las más antiguas; los montos se pueden cambiar a mano.
 */
export default function DialogoCobro(props: PropsCobro) {
  // Moneda extranjera (C7.2): un cobro es en una sola moneda. Con solo ventas en pesos, el diálogo es el de siempre.
  const pendientes = props.ventas.filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0);
  const extranjeras = [...new Set(pendientes.map(monedaDe).filter((m) => !esPesos(m)))];
  const hayPesos = pendientes.some((v) => esPesos(monedaDe(v))) || props.chequesProtestados.length > 0;
  const [moneda, setMoneda] = useState<CodigoMoneda>(() => (hayPesos || !extranjeras.length ? 'CLP' : extranjeras[0]));
  const selector = extranjeras.length > 0 && (
    <label className="campo">
      <span className="etiqueta">Moneda del cobro</span>
      <select value={moneda} onChange={(e) => setMoneda(e.target.value as CodigoMoneda)}>
        {hayPesos && <option value="CLP">Pesos (CLP)</option>}
        {extranjeras.map((m) => <option key={m} value={m}>{siglaMoneda(m)}</option>)}
      </select>
      <small className="campo-ayuda">Un cobro en una moneda solo se aplica a las facturas de esa moneda.</small>
    </label>
  );
  if (!esPesos(moneda)) return <CobroEnMoneda key={moneda} {...props} moneda={moneda} selector={selector} />;
  return <CobroPesos {...props} ventas={props.ventas.filter((v) => esPesos(monedaDe(v)))} selector={selector} />;
}

interface PropsCobro {
  cliente: { id: string; razonSocial: string };
  ventas: VentaCredito[];
  chequesProtestados: Cheque[];
  alCerrar(): void;
  alCobrar(): Promise<void>;
}

const monedaDe = (v: VentaCredito): CodigoMoneda => v.moneda ?? 'CLP';

function CobroPesos({
  cliente,
  ventas,
  chequesProtestados,
  alCerrar,
  alCobrar,
  selector,
}: PropsCobro & { selector: ReactNode }) {
  const partidas: Partida[] = [
    ...ventas.filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0).map((v) => ({ clave: `v-${v.id}`, ventaId: v.id, texto: nombreVenta(v), fecha: v.vencimiento ?? v.fecha, saldo: v.saldo })),
    ...chequesProtestados.map((c) => ({ clave: `c-${c.id}`, chequeId: c.id, texto: `Cheque protestado N° ${c.numero ?? ''}`, fecha: c.fechaCobro ?? '', saldo: c.monto })),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const deudaTotal = partidas.reduce((t, p) => t + p.saldo, 0);

  const [medio, setMedio] = useState<MedioCobro>('transferencia');
  const [cuentaId, setCuentaId] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [monto, setMonto] = useState(String(deudaTotal || ''));
  const [referencia, setReferencia] = useState('');
  const [nota, setNota] = useState('');
  const [banco, setBanco] = useState('');
  const [numeroCheque, setNumeroCheque] = useState('');
  const [fechaCobro, setFechaCobro] = useState(hoy());
  const [montos, setMontos] = useState<Record<string, string>>(() => repartir(partidas, deudaTotal));
  const [editado, setEditado] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const valor = aEntero(monto);
  const aplicado = Object.values(montos).reduce((t, m) => t + aEntero(m), 0);

  const cambiarMonto = (t: string) => {
    setMonto(t);
    if (!editado) setMontos(repartir(partidas, aEntero(t)));
  };
  const cambiarAplicacion = (clave: string, t: string) => {
    setEditado(true);
    setMontos({ ...montos, [clave]: t });
  };
  const reiniciar = () => {
    setEditado(false);
    setMontos(repartir(partidas, valor));
  };

  const cobrar = async (e: FormEvent) => {
    e.preventDefault();
    if (valor <= 0) return setError('Indica el monto cobrado');
    if (valor > deudaTotal && partidas.length) return setError(`El cobro supera la deuda del cliente (${formatearPesos(deudaTotal)})`);
    const aplicaciones = partidas
      .map((p) => ({ ventaId: p.ventaId, chequeId: p.chequeId, monto: aEntero(montos[p.clave] ?? '') }))
      .filter((a) => a.monto > 0);
    for (const p of partidas) {
      if (aEntero(montos[p.clave] ?? '') > p.saldo) return setError(`A ${p.texto} se le aplica más que su saldo (${formatearPesos(p.saldo)})`);
    }
    if (aplicaciones.length && aplicado !== valor) return setError(`Lo aplicado (${formatearPesos(aplicado)}) debe sumar el monto del cobro (${formatearPesos(valor)})`);
    setError('');
    setEnviando(true);
    try {
      await api.post('/cobros', {
        clienteId: cliente.id,
        fecha,
        medio,
        cuentaTesoreriaId: medio === 'transferencia' ? cuentaId : undefined,
        monto: valor,
        referencia: referencia.trim() || undefined,
        nota: nota.trim() || undefined,
        cheque: medio === 'cheque' ? { banco, numero: numeroCheque.trim(), fechaCobro } : undefined,
        aplicaciones: aplicaciones.length ? aplicaciones : undefined,
      });
      await alCobrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Registrar cobro a ${cliente.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={cobrar}>
        <div className="rejilla-2">
          {selector}
          <label className="campo">
            <span className="etiqueta">Medio</span>
            <select value={medio} onChange={(e) => setMedio(e.target.value as MedioCobro)}>
              {Object.entries(MEDIOS_COBRO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {medio === 'compensacion' && <small className="campo-ayuda">Solo si el cliente también es proveedor: se descuenta de lo que le debemos.</small>}
          </label>
          {medio === 'transferencia' && <SelectorCuentaTesoreria etiqueta="Cuenta donde llegó" valor={cuentaId} alCambiar={setCuentaId} />}
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Monto cobrado" inputMode="numeric" valor={monto} alCambiar={cambiarMonto} required />
          {medio === 'cheque' && (
            <>
              <label className="campo">
                <span className="etiqueta">Banco del cheque</span>
                <select value={banco} onChange={(e) => setBanco(e.target.value)} required>
                  <option value="" disabled>Elige el banco…</option>
                  {Object.entries(BANCOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <Campo etiqueta="N° de cheque" valor={numeroCheque} alCambiar={setNumeroCheque} required maxLength={20} />
              <Campo etiqueta="Fecha para cobrarlo" type="date" valor={fechaCobro} alCambiar={setFechaCobro} required ayuda="Si es a fecha, la fecha escrita en el cheque" />
            </>
          )}
          {medio !== 'cheque' && <Campo etiqueta="Referencia (opcional)" valor={referencia} alCambiar={setReferencia} maxLength={60} placeholder={medio === 'transferencia' ? 'N° de operación' : ''} />}
        </div>

        {partidas.length > 0 ? (
          <>
            <div className="tarjeta-encabezado">
              <h3 className="subtitulo">Se aplica a</h3>
              {editado && <button type="button" className="boton fantasma chico" onClick={reiniciar}>Repartir de nuevo (más antiguas primero)</button>}
            </div>
            <table className="tabla compacta">
              <thead><tr><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">Aplicar</th></tr></thead>
              <tbody>
                {partidas.map((p) => (
                  <tr key={p.clave}>
                    <td>{p.texto}</td>
                    <td className={p.fecha && p.fecha < hoy() ? 'texto-peligro' : undefined}>{p.fecha ? fechaDia(p.fecha) : '—'}</td>
                    <td className="numero">{formatearPesos(p.saldo)}</td>
                    <td className="numero">
                      <input className="corto" inputMode="numeric" aria-label={`Monto aplicado a ${p.texto}`} value={montos[p.clave] ?? ''} onChange={(e) => cambiarAplicacion(p.clave, e.target.value)} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3}>Aplicado</th>
                  <th role="cell" className={`numero${aplicado !== valor ? ' texto-peligro' : ''}`}>{formatearPesos(aplicado)}</th>
                </tr>
              </tfoot>
            </table>
          </>
        ) : (
          <p className="tenue">El cliente no tiene facturas pendientes.</p>
        )}
        <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={200} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || valor <= 0}>Registrar cobro de {formatearPesos(valor)}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Cobro en la moneda de las facturas de exportación (igual que el pago a proveedores de C7.1): los montos van en esa
 * moneda, la venta se rebaja a su valor registrado en pesos y la diferencia con los pesos recibidos queda como
 * diferencia de cambio realizada.
 */
function CobroEnMoneda({ cliente, ventas, moneda, selector, alCerrar, alCobrar }: PropsCobro & { moneda: CodigoMoneda; selector: ReactNode }) {
  const pendientes = ventas
    .filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0 && monedaDe(v) === moneda)
    .sort((a, b) => (a.vencimiento ?? a.fecha).localeCompare(b.vencimiento ?? b.fecha));
  const saldoDe = (v: VentaCredito) => v.saldoOrigen ?? 0;
  const [montos, setMontos] = useState<Record<string, string>>(() =>
    Object.fromEntries(pendientes.map((v) => [v.id, String(saldoDe(v)).replace('.', ',')])),
  );
  const [fecha, setFecha] = useState(hoy());
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [cuentaId, setCuentaId] = useState('');
  const [referencia, setReferencia] = useState('');
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const elegidos = pendientes.filter((v) => v.id in montos);
  const totalOrigen = Math.round(elegidos.reduce((t, v) => t + (leerDecimalMoneda(montos[v.id]) || 0), 0) * 10_000) / 10_000;
  const pesos = tipoCambio > 0 ? aPesos(totalOrigen, tipoCambio) : null;
  // Diferencia estimada: pesos recibidos menos lo que se rebaja de cada venta (positivo = ganancia).
  const diferencia =
    pesos === null
      ? null
      : elegidos.reduce((t, v) => {
          const m = leerDecimalMoneda(montos[v.id]) || 0;
          return t + aPesos(m, tipoCambio) - (v.saldoOrigen ? Math.round((m * v.saldo) / v.saldoOrigen) : 0);
        }, 0);

  const marcar = (v: VentaCredito, si: boolean) => {
    const otros = { ...montos };
    if (si) otros[v.id] = String(saldoDe(v)).replace('.', ',');
    else delete otros[v.id];
    setMontos(otros);
  };

  const cobrar = async (e: FormEvent) => {
    e.preventDefault();
    const aplicaciones = elegidos.map((v) => ({ ventaId: v.id, montoOrigen: leerDecimalMoneda(montos[v.id]) })).filter((a) => a.montoOrigen > 0);
    if (elegidos.some((v) => Number.isNaN(leerDecimalMoneda(montos[v.id])))) return setError('Revisa los montos: hay un número no válido');
    if (!aplicaciones.length) return setError('Elige al menos una factura');
    for (const v of elegidos) {
      if ((leerDecimalMoneda(montos[v.id]) || 0) > saldoDe(v)) return setError(`A ${nombreVenta(v)} se le aplica más que su saldo (${formatearMoneda(saldoDe(v), moneda)})`);
    }
    if (!(tipoCambio > 0)) return setError('Indica el tipo de cambio del cobro');
    if (!cuentaId) return setError('Elige la cuenta donde llegó');
    setError('');
    setEnviando(true);
    try {
      await api.post('/cobros', {
        clienteId: cliente.id,
        fecha,
        medio: 'transferencia',
        cuentaTesoreriaId: cuentaId,
        moneda,
        tipoCambio,
        montoOrigen: totalOrigen,
        referencia: referencia.trim() || undefined,
        nota: nota.trim() || undefined,
        aplicaciones,
      });
      await alCobrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Registrar cobro a ${cliente.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={cobrar}>
        <div className="rejilla-2">
          {selector}
          <div className="campo"><span className="etiqueta">Medio</span><strong className="valor-fijo">Transferencia</strong></div>
          <SelectorCuentaTesoreria etiqueta="Cuenta donde llegó" valor={cuentaId} alCambiar={setCuentaId} />
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <CampoTipoCambio moneda={moneda} fecha={fecha} etiqueta="Tipo de cambio del cobro" alCambiar={setTipoCambio} />
          <Campo etiqueta="Referencia (opcional)" valor={referencia} alCambiar={setReferencia} maxLength={60} placeholder="N° de operación" />
        </div>

        {pendientes.length > 0 ? (
          <table className="tabla compacta">
            <thead><tr><th /><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">Cobrar ({siglaMoneda(moneda)})</th></tr></thead>
            <tbody>
              {pendientes.map((v) => {
                const fechaVence = v.vencimiento ?? v.fecha;
                return (
                  <tr key={v.id}>
                    <td><input type="checkbox" aria-label={`Cobrar ${nombreVenta(v)}`} checked={v.id in montos} onChange={(e) => marcar(v, e.target.checked)} /></td>
                    <td>{nombreVenta(v)}</td>
                    <td className={fechaVence < hoy() ? 'texto-peligro' : undefined}>{fechaDia(fechaVence)}</td>
                    <td className="numero">
                      {formatearMoneda(saldoDe(v), moneda)}
                      <div className="tenue chico">{formatearPesos(v.saldo)}{v.tipoCambio ? ` a ${v.tipoCambio.toLocaleString('es-CL')}` : ''}</div>
                    </td>
                    <td className="numero">
                      {v.id in montos && (
                        <input className="corto" inputMode="decimal" aria-label={`Monto cobrado de ${nombreVenta(v)} en ${siglaMoneda(moneda)}`} value={montos[v.id]} onChange={(e) => setMontos({ ...montos, [v.id]: e.target.value })} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="tenue">El cliente no tiene facturas pendientes en {siglaMoneda(moneda)}.</p>
        )}
        <dl className="totales">
          <dt>Total en {siglaMoneda(moneda)}</dt><dd>{formatearMoneda(totalOrigen, moneda)}</dd>
          <dt>Pesos recibidos</dt><dd>{pesos === null ? <span className="tenue">Falta el tipo de cambio</span> : formatearPesos(pesos)}</dd>
          {diferencia !== null && (
            <>
              <dt>Diferencia de cambio estimada</dt>
              <dd className={diferencia < 0 ? 'texto-peligro' : undefined}>
                {diferencia === 0 ? formatearPesos(0) : `${diferencia > 0 ? 'Ganancia' : 'Pérdida'} de ${formatearPesos(Math.abs(diferencia))}`}
              </dd>
            </>
          )}
        </dl>
        <p className="tenue chico">La factura se rebaja a su valor registrado en pesos; la diferencia con los pesos recibidos queda como diferencia de cambio realizada.</p>
        <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={200} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !(totalOrigen > 0)}>
            Registrar cobro de {formatearMoneda(totalOrigen, moneda)}{pesos !== null ? ` (${formatearPesos(pesos)})` : ''}
          </button>
        </div>
      </form>
    </Modal>
  );
}
