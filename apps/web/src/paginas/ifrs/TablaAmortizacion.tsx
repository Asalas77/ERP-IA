import { nombrePeriodoMes } from '../activos/tipos';
import { AdvertenciasIfrs, monto, montoMoneda, porcentaje } from './comun';
import type { MonedaArriendo, TablaArrendamiento } from './tipos';

/**
 * Tabla de amortización de un arriendo con derecho de uso: por mes, el pasivo en la moneda del contrato (interés, cuota
 * y saldo), el saldo en pesos cuando se conoce el valor de la moneda, y la depreciación del derecho de uso.
 */
export function TablaAmortizacion({ tabla, moneda, compacta }: { tabla: TablaArrendamiento; moneda: MonedaArriendo; compacta?: boolean }) {
  const enPesos = moneda !== 'CLP';
  return (
    <div className="tabla-amortizacion">
      <div className="cifras">
        <div><span className="tenue chico">Tasa mensual</span><strong>{porcentaje(tabla.tasaMensual * 100, 4)}</strong></div>
        <div><span className="tenue chico">Pasivo inicial</span><strong>{montoMoneda(tabla.pasivoInicial, moneda)}</strong></div>
        {enPesos && <div><span className="tenue chico">Pasivo inicial en pesos</span><strong>{monto(tabla.pasivoInicialPesos)}</strong></div>}
        <div><span className="tenue chico">Derecho de uso inicial</span><strong>{monto(tabla.derechoUsoInicial)}</strong></div>
        <div><span className="tenue chico">Meses reconocidos</span><strong>{tabla.mesesReconocidos}</strong></div>
      </div>
      {tabla.advertencias.length > 0 && <AdvertenciasIfrs advertencias={tabla.advertencias} />}
      <div className={`tabla-desplazable${compacta ? ' tabla-depreciacion-alta' : ''}`}>
        <table className="tabla compacta">
          <thead>
            <tr>
              <th scope="col">Mes</th>
              <th scope="col" className="numero">Saldo inicial</th>
              <th scope="col" className="numero">Interés</th>
              <th scope="col" className="numero">Cuota</th>
              <th scope="col" className="numero">Saldo final</th>
              {enPesos && <th scope="col" className="numero">Valor {moneda}</th>}
              {enPesos && <th scope="col" className="numero">Saldo final en pesos</th>}
              <th scope="col" className="numero">Depreciación</th>
            </tr>
          </thead>
          <tbody>
            {tabla.filas.length === 0 && <tr><td colSpan={enPesos ? 8 : 6} className="tenue centrado">Sin cuotas por reconocer.</td></tr>}
            {tabla.filas.map((f) => (
              <tr key={f.mes}>
                <td>{f.mes}. {nombrePeriodoMes(f.periodo)}</td>
                <td className="numero">{montoMoneda(f.saldoInicial, moneda)}</td>
                <td className="numero">{montoMoneda(f.interes, moneda)}</td>
                <td className="numero">{montoMoneda(f.cuota, moneda)}</td>
                <td className="numero">{montoMoneda(f.saldoFinal, moneda)}</td>
                {enPesos && <td className="numero">{f.valorMoneda === null ? <span className="tenue">—</span> : `$${f.valorMoneda.toLocaleString('es-CL', { maximumFractionDigits: 2 })}`}</td>}
                {enPesos && <td className="numero">{f.saldoFinalPesos === null ? <span className="tenue">—</span> : monto(f.saldoFinalPesos)}</td>}
                <td className="numero">{monto(f.depreciacion)}</td>
              </tr>
            ))}
          </tbody>
          {tabla.filas.length > 0 && (
            <tfoot>
              <tr>
                <th scope="row" colSpan={2}>Totales</th>
                <th role="cell" className="numero">{montoMoneda(tabla.totales.intereses, moneda)}</th>
                <th role="cell" className="numero">{montoMoneda(tabla.totales.cuotas, moneda)}</th>
                <th colSpan={enPesos ? 3 : 1} />
                <th role="cell" className="numero">{monto(tabla.totales.depreciacion)}</th>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {enPesos && <p className="tenue chico">Los meses futuros no tienen valor de la moneda: su saldo en pesos se conocerá al cierre de cada mes.</p>}
    </div>
  );
}
