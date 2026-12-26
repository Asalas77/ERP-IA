import { useState } from 'react';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { leerDecimal, plural } from '../../formato';
import { nombreTramo, ORIGENES_TASA, type DetalleDeterioro as TipoDetalleDeterioro, type TramoAjuste } from './tipos';
import { useParametros } from '../../parametros';
import { monto, porcentaje, textoDecimal } from './AjustesPiezas';

/* ---------------------------------------------------------------- deterioro de deudores */

export function DetalleDeterioro({ detalle, editable, alCambiar }: { detalle: TipoDetalleDeterioro; editable: boolean; alCambiar(): Promise<void> }) {
  const [error, setError] = useState('');
  const { deterioroMeses, deterioroMesesMinimo } = useParametros();
  const tramos = detalle.tramos;
  const estimacion = tramos.reduce((s, t) => s + t.estimacion, 0);
  return (
    <>
      <p className="tenue chico">
        Pérdida esperada: el saldo por cobrar de cada tramo de antigüedad por su tasa. La tasa histórica sale de los castigos de los últimos {deterioroMeses} meses sobre el saldo promedio
        del tramo ({plural(detalle.historiaMeses, 'mes', 'meses')} de historia; con menos de {deterioroMesesMinimo} se usan tasas por defecto). Una tasa manual no la reemplaza el cálculo.
      </p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead><tr><th scope="col">Tramo</th><th scope="col" className="numero">Saldo</th><th scope="col">Tasa</th><th scope="col" className="numero">Estimación</th></tr></thead>
          <tbody>
            {tramos.length === 0 && <tr><td colSpan={4} className="tenue centrado">Sin saldos por cobrar a la fecha.</td></tr>}
            {tramos.map((t) => (
              <tr key={t.tramo}>
                <td>{t.nombre || nombreTramo(t.tramo)}</td>
                <td className="numero">{monto(t.saldo)}</td>
                <td><TasaTramo tramo={t} editable={editable} alError={setError} alCambiar={alCambiar} /></td>
                <td className="numero">{monto(t.estimacion)}</td>
              </tr>
            ))}
          </tbody>
          {tramos.length > 0 && (
            <tfoot><tr><th scope="row">Total</th><th role="cell" className="numero">{monto(detalle.totalSaldo)}</th><th /><th role="cell" className="numero">{monto(estimacion)}</th></tr></tfoot>
          )}
        </table>
      </div>
    </>
  );
}

function TasaTramo({ tramo: t, editable, alError, alCambiar }: { tramo: TramoAjuste; editable: boolean; alError(e: string): void; alCambiar(): Promise<void> }) {
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState('');
  const [enviando, setEnviando] = useState(false);
  const nombre = t.nombre || nombreTramo(t.tramo);
  const origen = ORIGENES_TASA[t.origen] ?? ORIGENES_TASA.historica;
  const calculada = t.tasaHistoricaPct ?? t.tasaDefectoPct;
  const guardar = async (tasaPct: number | null) => {
    if (tasaPct !== null && (!Number.isFinite(tasaPct) || tasaPct < 0 || tasaPct > 100)) return alError(`${nombre}: la tasa debe estar entre 0 y 100 %`);
    alError('');
    setEnviando(true);
    try {
      await api.put('/contabilidad/ajustes/matriz-deterioro', { tramo: t.tramo, tasaPct });
      setEditando(false);
      await alCambiar();
    } catch (err) {
      alError(`${nombre}: ${mensajeError(err)}`);
    } finally {
      setEnviando(false);
    }
  };
  if (editando) {
    return (
      <form className="tasa-editable" onSubmit={(e) => { e.preventDefault(); void guardar(leerDecimal(valor)); }}>
        <label className="visualmente-oculto" htmlFor={`tasa-${t.tramo}`}>Tasa del tramo {nombre} (%)</label>
        <input id={`tasa-${t.tramo}`} inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} required disabled={enviando} />
        <span>%</span>
        <button className="boton primario chico" disabled={enviando}>Guardar</button>
        <button type="button" className="boton fantasma chico" onClick={() => setEditando(false)} disabled={enviando}>Cancelar</button>
      </form>
    );
  }
  return (
    <div className="tasa-editable">
      <span>{porcentaje(t.tasaPct)}</span>
      <span className={`insignia ${origen.tono}`}>{origen.texto}</span>
      {t.origen === 'manual' && <span className="tenue chico">calculada {porcentaje(calculada)}</span>}
      {editable && (
        <>
          <button type="button" className="boton fantasma chico" onClick={() => { setValor(textoDecimal(t.tasaPct)); setEditando(true); }} aria-label={`Cambiar la tasa del tramo ${nombre}`}>
            Cambiar
          </button>
          {t.origen === 'manual' && (
            <button type="button" className="boton fantasma chico" onClick={() => void guardar(null)} disabled={enviando}>Volver a la calculada</button>
          )}
        </>
      )}
    </div>
  );
}
