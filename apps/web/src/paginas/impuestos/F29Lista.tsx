import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaHora } from '../../formato';
import { periodoPorDefecto } from './comun';
import { ESTADOS_DECLARACION, nombreMes, type ResumenF29 } from './tipos';

const pesos = (n: number | null) => (n === null ? <span className="tenue">—</span> : formatearPesos(n));

/**
 * Los últimos 24 meses con su formulario 29. ERP-IA calcula la propuesta y muestra de dónde sale cada línea; la
 * persona la presenta en sii.cl y luego anota el folio y el pago.
 */
export default function F29Lista() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [error, setError] = useState('');
  const [calculando, setCalculando] = useState(false);
  const lista = useQuery({
    queryKey: ['impuestos', 'f29'],
    queryFn: async () => (await api.get<{ datos: ResumenF29[] }>('/impuestos/f29')).data.datos,
  });

  const anterior = periodoPorDefecto();
  const delAnterior = lista.data?.find((d) => d.periodo === anterior);
  const puedeCalcular = puede('impuestos.gestionar') && (!delAnterior || !delAnterior.estado || delAnterior.estado === 'borrador');

  const calcular = async () => {
    setError('');
    setCalculando(true);
    try {
      await api.post(`/impuestos/f29/${anterior}/calcular`);
      await qc.invalidateQueries({ queryKey: ['impuestos'] });
      navegar(`/impuestos/f29/${anterior}`);
    } catch (e) {
      setError(mensajeError(e));
      setCalculando(false);
    }
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>IVA y PPM mensual (F29)</h1>
          <p className="tenue">
            ERP-IA prepara la propuesta del formulario 29 con tus ventas y compras. Tú la presentas en sii.cl con tu clave y después anotas aquí el folio y el pago.
          </p>
        </div>
        <div className="acciones-linea">
          {puedeCalcular && (
            <button className="boton primario" onClick={calcular} disabled={calculando}>
              {calculando ? 'Calculando…' : `${delAnterior?.estado ? 'Recalcular' : 'Calcular'} ${nombreMes(anterior)}`}
            </button>
          )}
        </div>
      </header>
      {(error || lista.error) && <Aviso tipo="error">{error || mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.isLoading ? (
          <p className="cargando tenue">Cargando…</p>
        ) : lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay meses para mostrar.</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th scope="col">Mes</th>
                <th scope="col">Estado</th>
                <th scope="col" className="numero">IVA a pagar</th>
                <th scope="col" className="numero solo-escritorio">Remanente</th>
                <th scope="col" className="numero">Total a pagar</th>
                <th scope="col" className="solo-escritorio">Folio</th>
              </tr>
            </thead>
            <tbody>
              {lista.data?.map((d) => {
                const e = d.estado ? ESTADOS_DECLARACION[d.estado] : null;
                const ruta = `/impuestos/f29/${d.periodo}`;
                return (
                  <tr key={d.periodo} className="fila-enlace" onClick={() => navegar(ruta)}>
                    <td>
                      <Link to={ruta} onClick={(ev) => ev.stopPropagation()}><strong>{nombreMes(d.periodo)}</strong></Link>
                      {d.pagadaEn ? <div className="tenue chico">Pagada el {fechaHora(d.pagadaEn)}</div> : d.presentadaEn ? <div className="tenue chico">Presentada el {fechaHora(d.presentadaEn)}</div> : null}
                    </td>
                    <td>{e ? <span className={`insignia ${e.tono}`}>{e.texto}</span> : <span className="tenue">Sin calcular</span>}</td>
                    <td className="numero">{pesos(d.ivaDeterminado)}</td>
                    <td className="numero solo-escritorio">{pesos(d.remanente)}</td>
                    <td className="numero"><strong>{pesos(d.totalAPagar)}</strong></td>
                    <td className="solo-escritorio">{d.folio ?? <span className="tenue">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <p className="tenue chico">El día 1 de cada mes ERP-IA calcula sola la propuesta del mes anterior.</p>
    </div>
  );
}
