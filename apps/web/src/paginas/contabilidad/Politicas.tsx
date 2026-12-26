import { FormEvent, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import {
  AVISO_NO_IMPLEMENTADO,
  FORMULAS_INVENTARIO,
  hoy,
  METODOS_FLUJO,
  MODELOS_PPE,
  NORMAS,
  PRESENTACIONES,
  type Politica,
  type RespuestaPoliticas,
} from './tipos';

type Borrador = Omit<Politica, 'id' | 'creadoPor' | 'creadoEn' | 'porDefecto' | 'tasaImpuestoRenta'> & { tasaImpuestoRenta: string };

const aBorrador = (p: Politica): Borrador => ({
  vigenteDesde: hoy(),
  norma: p.norma,
  monedaFuncional: p.monedaFuncional,
  presentacionGastos: p.presentacionGastos,
  metodoFlujo: p.metodoFlujo,
  modeloPpe: p.modeloPpe,
  formulaInventario: p.formulaInventario,
  tasaImpuestoRenta: String(p.tasaImpuestoRenta),
});

const textoDe = <T extends string>(lista: { valor: T; texto: string }[], v: T) => lista.find((x) => x.valor === v)?.texto ?? v;

/**
 * Políticas contables: la norma, la presentación de los gastos, el método del flujo y otras decisiones que usan los
 * estados financieros. Cada cambio queda en el historial con su fecha de vigencia.
 */
export default function Politicas() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.politicas');
  const consulta = useQuery({
    queryKey: ['contabilidad', 'politicas'],
    queryFn: async () => (await api.get<RespuestaPoliticas>('/contabilidad/politicas')).data,
  });
  const datos = consulta.data;
  const porDefecto = !!(datos?.porDefecto ?? datos?.vigente.porDefecto);
  const [b, setB] = useState<Borrador | null>(null);
  const [error, setError] = useState('');
  const [avisos, setAvisos] = useState<string[]>([]);
  const [guardado, setGuardado] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    if (datos) setB(aBorrador(datos.vigente));
  }, [datos]);

  const cambiar = (p: Partial<Borrador>) => {
    setB((x) => (x ? { ...x, ...p } : x));
    setGuardado('');
  };
  const tasa = b ? Number(b.tasaImpuestoRenta.replace(',', '.')) : NaN;
  const pendientes = b ? b.metodoFlujo === 'directo' : false;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!b) return;
    if (!Number.isFinite(tasa) || tasa < 0 || tasa > 100) return setError('La tasa del impuesto a la renta debe estar entre 0 y 100');
    setError('');
    setAvisos([]);
    setGuardado('');
    setEnviando(true);
    try {
      const { data } = await api.put<Politica & { advertencias?: string[] }>('/contabilidad/politicas', {
        ...b,
        monedaFuncional: b.monedaFuncional.trim().toUpperCase(),
        tasaImpuestoRenta: tasa,
      });
      setAvisos(data?.advertencias ?? []);
      setGuardado(`Políticas guardadas, vigentes desde el ${fechaDia(b.vigenteDesde)}.`);
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'politicas'] });
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'estados'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/estados">Estados financieros</Link></p>
        <h1>Políticas contables</h1>
        <p className="tenue">Definen cómo se preparan los estados financieros. Acuérdalas con tu contador: un cambio rige desde la fecha que indiques y queda en el historial.</p>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {!b && !consulta.error && <p className="tenue">Cargando…</p>}
      {porDefecto && <Aviso tipo="info">Todavía no se han definido políticas: se muestran las por defecto, según el régimen tributario de la empresa.</Aviso>}

      {b && datos && (
        <form className="tarjeta formulario" onSubmit={enviar}>
          <fieldset className="fieldset-plano" disabled={!editable || enviando}>
            <legend className="visualmente-oculto">Políticas vigentes</legend>
            <div className="rejilla-2">
              <Opciones etiqueta="Norma contable" opciones={NORMAS} valor={b.norma} alCambiar={(norma) => cambiar({ norma })} />
              <Opciones etiqueta="Presentación de los gastos" opciones={PRESENTACIONES} valor={b.presentacionGastos} alCambiar={(presentacionGastos) => cambiar({ presentacionGastos })} />
              <Opciones etiqueta="Método del flujo de efectivo" opciones={METODOS_FLUJO} valor={b.metodoFlujo} alCambiar={(metodoFlujo) => cambiar({ metodoFlujo })} />
              <Opciones etiqueta="Propiedades, planta y equipo" opciones={MODELOS_PPE} valor={b.modeloPpe} alCambiar={(modeloPpe) => cambiar({ modeloPpe })} />
              <Opciones etiqueta="Costo del inventario" opciones={FORMULAS_INVENTARIO} valor={b.formulaInventario} alCambiar={(formulaInventario) => cambiar({ formulaInventario })} />
              <Campo
                etiqueta="Moneda funcional"
                valor={b.monedaFuncional}
                alCambiar={(v) => cambiar({ monedaFuncional: v.toUpperCase() })}
                required
                minLength={3}
                maxLength={3}
                pattern="[A-Za-z]{3}"
                ayuda="La moneda del entorno económico principal. Para una pyme chilena, CLP."
              />
              <Campo
                etiqueta="Tasa del impuesto a la renta (%)"
                valor={b.tasaImpuestoRenta}
                alCambiar={(v) => cambiar({ tasaImpuestoRenta: v })}
                inputMode="decimal"
                required
                ayuda="La de tu régimen está en Impuestos › Configuración. Para impuestos diferidos, tu contador puede usar la que regirá cuando se reviertan."
              />
              <Campo
                etiqueta="Vigente desde"
                type="date"
                valor={b.vigenteDesde}
                alCambiar={(vigenteDesde) => cambiar({ vigenteDesde })}
                required
                ayuda="Los estados con fecha desde este día usan estas políticas."
              />
            </div>
          </fieldset>
          {pendientes && <Aviso tipo="practica">{AVISO_NO_IMPLEMENTADO}.</Aviso>}
          {avisos.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
          {error && <Aviso tipo="error">{error}</Aviso>}
          {guardado && <Aviso tipo="exito">{guardado}</Aviso>}
          {editable ? (
            <div className="acciones">
              <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar políticas'}</button>
            </div>
          ) : (
            <p className="tenue chico">Solo quien tiene el permiso de políticas contables puede cambiarlas.</p>
          )}
        </form>
      )}

      {datos && (
        <section className="tarjeta sin-relleno">
          <div className="tarjeta-encabezado"><h2>Historial</h2></div>
          {datos.historial.length === 0 ? (
            <p className="vacio tenue">Sin cambios registrados: rigen las políticas por defecto.</p>
          ) : (
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta">
                <thead>
                  <tr><th scope="col">Vigente desde</th><th scope="col">Norma</th><th scope="col">Gastos</th><th scope="col">Flujo</th><th scope="col">Activo fijo</th><th scope="col" className="numero">Tasa renta</th><th scope="col">Registrado</th></tr>
                </thead>
                <tbody>
                  {datos.historial.map((p, i) => (
                    <tr key={p.id ?? `${p.vigenteDesde}-${i}`}>
                      <td>
                        {fechaDia(p.vigenteDesde)}
                        {p.id && p.id === datos.vigente.id && <> <span className="insignia exito">Vigente</span></>}
                      </td>
                      <td>{textoDe(NORMAS, p.norma)}</td>
                      <td>{textoDe(PRESENTACIONES, p.presentacionGastos)}</td>
                      <td>{textoDe(METODOS_FLUJO, p.metodoFlujo)}</td>
                      <td>{textoDe(MODELOS_PPE, p.modeloPpe)}</td>
                      <td className="numero">{p.tasaImpuestoRenta.toLocaleString('es-CL')} %</td>
                      <td className="tenue chico">{p.creadoEn ? fechaHora(p.creadoEn) : '—'}{p.creadoPor ? ` · ${p.creadoPor}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** Un selector con la explicación de la opción elegida y la marca de las que aún no están implementadas. */
function Opciones<T extends string>({ etiqueta, opciones, valor, alCambiar }: { etiqueta: string; opciones: { valor: T; texto: string; ayuda: string; pendiente?: boolean }[]; valor: T; alCambiar(v: T): void }) {
  const id = useId();
  const elegida = opciones.find((o) => o.valor === valor);
  return (
    <div className="campo">
      <label htmlFor={id}>{etiqueta}</label>
      <select id={id} value={valor} onChange={(e) => alCambiar(e.target.value as T)} aria-describedby={`${id}-ayuda`}>
        {opciones.map((o) => <option key={o.valor} value={o.valor}>{o.texto}{o.pendiente ? ' (aún no implementado)' : ''}</option>)}
      </select>
      <small id={`${id}-ayuda`} className="campo-ayuda">
        {elegida?.ayuda}
        {elegida?.pendiente && <> <span className="insignia practica">Aún no implementado</span></>}
      </small>
    </div>
  );
}
