import { FormEvent, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { hoy } from '../compras/tipos';
import Modal from '../pos/Modal';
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
export default function DialogoCobro({
  cliente,
  ventas,
  chequesProtestados,
  alCerrar,
  alCobrar,
}: {
  cliente: { id: string; razonSocial: string };
  ventas: VentaCredito[];
  chequesProtestados: Cheque[];
  alCerrar(): void;
  alCobrar(): Promise<void>;
}) {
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
              <thead><tr><th>Documento</th><th>Vence</th><th className="numero">Saldo</th><th className="numero">Aplicar</th></tr></thead>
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
                  <th colSpan={3}>Aplicado</th>
                  <th className={`numero${aplicado !== valor ? ' texto-peligro' : ''}`}>{formatearPesos(aplicado)}</th>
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
