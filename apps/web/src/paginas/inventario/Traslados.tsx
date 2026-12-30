import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fecha, plural } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import { Paginacion } from '../precios/Paginacion';
import SugerenciasTraslado from './SugerenciasTraslado';
import { ESTADOS_TRASLADO, type TrasladoResumen } from './tipos';

const POR_PAGINA = 50;

/** Traslados de mercadería entre sucursales, y qué conviene traer a cada una. */
export default function Traslados() {
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const sugerencias = parametros.get('vista') === 'sugerencias';
  const estado = parametros.get('estado') ?? '';
  const sucursalId = parametros.get('sucursalId') ?? '';
  const desde = Number(parametros.get('desde')) || 0;
  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    for (const [clave, valor] of Object.entries({ desde: '', ...cambios })) {
      if (valor) p.set(clave, valor);
      else p.delete(clave);
    }
    setParametros(p, { replace: true });
  };

  const sucursales = useSucursales({ todas: true });
  const { permitida, limitado, textoTodas } = useAccesoSucursales();
  const lista = useQuery({
    queryKey: ['traslados', estado, sucursalId, desde],
    queryFn: async () =>
      (await api.get<{ total: number; datos: TrasladoResumen[] }>('/inventario/traslados', { params: { estado: estado || undefined, sucursalId: sucursalId || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
    enabled: !sugerencias,
  });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const propias = sucursales.data?.filter((s) => permitida(s.id)) ?? [];

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Traslados</h1>
          <p className="tenue">Mercadería que pasa de una sucursal a otra. Al enviarla sale del origen y queda en camino; al recibirla entra al destino.</p>
        </div>
        {activas.length > 1 && <Link to="/inventario/traslados/nuevo" className="boton primario"><IconoMas tam={16} /> Nuevo traslado</Link>}
      </header>

      {sucursales.data && activas.length < 2 && <Aviso tipo="info">Para trasladar mercadería necesitas al menos dos sucursales activas.</Aviso>}
      <div className="segmentos" role="group" aria-label="Qué ver">
        <button type="button" aria-pressed={!sugerencias} className={sugerencias ? '' : 'activo'} onClick={() => cambiar({ vista: '' })}>Traslados</button>
        <button type="button" aria-pressed={sugerencias} className={sugerencias ? 'activo' : ''} onClick={() => cambiar({ vista: 'sugerencias' })}>Qué conviene traer</button>
      </div>

      {sugerencias ? (
        activas.length > 1 && <SugerenciasTraslado sucursales={activas.filter((s) => permitida(s.id))} />
      ) : (
        <>
          <section className="tarjeta filtros">
            <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
              <option value="">Todos los estados</option>
              {Object.entries(ESTADOS_TRASLADO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
            </select>
            {!(limitado && propias.length < 2) && (
              <select aria-label="Sucursal de origen o destino" value={sucursalId} onChange={(e) => cambiar({ sucursalId: e.target.value })}>
                <option value="">{textoTodas}</option>
                {propias.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            )}
          </section>
          {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
          <section className="tarjeta sin-relleno">
            {!lista.data ? (
              !lista.error && <p className="cargando tenue">Cargando…</p>
            ) : lista.data.datos.length === 0 ? (
              <p className="vacio tenue">{estado || sucursalId ? 'No hay traslados con estos filtros.' : 'Todavía no hay traslados.'}</p>
            ) : (
              <div className="tabla-ancha">
                <table className="tabla filas-enlace">
                  <thead><tr><th scope="col">Traslado</th><th scope="col">Desde</th><th scope="col">Hacia</th><th scope="col" className="numero">Productos</th><th scope="col">Fecha</th><th scope="col">Estado</th></tr></thead>
                  <tbody>
                    {lista.data.datos.map((t) => (
                      <tr key={t.id} onClick={() => navegar(`/inventario/traslados/${t.id}`)}>
                        <td>
                          <Link className="enlace-fila" to={`/inventario/traslados/${t.id}`} onClick={(e) => e.stopPropagation()}>N° {t.numero}</Link>
                          {t.nota && <div className="tenue chico">{t.nota}</div>}
                        </td>
                        <td>{t.origen.nombre}</td>
                        <td>{t.destino.nombre}</td>
                        <td className="numero">{t.productos}</td>
                        <td className="tenue sin-salto">{fecha(t.anuladoEn ?? t.recibidoEn ?? t.enviadoEn ?? t.creadoEn)}</td>
                        <td>
                          <span className={`insignia ${ESTADOS_TRASLADO[t.estado].tono}`}>{ESTADOS_TRASLADO[t.estado].texto}</span>
                          {t.conDiferencia && <div className="chico texto-peligro">Llegó incompleto</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {lista.data && (
            <>
              {lista.data.total > 0 && lista.data.total <= POR_PAGINA && <p className="tenue chico">{plural(lista.data.total, 'traslado')}</p>}
              <Paginacion desde={desde} porPagina={POR_PAGINA} total={lista.data.total} alCambiar={(d) => cambiar({ desde: d ? String(d) : '' })} />
            </>
          )}
        </>
      )}
    </div>
  );
}
