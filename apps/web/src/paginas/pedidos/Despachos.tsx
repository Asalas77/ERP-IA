import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { ESTADOS_DOCUMENTO, fechaDia } from '../../formato';
import { Paginacion } from '../precios/Paginacion';
import LibroGuias from './LibroGuias';
import { ESTADOS_DESPACHO, estadoDespacho, type DespachoResumen } from './tipos';

const POR_PAGINA = 50;

/** Guías de despacho emitidas y el libro de guías de cada mes. */
export default function Despachos() {
  const navegar = useNavigate();
  const { puede } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const de = (clave: string) => parametros.get(clave) ?? '';
  const [libro, estado, tipo, buscar] = [de('vista') === 'libro', de('estado'), de('tipo'), de('buscar')];
  const desde = Number(de('desde')) || 0;
  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    for (const [clave, valor] of Object.entries({ desde: '', ...cambios })) {
      if (valor) p.set(clave, valor);
      else p.delete(clave);
    }
    setParametros(p, { replace: true });
  };
  const lista = useQuery({
    queryKey: ['despachos', estado, tipo, buscar, desde],
    queryFn: async () =>
      (await api.get<{ datos: DespachoResumen[]; total: number }>('/despachos', { params: { estado: estado || undefined, tipo: tipo || undefined, buscar: buscar.trim() || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
    enabled: !libro,
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Guías de despacho</h1>
          <p className="tenue">Acompañan a la mercadería mientras viaja. Se emiten desde un pedido confirmado, un traslado en camino o una devolución a un proveedor.</p>
        </div>
        {puede('pedidos.facturar') && <Link to="/despachos/por-facturar" className="boton primario">Guías por facturar</Link>}
      </header>
      <div className="segmentos" role="group" aria-label="Qué ver">
        <button type="button" aria-pressed={!libro} className={libro ? '' : 'activo'} onClick={() => cambiar({ vista: '' })}>Guías</button>
        <button type="button" aria-pressed={libro} className={libro ? 'activo' : ''} onClick={() => cambiar({ vista: 'libro' })}>Libro del mes</button>
      </div>
      {libro ? <LibroGuias /> : (
        <>
          <section className="tarjeta filtros">
            <input type="search" aria-label="Buscar" placeholder="N°, folio, cliente o proveedor" value={buscar} onChange={(e) => cambiar({ buscar: e.target.value })} />
            <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
              <option value="">Todos los estados</option>
              {Object.entries(ESTADOS_DESPACHO).map(([k, v]) => <option key={k} value={k}>{k === 'emitido' ? 'Emitidas, sin facturar' : `${v.texto}s`}</option>)}
            </select>
            <select aria-label="Tipo" value={tipo} onChange={(e) => cambiar({ tipo: e.target.value })}>
              <option value="">Todos los tipos</option>
              <option value="venta">Ventas</option>
              <option value="traslado">Traslados internos</option>
              <option value="devolucion">Devoluciones a proveedores</option>
            </select>
          </section>
          {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
          <section className="tarjeta sin-relleno">
            {!lista.data ? (
              !lista.error && <p className="cargando tenue">Cargando…</p>
            ) : lista.data.datos.length === 0 ? (
              <p className="vacio tenue">{estado || tipo || buscar ? 'No hay guías con estos filtros.' : 'Todavía no hay guías de despacho.'}</p>
            ) : (
              <div className="tabla-ancha">
                <table className="tabla filas-enlace">
                  <thead><tr><th scope="col">Guía</th><th scope="col">Para</th><th scope="col" className="solo-escritorio">Folio</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th></tr></thead>
                  <tbody>
                    {lista.data.datos.map((d) => (
                      <tr key={d.id} onClick={() => navegar(`/despachos/${d.id}`)}>
                        <td><Link className="enlace-fila" to={`/despachos/${d.id}`} onClick={(e) => e.stopPropagation()}>N° {d.numero}</Link><div className="tenue chico">{fechaDia(d.fecha)}</div></td>
                        <td>
                          {d.devolucionProveedor?.proveedor.razonSocial ?? d.cliente?.razonSocial ?? `Sucursal ${d.traslado?.destino}`}
                          <div className="tenue chico">{d.devolucionProveedor ? `Devolución N° ${d.devolucionProveedor.numero}` : d.pedido ? `Pedido N° ${d.pedido.numero}` : `Traslado N° ${d.traslado?.numero}`}</div>
                        </td>
                        <td className="solo-escritorio">{d.documento ? (d.documento.folio ?? <span className="tenue">{ESTADOS_DOCUMENTO[d.documento.estado]?.texto}</span>) : <span className="tenue">Interna</span>}</td>
                        <td className="numero">{d.tipo === 'venta' ? formatearPesos(d.total) : '—'}</td>
                        <td><span className={`insignia ${estadoDespacho(d).tono}`}>{estadoDespacho(d).texto}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {lista.data && <Paginacion desde={desde} porPagina={POR_PAGINA} total={lista.data.total} alCambiar={(d) => cambiar({ desde: d ? String(d) : '' })} />}
        </>
      )}
    </div>
  );
}
