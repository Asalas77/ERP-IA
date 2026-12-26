import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { hoy } from '../compras/tipos';
import { descargarDesdeApi } from '../impuestos/comun';
import type { LibroGuias as TLibro } from './tipos';

/** Libro de guías de despacho de un mes, con las anuladas, y su descarga en CSV. */
export default function LibroGuias() {
  const [mes, setMes] = useState(() => hoy().slice(0, 7));
  const [error, setError] = useState('');
  const consulta = useQuery({
    queryKey: ['libro-guias', mes],
    queryFn: async () => (await api.get<TLibro>('/despachos/libro', { params: { mes } })).data,
    enabled: /^\d{4}-\d{2}$/.test(mes),
    placeholderData: keepPreviousData,
  });
  const l = consulta.data;
  const descargar = () => descargarDesdeApi('/despachos/libro.csv', { mes }, `libro-guias-${mes}.csv`).then(() => setError(''), (e) => setError(mensajeError(e, 'No pudimos descargar el libro')));

  return (
    <>
      <section className="tarjeta filtros">
        <label>Mes <input type="month" value={mes} max={hoy().slice(0, 7)} onChange={(e) => setMes(e.target.value)} /></label>
        <button type="button" className="boton secundario" disabled={!l?.datos.length} onClick={descargar}>Descargar CSV</button>
      </section>
      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {!l ? (
          !consulta.error && <p className="cargando tenue">Cargando…</p>
        ) : l.datos.length === 0 ? (
          <p className="vacio tenue">No hay guías en este mes.</p>
        ) : (
          <>
            <div className="tabla-ancha">
              <table className="tabla compacta">
                <thead><tr><th scope="col">Folio</th><th scope="col">Fecha</th><th scope="col">Cliente</th><th scope="col">Tipo</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th><th scope="col">Factura</th></tr></thead>
                <tbody>
                  {l.datos.map((d) => (
                    <tr key={d.id}>
                      <td><Link to={`/despachos/${d.id}`}>{d.folio ?? `Interna ${d.numero}`}</Link></td>
                      <td className="sin-salto">{fechaDia(d.fecha)}</td>
                      <td>{d.cliente}</td>
                      <td>{d.tipo === 'venta' ? 'Venta' : 'Traslado interno'}</td>
                      <td className="numero">{formatearPesos(d.total)}</td>
                      <td>{d.estado === 'vigente' ? 'Vigente' : <span className="insignia neutra">Anulada</span>}</td>
                      <td>{d.factura ? (d.factura.folio ?? `Interna ${d.factura.numero}`) : <span className="tenue">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="vacio tenue">{plural(l.totales.vigentes, 'guía vigente', 'guías vigentes')} por {formatearPesos(l.totales.total)}{l.totales.anuladas > 0 ? ` y ${plural(l.totales.anuladas, 'anulada')}` : ''}.</p>
          </>
        )}
      </section>
    </>
  );
}
