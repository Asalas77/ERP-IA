import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { ESTADOS_DOCUMENTO, fechaDia, formatearMoneda, textoTipoCambio } from '../../formato';
import { ESTADOS_COBRO } from '../cobranza/tipos';
import Modal from '../../componentes/Modal';
import { nombreExportacion, type ExportacionDetalle } from './tipos';

/** Una factura de exportación: el documento y su estado en el SII, los datos de Aduana, el saldo y los cobros. */
export default function Exportacion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const consulta = useQuery({ queryKey: ['exportacion', id], queryFn: async () => (await api.get<ExportacionDetalle>(`/exportaciones/${id}`)).data });
  const x = consulta.data;
  const [anulando, setAnulando] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!x) return <div className="pagina tenue">Cargando…</div>;

  const doc = x.documento;
  const estadoDoc = doc ? ESTADOS_DOCUMENTO[doc.estado] ?? { texto: doc.estado, tono: 'neutra' as const } : null;
  const cobro = x.estadoCobro ? ESTADOS_COBRO[x.estadoCobro] : null;
  const emitida = !!doc?.folio;
  const accion = async (fn: () => Promise<unknown>) => {
    setError('');
    setOcupado(true);
    try {
      await fn();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const reintentar = () =>
    accion(async () => {
      await api.post(`/documentos/${doc!.id}/reintentar`);
      await qc.invalidateQueries({ queryKey: ['exportacion', id] });
      await qc.invalidateQueries({ queryKey: ['documentos'] });
    });
  const a = x.aduana;

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to="/exportaciones" className="tenue chico">← Exportaciones</Link>
          <h1>
            {nombreExportacion(x)}{' '}
            {x.estado === 'anulada' ? <span className="insignia neutra">Anulada</span> : estadoDoc && <span className={`insignia ${estadoDoc.tono}`}>{estadoDoc.texto}</span>}
          </h1>
          <p className="tenue">
            {x.cliente.razonSocial}{x.cliente.paisNombre ? ` (${x.cliente.paisNombre})` : ''}{x.cliente.identificadorFiscal ? ` · ${x.cliente.identificadorFiscal}` : ''} · {fechaDia(x.fecha)} · Sale de {x.sucursal.nombre}
          </p>
        </div>
        <div className="acciones-linea">
          {doc?.folio && <button className="boton secundario" onClick={() => accion(() => abrirPdf(doc.id))} disabled={ocupado}>PDF</button>}
          {doc && !doc.folio && x.estado !== 'anulada' && <button className="boton secundario" onClick={reintentar} disabled={ocupado}>Reintentar emisión</button>}
          {x.asientoId && <Link to={`/contabilidad/asientos/${x.asientoId}`} className="boton secundario">Asiento</Link>}
          {x.estado !== 'anulada' && puede('ventas.anular') && (
            <button className="boton secundario" onClick={() => setAnulando(true)} disabled={ocupado}>Anular</button>
          )}
        </div>
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {x.anulacion && <Aviso tipo="info">Anulada el {fechaDia(x.anulacion.fecha)}: {x.anulacion.motivo}</Aviso>}
      {doc?.error && !doc.folio && x.estado !== 'anulada' && <Aviso tipo="practica">No se ha podido emitir: {doc.error}</Aviso>}
      {!doc && x.estado !== 'anulada' && <Aviso tipo="info">La facturación electrónica no está activa: el documento queda por emitir.</Aviso>}

      <section className="tarjeta cifras">
        <div><span className="tenue chico">Total</span><strong>{formatearMoneda(x.totalOrigen, x.moneda)}</strong><span className="tenue chico">{formatearPesos(x.total)} a {textoTipoCambio(x.tipoCambio)}</span></div>
        <div>
          <span className="tenue chico">Saldo por cobrar{cobro ? ` · ${cobro.texto.toLowerCase()}` : ''}</span>
          <strong>{formatearMoneda(x.saldoOrigen, x.moneda)}</strong>
          {x.saldoOrigen > 0 && <span className="tenue chico">{formatearPesos(x.saldoRegistrado)} registrado</span>}
        </div>
        <div>
          <span className="tenue chico">Condición</span>
          <strong>{x.condicion === 'contado' ? 'Contado' : 'Crédito'}</strong>
          <span className="tenue chico">Vence el {fechaDia(x.vencimiento)}</span>
        </div>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado"><h2>Detalle</h2></div>
        <table className="tabla">
          <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Precio unitario</th><th scope="col" className="numero">Total</th></tr></thead>
          <tbody>
            {x.lineas.map((l) => (
              <tr key={l.linea}>
                <td><Link to={`/productos/${l.productoId}`}>{l.descripcion}</Link>
                  {l.series.length > 0 && <div className="tenue chico">N° de serie: {l.series.join(', ')}</div>}
                  {l.seriesPorAnotar > 0 && (
                    <div className="chico">{l.seriesPorAnotar === 1 ? 'Falta 1 número de serie' : `Faltan ${l.seriesPorAnotar} números de serie`}{puede('ventas.crear') && <> · <Link to={`/inventario/series?venta=${x.numero}`}>Anotar</Link></>}</div>
                  )}
                </td>
                <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                <td className="numero">{formatearMoneda(l.precioUnitario, x.moneda)}</td>
                <td className="numero">{formatearMoneda(l.totalOrigen, x.moneda)}<div className="tenue chico">{formatearPesos(l.total)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totales">
          <dt>Exento</dt><dd>{formatearMoneda(x.totalOrigen, x.moneda)}</dd>
          <dt><strong>Total</strong></dt><dd><strong>{formatearMoneda(x.totalOrigen, x.moneda)}</strong></dd>
          <dt>Equivalente en pesos</dt><dd>{formatearPesos(x.total)}</dd>
          <dt>Tipo de cambio</dt><dd>{textoTipoCambio(x.tipoCambio)}</dd>
        </dl>
      </section>

      <section className="tarjeta">
        <h2>Datos de Aduana</h2>
        <dl className="datos-din">
          <dt>Modalidad de venta</dt><dd>{a.modalidad.nombre}</dd>
          <dt>Cláusula</dt><dd>{a.clausula.nombre} · {formatearMoneda(a.totalClausula, x.moneda)}</dd>
          <dt>Vía de transporte</dt><dd>{a.via.nombre}{a.nombreTransporte ? ` · ${a.nombreTransporte}` : ''}</dd>
          <dt>Forma de pago</dt><dd>{a.formaPago.nombre}</dd>
          <dt>Puerto de embarque</dt><dd>{a.puertoEmbarque.nombre}</dd>
          <dt>Puerto de desembarque</dt><dd>{a.puertoDesembarque.nombre}</dd>
          <dt>País de destino</dt><dd>{a.paisDestino.nombre}</dd>
          {a.flete != null && <><dt>Flete</dt><dd>{formatearMoneda(a.flete, x.moneda)}</dd></>}
          {a.seguro != null && <><dt>Seguro</dt><dd>{formatearMoneda(a.seguro, x.moneda)}</dd></>}
          {a.totalBultos != null && <><dt>Bultos</dt><dd>{a.totalBultos}{a.tipoBulto ? ` · ${a.tipoBulto.nombre}` : ''}</dd></>}
          {a.pesoBruto != null && <><dt>Peso bruto</dt><dd>{a.pesoBruto.toLocaleString('es-CL')} {a.unidadPeso?.nombre ?? ''}</dd></>}
          {a.pesoNeto != null && <><dt>Peso neto</dt><dd>{a.pesoNeto.toLocaleString('es-CL')} {a.unidadPeso?.nombre ?? ''}</dd></>}
        </dl>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Cobros</h2>
            <p className="tenue chico">Se registran en la ficha del cliente, en Cobranza, en {x.moneda}.</p>
          </div>
          {x.saldoOrigen > 0 && x.estado !== 'anulada' && puede('cobranza.ver') && (
            <Link to={`/cobranza/clientes/${x.cliente.id}`} className="boton secundario chico">Ir a cobrar</Link>
          )}
        </div>
        {x.cobros.length === 0 ? (
          <p className="vacio tenue">Todavía no hay cobros.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Cobro</th><th scope="col" className="numero">Monto</th><th scope="col" className="numero">Pesos recibidos</th><th scope="col" className="numero">Diferencia de cambio</th></tr></thead>
            <tbody>
              {x.cobros.map((c) => (
                <tr key={c.id} className={c.estado === 'anulado' ? 'inactiva' : undefined}>
                  <td><strong>N° {c.numero}</strong> {c.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}<div className="tenue chico">{fechaDia(c.fecha)}</div></td>
                  <td className="numero">{formatearMoneda(c.montoOrigen, x.moneda)}<div className="tenue chico">a {textoTipoCambio(c.tipoCambio)}</div></td>
                  <td className="numero">{formatearPesos(c.monto)}<div className="tenue chico">rebaja {formatearPesos(c.montoRebajado)}</div></td>
                  <td className={`numero${c.diferenciaCambio < 0 ? ' texto-peligro' : ''}`}>
                    {c.diferenciaCambio === 0 ? formatearPesos(0) : `${c.diferenciaCambio > 0 ? 'Ganancia' : 'Pérdida'} de ${formatearPesos(Math.abs(c.diferenciaCambio))}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {x.nota && <p className="tenue">Nota: {x.nota}</p>}
      <Relacionados tipo="venta" documento={x} />

      {anulando && (
        <DialogoAnular
          exportacion={x}
          emitida={emitida}
          alCerrar={() => setAnulando(false)}
          alListo={async (nuevo) => {
            qc.setQueryData(['exportacion', id], nuevo);
            await qc.invalidateQueries({ queryKey: ['exportaciones'] });
            await qc.invalidateQueries({ queryKey: ['cobranza'] });
          }}
        />
      )}
    </div>
  );
}

function DialogoAnular({ exportacion: x, emitida, alCerrar, alListo }: { exportacion: ExportacionDetalle; emitida: boolean; alCerrar(): void; alListo(x: ExportacionDetalle): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const anular = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ExportacionDetalle>(`/exportaciones/${x.id}/anular`, { motivo: motivo.trim() });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  if (emitida) {
    return (
      <Modal titulo={`Anular ${nombreExportacion(x).toLowerCase()}`} alCerrar={alCerrar}>
        <p>La factura de exportación ya se emitió al SII: se anula con una nota de crédito de exportación (112), que todavía no está disponible en el sistema.</p>
        <div className="acciones"><button type="button" className="boton primario" onClick={alCerrar}>Entendido</button></div>
      </Modal>
    );
  }
  return (
    <Modal titulo={`Anular ${nombreExportacion(x).toLowerCase()}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={anular}>
        <p className="tenue">Como no se emitió al SII, se puede anular: la mercadería vuelve al stock y se reversa el asiento. No se puede deshacer.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={200} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Anulando…' : 'Anular'}</button>
        </div>
      </form>
    </Modal>
  );
}
