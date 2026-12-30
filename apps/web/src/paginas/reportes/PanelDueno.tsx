import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Area } from '../../componentes/menu';
import enOrden from '../../ilustraciones/en-orden.svg';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { BarrasDiarias, BarrasMensuales, LineaSaldo } from './Graficos';
import {
  esError,
  ORDEN_GRAVEDAD,
  TEXTO_GRAVEDAD,
  type AlertaPanel,
  type Bloque,
  type MargenProducto,
  type Panel,
  type PanelMargen,
} from './tipos';

/** Los datos del bloque, o null si falló o no viene. */
function datos<T>(b: Bloque<T> | null | undefined): T | null {
  if (b === null || b === undefined || esError(b)) return null;
  return b;
}

const CINCO_MINUTOS = 5 * 60_000;

/** Porcentaje con un decimal: 12,3 %. */
export const porcentaje = (n: number | null | undefined, decimales = 1) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('es-CL', { minimumFractionDigits: 0, maximumFractionDigits: decimales })} %`;

/** Variación contra el período anterior, con flecha y texto: el color no es la única señal. */
function Variacion({ pct, contra, inverso = false }: { pct: number | null | undefined; contra: string; inverso?: boolean }) {
  if (pct === null || pct === undefined) return <span className="tenue">Sin base de comparación {contra}</span>;
  const sube = pct > 0;
  const bueno = pct === 0 ? null : inverso ? !sube : sube;
  return (
    <span className={bueno === null ? 'tenue' : bueno ? 'texto-exito' : 'texto-peligro'}>
      <span aria-hidden="true">{pct > 0 ? '▲' : pct < 0 ? '▼' : '='}</span> {pct > 0 ? '+' : ''}
      {porcentaje(pct)} <span className="tenue">{contra}</span>
    </span>
  );
}

/** Aviso discreto de un bloque que no se pudo calcular: el resto del panel sigue funcionando. */
function ErrorBloque({ mensaje }: { mensaje: string }) {
  return (
    <p className="bloque-error" role="status">
      No se pudo calcular. <span className="tenue">{mensaje}</span>
    </p>
  );
}

interface PropsCifra {
  /** Color de la tarjeta: el del área a la que pertenece la cifra. */
  area: Area;
  rotulo: string;
  bloque: unknown;
  valor?: ReactNode;
  negativo?: boolean;
  contexto?: ReactNode;
  enlace?: { a: string; texto: string };
}

function Cifra({ area, rotulo, bloque, valor, negativo, contexto, enlace }: PropsCifra) {
  return (
    <div className="cifra-clave" data-area={area}>
      <span className="cifra-rotulo">{rotulo}</span>
      {esError(bloque) ? (
        <ErrorBloque mensaje={bloque.error} />
      ) : (
        <>
          <strong className={`cifra-valor${negativo ? ' texto-peligro' : ''}`}>{valor}</strong>
          {contexto && <span className="cifra-contexto">{contexto}</span>}
          {enlace && <Link to={enlace.a} className="cifra-enlace">{enlace.texto}</Link>}
        </>
      )}
    </div>
  );
}

/**
 * Panel del dueño: cómo está el negocio hoy. Arriba las cinco cifras clave; luego las alertas por gravedad; después la
 * semana (vencimientos y caja proyectada), las ventas de los últimos 30 días y los productos que más y menos dejan.
 * Un solo GET; cada bloque puede fallar solo. Se actualiza cada 5 minutos y al volver a la pestaña.
 */
export default function PanelDueno() {
  const panel = useQuery({
    queryKey: ['reportes', 'panel'],
    queryFn: async () => (await api.get<Panel>('/reportes/panel')).data,
    refetchInterval: CINCO_MINUTOS,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });

  if (panel.isLoading) {
    return (
      <div className="panel-dueno" aria-busy="true">
        <div className="cifras-clave">
          {Array.from({ length: 5 }, (_, i) => <div key={i} className="cifra-clave esqueleto" />)}
        </div>
        <p className="tenue">Cargando el panel…</p>
      </div>
    );
  }
  if (panel.error || !panel.data) {
    return (
      <Aviso tipo="error">
        No se pudo cargar el panel del negocio: {mensajeError(panel.error)}{' '}
        <button className="enlace-boton" onClick={() => panel.refetch()}>Reintentar</button>
      </Aviso>
    );
  }

  const { caja, semana, ventas, margen, iva, resultado, alertas } = panel.data;
  const v = datos(ventas);
  const m = datos(margen);
  const c = datos(caja);
  const i = datos(iva);
  const r = datos(resultado);
  const s = datos(semana);
  const hora = new Date(panel.data.generadoEn || panel.dataUpdatedAt).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
  // Sin permiso de costos, la API manda el margen en null: no se muestra ni la cifra ni los productos.
  const conMargen = panel.data.veCostos !== false && margen !== null && margen !== undefined;

  return (
    <div className="panel-dueno">
      <div className="panel-barra">
        <h2 className="visualmente-oculto">Cifras clave</h2>
        <span className="tenue chico">
          Actualizado a las {hora}
          {panel.isFetching ? ' · actualizando…' : ''}
        </span>
        <button className="boton fantasma chico" onClick={() => panel.refetch()} disabled={panel.isFetching}>Actualizar</button>
      </div>

      <section className="cifras-clave" aria-label="Cifras clave">
        {caja && (
          <Cifra
            area="tesoreria"
            rotulo="Caja disponible hoy"
            bloque={caja}
            valor={c && formatearPesos(c.total)}
            negativo={!!c && c.total < 0}
            contexto={c && (
              <>
                {formatearPesos(c.totalCuentas)} en {plural(c.cuentas.length, 'cuenta')}
                {c.turnos.length > 0 && <> · {formatearPesos(c.totalTurnos)} en {plural(c.turnos.length, 'caja abierta', 'cajas abiertas')}</>}
              </>
            )}
            enlace={{ a: '/tesoreria', texto: 'Bancos y cuentas' }}
          />
        )}
        <Cifra
          area="ventas"
          rotulo="Ventas del mes"
          bloque={ventas}
          valor={v && formatearPesos(v.mes)}
          contexto={v && <Variacion pct={v.variacionPct} contra="vs. mes anterior" />}
        />
        {conMargen && (
          <Cifra
            area="precios"
            rotulo="Margen bruto del mes"
            bloque={margen}
            valor={m && formatearPesos(m.margen)}
            negativo={!!m && m.margen < 0}
            contexto={m && (
              <>
                {porcentaje(m.margenPct)} de la venta{m.variacionPuntos !== null ? ' ·' : ''}
                {m.variacionPuntos !== null && (
                  <span className={m.variacionPuntos > 0 ? 'texto-exito' : m.variacionPuntos < 0 ? 'texto-peligro' : 'tenue'}>
                    {' '}<span aria-hidden="true">{m.variacionPuntos > 0 ? '▲' : m.variacionPuntos < 0 ? '▼' : '='}</span>{' '}
                    {m.variacionPuntos > 0 ? '+' : ''}{m.variacionPuntos.toLocaleString('es-CL', { maximumFractionDigits: 1 })} pts
                    <span className="tenue"> vs. mes anterior</span>
                  </span>
                )}
              </>
            )}
            enlace={{ a: '/reportes/margen', texto: 'Margen por producto' }}
          />
        )}
        {iva && (
          <Cifra
            area="impuestos"
            rotulo="IVA estimado del mes"
            bloque={iva}
            valor={i && formatearPesos(i.ivaEstimado)}
            contexto={i && (
              <>
                Débito {formatearPesos(i.debito)} − crédito {formatearPesos(i.credito)}
                {i.remanenteAnterior ? ` − remanente anterior ${formatearPesos(i.remanenteAnterior)}` : ''}
                {i.remanente > 0 && <span className="tenue"> · queda un remanente de {formatearPesos(i.remanente)}</span>}
                {i.advertencias.length > 0 && <span className="tenue" title={i.advertencias.join(' ')}> · estimado</span>}
              </>
            )}
            enlace={{ a: '/impuestos', texto: 'IVA y PPM (F29)' }}
          />
        )}
        {resultado && (
          <Cifra
            area="contabilidad"
            rotulo="Resultado del mes"
            bloque={resultado}
            valor={r && formatearPesos(r.mes)}
            negativo={!!r && r.mes < 0}
            contexto={r && <>En el año: <span className={r.anio < 0 ? 'texto-peligro' : undefined}>{formatearPesos(r.anio)}</span></>}
            enlace={{ a: '/contabilidad/estados?ver=resultados', texto: 'Estado de resultados' }}
          />
        )}
      </section>

      <Alertas bloque={alertas} />

      <div className="panel-columnas">
        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Esta semana</h2>
            <span className="tenue chico">Vencimientos de los próximos 7 días</span>
          </div>
          {esError(semana) ? (
            <ErrorBloque mensaje={semana.error} />
          ) : s ? (
            <>
              <dl className="semana-cifras">
                <div>
                  <dt>Por pagar</dt>
                  <dd>{formatearPesos(s.porPagar.monto)}</dd>
                  <dd className="tenue chico">{plural(s.porPagar.cantidad, 'documento')} · <Link to="/cuentas-por-pagar">Ver</Link></dd>
                  {s.porPagar.vencido > 0 && <dd className="texto-peligro chico">Además {formatearPesos(s.porPagar.vencido)} ya vencido</dd>}
                </div>
                <div>
                  <dt>Por cobrar</dt>
                  <dd>{formatearPesos(s.porCobrar.monto)}</dd>
                  <dd className="tenue chico">{plural(s.porCobrar.cantidad, 'documento')} · <Link to="/cobranza">Ver</Link></dd>
                  {s.porCobrar.vencido > 0 && <dd className="texto-peligro chico">Además {formatearPesos(s.porCobrar.vencido)} ya vencido</dd>}
                </div>
                <div>
                  <dt>Neto</dt>
                  <dd className={s.neto < 0 ? 'texto-peligro' : undefined}>{formatearPesos(s.neto)}</dd>
                  <dd className="tenue chico">{s.neto < 0 ? 'Sale más de lo que entra' : s.neto > 0 ? 'Entra más de lo que sale' : 'Entra lo mismo que sale'}</dd>
                </div>
              </dl>
              {s.proyeccion && (
                <div className="subbloque">
                  <h3>Caja proyectada a 30 días</h3>
                  {s.proyeccion.serie.length > 1 && (
                    <LineaSaldo titulo="Saldo de caja proyectado para los próximos 30 días" puntos={s.proyeccion.serie} minimo={s.proyeccion.minimo} />
                  )}
                  <p className="chico">
                    Saldo mínimo: <strong className={s.proyeccion.minimo.saldo < 0 ? 'texto-peligro' : undefined}>{formatearPesos(s.proyeccion.minimo.saldo)}</strong>{' '}
                    el {fechaDia(s.proyeccion.minimo.fecha)}
                    {s.proyeccion.minimo.saldo < 0 && <span className="texto-peligro"> (la caja quedaría negativa)</span>}. <Link to="/tesoreria/flujo">Flujo de caja</Link>
                  </p>
                </div>
              )}
            </>
          ) : null}
        </section>

        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Ventas de los últimos 30 días</h2>
            {v && <span className="tenue chico">Venta neta por día, sin IVA</span>}
          </div>
          {esError(ventas) ? (
            <ErrorBloque mensaje={ventas.error} />
          ) : v ? (
            <>
              <dl className="semana-cifras">
                <div>
                  <dt>Hoy</dt>
                  <dd>{formatearPesos(v.hoy)}</dd>
                </div>
                <div>
                  <dt>Ticket promedio del mes</dt>
                  <dd>{v.ticketPromedio === null ? '—' : formatearPesos(v.ticketPromedio)}</dd>
                  <dd className="tenue chico">{plural(v.numeroVentas, 'venta')}</dd>
                </div>
              </dl>
              {v.serie.some((d) => d.venta !== 0) ? (
                <BarrasDiarias titulo="Venta neta por día, últimos 30 días" datos={v.serie} />
              ) : (
                <p className="tenue chico">Aún no hay ventas en los últimos 30 días. Aparecerán aquí al vender desde el punto de venta.</p>
              )}
            </>
          ) : null}
        </section>
      </div>

      {/* Con un solo mes de ventas no hay nada que comparar. */}
      {v && v.meses.filter((x) => x.venta !== 0).length > 1 && (
        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Ventas por mes</h2>
            {resultado ? <Link to="/reportes/meses" className="chico">Mes a mes</Link> : <span className="tenue chico">Venta neta, sin IVA</span>}
          </div>
          <BarrasMensuales titulo="Venta neta por mes, últimos 12 meses" datos={v.meses} />
        </section>
      )}

      {conMargen && margen && <Productos bloque={margen} />}
    </div>
  );
}

function Alertas({ bloque }: { bloque: Bloque<AlertaPanel[]> | undefined }) {
  if (!bloque) return null;
  if (esError(bloque)) {
    return (
      <section className="tarjeta">
        <h2>Alertas</h2>
        <ErrorBloque mensaje={bloque.error} />
      </section>
    );
  }
  const lista = [...bloque].sort((a, b) => ORDEN_GRAVEDAD[a.gravedad] - ORDEN_GRAVEDAD[b.gravedad]);
  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <h2>Alertas</h2>
        <span className="tenue chico">{lista.length ? plural(lista.length, 'alerta') : 'Todo en orden'}</span>
      </div>
      {lista.length === 0 ? (
        <p className="todo-en-orden"><img src={enOrden} alt="" width={56} height={56} /> No hay nada urgente que revisar.</p>
      ) : (
        <ul className="lista-alertas">
          {lista.map((a, i) => (
            <li key={i} className={`alerta-${a.gravedad}`}>
              <span className={`insignia gravedad-${a.gravedad}`}>{TEXTO_GRAVEDAD[a.gravedad]}</span>
              <span className="alerta-texto">{a.texto}</span>
              {a.enlace && <Link to={a.enlace} className="boton secundario chico">Revisar</Link>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ListaProductos({ titulo, productos, vacio }: { titulo: string; productos: MargenProducto[]; vacio: string }) {
  return (
    <div className="subbloque">
      <h3>{titulo}</h3>
      {productos.length === 0 ? (
        <p className="tenue chico">{vacio}</p>
      ) : (
        <ol className="lista-productos">
          {productos.map((p) => (
            <li key={p.productoId}>
              <Link to={`/productos/${p.productoId}`}>{p.nombre}</Link>
              <span className="numero">
                <strong className={p.margen < 0 ? 'texto-peligro' : undefined}>{formatearPesos(p.margen)}</strong>
                <span className="tenue chico"> · {porcentaje(p.margenPct)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Productos({ bloque }: { bloque: Bloque<PanelMargen> }) {
  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <h2>Productos del mes</h2>
        <Link to="/reportes/margen" className="chico">Margen por producto</Link>
      </div>
      {esError(bloque) ? (
        <ErrorBloque mensaje={bloque.error} />
      ) : (
        <div className="panel-columnas">
          <ListaProductos titulo="Los que más margen dejan" productos={bloque.mejores} vacio="Aún no hay ventas este mes." />
          <ListaProductos titulo="Margen negativo o más bajo" productos={bloque.peores} vacio="Ningún producto con margen bajo." />
        </div>
      )}
    </section>
  );
}
