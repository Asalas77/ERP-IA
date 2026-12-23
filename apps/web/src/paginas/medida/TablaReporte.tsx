import { Link } from 'react-router-dom';
import { useAuth } from '../../auth';
import { darFormato, variacion, type Orden, type Resultado } from './tipos';

/** Ficha de cada cosa por la que se puede agrupar, y el permiso que pide. */
const FICHAS: Record<string, { ruta(id: string): string; permiso?: string }> = {
  producto: { ruta: (id) => `/productos/${id}` },
  cliente: { ruta: (id) => `/cobranza/clientes/${id}`, permiso: 'cobranza.ver' },
  cuenta: { ruta: (id) => `/contabilidad/mayor?cuentaId=${id}`, permiso: 'contabilidad.ver' },
  promocion: { ruta: (id) => `/precios/promociones/${id}`, permiso: 'precios.editar' },
  lista_precio: { ruta: (id) => `/precios/listas/${id}`, permiso: 'precios.editar' },
};

/** Resultado de un reporte: una columna por cosa, con el total del período y, si se compara, la variación. Sin `alOrdenar`, los títulos no se pueden pulsar. */
export default function TablaReporte({ titulo, resultado: r, orden, alOrdenar }: { titulo: string; resultado: Resultado; orden?: Orden; alOrdenar?(o: Orden): void }) {
  const { puede } = useAuth();
  const columnas = r.columnas.filter((c) => !(r.anterior && c.clave.endsWith('_anterior')));
  const agrupado = columnas.some((c) => !c.esMedida);
  const celda = (x: Record<string, unknown>, c: Resultado['columnas'][number]) => {
    if (!c.esMedida) {
      const ficha = FICHAS[c.clave];
      const id = x[`${c.clave}_id`];
      const texto = darFormato(x[c.clave], c.tipo);
      return id && ficha && (!ficha.permiso || puede(ficha.permiso)) ? <Link to={ficha.ruta(String(id))} className="enlace-fila">{texto}</Link> : texto;
    }
    const ahora = x[c.clave] as number | null;
    if (!r.anterior) return darFormato(ahora, c.tipo);
    const antes = x[`${c.clave}_anterior`] as number | null;
    const v = variacion(ahora, antes);
    return (
      <>
        {darFormato(ahora, c.tipo)}
        <div className="tenue chico">
          {v !== null && v !== 0 && <>{v > 0 ? '▲ sube ' : '▼ baja '}{Math.abs(v).toLocaleString('es-CL')} % · </>}
          antes {darFormato(antes, c.tipo)}
        </div>
      </>
    );
  };

  return (
    <div className="tabla-desplazable sin-marco">
      <table className="tabla medida-tabla">
        <caption className="visualmente-oculto">{titulo}</caption>
        <thead>
          <tr>
            {columnas.map((c) => {
              const activa = orden?.campo === c.clave;
              return (
                <th key={c.clave} scope="col" className={c.esMedida ? 'numero' : undefined} aria-sort={activa ? (orden.direccion === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {alOrdenar && agrupado ? (
                    <button type="button" onClick={() => alOrdenar({ campo: c.clave, direccion: activa ? (orden.direccion === 'asc' ? 'desc' : 'asc') : c.esMedida ? 'desc' : 'asc' })}>
                      {c.nombre}<span aria-hidden="true">{activa ? (orden.direccion === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                    </button>
                  ) : c.nombre}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {r.filas.map((x, i) => (
            <tr key={i}>{columnas.map((c) => <td key={c.clave} className={c.esMedida ? 'numero' : undefined}>{celda(x, c)}</td>)}</tr>
          ))}
        </tbody>
        {agrupado && (
          <tfoot>
            <tr>
              {columnas.map((c, i) => (c.esMedida ? <td key={c.clave} className="numero">{celda(r.totales, c)}</td> : i === 0 ? <th key={c.clave} scope="row">Total</th> : <td key={c.clave} />))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
