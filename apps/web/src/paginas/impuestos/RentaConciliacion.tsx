import { formatearPesos } from '@erpia/dominio';
import { montoConSigno } from './comun-renta';
import { textoFactor, type Determinacion } from './tipos-renta';

/* ------------------------------------------------------------------ Conciliación */

export function PestanaConciliacion({ d }: { d: Determinacion }) {
  const c = d.conciliacion;
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Resultado financiero (IFRS)</span><strong>{montoConSigno(c.resultadoIfrs)}</strong></div>
        <div><span className="tenue chico">Resultado tributario</span><strong>{montoConSigno(c.resultadoTributario)}</strong></div>
        <div><span className="tenue chico">Renta líquida imponible</span><strong>{formatearPesos(c.rli)}</strong></div>
        <div><span className="tenue chico">Tasa efectiva</span><strong>{c.tasaEfectiva === null ? '—' : textoFactor(c.tasaEfectiva)}</strong></div>
      </div>

      <section className="tarjeta sin-relleno">
        <div className="encabezado-tabla">
          <h2>Diferencias entre libros por cuenta</h2>
          <p className="tenue chico">Cuentas de resultado con saldo distinto en el libro IFRS y en el tributario, sin asientos de cierre ni impuestos.</p>
        </div>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th scope="col">Cuenta</th><th scope="col" className="numero">IFRS</th><th scope="col" className="numero">Tributario</th><th scope="col" className="numero">Diferencia</th></tr></thead>
          <tbody>
            <tr className="fila-calculada"><td>Resultado antes de impuestos</td><td className="numero">{montoConSigno(c.resultadoIfrs)}</td><td className="numero">{montoConSigno(c.resultadoTributario)}</td><td className="numero">{montoConSigno(c.resultadoTributario - c.resultadoIfrs)}</td></tr>
            {c.diferencias.length === 0 && <tr><td colSpan={4} className="tenue centrado">Los dos libros tienen los mismos saldos de resultado.</td></tr>}
            {c.diferencias.map((x) => (
              <tr key={x.cuentaId}>
                <td><span className="codigo-cuenta">{x.codigo}</span> {x.nombre}</td>
                <td className="numero">{montoConSigno(x.ifrs)}</td>
                <td className="numero">{montoConSigno(x.tributario)}</td>
                <td className="numero">{montoConSigno(x.diferencia)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Gasto por impuesto</h2>
        <table className="tabla compacta tabla-renta">
          <tbody>
            <tr><td>Resultado tributario</td><td className="numero">{montoConSigno(c.resultadoTributario)}</td></tr>
            <tr><td>Ajustes a la renta (agregados, deducciones, pérdidas y otros)</td><td className="numero">{montoConSigno(c.rli - c.resultadoTributario)}</td></tr>
            <tr className="fila-calculada"><td><strong>Renta líquida imponible</strong></td><td className="numero"><strong>{formatearPesos(c.rli)}</strong></td></tr>
            <tr><td>Impuesto corriente</td><td className="numero">{formatearPesos(c.impuestoCorriente)}</td></tr>
            <tr><td>Impuesto diferido del año <span className="tenue chico">(libro IFRS)</span></td><td className="numero">{montoConSigno(c.impuestoDiferido)}</td></tr>
            <tr className="fila-calculada"><td><strong>Gasto total por impuesto</strong></td><td className="numero"><strong>{montoConSigno(c.impuestoCorriente + c.impuestoDiferido)}</strong></td></tr>
            <tr>
              <td>Tasa efectiva <span className="tenue chico">(gasto total ÷ resultado IFRS antes de impuestos)</span></td>
              <td className="numero">{c.tasaEfectiva === null ? <span className="tenue">No aplica: resultado IFRS sin utilidad</span> : textoFactor(c.tasaEfectiva)}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </>
  );
}
