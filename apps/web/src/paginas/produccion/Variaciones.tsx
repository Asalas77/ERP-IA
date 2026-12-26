import { useId } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { cantidad, fechaDia, plural } from '../../formato';
import { pesosCortos } from '../reportes/Graficos';
import { pesosConSigno, porcentaje, SENTIDOS, sentidoDe, type FilaVariacion, type RespuestaVariaciones } from './tipos';

/**
 * Estándar contra real: por receta, cuánto costó producir contra lo que debía costar según su estándar, en las órdenes
 * terminadas del rango. Arriba las cifras del total; al medio, las barras de variación (divergentes desde el cero);
 * abajo, la tabla con la separación en consumo, precio y rendimiento.
 */
export default function Variaciones() {
  const [parametros, setParametros] = useSearchParams();
  const desde = parametros.get('desde') ?? '';
  const hasta = parametros.get('hasta') ?? '';
  const consulta = useQuery({
    queryKey: ['produccion', 'variaciones', desde, hasta],
    queryFn: async () => (await api.get<RespuestaVariaciones>('/produccion/variaciones', { params: { desde: desde || undefined, hasta: hasta || undefined } })).data,
    placeholderData: keepPreviousData,
  });
  const d = consulta.data;
  const cambiar = (clave: 'desde' | 'hasta', valor: string) => {
    const p = new URLSearchParams(parametros);
    const otro = clave === 'desde' ? 'hasta' : 'desde';
    if (!p.get(otro) && d) p.set(otro, d[otro]);
    if (valor) p.set(clave, valor);
    else p.delete(clave);
    setParametros(p, { replace: true });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Estándar contra real</h1>
        <p className="tenue">
          Las órdenes de producción terminadas en el período, por receta: el costo real contra el estándar de lo producido.
          Más costo que el estándar es <strong>desfavorable</strong>; menos, <strong>favorable</strong>.
        </p>
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Desde</span>
          <input type="date" value={desde || d?.desde || ''} onChange={(e) => cambiar('desde', e.target.value)} />
        </label>
        <label className="filtro-fecha">
          <span>Hasta</span>
          <input type="date" value={hasta || d?.hasta || ''} onChange={(e) => cambiar('hasta', e.target.value)} />
        </label>
        {d && <span className="tenue chico">Del {fechaDia(d.desde)} al {fechaDia(d.hasta)}</span>}
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <div className="cifras-clave">{Array.from({ length: 4 }, (_, i) => <div key={i} className="cifra-clave esqueleto" />)}</div>}
      {d && d.filas.length === 0 && (
        <section className="tarjeta">
          <div className="vacio">
            <p className="tenue">No hay órdenes de producción terminadas en el período.</p>
            <p className="tenue chico">Las variaciones aparecen al terminar una orden en <Link to="/produccion">Órdenes de producción</Link>.</p>
          </div>
        </section>
      )}
      {d && d.filas.length > 0 && (
        <>
          <CifrasVariacion datos={d} />
          <section className="tarjeta">
            <h2>Variación por receta</h2>
            <BarrasVariacion filas={d.filas} />
          </section>
          <TablaVariaciones datos={d} />
        </>
      )}
    </div>
  );
}

function CifrasVariacion({ datos: d }: { datos: RespuestaVariaciones }) {
  const t = d.totales;
  const s = SENTIDOS[sentidoDe(t.variacion)];
  const desfavorables = d.filas.filter((f) => f.sentido === 'desfavorable').length;
  return (
    <section className="cifras-clave" aria-label="Totales del período">
      <div className="cifra-clave">
        <span className="cifra-rotulo">Variación total</span>
        <span className={`cifra-valor ${s.clase}`}><span aria-hidden="true">{s.icono} </span>{pesosConSigno(t.variacion, formatearPesos)}</span>
        <span className="cifra-contexto tenue">{s.texto}{t.variacionPct !== null ? `: ${porcentaje(Math.abs(t.variacionPct))} sobre el estándar` : ''}</span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Costo real</span>
        <span className="cifra-valor">{formatearPesos(t.costoReal)}</span>
        <span className="cifra-contexto tenue">contra {formatearPesos(t.costoEstandar)} de estándar</span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Órdenes terminadas</span>
        <span className="cifra-valor">{t.ordenes.toLocaleString('es-CL')}</span>
        <span className="cifra-contexto tenue">{plural(d.filas.length, 'receta')}{desfavorables ? ` · ${desfavorables} con variación desfavorable` : ''}</span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Separación</span>
        <span className="cifra-contexto">
          Consumo <strong>{pesosConSigno(t.consumo, formatearPesos)}</strong>
          <br />Precio <strong>{pesosConSigno(t.precio, formatearPesos)}</strong>
          <br />Rendimiento <strong>{pesosConSigno(t.rendimiento, formatearPesos)}</strong>
        </span>
      </div>
    </section>
  );
}

/**
 * Barras divergentes desde el cero: a la derecha y en rojo lo desfavorable (más costo), a la izquierda y en el color de
 * acento lo favorable. Cada barra lleva el sentido escrito y un símbolo (▲/▼), así el color no es la única señal; la
 * tabla de abajo es la alternativa en texto.
 */
