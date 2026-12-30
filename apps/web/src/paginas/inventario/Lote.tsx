import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, fechaDia, fechaHora, nombreDocumento, plural, rutVisible } from '../../formato';
import Modal from '../../componentes/Modal';
import { Paginacion } from '../precios/Paginacion';
import { NOMBRE_MOVIMIENTO, textoVencimiento, type LoteDetalle, type MovimientoLote } from './tipos';

const POR_PAGINA = 50;
const ORIGENES: Record<string, { texto: string; ruta: string; permiso: string }> = {
  compra: { texto: 'Compra', ruta: '/compras', permiso: 'compras.ver' },
  recepcion: { texto: 'Orden de compra', ruta: '/ordenes-compra', permiso: 'compras.ver' },
  importacion: { texto: 'Importación', ruta: '/importaciones', permiso: 'compras.ver' },
  orden_produccion: { texto: 'Orden de producción', ruta: '/produccion', permiso: 'produccion.ver' },
  despacho: { texto: 'Guía de despacho', ruta: '/despachos', permiso: 'pedidos.ver' },
  devolucion_proveedor: { texto: 'Devolución a proveedor', ruta: '/devoluciones-proveedor', permiso: 'compras.ver' },
  traslado: { texto: 'Traslado', ruta: '/inventario/traslados', permiso: 'stock.trasladar' },
};

