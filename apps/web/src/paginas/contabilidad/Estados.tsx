import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, rutVisible } from '../../formato';
import { descargarDesdeApi } from '../impuestos/comun';
import { AVISO_XBRL, DialogoConceptosXbrl, descargarXbrl } from '../ifrs/Xbrl';
import { NotaLectura } from './NotaEeff';
import {
  COMPONENTES_PATRIMONIO,
  hoy,
  MESES,
  NORMAS,
  type Comparativo,
  type EstadosFinancieros,
  type LineaEstado,
  type LineaFlujo,
  type RespuestaNotas,
} from './tipos';

type Pestana = 'situacion' | 'resultados' | 'patrimonio' | 'flujo';
const PESTANAS: { valor: Pestana; texto: string }[] = [
  { valor: 'situacion', texto: 'Situación financiera' },
  { valor: 'resultados', texto: 'Resultados' },
  { valor: 'patrimonio', texto: 'Cambios en el patrimonio' },
  { valor: 'flujo', texto: 'Flujo de efectivo' },
];

/** Monto con signo: los negativos entre paréntesis, como en los estados publicados. */
const monto = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '';
  if (n < 0) return `(${formatearPesos(-n)})`;
  return formatearPesos(n);
};

/**
 * Estados financieros: situación financiera, resultados (por función o por naturaleza, según la política), cambios en
 * el patrimonio y flujo de efectivo indirecto, con el año anterior al lado. Cada línea se abre en sus cuentas y cada
 * cuenta lleva a su libro mayor. Al imprimir salen los cuatro estados.
 */