function BarrasVariacion({ filas }: { filas: FilaVariacion[] }) {
  const id = useId();
  const maximo = Math.max(1, ...filas.map((f) => Math.abs(f.variacion)));
  const hayFavorables = filas.some((f) => f.variacion < 0);
  const hayDesfavorables = filas.some((f) => f.variacion > 0);
  return (
    <figure className="grafico">
      <p id={`${id}-t`} className="visualmente-oculto">Variación del costo real contra el estándar, por receta</p>
      <div className="leyenda-variacion" aria-hidden="true">
        <span><span className="muestra favorable" />▼ Favorable: costó menos que el estándar</span>
        <span><span className="muestra desfavorable" />▲ Desfavorable: costó más que el estándar</span>
      </div>
      <ul className="barras-variacion" aria-labelledby={`${id}-t`}>
        {filas.map((f) => {
          const s = SENTIDOS[f.sentido] ?? SENTIDOS[sentidoDe(f.variacion)];
          const ancho = (Math.abs(f.variacion) / maximo) * 50;
          const x = f.variacion < 0 ? 50 - ancho : 50;
          return (
            <li key={f.producto.id}>
              <span className="barras-variacion-nombre" title={f.producto.nombre}>{f.producto.nombre}</span>
              <svg width="100%" height={22} aria-hidden="true">
                {f.variacion !== 0 && (
                  <rect
                    x={`${x}%`}
                    y={4}
                    width={`${Math.max(0.6, ancho)}%`}
                    height={14}
                    rx={4}
                    className={f.variacion > 0 ? 'barras-variacion-desfavorable' : 'barras-variacion-favorable'}
                  >
                    <title>{`${f.producto.nombre}: ${pesosConSigno(f.variacion, formatearPesos)}, ${s.texto.toLowerCase()}`}</title>
                  </rect>
                )}
                <line x1="50%" x2="50%" y1={0} y2={22} className="barras-variacion-eje" />
              </svg>
              <span className={`barras-variacion-rotulo ${s.clase}`}>
                <span aria-hidden="true">{s.icono} </span>
                {pesosConSigno(f.variacion, pesosCortos)} · {s.texto.toLowerCase()}
                {f.variacionPct !== null ? ` (${porcentaje(Math.abs(f.variacionPct))})` : ''}
              </span>
            </li>
          );
        })}
      </ul>
      {!(hayFavorables && hayDesfavorables) && (
        <figcaption className="tenue chico">
          {hayDesfavorables ? 'Todas las recetas costaron más que su estándar.' : hayFavorables ? 'Todas las recetas costaron menos que su estándar.' : 'Ninguna receta tuvo variación.'}
        </figcaption>
      )}
    </figure>
  );
}

function TablaVariaciones({ datos: d }: { datos: RespuestaVariaciones }) {
  const t = d.totales;
  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-titulo-relleno">
        <h2>Detalle por receta</h2>
        <p className="tenue chico">Consumo: más o menos insumo que lo teórico. Precio: insumos más caros o baratos que en el estándar. Rendimiento: salió más o menos de lo planificado.</p>
      </div>
      <div className="tabla-desplazable">
        <table className="tabla compacta">
          <caption className="visualmente-oculto">Estándar contra real por receta</caption>
          <thead>
            <tr>
              <th scope="col">Receta</th>
              <th scope="col" className="numero">Órdenes</th>
              <th scope="col" className="numero">Producido</th>
              <th scope="col" className="numero">Costo estándar</th>
              <th scope="col" className="numero">Costo real</th>
              <th scope="col" className="numero">Variación</th>
              <th scope="col" className="numero">Consumo</th>
              <th scope="col" className="numero">Precio</th>
              <th scope="col" className="numero">Rendimiento</th>
            </tr>
          </thead>
          <tbody>
            {d.filas.map((f) => {
              const s = SENTIDOS[f.sentido] ?? SENTIDOS[sentidoDe(f.variacion)];
              return (
                <tr key={f.producto.id}>
                  <td><Link to={`/produccion?estado=terminada&productoId=${f.producto.id}`}>{f.producto.nombre}</Link></td>
                  <td className="numero">{f.ordenes}</td>
                  <td className="numero">
                    {cantidad(f.cantidadProducida, f.producto.unidad)}
                    <div className="tenue chico">de {cantidad(f.cantidadPlanificada, f.producto.unidad)}{f.rendimientoPct !== null ? ` · ${porcentaje(f.rendimientoPct)}` : ''}</div>
                  </td>
                  <td className="numero">{formatearPesos(f.costoEstandar)}</td>
                  <td className="numero">{formatearPesos(f.costoReal)}</td>
                  <td className={`numero ${s.clase}`}>
                    <span aria-hidden="true">{s.icono} </span>{pesosConSigno(f.variacion, formatearPesos)}
                    <div className="chico">{s.texto}{f.variacionPct !== null ? ` · ${porcentaje(Math.abs(f.variacionPct))}` : ''}</div>
                  </td>
                  <td className="numero">{pesosConSigno(f.consumo, formatearPesos)}</td>
                  <td className="numero">{pesosConSigno(f.precio, formatearPesos)}</td>
                  <td className="numero">{pesosConSigno(f.rendimiento, formatearPesos)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td className="numero">{t.ordenes}</td>
              <td />
              <td className="numero"><strong>{formatearPesos(t.costoEstandar)}</strong></td>
              <td className="numero"><strong>{formatearPesos(t.costoReal)}</strong></td>
              <td className={`numero ${SENTIDOS[sentidoDe(t.variacion)].clase}`}>
                <strong>{pesosConSigno(t.variacion, formatearPesos)}</strong>
                <div className="chico">{SENTIDOS[sentidoDe(t.variacion)].texto}</div>
              </td>
              <td className="numero">{pesosConSigno(t.consumo, formatearPesos)}</td>
              <td className="numero">{pesosConSigno(t.precio, formatearPesos)}</td>
              <td className="numero">{pesosConSigno(t.rendimiento, formatearPesos)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
