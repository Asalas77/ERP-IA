import { FormEvent, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, type CodigoMoneda } from '../../formato';
import { CampoTipoCambio } from '../monedas/comun';
import { hoy } from '../compras/tipos';
import { datosError } from '../inventario/tipos';
import Modal from '../../componentes/Modal';
import { ESTADOS_PEDIDO, type PedidoResumen } from '../pedidos/tipos';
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
 * Por defecto paga las más antiguas; también se eligen a mano, o todo queda como anticipo aunque el cliente deba. Lo que
 * sobra puede quedar como saldo a favor, unido a un pedido si se quiere.
 */
export default function DialogoCobro(props: PropsCobro) {
  // Moneda extranjera (C7.2): un cobro es en una sola moneda. Con solo ventas en pesos, el diálogo es el de siempre.
  const pendientes = props.ventas.filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0);
  const extranjeras = [...new Set(pendientes.map(monedaDe).filter((m) => !esPesos(m)))];
  const hayPesos = pendientes.some((v) => esPesos(monedaDe(v))) || props.chequesProtestados.length > 0;
  // El saldo a favor es solo en pesos: el anticipo de un pedido parte en pesos aunque deba en otra moneda.
  const [moneda, setMoneda] = useState<CodigoMoneda>(() => (hayPesos || props.pedido || !extranjeras.length ? 'CLP' : extranjeras[0]));
  const selector = extranjeras.length > 0 && (
    <label className="campo">
      <span className="etiqueta">Moneda del cobro</span>
      <select value={moneda} onChange={(e) => setMoneda(e.target.value as CodigoMoneda)}>
        <option value="CLP">Pesos (CLP)</option>
        {extranjeras.map((m) => <option key={m} value={m}>{siglaMoneda(m)}</option>)}
      </select>
      <small className="campo-ayuda">Un cobro en una moneda solo se aplica a las facturas de esa moneda. El saldo a favor se deja en pesos.</small>
    </label>
  );
  if (!esPesos(moneda)) return <CobroEnMoneda key={moneda} {...props} moneda={moneda} selector={selector} />;
  return <CobroPesos {...props} ventas={props.ventas.filter((v) => esPesos(monedaDe(v)))} selector={selector} />;
}

interface PropsCobro {
  cliente: { id: string; razonSocial: string };
  ventas: VentaCredito[];
  chequesProtestados: Cheque[];
  /** El cobro es un anticipo de este pedido. */
  pedido?: { id: string; numero: number };
  alCerrar(): void;
  alCobrar(): Promise<void>;
}

/** Qué se hace con lo recibido cuando el cliente debe algo. */
type Destino = 'antiguas' | 'elegir' | 'anticipo';
const DESTINOS: { valor: Destino; texto: string }[] = [
  { valor: 'antiguas', texto: 'Pagar lo más antiguo' },
  { valor: 'elegir', texto: 'Elegir qué facturas paga' },
  { valor: 'anticipo', texto: 'Dejarlo todo como anticipo' },
];

const monedaDe = (v: VentaCredito): CodigoMoneda => v.moneda ?? 'CLP';

