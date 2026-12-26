import { FormEvent, useEffect, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { leerDecimal } from '../../formato';
import { leerMonto } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { ConfirmarEnLinea, montoConSigno } from './comun-renta';
import { nombreMes } from './tipos';
import { SECCIONES_RENTA, textoFactor, textoPorcentaje, type Determinacion, type LineaRenta } from './tipos-renta';
import { DialogoReemplazo, type Ejecutar, ResumenCifras } from './RentaPiezas';

/* ------------------------------------------------------------------ Determinación */

export function PestanaDeterminacion({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const [agregando, setAgregando] = useState(false);
  const [reemplazando, setReemplazando] = useState<{ clave: string; glosa: string; actual: number } | null>(null);
  const quitar = (ajusteId: string) => ejecutar(() => api.delete(`/renta/${d.anio}/ajustes/${ajusteId}`), 'Ajuste quitado.');
  const transparente = d.regimen === 'pro_pyme_transparente';

  const secciones = SECCIONES_RENTA.map((s) => ({ ...s, lineas: d.lineas.filter((l) => l.seccion === s.seccion) })).filter((s) => s.lineas.length > 0 || s.seccion === 'agregado' || s.seccion === 'deduccion');

  return (
    <>
      <ResumenCifras d={d} />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <div>
            <h2>Determinación de la renta líquida imponible</h2>
            <p className="tenue chico">Montos como efecto en la renta: los positivos la aumentan y los negativos la disminuyen.</p>
          </div>
          {editable && (
            <div className="acciones-linea no-imprimir">
              <button className="boton secundario chico" onClick={() => setAgregando(true)} disabled={ocupado}>Agregar línea manual</button>
            </div>
          )}
        </div>
        <table className="tabla compacta tabla-renta">
          <thead>
            <tr>
              <th scope="col">Concepto</th>
              <th scope="col">Origen</th>
              <th scope="col" className="numero col-monto">Calculado</th>
              <th scope="col" className="numero col-monto">Efecto en la renta</th>
              {editable && <th className="no-imprimir" />}
            </tr>
          </thead>
          {secciones.map((s) => (
            <tbody key={s.seccion}>
              <tr className="fila-seccion">
                <th scope="row" colSpan={editable ? 5 : 4}>
                  {s.titulo} <span className="tenue chico">· {s.ayuda}</span>
                </th>
              </tr>
              {s.lineas.length === 0 && (
                <tr><td colSpan={editable ? 5 : 4} className="tenue chico">Sin líneas. Marca cuentas en Configuración tributaria o agrega una línea manual.</td></tr>
              )}
              {s.lineas.map((l) => (
                <FilaRenta
                  key={l.clave}
                  linea={l}
                  editable={editable}
                  ocupado={ocupado}
                  alReemplazar={() => setReemplazando({ clave: l.clave, glosa: l.glosa, actual: l.monto })}
                  alQuitar={quitar}
                />
              ))}
            </tbody>
          ))}
          <tbody>
            <FilaTotal texto="Subtotal: renta antes de pérdidas" monto={d.subtotal} columnas={editable ? 5 : 4} />
          </tbody>
        </table>
      </section>

      <div className="rejilla-2 rejilla-renta">
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Pérdida de arrastre e impuesto</h2>
          <table className="tabla compacta tabla-renta">
            <tbody>
              <tr><td>Subtotal</td><td className="numero">{montoConSigno(d.subtotal)}</td></tr>
              <tr>
                <td>Pérdida de arrastre inicial <span className="tenue chico">{d.perdidaDesdeAnterior ? '(de la determinación del año anterior)' : '(ingresada a mano)'}</span></td>
                <td className="numero">{formatearPesos(d.perdidaArrastreInicial)}</td>
              </tr>
              <tr><td>Pérdida imputada</td><td className="numero">{d.perdidaImputada ? `− ${formatearPesos(d.perdidaImputada)}` : formatearPesos(0)}</td></tr>
              <tr className="fila-calculada"><td><strong>Renta líquida imponible</strong></td><td className="numero"><strong>{formatearPesos(d.rli)}</strong></td></tr>
              <tr><td>Pérdida de arrastre final <span className="tenue chico">(pasa al año siguiente)</span></td><td className="numero">{formatearPesos(d.perdidaArrastreFinal)}</td></tr>
              <tr><td>Tasa {d.tasaPorDefecto ? <span className="tenue chico">(la del régimen)</span> : <span className="insignia neutra">Cambiada</span>}</td><td className="numero">{textoPorcentaje(d.tasa)}</td></tr>
              <tr className="fila-calculada"><td><strong>Impuesto de primera categoría</strong></td><td className="numero"><strong>{formatearPesos(d.impuesto)}</strong></td></tr>
              <tr><td>PPM nominales</td><td className="numero">{formatearPesos(d.ppm.nominal)}</td></tr>
              <tr><td>PPM reajustados</td><td className="numero">− {formatearPesos(d.ppm.reajustado)}</td></tr>
              <tr className="fila-calculada">
                <td><strong>{d.resultado > 0 ? 'Resultado: a pagar' : d.resultado < 0 ? 'Resultado: a devolver' : 'Resultado'}</strong></td>
                <td className="numero"><strong>{formatearPesos(Math.abs(d.resultado))}</strong></td>
              </tr>
            </tbody>
          </table>
          {transparente && <p className="tenue chico encabezado-tabla">En el régimen transparente la empresa no paga primera categoría: la renta se atribuye a los socios.</p>}
        </section>

        <FormParametros d={d} editable={editable} ejecutar={ejecutar} />
      </div>

      <TablaPpm d={d} />

      {agregando && <DialogoLinea anio={d.anio} alCerrar={() => setAgregando(false)} ejecutar={ejecutar} />}
      {reemplazando && (
        <DialogoReemplazo
          anio={d.anio}
          clave={reemplazando.clave}
          titulo={`Cambiar el monto de «${reemplazando.glosa}»`}
          actual={reemplazando.actual}
          ayuda="Efecto en la renta, con signo: negativo si la disminuye."
          alCerrar={() => setReemplazando(null)}
          ejecutar={ejecutar}
        />
      )}
    </>
  );
}

function FilaRenta({ linea: l, editable, ocupado, alReemplazar, alQuitar }: { linea: LineaRenta; editable: boolean; ocupado: boolean; alReemplazar(): void; alQuitar(id: string): void }) {
  const reemplazada = l.montoCalculado !== undefined && l.montoCalculado !== null;
  return (
    <tr>
      <td>
        {l.glosa}
        {l.detalle && <div className="tenue chico">{l.detalle}</div>}
        {l.motivo && <div className="chico"><span className="tenue">Motivo:</span> {l.motivo}</div>}
      </td>
      <td>
        {l.origen === 'manual' ? <span className="insignia neutra">Manual</span> : reemplazada ? <span className="insignia practica">Ajustada</span> : <span className="tenue chico">Automática</span>}
      </td>
      <td className="numero tenue">{reemplazada ? montoConSigno(l.montoCalculado!) : ''}</td>
      <td className="numero">{montoConSigno(l.monto)}</td>
      {editable && (
        <td className="numero no-imprimir">
          <div className="acciones-fila">
            {l.origen === 'automatica' && l.seccion !== 'base' && !reemplazada && (
              <button type="button" className="boton fantasma chico" onClick={alReemplazar} disabled={ocupado}>Cambiar monto</button>
            )}
            {l.ajusteId && <ConfirmarEnLinea texto={reemplazada ? 'Volver al calculado' : 'Quitar'} pregunta="¿Quitar el ajuste?" ocupado={ocupado} alConfirmar={() => alQuitar(l.ajusteId!)} />}
          </div>
        </td>
      )}
    </tr>
  );
}

function FilaTotal({ texto, monto, columnas }: { texto: string; monto: number; columnas: number }) {
  return (
    <tr className="fila-calculada">
      <td colSpan={3}><strong>{texto}</strong></td>
      <td className="numero"><strong>{montoConSigno(monto)}</strong></td>
      {columnas > 4 && <td className="no-imprimir" />}
    </tr>
  );
}

/** Tasa y pérdida de arrastre inicial. */
function FormParametros({ d, editable, ejecutar }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar }) {
  const [tasa, setTasa] = useState('');
  const [perdida, setPerdida] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    setTasa(d.tasa.toLocaleString('es-CL', { maximumFractionDigits: 2, useGrouping: false }));
    setPerdida(d.perdidaArrastreInicial ? d.perdidaArrastreInicial.toLocaleString('es-CL') : '0');
  }, [d.tasa, d.perdidaArrastreInicial]);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const cuerpo: { tasa?: number; perdidaArrastreInicial?: number } = {};
    const t = leerDecimal(tasa);
    if (!Number.isFinite(t) || t < 0 || t > 50) return setError('La tasa debe estar entre 0 y 50 %');
    if (t !== d.tasa) cuerpo.tasa = t;
    if (!d.perdidaDesdeAnterior) {
      const p = leerMonto(perdida);
      if (!Number.isFinite(p) || p < 0) return setError('La pérdida de arrastre debe ser un monto en pesos, 0 o más');
      if (p !== d.perdidaArrastreInicial) cuerpo.perdidaArrastreInicial = p;
    }
    if (!Object.keys(cuerpo).length) return setError('No hay cambios que guardar');
    setError('');
    setEnviando(true);
    await ejecutar(() => api.put(`/renta/${d.anio}/parametros`, cuerpo), 'Parámetros guardados.');
    setEnviando(false);
  };

  return (
    <section className="tarjeta">
      <h2>Parámetros</h2>
      <form className="formulario" onSubmit={enviar}>
        <Campo
          etiqueta="Tasa de primera categoría (%)"
          valor={tasa}
          alCambiar={setTasa}
          inputMode="decimal"
          disabled={!editable}
          ayuda={d.tasaPorDefecto ? 'Es la tasa del régimen. Cámbiala solo si tu contador lo indica.' : 'Tasa cambiada a mano: no es la del régimen.'}
        />
        <Campo
          etiqueta="Pérdida de arrastre inicial"
          valor={perdida}
          alCambiar={setPerdida}
          inputMode="numeric"
          disabled={!editable || d.perdidaDesdeAnterior}
          ayuda={d.perdidaDesdeAnterior ? `Viene de la determinación aprobada de ${d.anio - 1}: no se edita.` : 'Pérdida tributaria de años anteriores, según tu último F22. Debe reajustarse por IPC.'}
        />
        {error && <Aviso tipo="error">{error}</Aviso>}
        {editable && (
          <div className="acciones">
            <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar parámetros'}</button>
          </div>
        )}
      </form>
    </section>
  );
}

