import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, fechaHora, rutVisible, textoTipoCambio } from '../../formato';
import { hoy, nombreSeccion } from '../contabilidad/tipos';
import { descargarDesdeApi } from '../impuestos/comun';
import { AdvertenciasConsolidacion, montoGrupo, porcentaje } from './comun';
import { FILAS_PROPIAS, TIPOS_AJUSTE, type EstadosConsolidados, type FilaConsolidada, type Grupo, type MonedaGrupo, type Par } from './tipos';

interface Props {
  grupo: Grupo;
  hasta: string;
  comparativo: boolean;
  cambiar(p: Record<string, string>): void;
}

/**
 * Estados consolidados: situación financiera y resultados por función, con una columna por empresa (matriz y filiales),
 * las eliminaciones y el consolidado, y el consolidado del año anterior al lado. Al imprimir salen los dos estados.
 */
export default function PestanaEstados({ grupo, hasta, comparativo, cambiar }: Props) {
  const [error, setError] = useState('');
  const [descargando, setDescargando] = useState(false);
  const consulta = useQuery({
    queryKey: ['consolidacion', 'estados', grupo.id, hasta, comparativo],
    queryFn: async () =>
      (await api.get<EstadosConsolidados>(`/consolidacion/grupos/${grupo.id}/estados`, { params: { hasta, comparativo: comparativo ? 'si' : 'no' } })).data,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const e = consulta.data;
  const moneda: MonedaGrupo = e?.grupo.moneda ?? grupo.moneda;
  const anioAnterior = String(Number(hasta.slice(0, 4)) - 1);

  // Nombre de cada línea para explicar los ajustes.
  const nombres = useMemo(() => new Map([...(e?.situacion ?? []), ...(e?.resultados ?? [])].map((f) => [f.codigo, f.nombre])), [e]);

  const exportar = async () => {
    setError('');
    setDescargando(true);
    try {
      await descargarDesdeApi(`/consolidacion/grupos/${grupo.id}/estados.csv`, { hasta }, `consolidado-${grupo.nombre.replace(/[^\w-]+/g, '-').toLowerCase()}-al-${hasta}.csv`);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setDescargando(false);
    }
  };

  const ctx: Contexto = { columnas: e?.columnas.length ?? 0, comparativo: comparativo && !!e?.hastaAnterior, moneda };
  const rotuloAnterior = e?.hastaAnterior ? `Consolidado al ${fechaDia(e.hastaAnterior)}` : `Consolidado ${anioAnterior}`;

  return (
    <>
      <section className="tarjeta filtros filtros-libro no-imprimir">
        <label className="filtro-fecha">
          <span>Al</span>
          <input type="date" value={hasta} max={hoy()} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} required />
        </label>
        <label className="casilla">
          <input type="checkbox" checked={comparativo} onChange={(ev) => cambiar({ comparativo: ev.target.checked ? '' : 'no' })} />
          <span>Comparar con {anioAnterior}</span>
        </label>
        <div className="espaciador" />
        <div className="acciones-linea">
          <button className="boton secundario" onClick={() => window.print()} disabled={!e}>Imprimir</button>
          <button className="boton secundario" onClick={exportar} disabled={!e || descargando}>{descargando ? 'Descargando…' : 'Descargar CSV'}</button>
        </div>
      </section>

      <div className="solo-impresion encabezado-impresion">
        <strong>{grupo.nombre}</strong> · matriz {grupo.matriz.nombre}, RUT {rutVisible(grupo.matriz.rut)}
        <div>Estados financieros consolidados al {fechaDia(hasta)} · libro IFRS · en {moneda} · por validar con el contador</div>
      </div>

      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Consolidando los estados de {grupo.miembros + 1} empresas…</p>}
      {consulta.isFetching && !consulta.isLoading && <p className="tenue chico no-imprimir">Actualizando…</p>}

      {e && (
        <>
          <AdvertenciasConsolidacion advertencias={e.advertencias} />
          {(e.totales.diferencia.actual !== 0 || (ctx.comparativo && e.totales.diferencia.anterior !== 0)) && (
            <Aviso tipo="error">
              El consolidado no cuadra: activos − pasivos − patrimonio = {montoGrupo(e.totales.diferencia.actual, moneda)}
              {ctx.comparativo && e.totales.diferencia.anterior !== 0 ? ` (año anterior: ${montoGrupo(e.totales.diferencia.anterior, moneda)})` : ''}. Revisa las
              advertencias y las eliminaciones manuales.
            </Aviso>
          )}
          {e.columnas.length === 1 && e.asociadas.length === 0 && (
            <Aviso tipo="info">El grupo solo tiene a la matriz: agrega filiales o asociadas en la pestaña Empresas del grupo.</Aviso>
          )}

          <section className="tarjeta sin-relleno estado-financiero" aria-label="Estado de situación financiera consolidado">
            <h2 className="encabezado-tabla">Estado de situación financiera consolidado <span className="tenue chico">· al {fechaDia(e.hasta)}</span></h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <Encabezado e={e} ctx={ctx} rotuloAnterior={rotuloAnterior} />
                {agrupar(e.situacion).map((s, i) => (
                  <tbody key={`${s.seccion}-${i}`}>
                    <tr className="fila-seccion"><th scope="row" colSpan={anchoTabla(ctx)}>{nombreSeccion(s.seccion)}</th></tr>
                    {s.filas.map((f) => <Fila key={f.codigo} fila={f} ctx={ctx} />)}
                  </tbody>
                ))}
                <tfoot>
                  <FilaTotal texto="Total activos" valor={e.totales.activos} ctx={ctx} fuerte />
                  <FilaTotal texto="Total pasivos" valor={e.totales.pasivos} ctx={ctx} />
                  <FilaTotal texto="Total patrimonio (con las no controladoras)" valor={e.totales.patrimonio} ctx={ctx} />
                  <FilaTotal
                    texto="Total pasivos y patrimonio"
                    valor={{ actual: e.totales.pasivos.actual + e.totales.patrimonio.actual, anterior: e.totales.pasivos.anterior + e.totales.patrimonio.anterior }}
                    ctx={ctx}
                    fuerte
                  />
                  {(e.totales.diferencia.actual !== 0 || (ctx.comparativo && e.totales.diferencia.anterior !== 0)) && (
                    <FilaTotal texto="Diferencia sin cuadrar" valor={e.totales.diferencia} ctx={ctx} clase="fila-diferencia" />
                  )}
                </tfoot>
              </table>
            </div>
          </section>

          <section className="tarjeta sin-relleno estado-financiero" aria-label="Estado de resultados consolidado">
            <h2 className="encabezado-tabla">
              Estado de resultados consolidado <span className="tenue chico">· por función · 01-01 al {fechaDia(e.hasta)}</span>
            </h2>
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-estado">
                <Encabezado e={e} ctx={ctx} rotuloAnterior={rotuloAnterior.replace('Consolidado al', 'Consolidado 01-01 al')} />
                <tbody>
                  {e.resultados.length === 0 && (
                    <tr><td colSpan={anchoTabla(ctx)} className="tenue centrado">Sin movimientos de resultado en el período.</td></tr>
                  )}
                  {e.resultados.map((f) => <Fila key={f.codigo} fila={f} ctx={ctx} />)}
                </tbody>
                <tfoot>
                  <FilaTotal texto="Resultado consolidado del período" valor={e.resultado.consolidado} ctx={ctx} fuerte />
                  <FilaTotal texto="Atribuible a los propietarios de la controladora" valor={e.resultado.controladora} ctx={ctx} />
                  <FilaTotal texto="Atribuible a participaciones no controladoras" valor={e.resultado.noControladoras} ctx={ctx} />
                </tfoot>
              </table>
            </div>
          </section>

          {e.asociadas.length > 0 && (
            <section className="tarjeta sin-relleno" aria-label="Asociadas">
              <h2 className="encabezado-tabla">Asociadas <span className="tenue chico">· método de la participación</span></h2>
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead>
                    <tr>
                      <th scope="col">Empresa</th>
                      <th scope="col" className="numero">Participación</th>
                      <th scope="col" className="numero">Patrimonio de la asociada</th>
                      <th scope="col" className="numero">Valor de la inversión</th>
                      <th scope="col" className="numero">Participación en el resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.asociadas.map((a) => (
                      <tr key={a.empresaId}>
                        <td>{a.nombre}</td>
                        <td className="numero">{porcentaje(a.participacion)}</td>
                        <td className="numero">{montoGrupo(a.patrimonio, moneda)}</td>
                        <td className="numero">{montoGrupo(a.valorParticipacion, moneda)}</td>
                        <td className="numero">{montoGrupo(a.resultadoParticipacion, moneda)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {e.conversion.aplica && (
            <section className="tarjeta sin-relleno" aria-label="Conversión">
              <h2 className="encabezado-tabla">Conversión a {moneda} <span className="tenue chico">· tipos de cambio de la matriz, en pesos por unidad</span></h2>
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead>
                    <tr>
                      <th scope="col">Empresa</th>
                      <th scope="col" className="numero">Cierre (activos y pasivos)</th>
                      <th scope="col" className="numero">Promedio (resultados)</th>
                      <th scope="col" className="numero">Histórico (capital)</th>
                      <th scope="col" className="numero">Diferencia de conversión</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.conversion.tipos.map((t) => (
                      <tr key={t.empresaId}>
                        <td>{t.nombre}</td>
                        <td className="numero">{textoTipoCambio(t.cierre)}</td>
                        <td className="numero">{textoTipoCambio(t.promedio)}</td>
                        <td className="numero">{textoTipoCambio(t.historico)}</td>
                        <td className="numero">{montoGrupo(t.diferencia, moneda)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="tenue chico nota-flujo">La diferencia de conversión queda en otras reservas (otros resultados integrales).</p>
            </section>
          )}

          <section className="tarjeta sin-relleno" aria-label="Detalle de las eliminaciones">
            <h2 className="encabezado-tabla">Detalle de la columna de eliminaciones <span className="tenue chico">· al {fechaDia(e.hasta)}</span></h2>
            {e.ajustes.length === 0 ? (
              <p className="vacio tenue">No hay eliminaciones ni ajustes en el período.</p>
            ) : (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead>
                    <tr>
                      <th scope="col">Ajuste</th>
                      <th scope="col">Línea</th>
                      <th scope="col" className="numero">Debe</th>
                      <th scope="col" className="numero">Haber</th>
                    </tr>
                  </thead>
                  {e.ajustes.map((a, i) => (
                    <tbody key={i}>
                      {a.lineas.map((l, j) => (
                        <tr key={j}>
                          {j === 0 && (
                            <td rowSpan={a.lineas.length}>
                              <span className="insignia neutra">{TIPOS_AJUSTE[a.tipo] ?? a.tipo}</span>
                              <div className="chico">{a.glosa}</div>
                            </td>
                          )}
                          <td>{nombres.get(l.linea) ?? l.linea}</td>
                          <td className="numero">{l.debe ? montoGrupo(l.debe, moneda) : ''}</td>
                          <td className="numero">{l.haber ? montoGrupo(l.haber, moneda) : ''}</td>
                        </tr>
                      ))}
                      {a.lineas.length === 0 && (
                        <tr>
                          <td><span className="insignia neutra">{TIPOS_AJUSTE[a.tipo] ?? a.tipo}</span> <span className="chico">{a.glosa}</span></td>
                          <td colSpan={3} className="tenue">Sin montos.</td>
                        </tr>
                      )}
                    </tbody>
                  ))}
                </table>
              </div>
            )}
          </section>

          <p className="tenue chico">Calculado el {fechaHora(e.calculadoEn)}. Montos en {moneda}.</p>
        </>
      )}
    </>
  );
}

interface Contexto {
  columnas: number;
  comparativo: boolean;
  moneda: MonedaGrupo;
}

/** Concepto + una columna por empresa + eliminaciones + consolidado (+ consolidado anterior). */
const anchoTabla = (ctx: Contexto) => ctx.columnas + 3 + (ctx.comparativo ? 1 : 0);

/** Las filas consecutivas de una misma sección, para dibujar el título de cada sección. */
function agrupar(filas: FilaConsolidada[]) {
  const r: { seccion: string; filas: FilaConsolidada[] }[] = [];
  for (const f of filas) {
    const ultima = r[r.length - 1];
    if (ultima && ultima.seccion === f.seccion) ultima.filas.push(f);
    else r.push({ seccion: f.seccion, filas: [f] });
  }
  return r;
}

function Encabezado({ e, ctx, rotuloAnterior }: { e: EstadosConsolidados; ctx: Contexto; rotuloAnterior: string }) {
  return (
    <thead>
      <tr>
        <th scope="col">Concepto</th>
        {e.columnas.map((c) => (
          <th scope="col" key={c.empresaId} className="numero">
            {c.nombre}
            <div className="tenue chico">{c.rol === 'matriz' ? 'Matriz' : `Filial ${porcentaje(c.participacion)}`}</div>
          </th>
        ))}
        <th scope="col" className="numero">Eliminaciones</th>
        <th scope="col" className="numero">Consolidado</th>
        {ctx.comparativo && <th scope="col" className="numero">{rotuloAnterior}</th>}
      </tr>
    </thead>
  );
}

function Fila({ fila: f, ctx }: { fila: FilaConsolidada; ctx: Contexto }) {
  const propia = FILAS_PROPIAS.has(f.codigo);
  return (
    <tr className={f.calculada ? 'fila-calculada' : undefined}>
      <td>
        {f.nombre}
        {propia && <> <span className="insignia neutra chico" title="Línea que solo existe en el consolidado">Solo consolidado</span></>}
      </td>
      {Array.from({ length: ctx.columnas }, (_, i) => <td key={i} className="numero">{f.empresas[i] ? montoGrupo(f.empresas[i].actual, ctx.moneda) : ''}</td>)}
      <td className="numero">{f.eliminaciones.actual ? montoGrupo(f.eliminaciones.actual, ctx.moneda) : ''}</td>
      <td className="numero"><strong>{montoGrupo(f.consolidado.actual, ctx.moneda)}</strong></td>
      {ctx.comparativo && <td className="numero">{montoGrupo(f.consolidado.anterior, ctx.moneda)}</td>}
    </tr>
  );
}

function FilaTotal({ texto, valor, ctx, fuerte, clase }: { texto: string; valor: Par; ctx: Contexto; fuerte?: boolean; clase?: string }) {
  return (
    <tr className={clase ?? (fuerte ? 'fila-total-estado fuerte' : 'fila-total-estado')}>
      <th scope="row">{texto}</th>
      {Array.from({ length: ctx.columnas + 1 }, (_, i) => <th key={i} />)}
      <th role="cell" className="numero">{montoGrupo(valor.actual, ctx.moneda)}</th>
      {ctx.comparativo && <th role="cell" className="numero">{montoGrupo(valor.anterior, ctx.moneda)}</th>}
    </tr>
  );
}
