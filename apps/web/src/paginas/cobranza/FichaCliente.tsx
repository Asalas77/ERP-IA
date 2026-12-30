import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo, CampoRut } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { esPesos, fechaDia, formatearMoneda, rutVisible, textoTipoCambio } from '../../formato';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { aEntero } from '../tesoreria/comun';
import { ESTADOS_CHEQUE, nombreBanco } from '../tesoreria/tipos';
import AvisosCliente from './AvisosCliente';
import CamposCredito, { cuerpoCredito, datosCreditoIniciales } from './CamposCredito';
import DialogoCobro from './DialogoCobro';
import SaldoAFavor from './SaldoAFavor';
import { ESTADOS_COBRO, MEDIOS_COBRO, nombreVenta, protestadosDe, type Cobro, type FichaCliente as TFicha, type InteresPropuesto, type VentaCredito } from './tipos';

type Dialogo = null | 'cobro' | 'credito' | 'intereses' | { ceder: VentaCredito };

/** Ficha de cobranza de un cliente: lo que debe, lo que ha pagado y las acciones para cobrar. */
export default function FichaCliente() {
  const { id } = useParams();
  const { puede } = useAuth();
  const cobrar = puede('cobros.crear');
  const { confirmar, preguntar } = useConfirmar();
  const qc = useQueryClient();
  const consulta = useQuery({ queryKey: ['cobranza', 'cliente', id], queryFn: async () => (await api.get<TFicha>(`/cobranza/clientes/${id}`)).data });
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [error, setError] = useState('');
  const [verPagadas, setVerPagadas] = useState(false);
  const f = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!f) return <div className="pagina tenue">Cargando…</div>;
  const c = f.cliente;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['cobranza'] });
    await qc.invalidateQueries({ queryKey: ['clientes'] });
    await qc.invalidateQueries({ queryKey: ['tesoreria'] });
  };
  const listo = async () => {
    setDialogo(null);
    await refrescar();
  };
  const accion = async (hacer: () => Promise<unknown>) => {
    setError('');
    try {
      await hacer();
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const castigar = async (v: VentaCredito) => {
    const motivo = await preguntar({
      titulo: `¿Castigar la deuda de ${nombreVenta(v)}?`, detalle: `Los ${formatearPesos(v.saldo)} se dan por incobrables y pasan a gasto.`,
      etiqueta: 'Motivo', accion: 'Castigar deuda', peligro: true,
    });
    if (motivo) await accion(() => api.post(`/cobranza/ventas/${v.id}/castigar`, { motivo }));
  };
  const pagadaPorDeudor = async (v: VentaCredito) => {
    if (!v.cesion) return;
    const seguro = await confirmar({
      titulo: `¿El cliente le pagó ${nombreVenta(v)} a ${v.cesion.factoringNombre}?`, detalle: 'Se salda la obligación con el factoring.', accion: 'Marcar como pagada',
    });
    if (seguro) await accion(() => api.post(`/cobranza/cesiones/${v.cesion!.id}/pagada-por-deudor`));
  };
  const anularCobro = async (co: Cobro) => {
    const seguro = await confirmar({
      titulo: `¿Anular el cobro N° ${co.numero}?`, detalle: `La deuda vuelve a quedar pendiente${co.anticipo ? `, se quitan los ${formatearPesos(co.anticipo)} que dejó a favor` : ''} y se reversa su asiento.`, accion: 'Anular cobro', peligro: true,
    });
    if (seguro) await accion(() => api.post(`/cobros/${co.id}/anular`));
  };

  const ventas = f.ventas.filter((v) => verPagadas || (v.estadoCobro === 'pendiente' && v.saldo > 0));
  const protestados = protestadosDe(f);
  const hayVencidas = f.ventas.some((v) => v.estadoCobro === 'pendiente' && v.diasAtraso > 0);

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/cobranza">Cuentas por cobrar</Link></p>
          <h1>{c.razonSocial} {c.bloqueado && <span className="insignia peligro">Bloqueado</span>}</h1>
          <p className="tenue">
            {c.rut ? rutVisible(c.rut) : 'Cliente extranjero'} · {c.limiteCredito ? `Límite ${formatearPesos(c.limiteCredito)} a ${c.diasCredito} días` : 'Sin crédito: solo contado'}
          </p>
          {c.bloqueado && c.motivoBloqueo && <p className="texto-peligro chico">Motivo del bloqueo: {c.motivoBloqueo}</p>}
        </div>
        <div className="acciones-linea">
          <Link to={`/cobranza/clientes/${c.id}/estado-cuenta`} className="boton secundario">Estado de cuenta</Link>
          {puede('credito.autorizar') && <button className="boton secundario" onClick={() => setDialogo('credito')}>Condiciones de crédito</button>}
          {cobrar && hayVencidas && <button className="boton secundario" onClick={() => setDialogo('intereses')}>Intereses por mora</button>}
          {cobrar && <button className="boton primario" onClick={() => setDialogo('cobro')}>Registrar cobro</button>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}

      <section className="tarjeta cifras cifras-4">
        <div><span className="tenue chico">Deuda</span><strong className={f.deuda > 0 ? undefined : 'tenue'}>{formatearPesos(f.deuda)}</strong></div>
        <div><span className="tenue chico">Saldo a favor</span><strong className={f.saldoAFavor > 0 ? 'texto-exito' : 'tenue'}>{formatearPesos(f.saldoAFavor)}</strong></div>
        <div className={f.disponible <= 0 && c.limiteCredito > 0 ? 'con-error' : undefined}><span className="tenue chico">Disponible para comprar a crédito</span><strong>{formatearPesos(Math.max(0, f.disponible))}</strong>{f.saldoAFavor > 0 && <span className="tenue chico">Incluye el saldo a favor</span>}</div>
        <div><span className="tenue chico">Límite de crédito</span><strong>{formatearPesos(c.limiteCredito)}</strong></div>
      </section>

      <SaldoAFavor ficha={f} alCambiar={refrescar} />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <h2>Facturas a crédito</h2>
          <label className="casilla chico"><input type="checkbox" checked={verPagadas} onChange={(e) => setVerPagadas(e.target.checked)} /> Ver también las pagadas</label>
        </div>
        {ventas.length === 0 ? (
          <p className="vacio tenue">{verPagadas ? 'El cliente no tiene ventas a crédito.' : 'No tiene facturas pendientes.'}</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Atraso</th><th scope="col" className="numero solo-escritorio">Total</th><th scope="col" className="numero">Saldo</th><th scope="col">Estado</th><th /></tr></thead>
            <tbody>
              {ventas.map((v) => {
                const e = ESTADOS_COBRO[v.estadoCobro] ?? { texto: v.estadoCobro, tono: 'neutra' as const };
                const pendiente = v.estadoCobro === 'pendiente' && v.saldo > 0;
                return (
                  <tr key={v.id}>
                    <td>
                      {v.tipoDocumento === 'factura_exportacion' ? <Link to={`/exportaciones/${v.id}`}><strong>{nombreVenta(v)}</strong></Link> : <strong>{nombreVenta(v)}</strong>}
                      <div className="tenue chico">Emitida el {fechaDia(v.fecha)}</div>
                    </td>
                    <td>{v.vencimiento ? fechaDia(v.vencimiento) : '—'}</td>
                    <td className={`numero${pendiente && v.diasAtraso > 0 ? ' texto-peligro' : ''}`}>{pendiente && v.diasAtraso > 0 ? `${v.diasAtraso} días` : <span className="tenue">—</span>}</td>
                    {esPesos(v.moneda) ? (
                      <>
                        <td className="numero solo-escritorio">{formatearPesos(v.total)}</td>
                        <td className="numero"><strong>{formatearPesos(v.saldo)}</strong></td>
                      </>
                    ) : (
                      <>
                        <td className="numero solo-escritorio">{formatearMoneda(v.totalOrigen ?? 0, v.moneda)}<div className="tenue chico">{formatearPesos(v.total)}</div></td>
                        <td className="numero"><strong>{formatearMoneda(v.saldoOrigen ?? 0, v.moneda)}</strong><div className="tenue chico">{formatearPesos(v.saldo)}</div></td>
                      </>
                    )}
                    <td>
                      <span className={`insignia ${e.tono}`}>{e.texto}</span>
                      {v.cesion && v.cesion.estado === 'vigente' && <div className="tenue chico">Cedida a {v.cesion.factoringNombre}{v.cesion.conResponsabilidad ? ' (con responsabilidad)' : ''}</div>}
                    </td>
                    <td className="numero">
                      {cobrar && (
                        <div className="acciones-fila">
                          {pendiente && !v.cesion && <button className="boton fantasma chico" onClick={() => setDialogo({ ceder: v })}>Ceder a factoring</button>}
                          {pendiente && v.diasAtraso > 90 && <button className="boton fantasma chico" onClick={() => castigar(v)}>Castigar</button>}
                          {v.cesion && v.cesion.estado === 'vigente' && v.cesion.conResponsabilidad && <button className="boton fantasma chico" onClick={() => pagadaPorDeudor(v)}>Pagada al factoring</button>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {f.cheques.length > 0 && (
        <section className="tarjeta sin-relleno">
          <div className="tarjeta-encabezado encabezado-tabla"><h2>Cheques</h2></div>
          <table className="tabla">
            <thead><tr><th scope="col">Cheque</th><th scope="col">Para cobrar el</th><th scope="col" className="numero">Monto</th><th scope="col">Estado</th></tr></thead>
            <tbody>
              {f.cheques.map((ch) => {
                const e = ESTADOS_CHEQUE[ch.estado] ?? { texto: ch.estado, tono: 'neutra' as const };
                return (
                  <tr key={ch.id}>
                    <td>N° {ch.numero ?? '—'} <span className="tenue chico">· {nombreBanco(ch.banco) || '—'}</span></td>
                    <td>{ch.fechaCobro ? fechaDia(ch.fechaCobro) : '—'}</td>
                    <td className="numero">{formatearPesos(ch.monto)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {protestados.length > 0 && <p className="tenue chico encabezado-tabla">Los cheques protestados son deuda del cliente: se regularizan registrando un cobro aplicado al cheque.</p>}
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla"><h2>Cobros</h2></div>
        {f.cobros.length === 0 ? (
          <p className="vacio tenue">Todavía no hay cobros a este cliente.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Cobro</th><th scope="col">Aplicado a</th><th scope="col" className="numero">Monto</th><th /></tr></thead>
            <tbody>
              {f.cobros.map((co) => (
                <tr key={co.id} className={co.estado === 'anulado' ? 'inactiva' : undefined}>
                  <td>
                    <strong>N° {co.numero}</strong> {co.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}
                    <div className="tenue chico">{fechaDia(co.fecha)} · {MEDIOS_COBRO[co.medio] ?? co.medio}</div>
                  </td>
                  <td className="chico">{co.aplicaciones.map((a) => a.texto ?? (a.folio || a.numero ? nombreVenta({ numero: a.numero ?? 0, folio: a.folio ?? null }) : 'Cheque protestado')).join(', ') || (co.anticipo ? '' : '—')}
                    {co.anticipo > 0 && <div className="tenue">{formatearPesos(co.anticipo)} a favor{co.pedido ? `, pedido N° ${co.pedido.numero}` : ''}{co.estado === 'vigente' && co.anticipoDisponible < co.anticipo ? `; quedan ${formatearPesos(co.anticipoDisponible)}` : ''}</div>}
                  </td>
                  <td className="numero">
                    {formatearPesos(co.monto)}
                    {!esPesos(co.moneda) && co.montoOrigen != null && (
                      <div className="tenue chico">
                        {formatearMoneda(co.montoOrigen, co.moneda)}{co.tipoCambio ? ` a ${textoTipoCambio(co.tipoCambio)}` : ''}
                        {co.diferenciaCambio ? ` · ${co.diferenciaCambio > 0 ? 'ganancia' : 'pérdida'} ${formatearPesos(Math.abs(co.diferenciaCambio))}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="numero">
                    <div className="acciones-fila">
                      {co.asientoId && <Link to={`/contabilidad/asientos/${co.asientoId}`} className="boton fantasma chico">Asiento</Link>}
                      {cobrar && co.estado === 'vigente' && <button className="boton fantasma chico" onClick={() => anularCobro(co)}>Anular</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <AvisosCliente key={c.id} cliente={c} alCambiar={refrescar} />

      {dialogo === 'cobro' && <DialogoCobro cliente={c} ventas={f.ventas} chequesProtestados={protestados} alCerrar={() => setDialogo(null)} alCobrar={listo} />}
      {dialogo === 'credito' && <DialogoCredito ficha={f} alCerrar={() => setDialogo(null)} alGuardar={listo} />}
      {dialogo === 'intereses' && <DialogoIntereses clienteId={c.id} alCerrar={() => setDialogo(null)} alEmitir={listo} />}
      {dialogo && typeof dialogo === 'object' && <DialogoCeder venta={dialogo.ceder} alCerrar={() => setDialogo(null)} alCeder={listo} />}
    </div>
  );
}

function DialogoCredito({ ficha, alCerrar, alGuardar }: { ficha: TFicha; alCerrar(): void; alGuardar(): Promise<void> }) {
  const [datos, setDatos] = useState(datosCreditoIniciales(ficha.cliente));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.put(`/cobranza/clientes/${ficha.cliente.id}/credito`, cuerpoCredito(datos));
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Condiciones de crédito de ${ficha.cliente.razonSocial}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <CamposCredito valor={datos} alCambiar={setDatos} />
        {aEntero(datos.limiteCredito) < ficha.deuda && aEntero(datos.limiteCredito) > 0 && <Aviso tipo="practica">El cliente ya debe {formatearPesos(ficha.deuda)}, más que el nuevo límite: no podrá comprar a crédito hasta pagar.</Aviso>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Guardar</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoCeder({ venta, alCerrar, alCeder }: { venta: VentaCredito; alCerrar(): void; alCeder(): Promise<void> }) {
  const [nombre, setNombre] = useState('');
  const [rut, setRut] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [anticipado, setAnticipado] = useState('');
  const [costo, setCosto] = useState('');
  const [conResponsabilidad, setConResponsabilidad] = useState(true);
  const [archivo, setArchivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const montoAnticipado = aEntero(anticipado);
  const montoCosto = aEntero(costo);
  const remanente = venta.saldo - montoAnticipado - montoCosto;

  const ceder = async (e: FormEvent) => {
    e.preventDefault();
    if (montoAnticipado <= 0) return setError('Indica cuánto anticipó el factoring');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/cobranza/ventas/${venta.id}/ceder`, {
        factoringNombre: nombre.trim(),
        factoringRut: rut,
        fecha,
        montoAnticipado,
        costo: montoCosto,
        conResponsabilidad,
        archivoNombre: archivo.trim() || undefined,
      });
      await alCeder();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Ceder ${nombreVenta(venta)} a factoring`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={ceder}>
        <p className="tenue">Saldo de la factura: {formatearPesos(venta.saldo)}. La cesión electrónica en el SII se hace en el portal del factoring; aquí solo se registra.</p>
        <div className="rejilla-2">
          <Campo etiqueta="Factoring" valor={nombre} alCambiar={setNombre} required maxLength={100} />
          <CampoRut etiqueta="RUT del factoring" valor={rut} alCambiar={setRut} required />
          <Campo etiqueta="Fecha de la cesión" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Monto anticipado (llega al banco)" inputMode="numeric" valor={anticipado} alCambiar={setAnticipado} required />
          <Campo etiqueta="Costo (intereses y comisión)" inputMode="numeric" valor={costo} alCambiar={setCosto} required />
          <Campo etiqueta="Archivo de la cesión (opcional)" valor={archivo} alCambiar={setArchivo} maxLength={120} placeholder="AEC-123.xml" ayuda="Solo el nombre, como referencia" />
        </div>
        <label className="casilla">
          <input type="checkbox" checked={conResponsabilidad} onChange={(e) => setConResponsabilidad(e.target.checked)} />
          Con responsabilidad: si el cliente no le paga al factoring, la empresa responde
        </label>
        {montoAnticipado > 0 && remanente !== 0 && (
          <p className="tenue chico">{remanente > 0 ? `Quedan ${formatearPesos(remanente)} que el factoring pagará cuando cobre la factura.` : `El anticipo más el costo superan el saldo en ${formatearPesos(-remanente)}: revisa los montos.`}</p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar cesión</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoIntereses({ clienteId, alCerrar, alEmitir }: { clienteId: string; alCerrar(): void; alEmitir(): Promise<void> }) {
  const { confirmar } = useConfirmar();
  const [hasta] = useState(hoy());
  const calculo = useQuery({
    queryKey: ['cobranza', 'intereses', clienteId, hasta],
    queryFn: async () => {
      const { data } = await api.post<{ datos: InteresPropuesto[] }>('/cobranza/intereses/calcular', null, { params: { hasta } });
      return data.datos.find((p) => p.cliente.id === clienteId) ?? null;
    },
  });
  const [monto, setMonto] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const p = calculo.data;
  const valor = monto === null ? p?.monto ?? 0 : aEntero(monto);

  const emitir = async () => {
    if (!p) return;
    if (valor <= 0) return setError('Indica el monto de los intereses');
    setError('');
    const seguro = await confirmar({
      titulo: '¿Emitir la nota de débito?', detalle: `Será electrónica, por ${formatearPesos(valor)} más IVA, a nombre del cliente.`, accion: 'Emitir nota de débito',
    });
    if (!seguro) return;
    setEnviando(true);
    try {
      await api.post('/cobranza/intereses/emitir', { clienteId, ventaIds: p.ventas.map((v) => v.id), monto: valor });
      await alEmitir();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Intereses por mora" alCerrar={alCerrar} ancho>
      <div className="formulario">
        <p className="tenue">Se calculan con la tasa mensual de la empresa, por los días de atraso de cada factura al {fechaDia(hasta)}. Es solo una propuesta: nada se registra hasta que emitas la nota de débito.</p>
        {calculo.error && <Aviso tipo="error">{mensajeError(calculo.error)}</Aviso>}
        {calculo.isLoading && <p className="tenue">Calculando…</p>}
        {calculo.isSuccess && !p && <p className="vacio tenue">El cliente no tiene facturas vencidas con intereses.</p>}
        {p && (
          <>
            <table className="tabla compacta">
              <thead><tr><th scope="col">Factura</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">Días de atraso</th><th scope="col" className="numero">Interés</th></tr></thead>
              <tbody>
                {p.ventas.map((v) => (
                  <tr key={v.id}><td>{nombreVenta(v)}</td><td className="numero">{formatearPesos(v.saldo)}</td><td className="numero">{v.diasAtraso}</td><td className="numero">{formatearPesos(v.interes)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row" colSpan={3}>Total calculado</th><th role="cell" className="numero">{formatearPesos(p.monto)}</th></tr></tfoot>
            </table>
            <Campo etiqueta="Monto a cobrar (neto, sin IVA)" inputMode="numeric" valor={monto ?? String(p.monto)} alCambiar={setMonto} ayuda="Puedes rebajarlo si lo conversaste con el cliente" />
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
          {p && <button className="boton primario" onClick={emitir} disabled={enviando || valor <= 0}>{enviando ? 'Emitiendo…' : 'Emitir nota de débito'}</button>}
        </div>
      </div>
    </Modal>
  );
}
