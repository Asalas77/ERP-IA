import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, plural } from '../../formato';
import { Paginacion } from '../precios/Paginacion';
import { ESTADOS_DEVOLUCION, nombreCompra, type DevolucionBreve } from './tipos';

const POR_PAGINA = 50;

/** Mercadería devuelta a los proveedores y si ya llegó su nota de crédito. */
export default function Devoluciones() {
  const navegar = useNavigate();
  const { puede } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const de = (clave: string) => parametros.get(clave) ?? '';
  const [estado, buscar, proveedorId] = [de('estado'), de('buscar'), de('proveedorId')];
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
    queryKey: ['devoluciones-proveedor', estado, proveedorId, buscar, desde],
    queryFn: async () =>
      (await api.get<{ datos: DevolucionBreve[]; total: number }>('/devoluciones-proveedor', { params: { estado: estado || undefined, proveedorId: proveedorId || undefined, buscar: buscar.trim() || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Devoluciones a proveedores</h1>
          <p className="tenue">La mercadería que devolviste sale del stock y queda a la espera de la nota de crédito del proveedor.</p>
        </div>
        {puede('compras.editar') && <Link to="/devoluciones-proveedor/nueva" className="boton primario"><IconoMas tam={16} /> Nueva devolución</Link>}
      </header>
      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar" placeholder="N°, proveedor o folio de la compra" value={buscar} onChange={(e) => cambiar({ buscar: e.target.value })} />
        <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_DEVOLUCION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
      </section>
      {proveedorId && <p className="tenue">Solo las de un proveedor. <button type="button" className="boton fantasma chico" onClick={() => cambiar({ proveedorId: '' })}>Ver todas</button></p>}
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)} <button type="button" className="boton secundario chico" onClick={() => void lista.refetch()}>Reintentar</button></Aviso>}
      <section className="tarjeta sin-relleno">
        {!lista.data ? (
          !lista.error && <p className="cargando tenue">Cargando…</p>
        ) : lista.data.datos.length === 0 ? (
          <p className="vacio tenue">{estado || buscar || proveedorId ? 'No hay devoluciones con estos filtros.' : 'Todavía no has devuelto mercadería a un proveedor. También puedes partir desde la compra, con «Devolver mercadería».'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla filas-enlace">
              <thead><tr><th scope="col">Devolución</th><th scope="col">Proveedor</th><th scope="col" className="numero solo-escritorio">Costo</th><th scope="col" className="numero">Por acreditar</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {lista.data.datos.map((d) => (
                  <tr key={d.id} onClick={() => navegar(`/devoluciones-proveedor/${d.id}`)}>
                    <td><Link className="enlace-fila" to={`/devoluciones-proveedor/${d.id}`} onClick={(e) => e.stopPropagation()}>N° {d.numero}</Link><div className="tenue chico">{fechaDia(d.fecha)} · {d.sucursal.nombre}</div></td>
                    <td>{d.proveedor.razonSocial}<div className="tenue chico">{d.compra ? nombreCompra(d.compra.tipo, d.compra.folio) : d.motivo}</div></td>
                    <td className="numero solo-escritorio">{formatearPesos(d.costo)}</td>
                    <td className="numero">{d.estado === 'emitida' ? formatearPesos(d.pendiente) : <span className="tenue">—</span>}</td>
                    <td>
                      <span className={`insignia ${ESTADOS_DEVOLUCION[d.estado].tono}`}>{ESTADOS_DEVOLUCION[d.estado].texto}</span>
                      {d.estado === 'emitida' && d.dias > 0 && <div className="tenue chico">hace {plural(d.dias, 'día')}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {lista.data && <Paginacion desde={desde} porPagina={POR_PAGINA} total={lista.data.total} alCambiar={(d) => cambiar({ desde: d ? String(d) : '' })} />}
    </div>
  );
}