export default function Estados() {
  const { yo } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const hasta = parametros.get('hasta') || hoy();
  const libro = parametros.get('libro') === 'tributario' ? 'tributario' : 'ifrs';
  const comparativo = parametros.get('comparativo') !== 'no';
  // Contra el presupuesto (C8.1): solo cambia la columna de resultados; los demás estados siguen con el año anterior.
  const contraPresupuesto = comparativo && parametros.get('comparar') === 'presupuesto';
  const comparar = contraPresupuesto ? 'presupuesto' : undefined;
  const conNotas = parametros.get('notas') === '1';
  const pestanaParam = parametros.get('ver');
  const pestana: Pestana = PESTANAS.some((p) => p.valor === pestanaParam) ? (pestanaParam as Pestana) : 'situacion';
  const [error, setError] = useState('');
  const [descargando, setDescargando] = useState(false);
  const [descargandoXbrl, setDescargandoXbrl] = useState(false);
  const [verConceptos, setVerConceptos] = useState(false);

  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  const consulta = useQuery({
    queryKey: ['contabilidad', 'estados', hasta, libro, comparativo, comparar],
    queryFn: async () => (await api.get<EstadosFinancieros>('/contabilidad/estados', { params: { hasta, libro, comparativo: comparativo ? 'si' : 'no', comparar } })).data,
  });
  const e = consulta.data;
  // Con ?notas=1 se agregan al final, solo en el papel, las notas a la misma fecha.
  const notas = useQuery({
    queryKey: ['contabilidad', 'notas', hasta],
    queryFn: async () => (await api.get<RespuestaNotas>('/contabilidad/notas', { params: { hasta } })).data,
    enabled: conNotas,
  });
  const anio = hasta.slice(0, 4);
  const anioAnterior = String(Number(anio) - 1);

  const exportar = async () => {
    setError('');
    setDescargando(true);
    try {
      await descargarDesdeApi('/contabilidad/estados.csv', { hasta, libro, comparativo: comparativo ? 'si' : 'no', ...(comparar ? { comparar } : {}) }, `estados-financieros-${libro}-al-${hasta}.csv`);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setDescargando(false);
    }
  };

  const exportarXbrl = async () => {
    setError('');
    setDescargandoXbrl(true);
    try {
      await descargarXbrl(hasta, comparativo, yo?.empresa.rut);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setDescargandoXbrl(false);
    }
  };

  /** Lleva al mayor de una cuenta con el mismo corte y libro. */
  const rutaMayor = (cuentaId: string) => {
    const p = new URLSearchParams({ cuentaId, desde: `${anio}-01-01`, hasta });
    if (libro !== 'ifrs') p.set('libro', libro);
    return `/contabilidad/mayor?${p.toString()}`;
  };
  const columnas = { comparativo, anio, anioAnterior, rutaMayor };
  const norma = e ? NORMAS.find((n) => n.valor === e.politica?.norma)?.texto : undefined;
  const mesPresupuesto = e?.presupuesto?.hastaMes ?? Number(hasta.slice(5, 7));
  const rotuloResultados = contraPresupuesto ? `Presupuesto a ${(MESES[mesPresupuesto - 1] ?? '').toLowerCase()}` : `Mismo período ${anioAnterior}`;

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Estados financieros</h1>
          <p className="tenue no-imprimir">
            Al {fechaDia(hasta)}, libro {libro === 'ifrs' ? 'IFRS' : 'tributario'}{norma ? ` · ${norma}` : ''}. Abre una línea para ver sus cuentas.{' '}
            <Link to="/contabilidad/politicas">Políticas contables</Link> · <Link to="/contabilidad/mapeo">Mapeo a estados</Link> ·{' '}
            <Link to={`/contabilidad/notas?hasta=${hasta}`}>Notas</Link>
          </p>
        </div>
        <div className="acciones-linea no-imprimir">
          <button className="boton secundario" onClick={() => window.print()} disabled={!e}>Imprimir</button>
          <button className="boton secundario" onClick={exportar} disabled={!e || descargando}>{descargando ? 'Descargando…' : 'Exportar CSV'}</button>
          <button
            className="boton secundario"
            onClick={exportarXbrl}
            disabled={!e || descargandoXbrl || libro !== 'ifrs'}
            title={libro !== 'ifrs' ? 'El XBRL se genera con el libro IFRS' : AVISO_XBRL}
          >
            {descargandoXbrl ? 'Descargando…' : 'Descargar XBRL'}
          </button>
          <button className="boton fantasma" onClick={() => setVerConceptos(true)}>Conceptos XBRL</button>
        </div>
      </header>

      <section className="tarjeta filtros filtros-libro no-imprimir">
        <label className="filtro-fecha">
          <span>Al</span>
          <input type="date" value={hasta} max={hoy()} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} required />
        </label>
        <select aria-label="Libro" value={libro} onChange={(ev) => cambiar({ libro: ev.target.value === 'tributario' ? 'tributario' : '' })}>
          <option value="ifrs">Libro IFRS</option>
          <option value="tributario">Libro tributario</option>
        </select>
        <label className="filtro-fecha">
          <span>Comparar con</span>
          <select
            value={!comparativo ? 'no' : contraPresupuesto ? 'presupuesto' : 'anterior'}
            onChange={(ev) => cambiar({ comparativo: ev.target.value === 'no' ? 'no' : '', comparar: ev.target.value === 'presupuesto' ? 'presupuesto' : '' })}
          >
            <option value="anterior">El año {anioAnterior}</option>
            <option value="presupuesto">Contra el presupuesto</option>
            <option value="no">Sin comparación</option>
          </select>
        </label>
        <label className="casilla">
          <input type="checkbox" checked={conNotas} onChange={(ev) => cambiar({ notas: ev.target.checked ? '1' : '' })} />
          <span>Imprimir con las notas</span>
        </label>
      </section>

      {yo && (
        <div className="solo-impresion encabezado-impresion">
          <strong>{yo.empresa.razonSocial}</strong> · RUT {rutVisible(yo.empresa.rut)}
          <div>Estados financieros al {fechaDia(hasta)} · libro {libro === 'ifrs' ? 'IFRS' : 'tributario'}{norma ? ` · ${norma}` : ''} · en pesos chilenos</div>
        </div>
      )}

      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {e?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      {!e && !consulta.error && <p className="tenue">Cargando…</p>}
      {conNotas && (
        <div className="no-imprimir">
          {notas.error && <Aviso tipo="error">No se pudieron cargar las notas: {mensajeError(notas.error)}</Aviso>}
          {notas.isLoading && <p className="tenue chico">Cargando las notas…</p>}
          {notas.data && (
            <Aviso tipo="info">
              Al imprimir se agregan al final {notas.data.notas.length} notas
              {notas.data.estado === 'emitida' ? ' emitidas' : ', aún en borrador'}. <Link to={`/contabilidad/notas?hasta=${hasta}`}>Revisar las notas</Link>
            </Aviso>
          )}
        </div>
      )}

      {e && (
        <>
          <div className="segmentos pestanas-estados no-imprimir" role="tablist" aria-label="Estado financiero">
            {PESTANAS.map((p) => (
              <button key={p.valor} role="tab" aria-selected={pestana === p.valor} className={pestana === p.valor ? 'activo' : ''} onClick={() => cambiar({ ver: p.valor === 'situacion' ? '' : p.valor })}>
                {p.texto}
              </button>
            ))}
          </div>

          {/* Las cuatro secciones se dibujan siempre: en pantalla se ve la elegida y al imprimir salen todas. */}
          <section className={`tarjeta sin-relleno estado-financiero${pestana === 'situacion' ? '' : ' oculto-en-pantalla'}`} role="tabpanel" aria-label="Estado de situación financiera">
            <h2 className="encabezado-tabla">Estado de situación financiera</h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <Encabezado {...columnas} rotuloActual={`Al ${fechaDia(hasta)}`} rotuloAnterior={`Al 31-12-${anioAnterior}`} />
                {e.situacion.secciones.map((s) => (
                  <tbody key={s.clave}>
                    <tr className="fila-seccion"><th scope="row" colSpan={comparativo ? 3 : 2}>{s.nombre}</th></tr>
                    {s.lineas.map((l) => <FilaLinea key={l.codigo} linea={l} {...columnas} />)}
                    <FilaTotal texto={`Total ${s.nombre.toLowerCase()}`} valor={s.total} comparativo={comparativo} />
                  </tbody>
                ))}
                <tfoot>
                  <FilaTotal texto="Total activos" valor={e.situacion.totalActivos} comparativo={comparativo} fuerte />
                  <FilaTotal texto="Total pasivos y patrimonio" valor={e.situacion.totalPasivosPatrimonio} comparativo={comparativo} fuerte />
                </tfoot>
              </table>
            </div>
          </section>

          <section className={`tarjeta sin-relleno estado-financiero${pestana === 'resultados' ? '' : ' oculto-en-pantalla'}`} role="tabpanel" aria-label="Estado de resultados">
            <h2 className="encabezado-tabla">
              Estado de resultados <span className="tenue chico">· {e.resultados.presentacion === 'naturaleza' ? 'por naturaleza' : 'por función'}</span>
              {contraPresupuesto && e.presupuesto && (
                <span className="tenue chico">
                  {' '}· contra <Link to={`/presupuestos/${e.presupuesto.id}`}>{e.presupuesto.nombre}</Link> (versión {e.presupuesto.version})
                </span>
              )}
            </h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <Encabezado {...columnas} rotuloActual={`01-01 al ${fechaDia(hasta)}`} rotuloAnterior={rotuloResultados} />
                <tbody>
                  {e.resultados.lineas.length === 0 && (
                    <tr><td colSpan={comparativo ? 3 : 2} className="tenue centrado">Sin movimientos de resultado en el período.</td></tr>
                  )}
                  {e.resultados.lineas.map((l) => <FilaLinea key={l.codigo} linea={l} {...columnas} />)}
                </tbody>
              </table>
            </div>
          </section>

          <section className={`tarjeta sin-relleno estado-financiero${pestana === 'patrimonio' ? '' : ' oculto-en-pantalla'}`} role="tabpanel" aria-label="Estado de cambios en el patrimonio">
            <h2 className="encabezado-tabla">Estado de cambios en el patrimonio <span className="tenue chico">· 01-01 al {fechaDia(hasta)}</span></h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <thead>
                  <tr>
                    <th scope="col">Concepto</th>
                    {e.patrimonio.componentes.map((c) => <th scope="col" key={c} className="numero">{COMPONENTES_PATRIMONIO[c] ?? c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {e.patrimonio.filas.map((f, i) => {
                    const total = i === 0 || i === e.patrimonio.filas.length - 1;
                    return (
                      <tr key={`${f.concepto}-${i}`} className={total ? 'fila-calculada' : undefined}>
                        <td>{f.concepto}</td>
                        {e.patrimonio.componentes.map((c) => <td key={c} className="numero">{monto(typeof f[c] === 'number' ? (f[c] as number) : 0)}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className={`tarjeta sin-relleno estado-financiero${pestana === 'flujo' ? '' : ' oculto-en-pantalla'}`} role="tabpanel" aria-label="Estado de flujo de efectivo">
            <h2 className="encabezado-tabla">
              Estado de flujo de efectivo <span className="tenue chico">· método {e.flujo.metodo === 'directo' ? 'directo' : 'indirecto'} · 01-01 al {fechaDia(hasta)}</span>
            </h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <Encabezado {...columnas} rotuloActual={String(anio)} rotuloAnterior={anioAnterior} />
                <BloqueFlujo titulo="Actividades de operación" lineas={e.flujo.operacion} comparativo={comparativo} />
                <BloqueFlujo titulo="Actividades de inversión" lineas={e.flujo.inversion} comparativo={comparativo} />
                <BloqueFlujo titulo="Actividades de financiamiento" lineas={e.flujo.financiamiento} comparativo={comparativo} />
                <tfoot>
                  <FilaTotal texto="Variación del efectivo" valor={{ actual: e.flujo.variacion, anterior: null }} comparativo={comparativo} fuerte />
                  <FilaTotal texto="Efectivo al inicio" valor={{ actual: e.flujo.efectivoInicial, anterior: null }} comparativo={comparativo} />
                  <FilaTotal texto="Efectivo al final" valor={{ actual: e.flujo.efectivoFinal, anterior: null }} comparativo={comparativo} fuerte />
                  {e.flujo.diferencia !== 0 && (
                    <tr className="fila-diferencia">
                      <th scope="row">Diferencia sin explicar</th>
                      <th role="cell" className="numero">{monto(e.flujo.diferencia)}</th>
                      {comparativo && <th />}
                    </tr>
                  )}
                </tfoot>
              </table>
            </div>
            {(e.flujo.sinEfectivo?.length ?? 0) > 0 && (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta tabla-estado">
                  <thead>
                    <tr>
                      <th scope="col">Transacciones que no usaron efectivo</th>
                      <th scope="col" className="numero col-monto-estado">{anio}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.flujo.sinEfectivo!.map((s, i) => (
                      <tr key={`${s.concepto}-${i}`}>
                        <td>{s.concepto}</td>
                        <td className="numero">{monto(s.monto)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="tenue chico nota-flujo">No se incluyen en el flujo: no movieron efectivo en el período.</p>
              </div>
            )}
          </section>

          {conNotas && notas.data && notas.data.notas.length > 0 && (
            <section className="solo-impresion notas-impresas" aria-label="Notas a los estados financieros">
              <h2>Notas a los estados financieros{notas.data.estado === 'emitida' ? '' : ' (borrador)'}</h2>
              {[...notas.data.notas].sort((a, b) => a.orden - b.orden).map((n) => <NotaLectura key={n.clave} nota={n} />)}
            </section>
          )}
        </>
      )}
      {verConceptos && <DialogoConceptosXbrl alCerrar={() => setVerConceptos(false)} />}
    </div>
  );
}

interface PropsColumnas {
  comparativo: boolean;
  anio: string;
  anioAnterior: string;
  rutaMayor(cuentaId: string): string;
}

function Encabezado({ comparativo, rotuloActual, rotuloAnterior }: PropsColumnas & { rotuloActual: string; rotuloAnterior: string }) {
  return (
    <thead>
      <tr>
        <th scope="col">Concepto</th>
        <th scope="col" className="numero col-monto-estado">{rotuloActual}</th>
        {comparativo && <th scope="col" className="numero col-monto-estado">{rotuloAnterior}</th>}
      </tr>
    </thead>
  );
}

/** Una línea del estado; si tiene cuentas, un clic las despliega con enlace al mayor. */
function FilaLinea({ linea: l, comparativo, rutaMayor }: PropsColumnas & { linea: LineaEstado }) {
  const [abierta, setAbierta] = useState(false);
  const cuentas = l.cuentas ?? [];
  return (
    <>
      <tr className={l.calculada ? 'fila-calculada' : undefined}>
        <td>
          {cuentas.length > 0 ? (
            <button type="button" className="enlace-boton" aria-expanded={abierta} onClick={() => setAbierta(!abierta)}>
              <span className="no-imprimir" aria-hidden="true">{abierta ? '▾' : '▸'} </span>{l.nombre}
            </button>
          ) : (
            l.nombre
          )}
        </td>
        <td className="numero">{monto(l.actual)}</td>
        {comparativo && <td className="numero">{monto(l.anterior)}</td>}
      </tr>
      {abierta &&
        cuentas.map((c) => (
          <tr key={c.id} className="fila-cuenta-estado">
            <td>
              <Link to={rutaMayor(c.id)} className="enlace-cuenta"><span className="codigo-cuenta">{c.codigo}</span> {c.nombre}</Link>
            </td>
            <td className="numero">{monto(c.actual)}</td>
            {comparativo && <td className="numero">{monto(c.anterior)}</td>}
          </tr>
        ))}
    </>
  );
}

function FilaTotal({ texto, valor, comparativo, fuerte }: { texto: string; valor: Comparativo; comparativo: boolean; fuerte?: boolean }) {
  return (
    <tr className={fuerte ? 'fila-total-estado fuerte' : 'fila-total-estado'}>
      <th scope="row">{texto}</th>
      <th role="cell" className="numero">{monto(valor.actual)}</th>
      {comparativo && <th role="cell" className="numero">{monto(valor.anterior)}</th>}
    </tr>
  );
}

const textoFlujo = (l: LineaFlujo) => l.concepto ?? l.nombre ?? l.codigo ?? '';
const actualFlujo = (l: LineaFlujo) => l.actual ?? l.monto ?? 0;

function BloqueFlujo({ titulo, lineas, comparativo }: { titulo: string; lineas: LineaFlujo[]; comparativo: boolean }) {
  const total = lineas.reduce((t, l) => t + actualFlujo(l), 0);
  const conAnterior = lineas.some((l) => l.anterior !== undefined && l.anterior !== null);
  const totalAnterior = conAnterior ? lineas.reduce((t, l) => t + (l.anterior ?? 0), 0) : null;
  return (
    <tbody>
      <tr className="fila-seccion"><th scope="row" colSpan={comparativo ? 3 : 2}>{titulo}</th></tr>
      {lineas.length === 0 && <tr><td colSpan={comparativo ? 3 : 2} className="tenue">Sin movimientos.</td></tr>}
      {lineas.map((l, i) => (
        <tr key={`${textoFlujo(l)}-${i}`}>
          <td>{textoFlujo(l)}</td>
          <td className="numero">{monto(actualFlujo(l))}</td>
          {comparativo && <td className="numero">{monto(l.anterior)}</td>}
        </tr>
      ))}
      <FilaTotal texto={`Flujo neto de ${titulo.toLowerCase().replace('actividades de ', '')}`} valor={{ actual: total, anterior: totalAnterior }} comparativo={comparativo} />
    </tbody>
  );
}
