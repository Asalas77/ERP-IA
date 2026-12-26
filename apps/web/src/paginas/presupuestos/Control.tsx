import type { ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import { useCentrosCosto } from '../contabilidad/comun';
import { hoy, MESES } from '../contabilidad/tipos';
import { porcentaje } from '../reportes/PanelDueno';
import { SEMAFOROS, TEXTO_TIPO, type FilaControl, type RespuestaControl, type TipoCuentaPresupuesto, type TotalControl } from './tipos';
import { useParametros } from '../../parametros';

const SECCIONES: { tipo: TipoCuentaPresupuesto; total: keyof RespuestaControl['totales'] }[] = [
  { tipo: 'ingreso', total: 'ingresos' },
  { tipo: 'costo', total: 'costos' },
  { tipo: 'gasto', total: 'gastos' },
  { tipo: 'activo', total: 'activos' },
];
const TONO_SEMAFORO = { bien: 'exito', atencion: 'practica', mal: 'peligro' } as const;
const COLUMNAS = 11;

/** Monto con signo: los negativos entre paréntesis. */
const monto = (n: number) => (n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n));
const ultimoDia = (anio: number, mes: number) => `${anio}-${String(mes).padStart(2, '0')}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;

/**
 * Real contra presupuesto: cuánto se ha vendido y gastado frente a la versión vigente, con lo comprometido en órdenes de
 * compra. Arriba las cuatro cifras que responden «¿vamos bien?»; abajo el detalle por cuenta (o por línea del estado),
 * con la barra de ejecución del año y el semáforo con texto. Cada cuenta lleva a su libro mayor.
 */
export default function Control() {
  const { presupuestoAtencion: atencion } = useParametros();
  const { puede } = useAuth();
  const centros = useCentrosCosto();
  const [parametros, setParametros] = useSearchParams();
  const hoyDia = hoy();
  const anioHoy = Number(hoyDia.slice(0, 4));
  const anioParam = Number(parametros.get('anio'));
  const anio = Number.isInteger(anioParam) && anioParam > 2000 ? anioParam : anioHoy;
  const mesParam = Number(parametros.get('mes'));
  const mes = Number.isInteger(mesParam) && mesParam >= 1 && mesParam <= 12 ? mesParam : anio === anioHoy ? Number(hoyDia.slice(5, 7)) : 12;
  const centroCostoId = parametros.get('centroCostoId') ?? '';
  const libro = parametros.get('libro') === 'ifrs' ? 'ifrs' : 'tributario';
  const agrupar = parametros.get('agrupar') === 'linea_eeff' ? 'linea_eeff' : 'cuenta';

  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };

  const hasta = `${anio}-${String(mes).padStart(2, '0')}`;
  const consulta = useQuery({
    queryKey: ['presupuestos', 'control', anio, hasta, centroCostoId, libro, agrupar],
    queryFn: async () =>
      (await api.get<RespuestaControl>('/presupuestos/control', { params: { anio, hasta, centroCostoId: centroCostoId || undefined, libro, agrupar } })).data,
    placeholderData: keepPreviousData,
  });
  const d = consulta.data;
  const anios = Array.from({ length: 5 }, (_, i) => anioHoy + 1 - i);
  const nombreMes = MESES[mes - 1]?.toLowerCase() ?? '';

  /** El mayor de la cuenta del año hasta el corte, con el mismo libro y centro. */
  const rutaMayor = (f: FilaControl) => {
    if (!f.cuenta) return null;
    const p = new URLSearchParams({ cuentaId: f.cuenta.id, desde: `${anio}-01-01`, hasta: ultimoDia(anio, mes) });
    if (libro !== 'ifrs') p.set('libro', libro);
    const centro = f.centroCosto?.id ?? centroCostoId;
    if (centro) p.set('centroCostoId', centro);
    return `/contabilidad/mayor?${p.toString()}`;
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to={`/presupuestos?anio=${anio}`}>Presupuestos</Link></p>
          <h1>Real contra presupuesto</h1>
          <p className="tenue">
            {d?.presupuesto ? (
              <>
                Versión vigente: <Link to={`/presupuestos/${d.presupuesto.id}`}>{d.presupuesto.nombre}</Link> (versión {d.presupuesto.version}) · acumulado de enero a {nombreMes} de {anio} · libro {libro === 'ifrs' ? 'IFRS' : 'tributario'}
              </>
            ) : (
              'Lo vendido y gastado frente al presupuesto vigente, con lo comprometido en órdenes de compra.'
            )}
          </p>
        </div>
      </header>

      <section className="tarjeta filtros filtros-libro" aria-label="Filtros">
        <label className="filtro-fecha">
          <span>Año</span>
          <select value={anio} onChange={(e) => cambiar({ anio: e.target.value, mes: '' })}>
            {!anios.includes(anio) && <option value={anio}>{anio}</option>}
            {anios.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
        <label className="filtro-fecha">
          <span>Hasta</span>
          <select value={mes} onChange={(e) => cambiar({ mes: e.target.value })}>
            {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </label>
        {(centros.data?.length ?? 0) > 0 && (
          <select aria-label="Centro de costo" value={centroCostoId} onChange={(e) => cambiar({ centroCostoId: e.target.value })}>
            <option value="">Toda la empresa</option>
            {centros.data?.map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}{c.activo ? '' : ' (inactivo)'}</option>)}
          </select>
        )}
        <select aria-label="Libro" value={libro} onChange={(e) => cambiar({ libro: e.target.value === 'ifrs' ? 'ifrs' : '' })}>
          <option value="tributario">Libro tributario</option>
          <option value="ifrs">Libro IFRS</option>
        </select>
        <div className="segmentos segmentos-agrupar" role="radiogroup" aria-label="Agrupar">
          <button type="button" role="radio" aria-checked={agrupar === 'cuenta'} className={agrupar === 'cuenta' ? 'activo' : ''} onClick={() => cambiar({ agrupar: '' })}>Por cuenta</button>
          <button type="button" role="radio" aria-checked={agrupar === 'linea_eeff'} className={agrupar === 'linea_eeff' ? 'activo' : ''} onClick={() => cambiar({ agrupar: 'linea_eeff' })}>Por línea del estado</button>
        </div>
        {consulta.isFetching && d && <span className="tenue chico" role="status">Actualizando…</span>}
      </section>

      {consulta.isLoading && (
        <div aria-busy="true">
          <div className="cifras-clave">{Array.from({ length: 4 }, (_, i) => <div key={i} className="cifra-clave esqueleto" />)}</div>
          <p className="tenue">Cargando…</p>
        </div>
      )}
      {consulta.error && (
        <Aviso tipo="error">
          No se pudo calcular el real contra presupuesto: {mensajeError(consulta.error)}{' '}
          <button className="enlace-boton" onClick={() => consulta.refetch()}>Reintentar</button>
        </Aviso>
      )}

      {d && !d.presupuesto && (
        <section className="tarjeta estado-vacio-presupuesto">
          <h2>Sin presupuesto vigente para {anio}</h2>
          <p className="tenue">{d.mensaje ?? `No hay un presupuesto vigente para ${anio}.`} Mientras no haya uno, las órdenes de compra se crean y aprueban sin control.</p>
          {puede('presupuestos.editar') ? (
            <Link to={`/presupuestos?anio=${anio}&nueva=1`} className="boton primario">Crear el presupuesto de {anio}</Link>
          ) : (
            <p className="tenue chico">Pídele al dueño o al contador que lo cree y lo apruebe.</p>
          )}
        </section>
      )}

      {d?.presupuesto && (
        <>
          <Cifras datos={d} nombreMes={nombreMes} />
          <section className="tarjeta sin-relleno">
            <div className="tarjeta-encabezado">
              <h2>Detalle {agrupar === 'cuenta' ? 'por cuenta' : 'por línea del estado'}{d.centroCosto ? ` · ${d.centroCosto.nombre}` : ''}</h2>
              <Leyenda />
            </div>
            {d.filas.length === 0 ? (
              <p className="vacio tenue">El presupuesto no tiene filas{d.centroCosto ? ' para este centro de costo' : ''} y no hay movimientos de resultado en el período.</p>
            ) : (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta tabla-control">
                  <caption className="visualmente-oculto">
                    Real contra presupuesto de {anio}, acumulado a {nombreMes}. Montos en pesos; la variación es real menos presupuesto acumulado.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" rowSpan={2}>{agrupar === 'cuenta' ? 'Cuenta' : 'Línea'}</th>
                      <th scope="col" colSpan={2} className="centrado grupo-columnas">{MESES[mes - 1]}</th>
                      <th scope="col" colSpan={2} className="centrado grupo-columnas">Acumulado</th>
                      <th scope="col" rowSpan={2} className="numero">Compro&shy;misos</th>
                      <th scope="col" rowSpan={2} className="numero">Disponible del año</th>
                      <th scope="col" rowSpan={2} className="numero">Variación</th>
                      <th scope="col" rowSpan={2} className="col-ejecucion">Ejecución del año</th>
                      <th scope="col" rowSpan={2}>Estado</th>
                    </tr>
                    <tr>
                      <th scope="col" className="numero">Presup.</th>
                      <th scope="col" className="numero">Real</th>
                      <th scope="col" className="numero">Presup.</th>
                      <th scope="col" className="numero">Real</th>
                    </tr>
                  </thead>
                  {SECCIONES.map(({ tipo, total }) => {
                    const filas = d.filas.filter((f) => f.tipo === tipo);
                    if (!filas.length) return null;
                    return (
                      <tbody key={tipo}>
                        <tr className="fila-seccion"><th scope="row" colSpan={COLUMNAS}>{TEXTO_TIPO[tipo]}</th></tr>
                        {filas.map((f) => <FilaDetalle key={f.clave} fila={f} rutaMayor={rutaMayor(f)} />)}
                        <FilaTotal texto={`Total ${TEXTO_TIPO[tipo].toLowerCase()}`} total={d.totales[total]} filas={filas} />
                      </tbody>
                    );
                  })}
                  <tfoot>
                    <FilaTotal texto="Resultado (ingresos − costos − gastos)" total={d.totales.resultado} fuerte />
                  </tfoot>
                </table>
              </div>
            )}
            <p className="tenue chico nota-control">
              El semáforo mira el acumulado: en gastos, hasta {atencion} % va bien, entre {atencion} y 100 % pide atención y sobre 100 % está excedido; en ingresos es al revés.
              Los compromisos son órdenes de compra aprobadas que falta facturar. Los totales incluyen el real de las cuentas sin presupuesto.
            </p>
          </section>
        </>
      )}
    </div>
  );
}

/** Las cuatro cifras clave. */
function Cifras({ datos: d, nombreMes }: { datos: RespuestaControl; nombreMes: string }) {
  const r = d.totales.resultado;
  const diferencia = r.realAcumulado - r.presupuestoAcumulado;
  const gasto = d.resumen.gastoEjecutadoPct;
  const presupuestoGasto = d.totales.costos.presupuestoAcumulado + d.totales.gastos.presupuestoAcumulado;
  const realGasto = d.totales.costos.realAcumulado + d.totales.gastos.realAcumulado;
  const sobre = d.resumen.cuentasSobrePresupuesto;
  return (
    <section className="cifras-clave" aria-label="Cifras clave">
      <Cifra rotulo="Resultado acumulado" valor={monto(r.realAcumulado)} negativo={r.realAcumulado < 0}>
        Presupuestado {monto(r.presupuestoAcumulado)}
        <br />
        <span className={diferencia === 0 ? 'tenue' : diferencia > 0 ? 'texto-exito' : 'texto-peligro'}>
          <span aria-hidden="true">{diferencia > 0 ? '▲' : diferencia < 0 ? '▼' : '='}</span> {diferencia > 0 ? 'Sobre' : diferencia < 0 ? 'Bajo' : 'Igual a'} lo presupuestado
          {diferencia !== 0 && ` por ${formatearPesos(Math.abs(diferencia))}`}
        </span>
      </Cifra>
      <Cifra rotulo="Gasto ejecutado" valor={gasto === null ? '—' : porcentaje(gasto)} negativo={gasto !== null && gasto > 100}>
        {gasto === null ? 'No hay costos ni gastos presupuestados.' : `${formatearPesos(realGasto)} de ${formatearPesos(presupuestoGasto)} presupuestados a ${nombreMes}`}
      </Cifra>
      <Cifra rotulo="Compromisos vigentes" valor={formatearPesos(d.resumen.compromisos)}>
        Órdenes de compra aprobadas que falta facturar.
        <br />
        <Link to="/ordenes-compra">Ver las órdenes abiertas</Link>
      </Cifra>
      <Cifra rotulo="Cuentas sobre el presupuesto" valor={String(sobre)} negativo={sobre > 0}>
        {sobre === 0 ? `Ninguna cuenta supera su presupuesto de ${nombreMes}.` : `${plural(sobre, 'cuenta supera', 'cuentas superan')} su presupuesto de ${nombreMes}, con la tolerancia.`}
      </Cifra>
    </section>
  );
}

function Cifra({ rotulo, valor, negativo, children }: { rotulo: string; valor: string; negativo?: boolean; children: ReactNode }) {
  return (
    <div className="cifra-clave">
      <span className="cifra-rotulo">{rotulo}</span>
      <strong className={`cifra-valor${negativo ? ' texto-peligro' : ''}`}>{valor}</strong>
      <span className="cifra-contexto">{children}</span>
    </div>
  );
}

function Leyenda() {
  return (
    <ul className="leyenda-ejecucion" aria-label="Leyenda de la barra de ejecución">
      <li><span className="muestra muestra-real" aria-hidden="true" /> Real del año</li>
      <li><span className="muestra muestra-compromiso" aria-hidden="true" /> Comprometido</li>
      <li><span className="muestra muestra-pista" aria-hidden="true" /> Presupuesto anual</li>
      <li><span className="muestra muestra-corte" aria-hidden="true" /> Presupuesto al corte</li>
    </ul>
  );
}

function FilaDetalle({ fila: f, rutaMayor }: { fila: FilaControl; rutaMayor: string | null }) {
  const s = SEMAFOROS[f.semaforo];
  const nombre = f.cuenta ? (
    <>
      <span className="codigo-cuenta">{f.cuenta.codigo}</span> {f.cuenta.nombre}
    </>
  ) : (
    f.linea?.nombre ?? f.clave
  );
  return (
    <tr className={f.sobrePresupuestoMes ? 'fila-sobre-presupuesto' : undefined}>
      <td className="col-cuenta-control">
        {rutaMayor ? <Link to={rutaMayor} className="enlace-cuenta" title="Ver el libro mayor">{nombre}</Link> : nombre}
        <div className="tenue chico">
          {f.centroCosto ? f.centroCosto.nombre : f.cuenta ? 'Toda la empresa' : ''}
          {!f.enPresupuesto && <span className="insignia neutra insignia-chica">Sin presupuesto</span>}
          {f.sobrePresupuestoMes && <span className="texto-peligro"> · sobre el presupuesto del mes</span>}
        </div>
      </td>
      <td className="numero">{monto(f.presupuestoMes)}</td>
      <td className="numero">{monto(f.realMes)}</td>
      <td className="numero">{monto(f.presupuestoAcumulado)}</td>
      <td className="numero">{monto(f.realAcumulado)}</td>
      <td className="numero">{f.compromisos ? monto(f.compromisos) : <span className="tenue">—</span>}</td>
      <td className={`numero${f.disponibleAnual < 0 ? ' texto-peligro' : ''}`}>{f.tipo === 'ingreso' ? <span className="tenue" title="En ingresos no se controla un disponible">—</span> : monto(f.disponibleAnual)}</td>
      <td className="numero">
        {monto(f.variacion)}
        {f.variacionPct !== null && <div className="tenue chico">{f.variacionPct > 0 ? '+' : ''}{porcentaje(f.variacionPct)}</div>}
      </td>
      <td className="col-ejecucion"><BarraEjecucion fila={f} /></td>
      <td>
        {!f.enPresupuesto ? (
          <span className="tenue" title="Sin presupuesto no hay semáforo: el real igual suma en los totales">—</span>
        ) : (<>
        <span className={`insignia ${TONO_SEMAFORO[f.semaforo]} insignia-semaforo`}>
          <span aria-hidden="true">{s.icono}</span> {f.semaforoTexto || s.texto}
        </span>
        {f.ejecucionPct !== null && <div className="tenue chico">{porcentaje(f.ejecucionPct)} del acumulado</div>}
        </>)}
      </td>
    </tr>
  );
}

/**
 * Barra de ejecución del año en SVG: la pista es el presupuesto anual; encima, el real del año y lo comprometido,
 * apilados con 2 px de separación; una marca vertical señala el presupuesto acumulado al corte (dónde «debería» ir).
 * Si real y compromisos superan el presupuesto, la escala se alarga y la pista queda más corta que la barra. El texto
 * equivalente va en aria-label y en el título que aparece al pasar el mouse.
 */
function BarraEjecucion({ fila: f }: { fila: FilaControl }) {
  const ejecutado = Math.max(0, f.realAnual) + Math.max(0, f.compromisos);
  const escala = Math.max(f.presupuestoAnual, ejecutado, 1);
  const pct = (n: number) => (Math.max(0, n) / escala) * 100;
  const real = pct(f.realAnual);
  const compromiso = pct(f.compromisos);
  const pista = pct(f.presupuestoAnual);
  const corte = pct(f.presupuestoAcumulado);
  const texto =
    `Real del año ${formatearPesos(f.realAnual)}` +
    (f.compromisos ? `, comprometido ${formatearPesos(f.compromisos)}` : '') +
    `, presupuesto anual ${formatearPesos(f.presupuestoAnual)}, presupuesto al corte ${formatearPesos(f.presupuestoAcumulado)}`;
  const brecha = real > 0 && compromiso > 0 ? 0.8 : 0;
  return (
    <svg width="100%" height={18} className="barra-ejecucion" role="img" aria-label={texto}>
      <title>{texto}</title>
      {pista > 0 && <rect x="0" y="4" width={`${pista}%`} height="10" rx="4" className="barra-pista" />}
      {real > 0 && <rect x="0" y="4" width={`${Math.max(real - brecha, 0.6)}%`} height="10" rx="4" className="barra-real" />}
      {compromiso > 0 && <rect x={`${real + brecha}%`} y="4" width={`${Math.max(compromiso - brecha, 0.6)}%`} height="10" rx="4" className="barra-compromiso" />}
      {f.presupuestoAcumulado > 0 && <rect x={`${Math.min(corte, 99.5)}%`} y="1" width="2" height="16" transform="translate(-1 0)" className="barra-corte" />}
    </svg>
  );
}

function FilaTotal({ texto, total: t, filas, fuerte }: { texto: string; total: TotalControl; filas?: FilaControl[]; fuerte?: boolean }) {
  const compromisos = filas?.reduce((s, f) => s + f.compromisos, 0);
  const disponible = filas && filas[0]?.tipo !== 'ingreso' ? filas.reduce((s, f) => s + (f.enPresupuesto ? f.disponibleAnual : 0), 0) : undefined;
  return (
    <tr className={fuerte ? 'fila-total-estado fuerte' : 'fila-total-estado'}>
      <th scope="row">{texto}</th>
      <td className="numero">{monto(t.presupuestoMes)}</td>
      <td className="numero">{monto(t.realMes)}</td>
      <td className="numero">{monto(t.presupuestoAcumulado)}</td>
      <td className="numero">{monto(t.realAcumulado)}</td>
      <td className="numero">{compromisos ? monto(compromisos) : ''}</td>
      <td className={`numero${disponible !== undefined && disponible < 0 ? ' texto-peligro' : ''}`}>{disponible !== undefined ? monto(disponible) : ''}</td>
      <td className="numero">
        {monto(t.variacion)}
        {t.variacionPct !== null && <div className="tenue chico">{t.variacionPct > 0 ? '+' : ''}{porcentaje(t.variacionPct)}</div>}
      </td>
      <td colSpan={2} />
    </tr>
  );
}
