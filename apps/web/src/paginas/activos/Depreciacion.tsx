import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { hoy, numeroAsiento, restarMeses, type AsientoResumen } from '../contabilidad/tipos';
import { nombreMetodo, nombrePeriodoMes, type ActivoFila, type ResultadoDepreciacion } from './tipos';

const esPeriodo = (p: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);

/**
 * Depreciación del mes: un solo asiento con la depreciación de todos los activos en uso. Un proceso la genera sola el
 * día 1 de cada mes para el mes anterior; aquí se puede generar a mano y ver los meses ya generados.
 */
export default function Depreciacion() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const [periodo, setPeriodo] = useState(restarMeses(hoy(), 1).slice(0, 7));
  const [resultado, setResultado] = useState<ResultadoDepreciacion | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const activos = useQuery({
    queryKey: ['activos', 'lista', 'en_uso', '', '', ''],
    queryFn: async () => (await api.get<ActivoFila[]>('/activos', { params: { estado: 'en_uso' } })).data,
  });
  const generados = useQuery({
    queryKey: ['contabilidad', 'asientos', 'origen', 'depreciacion'],
    queryFn: async () => (await api.get<{ datos: AsientoResumen[]; total: number }>('/contabilidad/asientos', { params: { origen: 'depreciacion', limite: 200 } })).data,
  });

  const valido = esPeriodo(periodo);
  // Deprecian desde el mes siguiente al del alta; la instantánea, el mismo mes (solo en el libro tributario).
  const candidatos = valido
    ? (activos.data ?? []).filter((a) => a.fechaAlta.slice(0, 7) < periodo || (a.metodoTributario === 'instantanea' && a.fechaAlta.slice(0, 7) === periodo))
    : [];
  const yaGenerado = (generados.data?.datos ?? []).find((x) => x.origenId === periodo && x.vigente);
  const futuro = valido && periodo > hoy().slice(0, 7);

  const generar = async () => {
    setError('');
    setResultado(null);
    setOcupado(true);
    try {
      const { data } = await api.post<ResultadoDepreciacion>('/activos/depreciar', { periodo });
      setResultado(data);
      await qc.invalidateQueries({ queryKey: ['activos'] });
      await qc.invalidateQueries({ queryKey: ['contabilidad'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/activos">Activos fijos</Link></p>
        <h1>Depreciación</h1>
        <p className="tenue">
          Se genera un asiento por mes, con fecha del último día: Debe depreciación (gasto) y Haber depreciación acumulada. Se calcula sola el día 1 para el mes anterior.
        </p>
      </header>

      <section className="tarjeta">
        <div className="filtros-libro acciones-linea">
          <label className="filtro-fecha">
            <span>Mes</span>
            <input type="month" value={periodo} max={hoy().slice(0, 7)} onChange={(e) => { setPeriodo(e.target.value); setResultado(null); setError(''); }} required />
          </label>
          {puede('activos.gestionar') && (
            <button className="boton primario" onClick={generar} disabled={ocupado || !valido || futuro || !!yaGenerado || !candidatos.length}>
              {ocupado ? 'Generando…' : `Generar la depreciación de ${valido ? nombrePeriodoMes(periodo) : 'ese mes'}`}
            </button>
          )}
        </div>
        {futuro && <Aviso tipo="info">El mes aún no termina: la depreciación se genera desde el mes siguiente.</Aviso>}
        {yaGenerado && (
          <Aviso tipo="info">
            La depreciación de {nombrePeriodoMes(periodo)} ya está generada: <Link to={`/contabilidad/asientos/${yaGenerado.id}`}>asiento {numeroAsiento(yaGenerado)}</Link>.
          </Aviso>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        {resultado && (
          <Aviso tipo="exito">
            Depreciación generada para {plural(resultado.activos, 'activo')}: {formatearPesos(resultado.totalIfrs)} en el libro IFRS y {formatearPesos(resultado.totalTributario)} en el tributario.
            {resultado.asientoId && <> <Link to={`/contabilidad/asientos/${resultado.asientoId}`}>Ver asiento</Link></>}
          </Aviso>
        )}
        {activos.error && <Aviso tipo="error">{mensajeError(activos.error)}</Aviso>}

        {valido && !yaGenerado && !resultado && activos.data && (
          candidatos.length === 0 ? (
            <p className="vacio tenue">No hay activos en uso que deprecien en {nombrePeriodoMes(periodo)}.</p>
          ) : (
            <>
              <p className="chico">Se calculará la depreciación de {plural(candidatos.length, 'activo')} (los que ya estén totalmente depreciados no suman):</p>
              <div className="tabla-desplazable">
                <table className="tabla compacta">
                  <thead><tr><th scope="col">Activo</th><th scope="col">Clase</th><th scope="col">Alta</th><th scope="col">Método tributario</th><th scope="col" className="numero">Valor libro IFRS</th></tr></thead>
                  <tbody>
                    {candidatos.map((a) => (
                      <tr key={a.id}>
                        <td><Link to={`/activos/${a.id}`}>{a.descripcion}</Link><div className="tenue chico">{a.codigo}</div></td>
                        <td>{a.clase.nombre}</td>
                        <td>{fechaDia(a.fechaAlta)}</td>
                        <td>{nombreMetodo(a.metodoTributario)}</td>
                        <td className="numero">{formatearPesos(a.valorLibroIfrs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        )}
        {!activos.data && !activos.error && <p className="tenue">Cargando…</p>}
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado"><h2>Meses generados</h2></div>
        {generados.error && <Aviso tipo="error">{mensajeError(generados.error)}</Aviso>}
        {!generados.data ? (
          <p className="cargando tenue">{generados.isLoading ? 'Cargando…' : ''}</p>
        ) : generados.data.datos.length === 0 ? (
          <p className="vacio tenue">Todavía no se ha generado ninguna depreciación.</p>
        ) : (
          <table className="tabla compacta">
            <thead><tr><th scope="col">Mes</th><th scope="col">Asiento</th><th scope="col">Fecha</th><th scope="col" className="numero">Total</th></tr></thead>
            <tbody>
              {generados.data.datos.map((x) => (
                <tr key={x.id} className={x.vigente ? undefined : 'inactiva'}>
                  <td>{x.origenId && esPeriodo(x.origenId) ? nombrePeriodoMes(x.origenId) : x.glosa}</td>
                  <td>
                    <Link to={`/contabilidad/asientos/${x.id}`}>{numeroAsiento(x)}</Link>
                    {!x.vigente && <> <span className="insignia neutra">Reversado</span></>}
                  </td>
                  <td>{fechaDia(x.fecha)}</td>
                  <td className="numero">{formatearPesos(x.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
