import { Link } from 'react-router';
import { monto } from './comun';
import type { DetalleAjusteArrendamientos, DetalleAjusteIndemnizacion } from './tipos';

/** Detalle del ajuste «Arrendamientos» en Ajustes IFRS: lo que el asiento del mes registra por cada contrato. */
export function DetalleArrendamientos({ detalle }: { detalle: DetalleAjusteArrendamientos }) {
  const contratos = detalle.contratos ?? [];
  const suma = (k: 'inicio' | 'depreciacion' | 'interes' | 'reajuste' | 'cuota' | 'termino' | 'reclasificacion' | 'pasivoFinal') => contratos.reduce((s, c) => s + (c[k] ?? 0), 0);
  return (
    <>
      <p className="tenue chico">
        Un asiento para todos los contratos con derecho de uso, solo en el libro IFRS: reconocimiento inicial, depreciación del derecho de uso, interés y reajuste del pasivo,
        la cuota del mes que deja de ser gasto (el tributario la conserva) y la reclasificación a la porción corriente. Reajuste y término: positivo es pérdida, negativo
        ganancia. <Link to="/contabilidad/arrendamientos">Administrar los arrendamientos</Link>
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr>
              <th scope="col">Contrato</th><th scope="col" className="numero">Inicio</th><th scope="col" className="numero">Depreciación</th><th scope="col" className="numero">Interés</th><th scope="col" className="numero">Reajuste</th>
              <th scope="col" className="numero">Cuota fuera del gasto</th><th scope="col" className="numero">Término</th><th scope="col" className="numero">A corriente</th><th scope="col" className="numero">Pasivo final</th>
            </tr>
          </thead>
          <tbody>
            {contratos.length === 0 && <tr><td colSpan={9} className="tenue centrado">No hay contratos con derecho de uso en este período.</td></tr>}
            {contratos.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link to={`/contabilidad/arrendamientos/${c.id}`}>{c.codigo}</Link> {c.descripcion}
                  {c.advertencia && <div><span className="insignia practica">{c.advertencia}</span></div>}
                </td>
                <td className="numero">{monto(c.inicio)}</td>
                <td className="numero">{monto(c.depreciacion)}</td>
                <td className="numero">{monto(c.interes)}</td>
                <td className="numero">{monto(c.reajuste)}</td>
                <td className="numero">{monto(c.cuota)}</td>
                <td className="numero">{monto(c.termino)}</td>
                <td className="numero">{monto(c.reclasificacion)}</td>
                <td className="numero">{monto(c.pasivoFinal)}</td>
              </tr>
            ))}
          </tbody>
          {contratos.length > 1 && (
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <th role="cell" className="numero">{monto(suma('inicio'))}</th>
                <th role="cell" className="numero">{monto(suma('depreciacion'))}</th>
                <th role="cell" className="numero">{monto(suma('interes'))}</th>
                <th role="cell" className="numero">{monto(suma('reajuste'))}</th>
                <th role="cell" className="numero">{monto(suma('cuota'))}</th>
                <th role="cell" className="numero">{monto(suma('termino'))}</th>
                <th role="cell" className="numero">{monto(suma('reclasificacion'))}</th>
                <th role="cell" className="numero">{monto(suma('pasivoFinal'))}</th>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}

/** Detalle del ajuste «Indemnización por años de servicio»: la obligación por trabajador y su reparto entre gasto y actuarial. */
export function DetalleIndemnizacion({ detalle }: { detalle: DetalleAjusteIndemnizacion }) {
  const trabajadores = detalle.trabajadores ?? [];
  return (
    <>
      <p className="tenue chico">
        La provisión al fin del mes menos su saldo IFRS. La parte que se debe a un cambio de supuestos es ganancia o pérdida actuarial:{' '}
        {detalle.actuarialEn === 'ori' ? 'va a otros resultados integrales (NIIF completas)' : 'va a resultado (NIIF para las pymes)'}. El resto es gasto por beneficios a los
        empleados. <Link to="/contabilidad/indemnizaciones">Administrar trabajadores y supuestos</Link>
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <tbody>
            <tr><td>Obligación al fin del mes</td><td className="numero">{monto(detalle.obligacion)}</td></tr>
            <tr><td>Saldo IFRS anterior de la provisión</td><td className="numero">{monto(detalle.saldoAnterior)}</td></tr>
            <tr><td>Gasto por beneficios a los empleados (resultado)</td><td className="numero">{monto(detalle.gasto)}</td></tr>
            <tr>
              <td>Pérdida (ganancia) actuarial por cambio de supuestos · {detalle.actuarialEn === 'ori' ? 'a otros resultados integrales' : 'a resultado'}</td>
              <td className="numero">{monto(detalle.actuarial)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead><tr><th scope="col">Trabajador</th><th scope="col" className="numero">Obligación</th></tr></thead>
          <tbody>
            {trabajadores.length === 0 && <tr><td colSpan={2} className="tenue centrado">No hay trabajadores con indemnización.</td></tr>}
            {trabajadores.map((t) => (
              <tr key={t.id}>
                <td>{t.nombre}{t.retirado && <> <span className="insignia neutra">Retirado: se libera</span></>}</td>
                <td className="numero">{monto(t.obligacion)}</td>
              </tr>
            ))}
          </tbody>
          {trabajadores.length > 0 && <tfoot><tr><th scope="row">Total</th><th role="cell" className="numero">{monto(detalle.obligacion)}</th></tr></tfoot>}
        </table>
      </div>
    </>
  );
}
