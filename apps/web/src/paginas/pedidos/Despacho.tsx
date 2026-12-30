import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, fechaDia, fechaHora, rutVisible } from '../../formato';
import { preguntaAnular } from './anularGuia';
import { DocumentoTributario, refrescarVenta, Totales } from './comun';
import { TransporteUsado } from './FormTransporte';
import { estadoDespacho, type DespachoDetalle } from './tipos';

/** Una guía de despacho: qué se llevó, a dónde, en qué vehículo y qué factura la cobró. */
export default function Despacho() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['despacho', id], queryFn: async () => (await api.get<DespachoDetalle>(`/despachos/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const d = consulta.data;
  if (!d) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/despachos">Guías de despacho</Link></p>
        {consulta.error ? <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso> : <p className="tenue">Cargando…</p>}
      </div>
    );
  }
  const estado = estadoDespacho(d);
  const venta = d.tipo === 'venta';

  const anular = async () => {
    const motivo = await preguntar(preguntaAnular(d));
    if (!motivo) return;
    setError('');
    setOcupado(true);
    try {
      qc.setQueryData(['despacho', id], (await api.post<DespachoDetalle>(`/despachos/${id}/anular`, { motivo })).data);
      await refrescarVenta(qc);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/despachos">Guías de despacho</Link></p>
          <h1>Guía N° {d.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p>
            {d.devolucionProveedor ? <>Devolución a {d.devolucionProveedor.proveedor.razonSocial} <span className="tenue">{rutVisible(d.devolucionProveedor.proveedor.rut)}</span></>
              : d.cliente ? <>{d.cliente.razonSocial} <span className="tenue">{rutVisible(d.cliente.rut)}</span></> : `Traslado a la sucursal ${d.traslado?.destino}`}
          </p>
          <p className="tenue chico">
            {fechaDia(d.fecha)} · Emitida por {d.emision.por}
            {d.pedido && <> · <Link to={`/pedidos/${d.pedido.id}`}>Pedido N° {d.pedido.numero}</Link></>}
            {d.devolucionProveedor && <> · {puede('compras.ver') ? <Link to={`/devoluciones-proveedor/${d.devolucionProveedor.id}`}>Devolución N° {d.devolucionProveedor.numero}</Link> : `Devolución N° ${d.devolucionProveedor.numero}`}</>}
            {d.traslado && <> · <Link to={`/inventario/traslados/${d.traslado.id}`}>Traslado N° {d.traslado.numero}</Link></>}
            {d.ordenCliente && ` · Orden de compra ${d.ordenCliente}`}
          </p>
        </div>
        <div className="acciones-linea">
          {/* La guía de una devolución se anula con ella: la mercadería vuelve al stock. */}
          {d.estado === 'emitido' && d.tipo !== 'devolucion' && puede('despachos.emitir') && <button type="button" className="boton secundario" disabled={ocupado} onClick={anular}>Anular guía</button>}
          {venta && d.estado === 'emitido' && puede('pedidos.facturar') && <Link className="boton primario" to={`/despachos/por-facturar?cliente=${d.cliente?.id}`}>Facturar</Link>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {d.anulacion && (
        <Aviso>
          Anulada por {d.anulacion.por} el {fechaHora(d.anulacion.en)}: {d.anulacion.motivo}.
          {d.documento?.folio ? ' Al SII no se le informa: queda registrada como anulada en el libro de guías.' : ''}
        </Aviso>
      )}

      <section className="tarjeta">
        <dl className="datos-guia">
          <div><dt>Documento</dt><dd><DocumentoTributario documento={d.documento} interno="Nota de entrega interna, sin valor ante el SII" /></dd></div>
          <div><dt>Sale de</dt><dd>{[d.sucursal.nombre, d.sucursal.direccion, d.sucursal.comuna].filter(Boolean).join(', ')}</dd></div>
          <div><dt>Se entrega en</dt><dd>{[d.destino.direccion, d.destino.comuna, d.destino.ciudad].filter(Boolean).join(', ')}</dd></div>
          {d.factura && <div><dt>Factura</dt><dd>{d.factura.folio ? `N° ${d.factura.folio}` : `Venta N° ${d.factura.numero}`}</dd></div>}
          {d.nota && <div><dt>Nota</dt><dd>{d.nota}</dd></div>}
        </dl>
        <TransporteUsado transporte={d.transporte} />
      </section>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Productos</h2>
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Cantidad</th>{venta && <><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Desc.</th><th scope="col" className="numero">Total</th></>}</tr></thead>
            <tbody>
              {d.lineas.map((l) => (
                <tr key={l.linea}>
                  <td>{l.descripcion}{venta && l.exento ? ' (exento)' : ''}<div className="tenue chico">{l.sku}</div>{l.series.length > 0 && <div className="tenue chico">N° de serie: {l.series.join(', ')}</div>}</td>
                  <td className="numero">{cantidad(l.cantidad, l.unidad)}</td>
                  {venta && (
                    <>
                      <td className="numero">{formatearPesos(l.precioUnitario)}</td>
                      <td className="numero">{l.descuentoPorcentaje ? `${l.descuentoPorcentaje.toLocaleString('es-CL')} %` : ''}</td>
                      <td className="numero">{formatearPesos(l.total)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {venta && <Totales totales={d.totales} />}
      </section>
      <Relacionados tipo="despacho" documento={d} />
    </div>
  );
}
