import { Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { BarraFiltros, BotonesInforme, consultaLibro, EncabezadoImpresion, rutaCon, useFiltrosLibro } from './comun';
import { descargarCsv, hoy, inicioMes, nombreTipoAsiento, numeroAsiento, type LibroDiario } from './tipos';

/** Libro diario: los asientos del período en orden, con sus líneas. Por defecto, el mes en curso. */
export default function Diario() {
  const { filtros, cambiar } = useFiltrosLibro({ desde: inicioMes(), hasta: hoy() });
  const consulta = useQuery({
    queryKey: ['contabilidad', 'diario', filtros],
    queryFn: async () => (await api.get<LibroDiario>('/contabilidad/diario', { params: consultaLibro(filtros) })).data,
  });
  const d = consulta.data;

  const exportar = () => {
    if (!d) return;
    const filas: (string | number)[][] = [['Asiento', 'Fecha', 'Tipo', 'Glosa', 'Código', 'Cuenta', 'Detalle', 'Debe', 'Haber']];
    for (const a of d.asientos) {
      for (const l of a.lineas) {
        filas.push([`${a.numero}/${a.anio}`, a.fecha, nombreTipoAsiento(a.tipo), a.glosa, l.cuenta.codigo, l.cuenta.nombre, [l.auxiliar?.nombre, l.glosa].filter(Boolean).join(' · '), l.debe, l.haber]);
      }
    }
    filas.push(['', '', '', 'Totales', '', '', '', d.totalDebe, d.totalHaber]);
    descargarCsv(`libro-diario-${filtros.desde}-al-${filtros.hasta}`, filas);
  };

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Libro diario</h1>
          <p className="tenue no-imprimir">Los asientos vigentes del período, en orden de fecha y número.</p>
        </div>
        <BotonesInforme alExportar={exportar} deshabilitado={!d?.asientos.length} />
      </header>
      <BarraFiltros filtros={filtros} cambiar={cambiar} />
      <EncabezadoImpresion titulo="Libro diario" filtros={filtros} />
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {d?.truncado && <Aviso tipo="practica">Se muestran los primeros 500 asientos. Acota las fechas para ver el resto.</Aviso>}

      <section className="tarjeta sin-relleno">
        {d && d.asientos.length === 0 ? (
          <p className="vacio tenue">No hay asientos en esas fechas.</p>
        ) : !d ? (
          !consulta.error && <p className="cargando tenue">Cargando…</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta tabla-libro">
              <thead>
                <tr><th scope="col">Cuenta</th><th scope="col">Detalle</th><th scope="col" className="numero">Debe</th><th scope="col" className="numero">Haber</th></tr>
              </thead>
              <tbody>
                {d.asientos.map((a) => (
                  <Fragment key={a.id}>
                    <tr className="fila-asiento">
                      <td colSpan={4}>
                        <Link to={`/contabilidad/asientos/${a.id}`}><strong>{numeroAsiento(a)}</strong></Link> · {fechaDia(a.fecha)} · {a.glosa}
                        <span className="tenue chico"> · {nombreTipoAsiento(a.tipo)}</span>
                      </td>
                    </tr>
                    {a.lineas.map((l) => (
                      <tr key={l.linea}>
                        <td className={l.haber ? 'cuenta-haber' : undefined}>
                          <Link to={rutaCon('/contabilidad/mayor', filtros, { cuentaId: l.cuenta.id })} className="enlace-cuenta">
                            <span className="codigo-cuenta">{l.cuenta.codigo}</span> {l.cuenta.nombre}
                          </Link>
                        </td>
                        <td className="chico tenue">{[l.auxiliar?.nombre, l.centroCosto?.nombre, l.glosa].filter(Boolean).join(' · ')}</td>
                        <td className="numero">{l.debe ? formatearPesos(l.debe) : ''}</td>
                        <td className="numero">{l.haber ? formatearPesos(l.haber) : ''}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>Totales del período</th>
                  <th role="cell" className="numero">{formatearPesos(d.totalDebe)}</th>
                  <th role="cell" className="numero">{formatearPesos(d.totalHaber)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
