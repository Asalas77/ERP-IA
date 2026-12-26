import { FormEvent, useState } from 'react';
import { formatearPesos, MEDIOS_PAGO, MedioPago, parsearCantidad } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../../api';
import { nombreDocumento, rutVisible } from '../../formato';
import type { Cliente, DocumentoResumen } from '../../tipos';
import Modal from '../../componentes/Modal';
import SelectorCliente from './SelectorCliente';

interface VentaDevolucion {
  id: string;
  numero: number;
  creadaEn: string;
  cliente: { id: string; rut: string; razonSocial: string } | null;
  documento: DocumentoResumen | null;
  lineas: { linea: number; descripcion: string; cantidad: number; devuelta: number; precioUnitario: number; seriesVendidas: string[] }[];
}

interface Resultado {
  total: number;
  efectivoDevuelto: number | null;
  documento: DocumentoResumen | null;
}

/** Devolución de productos de una venta, con su nota de crédito si la venta tiene boleta o factura. */
export default function Devolucion({ cajaId, alCerrar, alTerminar }: { cajaId: string; alCerrar(): void; alTerminar(): void }) {
  const [numero, setNumero] = useState('');
  const [venta, setVenta] = useState<VentaDevolucion | null>(null);
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  /** Qué números de serie vuelven, por línea. */
  const [series, setSeries] = useState<Record<number, string[]>>({});
  const [motivo, setMotivo] = useState('');
  const [medio, setMedio] = useState<MedioPago>('efectivo');
  const [reingresa, setReingresa] = useState(true);
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [eligiendoCliente, setEligiendoCliente] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);

  const buscar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const { data } = await api.get<VentaDevolucion>('/ventas', { params: { numero } });
      setVenta(data);
      setCantidades({});
      setSeries({});
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  const necesitaCliente = Boolean(venta?.documento && !venta.cliente);
  const lineas = venta
    ? venta.lineas
        .map((l) => ({ linea: l.linea, cantidad: parsearCantidad(cantidades[l.linea] ?? '') ?? 0, ...(series[l.linea]?.length ? { series: series[l.linea] } : {}) }))
        .filter((l) => l.cantidad > 0)
    : [];

  const devolver = async (e: FormEvent) => {
    e.preventDefault();
    if (!venta || !lineas.length) return setError('Indica qué cantidad devuelve de al menos un producto');
    if (necesitaCliente && !cliente) return setError('Para la nota de crédito de una boleta, indica el cliente');
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.post<Resultado>(`/ventas/${venta.id}/devoluciones`, {
        id, lineas, motivo, medio, reingresaStock: reingresa, ...(medio === 'efectivo' ? { cajaId } : {}), ...(cliente ? { clienteId: cliente.id } : {}),
      });
      setResultado(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  if (resultado) {
    return (
      <Modal titulo="Devolución registrada" alCerrar={alTerminar}>
        <div className="formulario">
          {resultado.efectivoDevuelto !== null ? (
            <div className="cobro-vuelto"><span>Entrega en efectivo</span><strong>{formatearPesos(resultado.efectivoDevuelto)}</strong></div>
          ) : (
            <p>Devuelve {formatearPesos(resultado.total)} por {MEDIOS_PAGO.find((m) => m.codigo === medio)?.nombre.toLowerCase()}.</p>
          )}
          {resultado.documento && (
            <p className="tenue">
              {nombreDocumento(resultado.documento.tipoDte, resultado.documento.folio)}
              {resultado.documento.estado === 'por_emitir' ? ': se emitirá en cuanto API_SII responda.' : ' emitida.'}
            </p>
          )}
          <div className="acciones">
            {resultado.documento?.folio && <button className="boton secundario" onClick={() => abrirPdf(resultado.documento!.id)}>Ver nota de crédito</button>}
            <button className="boton primario" onClick={alTerminar}>Listo</button>
          </div>
        </div>
      </Modal>
    );
  }

  if (eligiendoCliente) {
    return <SelectorCliente titulo="Cliente de la nota de crédito" paraFacturar={false} alElegir={(c) => { setCliente(c); setEligiendoCliente(false); }} alCerrar={() => setEligiendoCliente(false)} />;
  }

  return (
    <Modal titulo="Devolución" alCerrar={alCerrar} ancho>
      {!venta ? (
        <form className="formulario" onSubmit={buscar}>
          <div className="campo">
            <label htmlFor="num-venta">N° de venta o código SC-… (está en el comprobante)</label>
            <input id="num-venta" autoComplete="off" className="grande" required value={numero} onChange={(e) => setNumero(e.target.value.toUpperCase().replace(/[^0-9A-FS-]/g, ''))} />
          </div>
          {error && <div className="aviso aviso-error">{error}</div>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
            <button className="boton primario">Buscar venta</button>
          </div>
        </form>
      ) : (
        <form className="formulario" onSubmit={devolver}>
          <p className="tenue">
            Venta N° {venta.numero} · {new Date(venta.creadaEn).toLocaleString('es-CL')}
            {venta.documento ? ` · ${nombreDocumento(venta.documento.tipoDte, venta.documento.folio)}` : ''}
          </p>
          <table className="tabla compacta">
            <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Vendido</th><th scope="col" className="numero">Devuelve</th></tr></thead>
            <tbody>
              {venta.lineas.map((l) => {
                const disponible = l.cantidad - l.devuelta;
                const vuelve = parsearCantidad(cantidades[l.linea] ?? '') ?? 0;
                return (
                  <tr key={l.linea}>
                    <td>{l.descripcion}{l.devuelta > 0 && <div className="tenue chico">ya devuelto: {l.devuelta.toLocaleString('es-CL')}</div>}
                      {l.seriesVendidas.length > 0 && vuelve > 0 && (
                        vuelve >= disponible ? (
                          <div className="tenue chico">Serie {l.seriesVendidas.join(', ')}</div>
                        ) : (
                          <fieldset className="casillas chico">
                            <legend className="tenue">Qué número vuelve</legend>
                            {l.seriesVendidas.map((n) => (
                              <label key={n} className="casilla">
                                <input
                                  type="checkbox"
                                  checked={series[l.linea]?.includes(n) ?? false}
                                  onChange={(e) => setSeries({ ...series, [l.linea]: [...(series[l.linea] ?? []).filter((x) => x !== n), ...(e.target.checked ? [n] : [])] })}
                                />{' '}
                                {n}
                              </label>
                            ))}
                          </fieldset>
                        )
                      )}
                    </td>
                    <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                    <td className="numero">
                      <input
                        aria-label={`Cantidad a devolver de ${l.descripcion}`}
                        inputMode="decimal"
                        className="entrada-corta"
                        disabled={disponible <= 0}
                        placeholder={disponible > 0 ? `máx. ${disponible.toLocaleString('es-CL')}` : '—'}
                        value={cantidades[l.linea] ?? ''}
                        onChange={(e) => setCantidades({ ...cantidades, [l.linea]: e.target.value })}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="campo">
            <label htmlFor="motivo-dev">Motivo</label>
            <input id="motivo-dev" required minLength={3} maxLength={90} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Producto fallado" />
          </div>
          <div className="segmentos" role="radiogroup" aria-label="Cómo se devuelve el dinero">
            {MEDIOS_PAGO.map((m) => (
              <button key={m.codigo} type="button" role="radio" aria-checked={medio === m.codigo} className={medio === m.codigo ? 'activo' : ''} onClick={() => setMedio(m.codigo)}>{m.nombre}</button>
            ))}
          </div>
          <label className="casilla"><input type="checkbox" checked={reingresa} onChange={(e) => setReingresa(e.target.checked)} /> Los productos vuelven al stock (desmárcalo si están dañados)</label>
          {venta.documento && (
            <div className="elegido-linea">
              <span>{venta.cliente ? `Cliente: ${venta.cliente.razonSocial}` : cliente ? `Cliente: ${cliente.razonSocial} (${rutVisible(cliente.rut)})` : 'La nota de crédito necesita el RUT y el nombre del cliente'}</span>
              {necesitaCliente && <button type="button" className="boton secundario chico" onClick={() => setEligiendoCliente(true)}>{cliente ? 'Cambiar' : 'Indicar cliente'}</button>}
            </div>
          )}
          {error && <div className="aviso aviso-error">{error}</div>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => setVenta(null)}>Otra venta</button>
            <button className="boton primario" disabled={ocupado || !lineas.length}>{ocupado ? 'Registrando…' : 'Registrar devolución'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
