import { FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { rutVisible } from '../../formato';
import { leerMonto } from '../contabilidad/tipos';
import { montoConSigno } from './comun-renta';
import { textoPorcentaje, type Determinacion } from './tipos-renta';
import { type Ejecutar, MontoManual, reemplazoDe } from './RentaPiezas';

/* ------------------------------------------------------------------ Registros y atribución */

export function PestanaRegistros({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const r = d.registros;
  const [editando, setEditando] = useState(false);
  if (!r.aplica) return <p className="vacio tenue">Los registros no aplican a este régimen.</p>;
  const ddan = r.registros.find((x) => x.registro === 'DDAN');
  const movimientoDdan = reemplazoDe(d, 'ddan_movimiento')?.monto ?? 0;
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Capital propio tributario final</span><strong>{formatearPesos(r.cptFinal)}</strong></div>
        <div><span className="tenue chico">Capital reajustado</span><strong>{formatearPesos(r.capitalReajustado)}</strong></div>
        <div><span className="tenue chico">Retiros reajustados</span><strong>{formatearPesos(r.retirosReajustados)}</strong></div>
        <div className={r.sinImputar ? 'con-aviso' : undefined}><span className="tenue chico">Retiros sin imputar</span><strong>{formatearPesos(r.sinImputar)}</strong></div>
      </div>

      <section className="tarjeta">
        <div className="encabezado-tabla">
          <h2>Saldos iniciales</h2>
          <p className="tenue chico">
            {r.saldosDesdeAnterior
              ? `Vienen de los registros aprobados de ${d.anio - 1}: no se editan.`
              : `No hay registros aprobados de ${d.anio - 1}: ingresa los saldos al 31 de diciembre de ${d.anio - 1} según tu contador.`}
          </p>
        </div>
        {editable && !r.saldosDesdeAnterior && !editando && (
          <button className="boton secundario chico" onClick={() => setEditando(true)} disabled={ocupado}>Editar saldos iniciales</button>
        )}
        {editando && <FormSaldosIniciales d={d} alCerrar={() => setEditando(false)} ejecutar={ejecutar} />}
      </section>

      <div className="rejilla-2 rejilla-renta">
        {r.registros.map((reg) => (
          <section key={reg.registro} className="tarjeta sin-relleno">
            <h2 className="encabezado-tabla">{reg.registro} <span className="tenue chico">{NOMBRES_REGISTRO[reg.registro]}</span></h2>
            <table className="tabla compacta tabla-renta">
              <tbody>
                <tr><td>Saldo inicial</td><td className="numero">{formatearPesos(reg.saldoInicial)}</td></tr>
                <tr><td>Reajuste</td><td className="numero">{montoConSigno(reg.reajuste)}</td></tr>
                {reg.movimientos.map((m, i) => (
                  <tr key={i}><td>{m.glosa}</td><td className="numero">{montoConSigno(m.monto)}</td></tr>
                ))}
                <tr className="fila-calculada"><td><strong>Saldo final</strong></td><td className="numero"><strong>{formatearPesos(reg.saldoFinal)}</strong></td></tr>
              </tbody>
            </table>
            {reg.registro === 'DDAN' && ddan && (
              <div className="encabezado-tabla">
                <span className="tenue chico">Movimiento del año (manual): {montoConSigno(movimientoDdan)}</span>
                <MontoManual d={d} clave="ddan_movimiento" titulo="Movimiento del DDAN" monto={movimientoDdan} ayuda="Diferencia entre la depreciación acelerada y la normal del año: con signo." editable={editable} ejecutar={ejecutar} ocupado={ocupado} />
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

const NOMBRES_REGISTRO: Record<string, string> = {
  RAI: 'Rentas afectas a impuestos',
  REX: 'Rentas exentas e ingresos no renta',
  SAC: 'Saldo acumulado de créditos',
  DDAN: 'Diferencia entre depreciación acelerada y normal',
};

function FormSaldosIniciales({ d, alCerrar, ejecutar }: { d: Determinacion; alCerrar(): void; ejecutar: Ejecutar }) {
  const inicial = (r: string) => d.registros.registros.find((x) => x.registro === r)?.saldoInicial ?? 0;
  const [valores, setValores] = useState<Record<string, string>>({
    rai: inicial('RAI').toLocaleString('es-CL'),
    rex: inicial('REX').toLocaleString('es-CL'),
    sac: inicial('SAC').toLocaleString('es-CL'),
    ddan: inicial('DDAN').toLocaleString('es-CL'),
  });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const cuerpo = Object.fromEntries(Object.entries(valores).map(([k, v]) => [k, leerMonto(v)]));
    if (Object.values(cuerpo).some((n) => !Number.isFinite(n) || n < 0)) return setError('Los saldos deben ser montos en pesos, 0 o más');
    setError('');
    setEnviando(true);
    const ok = await ejecutar(() => api.put(`/renta/${d.anio}/saldos-registros`, cuerpo), 'Saldos iniciales guardados.');
    if (ok) alCerrar();
    else setEnviando(false);
  };
  const campo = (clave: string, etiqueta: string) => (
    <Campo etiqueta={etiqueta} valor={valores[clave]} alCambiar={(v) => setValores({ ...valores, [clave]: v })} inputMode="numeric" required />
  );
  return (
    <form className="formulario" onSubmit={enviar}>
      <div className="form-en-linea">
        {campo('rai', 'RAI')}
        {campo('rex', 'REX')}
        {campo('sac', 'SAC')}
        {d.regimen === 'semi_integrado' && campo('ddan', 'DDAN')}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones-linea">
        <button type="button" className="boton secundario chico" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario chico" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar saldos'}</button>
      </div>
    </form>
  );
}

export function PestanaAtribucion({ d }: { d: Determinacion }) {
  const suma = d.atribucion.reduce((t, a) => t + a.porcentaje, 0);
  const total = d.atribucion.reduce((t, a) => t + a.monto, 0);
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Atribución de la renta a los socios</h2>
        <p className="tenue chico">
          En el régimen transparente la renta líquida imponible ({formatearPesos(d.rli)}) se atribuye a los socios según su participación. Los socios se editan en{' '}
          <Link to="/impuestos/configuracion">Configuración tributaria</Link>.
        </p>
      </div>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th scope="col">Socio</th><th scope="col">RUT</th><th scope="col" className="numero">Participación</th><th scope="col" className="numero">Renta atribuida</th></tr></thead>
        <tbody>
          {d.atribucion.length === 0 && <tr><td colSpan={4} className="tenue centrado">No hay socios registrados.</td></tr>}
          {d.atribucion.map((a) => (
            <tr key={a.socioId}>
              <td>{a.nombre}</td>
              <td>{rutVisible(a.rut)}</td>
              <td className="numero">{textoPorcentaje(a.porcentaje, 4)}</td>
              <td className="numero">{formatearPesos(a.monto)}</td>
            </tr>
          ))}
        </tbody>
        {d.atribucion.length > 0 && (
          <tfoot>
            <tr><th scope="row" colSpan={2}>Total</th><th role="cell" className="numero">{textoPorcentaje(suma, 4)}</th><th role="cell" className="numero">{formatearPesos(total)}</th></tr>
          </tfoot>
        )}
      </table>
    </section>
  );
}
