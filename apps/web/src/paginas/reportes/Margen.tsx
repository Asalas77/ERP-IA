import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import type { Categoria } from '../../tipos';
import { hoy, inicioMes } from '../contabilidad/tipos';
import { descargarDesdeApi } from '../impuestos/comun';
import { BarrasHorizontales } from './Graficos';
import { porcentaje } from './PanelDueno';
import type { MargenProductos, OrdenMargen } from './tipos';

const LIMITE = 50;
const COLUMNAS: { valor: OrdenMargen; texto: string }[] = [
  { valor: 'unidades', texto: 'Unidades' },
  { valor: 'venta', texto: 'Venta neta' },
  { valor: 'margen', texto: 'Margen' },
  { valor: 'margen_pct', texto: 'Margen %' },
];
const esOrden = (v: string | null): v is OrdenMargen => COLUMNAS.some((c) => c.valor === v);
const participacion = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %`);

/**
 * Margen por producto: lo vendido en el rango (menos devoluciones), con el costo que registró el kardex al vender, el
 * margen en pesos y en %, y la participación de cada producto. Por categoría, con barras. Los de margen negativo se
 * resaltan.
 */
export default function Margen() {
  const [parametros, setParametros] = useSearchParams();
  const desde = parametros.get('desde') || inicioMes();
  const hasta = parametros.get('hasta') || hoy();
  const sucursalId = parametros.get('sucursalId') ?? '';
  const categoriaId = parametros.get('categoriaId') ?? '';
  const ordenParam = parametros.get('orden');
  const orden: OrdenMargen = esOrden(ordenParam) ? ordenParam : 'margen';
  const direccion = parametros.get('direccion') === 'asc' ? 'asc' : 'desc';
  const pagina = Math.max(0, Number(parametros.get('pagina')) || 0);
  const vista = parametros.get('ver') === 'categorias' ? 'categorias' : 'productos';
  const [error, setError] = useState('');
  const [descargando, setDescargando] = useState(false);

  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    // Al cambiar un filtro o el orden se vuelve a la primera página.
    if (!('pagina' in p)) siguiente.delete('pagina');
    setParametros(siguiente, { replace: true });
  };

  const sucursales = useSucursales();
  const { limitado, textoTodas } = useAccesoSucursales();
  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const filtros: Record<string, string> = { desde, hasta };
  if (sucursalId) filtros.sucursalId = sucursalId;
  if (categoriaId) filtros.categoriaId = categoriaId;
  const consulta = useQuery({
    queryKey: ['reportes', 'margen', desde, hasta, sucursalId, categoriaId, orden, direccion, pagina],
    queryFn: async () =>
      (await api.get<MargenProductos>('/reportes/margen-productos', { params: { ...filtros, orden, direccion, limite: LIMITE, desde_n: pagina * LIMITE } })).data,
    placeholderData: keepPreviousData,
    enabled: desde <= hasta,
  });
  const d = consulta.data;
  const negativos = d?.datos.filter((p) => p.alerta === 'margen_negativo' || p.margen < 0).length ?? 0;
  const paginas = d ? Math.ceil(d.total / LIMITE) : 0;

  /** Clic en otra columna: ordena de mayor a menor; en la misma: invierte el orden. */
  const ordenar = (o: OrdenMargen) => {
    const nuevaDireccion = o === orden && direccion === 'desc' ? 'asc' : 'desc';
    cambiar({ orden: o === 'margen' ? '' : o, direccion: nuevaDireccion === 'asc' ? 'asc' : '' });
  };

  const exportar = async () => {
    setError('');
    setDescargando(true);
    try {
      await descargarDesdeApi('/reportes/margen-productos.csv', { ...filtros, orden, direccion }, `margen-por-producto-${desde}-al-${hasta}.csv`);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setDescargando(false);
    }
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/">Inicio</Link></p>
          <h1>Margen por producto</h1>
          <p className="tenue">
            Del {fechaDia(desde)} al {fechaDia(hasta)}. Venta neta sin IVA, descontadas las devoluciones; el costo es el que registró el inventario al
            vender, el mismo del costo de ventas contable.
          </p>
        </div>
        <div className="acciones-linea">
          <button className="boton secundario" onClick={exportar} disabled={!d || descargando}>{descargando ? 'Descargando…' : 'Exportar CSV'}</button>
        </div>
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Desde</span>
          <input type="date" value={desde} max={hasta} onChange={(ev) => ev.target.value && cambiar({ desde: ev.target.value })} required />
        </label>
        <label className="filtro-fecha">
          <span>Hasta</span>
          <input type="date" value={hasta} min={desde} max={hoy()} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} required />
        </label>
        <label className="filtro-fecha">
          <span>Sucursal</span>
          <select value={sucursalId} onChange={(ev) => cambiar({ sucursalId: ev.target.value })}>
            {!(limitado && sucursales.data?.length === 1) && <option value="">{limitado ? textoTodas : 'Todas'}</option>}
            {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
        <label className="filtro-fecha">
          <span>Categoría</span>
          <select value={categoriaId} onChange={(ev) => cambiar({ categoriaId: ev.target.value })}>
            <option value="">Todas</option>
            {categorias.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        </label>
        {consulta.isFetching && d && <span className="tenue chico">Actualizando…</span>}
      </section>

      {desde > hasta && <Aviso tipo="practica">La fecha «desde» debe ser anterior o igual a «hasta».</Aviso>}
      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {d?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}

      {d && (
        <>
          <section className="cifras cifras-4 tarjeta" aria-label="Totales del período">
            <div>
              <span className="tenue chico">Venta neta</span>
              <strong>{formatearPesos(d.totales.venta)}</strong>
            </div>
            <div>
              <span className="tenue chico">Costo</span>
              <strong>{formatearPesos(d.totales.costo)}</strong>
            </div>
            <div>
              <span className="tenue chico">Margen</span>
              <strong className={d.totales.margen < 0 ? 'texto-peligro' : undefined}>{formatearPesos(d.totales.margen)}</strong>
            </div>
            <div>
              <span className="tenue chico">Margen %</span>
              <strong>{porcentaje(d.totales.margenPct)}</strong>
            </div>
          </section>

          {negativos > 0 && (
            <Aviso tipo="practica">
              {negativos === 1 ? 'Un producto se vendió' : `${negativos} productos se vendieron`} bajo su costo en esta página. Revisa su precio o su costo.
            </Aviso>
          )}

          <div className="segmentos pestanas-estados" role="tablist" aria-label="Vista">
            <button role="tab" aria-selected={vista === 'productos'} className={vista === 'productos' ? 'activo' : ''} onClick={() => cambiar({ ver: '' })}>Por producto</button>
            <button role="tab" aria-selected={vista === 'categorias'} className={vista === 'categorias' ? 'activo' : ''} onClick={() => cambiar({ ver: 'categorias' })}>Por categoría</button>
          </div>

          {vista === 'productos' ? (
            <section className="tarjeta sin-relleno" role="tabpanel" aria-label="Margen por producto">
              {d.datos.length === 0 ? (
                <div className="vacio">
                  <strong>Sin ventas en el período</strong>
                  <span className="tenue">Prueba con otro rango de fechas o sin filtros.</span>
                </div>
              ) : (
                <div className="tabla-desplazable sin-marco">
                  <table className="tabla compacta tabla-margen">
                    <thead>
                      <tr>
                        <th scope="col">Producto</th>
                        {COLUMNAS.slice(0, 2).map((c) => <ColumnaOrden key={c.valor} col={c} orden={orden} direccion={direccion} alOrdenar={ordenar} />)}
                        <th scope="col" className="numero">Costo</th>
                        {COLUMNAS.slice(2).map((c) => <ColumnaOrden key={c.valor} col={c} orden={orden} direccion={direccion} alOrdenar={ordenar} />)}
                        <th scope="col" className="numero">% de la venta</th>
                        <th scope="col" className="numero">% del margen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.datos.map((p) => {
                        const negativo = p.alerta === 'margen_negativo' || p.margen < 0;
                        return (
                          <tr key={p.productoId} className={negativo ? 'fila-negativa' : undefined}>
                            <td>
                              <Link to={`/productos/${p.productoId}`}>{p.nombre}</Link>
                              <div className="tenue chico">{[p.sku, p.categoria, p.conReceta ? 'costo por receta' : null].filter(Boolean).join(' · ')}</div>
                              {negativo && <span className="insignia peligro">Margen negativo</span>}
                            </td>
                            <td className="numero">{p.unidades.toLocaleString('es-CL', { maximumFractionDigits: 3 })}</td>
                            <td className="numero">{formatearPesos(p.venta)}</td>
                            <td className="numero">{formatearPesos(p.costo)}</td>
                            <td className={`numero${negativo ? ' texto-peligro' : ''}`}>{formatearPesos(p.margen)}</td>
                            <td className={`numero${negativo ? ' texto-peligro' : ''}`}>{porcentaje(p.margenPct)}</td>
                            <td className="numero">{participacion(p.participacionVenta)}</td>
                            <td className="numero">{participacion(p.participacionMargen)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">Total del período{paginas > 1 ? ' (todas las páginas)' : ''}</th>
                        <th />
                        <th role="cell" className="numero">{formatearPesos(d.totales.venta)}</th>
                        <th role="cell" className="numero">{formatearPesos(d.totales.costo)}</th>
                        <th role="cell" className={`numero${d.totales.margen < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(d.totales.margen)}</th>
                        <th role="cell" className="numero">{porcentaje(d.totales.margenPct)}</th>
                        <th role="cell" className="numero">100 %</th>
                        <th role="cell" className="numero">100 %</th>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              {paginas > 1 && (
                <div className="paginacion-margen">
                  <button className="boton secundario chico" disabled={pagina === 0} onClick={() => cambiar({ pagina: String(pagina - 1) })}>Anterior</button>
                  <span className="tenue chico">Página {pagina + 1} de {paginas} · {d.total.toLocaleString('es-CL')} productos</span>
                  <button className="boton secundario chico" disabled={pagina + 1 >= paginas} onClick={() => cambiar({ pagina: String(pagina + 1) })}>Siguiente</button>
                </div>
              )}
            </section>
          ) : (
            <section className="tarjeta" role="tabpanel" aria-label="Margen por categoría">
              {d.porCategoria.length === 0 ? (
                <p className="tenue">Sin ventas en el período.</p>
              ) : (
                <>
                  <h2>Margen por categoría</h2>
                  <BarrasHorizontales
                    titulo="Margen en pesos por categoría"
                    columnaValor="Margen"
                    filas={[...d.porCategoria]
                      .sort((a, b) => b.margen - a.margen)
                      .map((c) => ({ clave: c.categoriaId ?? 'sin', nombre: c.nombre, valor: c.margen, rotulo: `${formatearPesos(c.margen)} · ${porcentaje(c.margenPct)}` }))}
                  />
                  <div className="tabla-desplazable">
                    <table className="tabla compacta">
                      <thead>
                        <tr>
                          <th scope="col">Categoría</th>
                          <th scope="col" className="numero">Venta neta</th>
                          <th scope="col" className="numero">Costo</th>
                          <th scope="col" className="numero">Margen</th>
                          <th scope="col" className="numero">Margen %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.porCategoria.map((c) => (
                          <tr key={c.categoriaId ?? 'sin'} className={c.margen < 0 ? 'fila-negativa' : undefined}>
                            <td>{c.nombre}</td>
                            <td className="numero">{formatearPesos(c.venta)}</td>
                            <td className="numero">{formatearPesos(c.costo)}</td>
                            <td className={`numero${c.margen < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(c.margen)}</td>
                            <td className="numero">{porcentaje(c.margenPct)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

interface PropsColumnaOrden {
  col: { valor: OrdenMargen; texto: string };
  orden: OrdenMargen;
  direccion: 'asc' | 'desc';
  alOrdenar(o: OrdenMargen): void;
}

function ColumnaOrden({ col, orden, direccion, alOrdenar }: PropsColumnaOrden) {
  const activa = orden === col.valor;
  const siguiente = activa && direccion === 'desc' ? 'de menor a mayor' : 'de mayor a menor';
  return (
    <th scope="col" className="numero" aria-sort={activa ? (direccion === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button className="enlace-boton orden-columna" onClick={() => alOrdenar(col.valor)} title={`Ordenar por ${col.texto.toLowerCase()}, ${siguiente}`}>
        {col.texto}
        <span aria-hidden="true">{activa ? (direccion === 'asc' ? ' ▲' : ' ▼') : ''}</span>
      </button>
    </th>
  );
}