/** Trazabilidad de un lote: de dónde vino, dónde está y a quién se le vendió. */
export default function Lote() {
  const { id } = useParams();
  const [desde, setDesde] = useState(0);
  const [corrigiendo, setCorrigiendo] = useState(false);
  const [error, setError] = useState('');
  const [bajando, setBajando] = useState(false);
  const consulta = useQuery({
    queryKey: ['lotes', 'detalle', id, desde],
    queryFn: async () => (await api.get<LoteDetalle>(`/inventario/lotes/${id}`, { params: { limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });
  const l = consulta.data;
  if (consulta.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/inventario/vencimientos">Lotes y vencimientos</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos el lote')}</Aviso>
      </div>
    );
  }
  if (!l) return <div className="pagina tenue">Cargando…</div>;
  const u = l.producto.unidad;

  const descargar = async () => {
    setError('');
    setBajando(true);
    try {
      const { data } = await api.get<Blob>(`/inventario/lotes/${l.id}/trazabilidad.csv`, { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lote-${l.codigo.replace(/[^\w-]+/g, '-')}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError('No pudimos descargar la planilla. Inténtalo de nuevo.');
    } finally {
      setBajando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/inventario/vencimientos">Lotes y vencimientos</Link></p>
          <h1>Lote {l.codigo}</h1>
          <p className="tenue">
            <Link to={`/productos/${l.producto.id}`}>{l.producto.nombre}</Link> · {l.vencimiento ? `${textoVencimiento(l.dias!)} (${fechaDia(l.vencimiento)})` : 'Sin fecha de vencimiento'}
          </p>
        </div>
        <div className="acciones-linea">
          <button type="button" className="boton secundario" onClick={() => setCorrigiendo(true)}>Corregir fecha</button>
          <button type="button" className="boton secundario" onClick={descargar} disabled={bajando}>{bajando ? 'Descargando…' : 'Descargar planilla'}</button>
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}

      <section className="tarjeta cifras cifras-2">
        <div>
          <span className="tenue chico">Queda en stock</span>
          <strong>{cantidad(Math.round(l.existencias.reduce((t, e) => t + e.cantidad, 0) * 1000) / 1000, u)}</strong>
          {l.existencias.map((e) => <span key={e.sucursal.id} className="tenue chico">{e.sucursal.nombre}: {e.cantidad.toLocaleString('es-CL')}</span>)}
          {l.enCamino.map((e) => <span key={e.trasladoId} className="tenue chico"><Link to={`/inventario/traslados/${e.trasladoId}`}>Traslado N° {e.numero}</Link> a {e.destino.nombre}: {e.cantidad.toLocaleString('es-CL')} en camino</span>)}
        </div>
        <div>
          <span className="tenue chico">Vendido</span>
          <strong>{cantidad(l.vendido, u)}</strong>
          <span className="tenue chico">{plural(l.clientes, 'cliente identificado', 'clientes identificados')}{l.vendidoSinCliente > 0 ? ` · ${cantidad(l.vendidoSinCliente, u)} sin identificar al cliente` : ''}</span>
        </div>
      </section>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Recorrido</h2>
        {l.movimientos.length === 0 ? (
          <p className="vacio tenue">Este lote no tiene movimientos.</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Fecha</th><th scope="col">Movimiento</th><th scope="col">De dónde o a quién</th><th scope="col" className="numero">Cantidad</th></tr></thead>
              <tbody>
                {l.movimientos.map((m) => (
                  <tr key={m.id}>
                    <td className="tenue sin-salto">{fechaHora(m.fecha)}</td>
                    <td>
                      {NOMBRE_MOVIMIENTO[m.tipo] ?? m.tipo}
                      <div className="tenue chico">{[m.plato && `en ${m.plato}`, m.motivo, m.sucursal.nombre, m.usuario].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td><Contraparte movimiento={m} /></td>
                    <td className={`numero ${m.cantidad < 0 ? 'texto-peligro' : 'texto-exito'}`}>{m.cantidad > 0 ? '+' : ''}{m.cantidad.toLocaleString('es-CL')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <Paginacion desde={desde} porPagina={POR_PAGINA} total={l.total} alCambiar={setDesde} />
      {corrigiendo && <CorregirFecha lote={l} alCerrar={() => setCorrigiendo(false)} />}
    </div>
  );
}

function Contraparte({ movimiento: m }: { movimiento: MovimientoLote }) {
  const { puede } = useAuth();
  const origen = m.origen && ORIGENES[m.origen.tipo];
  return (
    <>
      {m.cliente && (
        <div>
          {puede('cobranza.ver') ? <Link to={`/cobranza/clientes/${m.cliente.id}`}>{m.cliente.nombre}</Link> : m.cliente.nombre}
          <div className="tenue chico">{[rutVisible(m.cliente.rut), m.cliente.telefono, m.cliente.email].filter(Boolean).join(' · ')}</div>
        </div>
      )}
      {m.proveedor && <div>{m.proveedor.nombre}<div className="tenue chico">{rutVisible(m.proveedor.rut)}</div></div>}
      {m.documento && <div className="chico">{nombreDocumento(m.documento.tipoDte, m.documento.folio)}</div>}
      {origen && <div className="chico">{puede(origen.permiso) ? <Link to={`${origen.ruta}/${m.origen!.id}`}>{origen.texto}</Link> : origen.texto}</div>}
      {m.lotesProduccion.map((x) => <div key={x.id} className="chico">{x.producto}: lote <Link to={`/inventario/lotes/${x.id}`}>{x.codigo}</Link></div>)}
      {!m.cliente && !m.proveedor && !m.documento && !origen && !m.lotesProduccion.length && <span className="tenue">—</span>}
    </>
  );
}

function CorregirFecha({ lote, alCerrar }: { lote: LoteDetalle; alCerrar(): void }) {
  const qc = useQueryClient();
  const [fecha, setFecha] = useState(lote.vencimiento ?? '');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  return (
    <Modal titulo={`Fecha del lote ${lote.codigo}`} alCerrar={alCerrar}>
      <form
        className="formulario"
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          setOcupado(true);
          try {
            await api.patch(`/inventario/lotes/${lote.id}`, { vencimiento: fecha || null });
            await qc.invalidateQueries({ queryKey: ['lotes'] });
            alCerrar();
          } catch (err) {
            setError(mensajeError(err));
            setOcupado(false);
          }
        }}
      >
        <p className="tenue">Cambia para todas las sucursales. Déjala vacía si este lote no vence.</p>
        <Campo etiqueta="Vence" type="date" valor={fecha} alCambiar={setFecha} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>Guardar fecha</button>
        </div>
      </form>
    </Modal>
  );
}
