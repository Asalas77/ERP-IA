import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaHora } from '../../formato';
import { anioActual, ConfirmarEnLinea } from '../impuestos/comun-renta';
import { formatoGrupo, leerMontoGrupo, useLineasEeff } from './comun';
import type { CuerpoEliminacion, EliminacionManual, Grupo, MonedaGrupo } from './tipos';

interface LineaForm {
  linea: string;
  debe: string;
  haber: string;
}

const lineaVacia = (): LineaForm => ({ linea: '', debe: '', haber: '' });
const CODIGO_VALIDO = /^(sf|rf)_[a-z0-9_]+$/;

/**
 * Eliminaciones manuales del año: lo que la consolidación no calcula sola (utilidad no realizada en inventarios,
 * plusvalía, dividendos entre empresas…), como líneas cuadradas de debe y haber sobre las líneas de los estados.
 */
export default function PestanaEliminaciones({ grupo, hasta, gestionar }: { grupo: Grupo; hasta: string; gestionar: boolean }) {
  const qc = useQueryClient();
  const { nombres } = useLineasEeff();
  const [anio, setAnio] = useState(Number(hasta.slice(0, 4)));
  const [agregando, setAgregando] = useState(false);
  const [quitando, setQuitando] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const m = grupo.moneda;
  const lista = grupo.eliminaciones.filter((e) => e.anio === anio);
  const otrosAnios = [...new Set(grupo.eliminaciones.map((e) => e.anio).filter((a) => a !== anio))].sort((a, b) => b - a);

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['consolidacion', 'grupo', grupo.id] });
    await qc.invalidateQueries({ queryKey: ['consolidacion', 'estados', grupo.id] });
  };

  const quitar = async (e: EliminacionManual) => {
    setError('');
    setExito('');
    setQuitando(e.id);
    try {
      await api.delete(`/consolidacion/grupos/${grupo.id}/eliminaciones/${e.id}`);
      await refrescar();
      setExito(`Se quitó la eliminación «${e.glosa}».`);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setQuitando(null);
    }
  };

  return (
    <>
      <section className="tarjeta filtros no-imprimir">
        <div className="acciones-linea selector-anio">
          <button type="button" className="boton fantasma chico" onClick={() => setAnio(anio - 1)} disabled={anio <= 2000} aria-label="Año anterior">←</button>
          <strong aria-live="polite">Año {anio}</strong>
          <button type="button" className="boton fantasma chico" onClick={() => setAnio(anio + 1)} disabled={anio >= anioActual()} aria-label="Año siguiente">→</button>
        </div>
        {otrosAnios.length > 0 && <span className="tenue chico">También hay eliminaciones en {otrosAnios.join(', ')}.</span>}
        <div className="espaciador" />
        {gestionar && !agregando && (
          <button className="boton primario" onClick={() => { setAgregando(true); setExito(''); }}><IconoMas tam={16} /> Agregar eliminación</button>
        )}
      </section>

      <Aviso tipo="practica">
        <strong>Por validar con el contador.</strong> Las eliminaciones manuales se aplican a los estados consolidados del año {anio} (y al comparativo del año
        siguiente). No se contabilizan en ninguna empresa.
      </Aviso>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}

      {agregando && (
        <FormularioEliminacion
          grupoId={grupo.id}
          anio={anio}
          moneda={m}
          alCerrar={() => setAgregando(false)}
          alGuardar={async (glosa) => {
            await refrescar();
            setAgregando(false);
            setExito(`Se agregó la eliminación «${glosa}».`);
          }}
        />
      )}

      <section className="tarjeta sin-relleno">
        {lista.length === 0 ? (
          <p className="vacio tenue">No hay eliminaciones manuales en {anio}.</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th scope="col">Eliminación</th>
                  <th scope="col">Línea</th>
                  <th scope="col" className="numero">Debe</th>
                  <th scope="col" className="numero">Haber</th>
                  {gestionar && <th scope="col" className="no-imprimir"><span className="visualmente-oculto">Acciones</span></th>}
                </tr>
              </thead>
              {lista.map((e) => (
                <tbody key={e.id}>
                  {e.lineas.map((l, j) => (
                    <tr key={j}>
                      {j === 0 && (
                        <td rowSpan={e.lineas.length}>
                          <strong>{e.glosa}</strong>
                          <div className="chico">{e.motivo}</div>
                          <div className="tenue chico">{fechaHora(e.creadoEn)}{e.creadoPor ? ` · ${e.creadoPor}` : ''}</div>
                        </td>
                      )}
                      <td>{nombres.get(l.linea) ?? l.linea} <span className="tenue chico">{l.linea}</span></td>
                      <td className="numero">{l.debe ? formatoGrupo(l.debe, m) : ''}</td>
                      <td className="numero">{l.haber ? formatoGrupo(l.haber, m) : ''}</td>
                      {gestionar && j === 0 && (
                        <td rowSpan={e.lineas.length} className="no-imprimir">
                          <ConfirmarEnLinea
                            texto={quitando === e.id ? 'Quitando…' : 'Quitar'}
                            pregunta="¿Quitar la eliminación?"
                            ocupado={quitando !== null}
                            alConfirmar={() => quitar(e)}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function FormularioEliminacion({
  grupoId,
  anio,
  moneda,
  alCerrar,
  alGuardar,
}: {
  grupoId: string;
  anio: number;
  moneda: MonedaGrupo;
  alCerrar(): void;
  alGuardar(glosa: string): Promise<void>;
}) {
  const { consulta, grupos } = useLineasEeff();
  const sinCatalogo = !!consulta.error;
  const [glosa, setGlosa] = useState('');
  const [motivo, setMotivo] = useState('');
  const [lineas, setLineas] = useState<LineaForm[]>([lineaVacia(), lineaVacia()]);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const montos = lineas.map((l) => ({ debe: leerMontoGrupo(l.debe, moneda), haber: leerMontoGrupo(l.haber, moneda) }));
  const invalidos = montos.some((x) => Number.isNaN(x.debe) || Number.isNaN(x.haber));
  const totalDebe = montos.reduce((t, x) => t + (Number.isNaN(x.debe) ? 0 : x.debe), 0);
  const totalHaber = montos.reduce((t, x) => t + (Number.isNaN(x.haber) ? 0 : x.haber), 0);
  const redondear = (n: number) => Math.round(n * 100) / 100;
  const cuadra = !invalidos && totalDebe > 0 && redondear(totalDebe) === redondear(totalHaber);

  const cambiarLinea = (i: number, p: Partial<LineaForm>) => setLineas((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const g = glosa.trim();
    const mo = motivo.trim();
    if (g.length < 2 || g.length > 200) return setError('La glosa debe tener entre 2 y 200 caracteres');
    if (mo.length < 5 || mo.length > 300) return setError('El motivo debe tener entre 5 y 300 caracteres');
    if (invalidos) return setError(moneda === 'CLP' ? 'Los montos deben ser pesos enteros, sin decimales' : 'Revisa los montos: deben ser números positivos');
    const usadas = lineas
      .map((l, i) => ({ linea: l.linea.trim(), debe: montos[i].debe, haber: montos[i].haber }))
      .filter((l) => l.linea || l.debe || l.haber);
    if (usadas.length < 2) return setError('Una eliminación necesita al menos dos líneas');
    if (usadas.some((l) => !CODIGO_VALIDO.test(l.linea))) return setError('Elige la línea de los estados en cada fila');
    if (usadas.some((l) => (l.debe > 0) === (l.haber > 0))) return setError('Cada línea lleva un monto en el debe o en el haber, no en los dos');
    if (!cuadra) return setError('La eliminación no cuadra: el total del debe debe ser igual al del haber');
    setError('');
    setEnviando(true);
    const cuerpo: CuerpoEliminacion = { anio, glosa: g, motivo: mo, lineas: usadas };
    try {
      await api.post(`/consolidacion/grupos/${grupoId}/eliminaciones`, cuerpo);
      await alGuardar(g);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta" aria-label="Nueva eliminación manual">
      <h2>Nueva eliminación manual de {anio}</h2>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-2">
          <Campo etiqueta="Glosa" valor={glosa} alCambiar={setGlosa} maxLength={200} placeholder="Utilidad no realizada en inventarios" required />
          <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} maxLength={300} placeholder="Mercadería vendida por A que B aún tiene en bodega" required />
        </div>
        {sinCatalogo && (
          <Aviso tipo="practica">No se pudo cargar el catálogo de líneas de los estados ({mensajeError(consulta.error)}): escribe el código de la línea, por ejemplo sf_inventarios o rf_costo_ventas.</Aviso>
        )}
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <thead>
              <tr>
                <th scope="col">Línea de los estados</th>
                <th scope="col" className="numero">Debe ({moneda})</th>
                <th scope="col" className="numero">Haber ({moneda})</th>
                <th scope="col"><span className="visualmente-oculto">Quitar</span></th>
              </tr>
            </thead>
            <tbody>
              {lineas.map((l, i) => (
                <tr key={i}>
                  <td>
                    {sinCatalogo ? (
                      <input aria-label={`Línea ${i + 1}`} value={l.linea} onChange={(e) => cambiarLinea(i, { linea: e.target.value.trim().toLowerCase() })} placeholder="sf_… o rf_…" />
                    ) : (
                      <select aria-label={`Línea ${i + 1}`} value={l.linea} onChange={(e) => cambiarLinea(i, { linea: e.target.value })} disabled={consulta.isLoading}>
                        <option value="">{consulta.isLoading ? 'Cargando las líneas…' : 'Elige una línea…'}</option>
                        {grupos.map((g) => (
                          <optgroup key={g.titulo} label={g.titulo}>
                            {g.lineas.map((x) => <option key={x.codigo} value={x.codigo}>{x.nombre}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="numero">
                    <input aria-label={`Debe de la línea ${i + 1}`} inputMode="decimal" className="numero" value={l.debe} onChange={(e) => cambiarLinea(i, { debe: e.target.value, haber: e.target.value ? '' : l.haber })} />
                  </td>
                  <td className="numero">
                    <input aria-label={`Haber de la línea ${i + 1}`} inputMode="decimal" className="numero" value={l.haber} onChange={(e) => cambiarLinea(i, { haber: e.target.value, debe: e.target.value ? '' : l.debe })} />
                  </td>
                  <td>
                    <button type="button" className="boton fantasma chico" onClick={() => setLineas((ls) => ls.filter((_, j) => j !== i))} disabled={lineas.length <= 2} aria-label={`Quitar la línea ${i + 1}`}>
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th role="cell">
                  <button type="button" className="boton fantasma chico" onClick={() => setLineas((ls) => [...ls, lineaVacia()])}><IconoMas tam={14} /> Agregar línea</button>
                </th>
                <th role="cell" className="numero">{formatoGrupo(totalDebe, moneda)}</th>
                <th role="cell" className="numero">{formatoGrupo(totalHaber, moneda)}</th>
                <th role="cell">{totalDebe > 0 && (cuadra ? <span className="insignia exito">Cuadra</span> : <span className="insignia peligro">No cuadra</span>)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="tenue chico">
          Las líneas son las del estado de situación financiera (activos, pasivos y patrimonio) y del estado de resultados por función.
          {moneda !== 'CLP' && ` Los montos van en ${moneda}, con hasta 2 decimales.`}
        </p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar eliminación'}</button>
        </div>
      </form>
    </section>
  );
}