function CobroPesos({
  cliente,
  ventas,
  chequesProtestados,
  pedido,
  alCerrar,
  alCobrar,
  selector,
}: PropsCobro & { selector: ReactNode }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const partidas: Partida[] = [
    ...ventas.filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0).map((v) => ({ clave: `v-${v.id}`, ventaId: v.id, texto: nombreVenta(v), fecha: v.vencimiento ?? v.fecha, saldo: v.saldo })),
    ...chequesProtestados.map((c) => ({ clave: `c-${c.id}`, chequeId: c.id, texto: `Cheque protestado N° ${c.numero ?? ''}`, fecha: c.fechaCobro ?? '', saldo: c.pendiente ?? c.monto })).filter((c) => c.saldo > 0),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const deudaTotal = partidas.reduce((t, p) => t + p.saldo, 0);

  const [medio, setMedio] = useState<MedioCobro>('transferencia');
  const [cuentaId, setCuentaId] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [monto, setMonto] = useState(pedido ? '' : String(deudaTotal || ''));
  const [referencia, setReferencia] = useState('');
  const [nota, setNota] = useState('');
  const [banco, setBanco] = useState('');
  const [numeroCheque, setNumeroCheque] = useState('');
  const [fechaCobro, setFechaCobro] = useState(hoy());
  const [destinoElegido, setDestino] = useState<Destino>(pedido ? 'anticipo' : 'antiguas');
  /** Lo escrito a mano, al elegir las facturas. */
  const [escritos, setEscritos] = useState<Record<string, string>>({});
  const [dejar, setDejar] = useState(false);
  const [pedidoId, setPedidoId] = useState(pedido?.id ?? '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const valor = aEntero(monto);
  // Una compensación no deja saldo a favor: ahí no entró dinero.
  const admiteSaldo = medio !== 'compensacion';
  const destino: Destino = destinoElegido === 'anticipo' && !admiteSaldo ? 'antiguas' : destinoElegido;
  const montos = destino === 'elegir' ? escritos : destino === 'antiguas' ? repartir(partidas, valor) : {};
  const aplicado = partidas.reduce((t, p) => t + aEntero(montos[p.clave] ?? ''), 0);
  /** Lo recibido que no paga nada. */
  const sobra = valor - aplicado;
  const quedaAFavor = sobra > 0 && admiteSaldo;
  /** Todo es anticipo: porque se eligió o porque no hay nada que pagar. No hace falta confirmarlo con la casilla. */
  const todoAFavor = destino === 'anticipo' || !partidas.length;
  const deja = todoAFavor || dejar;

  const pedidos = useQuery({
    queryKey: ['pedidos', 'de-cliente', cliente.id],
    queryFn: async () => (await api.get<{ datos: PedidoResumen[] }>('/pedidos', { params: { clienteId: cliente.id, limite: 50 } })).data.datos.filter((p) => p.estado !== 'anulado'),
    enabled: quedaAFavor && deja && !pedido && puede('pedidos.ver'),
  });

  const elegirDestino = (d: Destino) => {
    // Al elegir a mano se parte de lo que se estaba viendo.
    if (d === 'elegir' && destino === 'antiguas') setEscritos(montos);
    else if (d === 'elegir' && !Object.keys(escritos).length) setEscritos(repartir(partidas, valor));
    setDestino(d);
    setError('');
  };

  const cobrar = async (e: FormEvent) => {
    e.preventDefault();
    if (valor <= 0) return setError('Indica el monto cobrado');
    const aplicaciones = partidas
      .map((p) => ({ ventaId: p.ventaId, chequeId: p.chequeId, monto: aEntero(montos[p.clave] ?? '') }))
      .filter((a) => a.monto > 0);
    for (const p of partidas) {
      if (aEntero(montos[p.clave] ?? '') < 0) return setError('Los montos no pueden ser negativos');
      if (aEntero(montos[p.clave] ?? '') > p.saldo) return setError(`A ${p.texto} se le aplica más que su saldo (${formatearPesos(p.saldo)})`);
    }
    if (sobra < 0) return setError(`Lo aplicado (${formatearPesos(aplicado)}) supera el monto del cobro (${formatearPesos(valor)})`);
    if (sobra > 0 && !admiteSaldo) return setError(`Sobran ${formatearPesos(sobra)}: una compensación no deja saldo a favor. Corrige el monto o aplícalo completo`);
    if (sobra > 0 && !deja) return setError(`Sobran ${formatearPesos(sobra)}: déjalos como saldo a favor o corrige el monto`);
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
        // Vacías: nada se paga y todo queda a favor. Sin el dato, la API pagaría lo más antiguo.
        aplicaciones,
        saldoAFavor: quedaAFavor || undefined,
        pedidoId: (quedaAFavor && pedidoId) || undefined,
      });
      await alCobrar();
    } catch (err) {
      setError(mensajeError(err));
      // Otra persona cobró entretanto: con la deuda al día aparece lo que sobra.
      if (datosError<{ deuda: number; excedente: number }>(err)?.codigo === 'cobro_excede_deuda') void qc.invalidateQueries({ queryKey: ['cobranza', 'cliente', cliente.id] });
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={pedido ? `Registrar anticipo del pedido N° ${pedido.numero}` : `Registrar cobro a ${cliente.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={cobrar}>
        <div className="rejilla-2">
          {selector}
          <label className="campo">
            <span className="etiqueta">Medio</span>
            <select value={medio} onChange={(e) => setMedio(e.target.value as MedioCobro)}>
              {Object.entries(MEDIOS_COBRO).filter(([k]) => !pedido || k !== 'compensacion').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {medio === 'compensacion' && <small className="campo-ayuda">Solo si el cliente también es proveedor: se descuenta de lo que le debemos.</small>}
          </label>
          {medio === 'transferencia' && <SelectorCuentaTesoreria etiqueta="Cuenta donde llegó" valor={cuentaId} alCambiar={setCuentaId} />}
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Monto cobrado" inputMode="numeric" valor={monto} alCambiar={setMonto} required />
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

        {partidas.length > 0 && (
          <fieldset className="transporte">
            <legend>¿Qué hacer con este dinero?</legend>
            <p className="tenue chico">{cliente.razonSocial} debe {formatearPesos(deudaTotal)}.</p>
            <div className="opciones-transporte">
              {DESTINOS.filter((d) => admiteSaldo || d.valor !== 'anticipo').map((d) => (
                <label key={d.valor} className="casilla"><input type="radio" name="destino-cobro" checked={destino === d.valor} onChange={() => elegirDestino(d.valor)} /> {d.texto}</label>
              ))}
            </div>
          </fieldset>
        )}
        {destino === 'anticipo' && partidas.length > 0 ? null : partidas.length > 0 ? (
          <>
            <table className="tabla compacta">
              <thead><tr><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">Aplicar</th></tr></thead>
              <tbody>
                {partidas.map((p) => (
                  <tr key={p.clave}>
                    <td>{p.texto}</td>
                    <td className={p.fecha && p.fecha < hoy() ? 'texto-peligro' : undefined}>{p.fecha ? fechaDia(p.fecha) : '—'}</td>
                    <td className="numero">{formatearPesos(p.saldo)}</td>
                    <td className="numero">
                      {destino === 'elegir' ? (
                        <input className="corto" inputMode="numeric" aria-label={`Monto aplicado a ${p.texto}`} value={escritos[p.clave] ?? ''} onChange={(e) => setEscritos({ ...escritos, [p.clave]: e.target.value })} />
                      ) : montos[p.clave] ? formatearPesos(aEntero(montos[p.clave])) : <span className="tenue">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3}>Aplicado</th>
                  <th role="cell" className={`numero${sobra < 0 || (sobra > 0 && !(admiteSaldo && deja)) ? ' texto-peligro' : ''}`}>{formatearPesos(aplicado)}</th>
                </tr>
              </tfoot>
            </table>
          </>
        ) : (
          <p className="tenue">El cliente no tiene facturas pendientes{admiteSaldo ? ': lo que recibas queda como saldo a favor' : ', así que no hay qué compensar'}.</p>
        )}
        {quedaAFavor && (
          <div className="cobro-credito">
            {todoAFavor ? (
              <span><strong>{formatearPesos(sobra)} quedan como saldo a favor.</strong>{partidas.length > 0 && ` No pagan nada todavía: el cliente sigue debiendo ${formatearPesos(deudaTotal)}.`}</span>
            ) : (
              <>
                <span>{aplicado >= deudaTotal ? `El cobro supera la deuda: sobran ${formatearPesos(sobra)}.` : `Quedan ${formatearPesos(sobra)} sin aplicar.`}</span>
                <label className="casilla">
                  <input type="checkbox" checked={dejar} onChange={(e) => setDejar(e.target.checked)} />
                  Dejar {formatearPesos(sobra)} como saldo a favor
                </label>
              </>
            )}
            {deja && (
              <>
                {pedido ? <p className="tenue chico">Queda unido al pedido N° {pedido.numero}. Al facturarlo podrás usarlo.</p> : pedidos.data && pedidos.data.length > 0 && (
                  <label className="campo">
                    <span className="etiqueta">Pedido (opcional)</span>
                    <select value={pedidoId} onChange={(e) => setPedidoId(e.target.value)}>
                      <option value="">Ninguno</option>
                      {pedidos.data.map((p) => <option key={p.id} value={p.id}>N° {p.numero} · {formatearPesos(p.total)} · {ESTADOS_PEDIDO[p.estado].texto}</option>)}
                    </select>
                  </label>
                )}
                <p className="tenue chico">Si es por un servicio, el IVA se genera al recibir el pago: emite la factura ahora. Confírmalo con tu contador.</p>
              </>
            )}
          </div>
        )}
        {pedido && valor > 0 && sobra <= 0 && <Aviso tipo="practica">Con este monto no queda anticipo: todo paga lo que el cliente ya debe.</Aviso>}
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