function TablaPpm({ d }: { d: Determinacion }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>PPM del año</h2>
        <p className="tenue chico">
          {d.ppm.fuente === 'f29'
            ? 'Desde los F29 presentados o pagados (código 62), reajustados por IPC hasta noviembre.'
            : 'No hay F29 presentados: se usa el saldo de la cuenta de PPM al 31 de diciembre, sin reajuste.'}
        </p>
      </div>
      {d.ppm.meses.length > 0 ? (
        <table className="tabla compacta tabla-renta">
          <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Nominal</th><th scope="col" className="numero">Factor</th><th scope="col" className="numero">Reajustado</th></tr></thead>
          <tbody>
            {d.ppm.meses.map((m) => (
              <tr key={m.periodo}>
                <td>{nombreMes(m.periodo)}</td>
                <td className="numero">{formatearPesos(m.nominal)}</td>
                <td className="numero">{textoFactor(m.factor)}</td>
                <td className="numero">{formatearPesos(m.reajustado)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><th scope="row">Total</th><th role="cell" className="numero">{formatearPesos(d.ppm.nominal)}</th><th /><th role="cell" className="numero">{formatearPesos(d.ppm.reajustado)}</th></tr>
          </tfoot>
        </table>
      ) : (
        <p className="encabezado-tabla tenue">Total: {formatearPesos(d.ppm.nominal)}</p>
      )}
    </section>
  );
}

function DialogoLinea({ anio, alCerrar, ejecutar }: { anio: number; alCerrar(): void; ejecutar: Ejecutar }) {
  const [seccion, setSeccion] = useState<'agregado' | 'deduccion'>('agregado');
  const [glosa, setGlosa] = useState('');
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = leerMonto(monto);
    if (!Number.isFinite(valor) || valor <= 0) return setError('Escribe un monto en pesos mayor que 0');
    if (glosa.trim().length < 2) return setError('Escribe una glosa');
    if (motivo.trim().length < 5) return setError('El motivo debe tener al menos 5 caracteres');
    setError('');
    setEnviando(true);
    // El monto es el efecto en la renta: las deducciones van con signo negativo.
    const ok = await ejecutar(
      () => api.post(`/renta/${anio}/ajustes`, { tipo: 'linea', seccion, glosa: glosa.trim(), monto: seccion === 'deduccion' ? -valor : valor, motivo: motivo.trim() }),
      'Línea agregada.',
    );
    if (ok) alCerrar();
    else setEnviando(false);
  };
  return (
    <Modal titulo="Agregar línea manual" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <label className="campo">
          <span className="etiqueta">Sección</span>
          <select value={seccion} onChange={(e) => setSeccion(e.target.value as 'agregado' | 'deduccion')}>
            <option value="agregado">Agregado: aumenta la renta</option>
            <option value="deduccion">Deducción: disminuye la renta</option>
          </select>
        </label>
        <Campo etiqueta="Glosa" valor={glosa} alCambiar={setGlosa} required maxLength={120} placeholder="Ej.: Gastos sin documentación" />
        <Campo etiqueta="Monto" valor={monto} alCambiar={setMonto} required inputMode="numeric" placeholder="0" ayuda="En pesos, sin signo: la sección define si suma o resta." />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Por qué se agrega. Queda en la auditoría." />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Agregando…' : 'Agregar'}</button>
        </div>
      </form>
    </Modal>
  );
}
