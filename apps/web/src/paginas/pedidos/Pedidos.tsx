import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fecha, fechaDia } from '../../formato';
import { Paginacion } from '../precios/Paginacion';
import { ENTREGAS, ESTADOS_PEDIDO, FACTURACIONES, type PedidoResumen } from './tipos';

const POR_PAGINA = 50;

/** Pedidos de venta a empresas. */
export default function Pedidos() {
  const navegar = useNavigate();
  const { puede } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const de = (clave: string) => parametros.get(clave) ?? '';
  const [estado, entrega, buscar, atrasados] = [de('estado'), de('entrega'), de('buscar'), de('atrasados') === 'true'];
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
    queryKey: ['pedidos', estado, entrega, buscar, atrasados, desde],
    queryFn: async () =>
      (await api.get<{ datos: PedidoResumen[]; total: number }>('/pedidos', {
        params: { estado: estado || undefined, entrega: entrega || undefined, buscar: buscar.trim() || undefined, atrasados: atrasados || undefined, limite: POR_PAGINA, desde },
      })).data,
    placeholderData: keepPreviousData,
  });
  const filtrado = Boolean(estado || entrega || buscar || atrasados);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Pedidos</h1>
          <p className="tenue">Ventas a empresas: se confirma el pedido, se entrega con guías y se factura, sin pasar por la caja.</p>
        </div>
        {puede('pedidos.crear') && <Link to="/pedidos/nuevo" className="boton primario"><IconoMas tam={16} /> Nuevo pedido</Link>}
      </header>
      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar" placeholder="N°, cliente u orden de compra" value={buscar} onChange={(e) => cambiar({ buscar: e.target.value })} />
        <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_PEDIDO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <select aria-label="Entrega" value={entrega} onChange={(e) => cambiar({ entrega: e.target.value })}>
          <option value="">Con y sin entregas</option>
          {Object.entries(ENTREGAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="casilla"><input type="checkbox" checked={atrasados} onChange={(e) => cambiar({ atrasados: e.target.checked ? 'true' : '' })} /> Atrasados</label>
      </section>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {!lista.data ? (
          !lista.error && <p className="cargando tenue">Cargando…</p>
        ) : lista.data.datos.length === 0 ? (
          <p className="vacio tenue">{filtrado ? 'No hay pedidos con estos filtros.' : 'Todavía no hay pedidos.'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla filas-enlace">
              <thead><tr><th scope="col">Pedido</th><th scope="col">Cliente</th><th scope="col" className="solo-escritorio">Entrega</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {lista.data.datos.map((p) => (
                  <tr key={p.id} onClick={() => navegar(`/pedidos/${p.id}`)}>
                    <td><Link className="enlace-fila" to={`/pedidos/${p.id}`} onClick={(e) => e.stopPropagation()}>N° {p.numero}</Link><div className="tenue chico">{fecha(p.creadoEn)}</div></td>
                    <td>{p.cliente.razonSocial}{p.ordenCliente && <div className="tenue chico">Orden de compra {p.ordenCliente}</div>}</td>
                    <td className="solo-escritorio">
                      {p.fechaEntrega ? fechaDia(p.fechaEntrega) : <span className="tenue">Sin fecha</span>}
                      {p.atrasado && <div className="chico texto-peligro">Atrasado</div>}
                    </td>
                    <td className="numero">{formatearPesos(p.total)}</td>
                    <td>
                      <span className={`insignia ${ESTADOS_PEDIDO[p.estado].tono}`}>{ESTADOS_PEDIDO[p.estado].texto}</span>
                      {(p.estado === 'confirmado' || p.estado === 'cerrado') && <div className="tenue chico">{ENTREGAS[p.estadoEntrega]} · {FACTURACIONES[p.estadoFacturacion]}</div>}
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
