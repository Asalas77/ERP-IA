import { Link } from 'react-router';
import { fechaDia } from '../../formato';
import { type DetalleImpuestosDiferidos, type DetalleIngresosDiferidos, type TasaEfectiva } from './tipos';
import { monto, porcentaje } from './AjustesPiezas';

/* ---------------------------------------------------------------- ingresos diferidos */

export function DetalleIngresos({ detalle }: { detalle: DetalleIngresosDiferidos }) {
  const ingresos = detalle.ingresos;
  return (
    <>
      <p className="tenue chico">
        Reconoce como ingreso lo que corresponde al mes de cada anticipo o tarjeta de regalo. Es la única excepción a «solo IFRS»: va en ambos libros, porque el ingreso se
        devenga igual en los dos; valídalo con tu contador. <Link to="/contabilidad/ingresos-diferidos">Administrar ingresos diferidos</Link>
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr><th scope="col">Ingreso diferido</th><th scope="col" className="numero">Monto</th><th scope="col" className="numero">Reconocido</th><th scope="col" className="numero">A reconocer hasta el mes</th><th scope="col" className="numero">En este período</th></tr>
          </thead>
          <tbody>
            {ingresos.length === 0 && <tr><td colSpan={5} className="tenue centrado">No hay ingresos diferidos vigentes.</td></tr>}
            {ingresos.map((i) => (
              <tr key={i.id}>
                <td>{i.descripcion}{i.cliente && <span className="tenue chico"> · {i.cliente.razonSocial}</span>}</td>
                <td className="numero">{monto(i.monto)}</td>
                <td className="numero">{monto(i.reconocido)}</td>
                <td className="numero">{monto(i.reconocerHasta)}</td>
                <td className="numero">{monto(i.reconocerEnPeriodo)}</td>
              </tr>
            ))}
          </tbody>
          {ingresos.length > 0 && <tfoot><tr><th scope="row" colSpan={4}>Total a reconocer</th><th role="cell" className="numero">{monto(detalle.totalReconocer)}</th></tr></tfoot>}
        </table>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- impuestos diferidos */

function TablaDiferencias({ detalle }: { detalle: DetalleImpuestosDiferidos }) {
  const diferencias = detalle.diferencias;
  return (
    <div className="tabla-desplazable">
      <table className="tabla compacta tabla-ajuste">
        <thead>
          <tr>
            <th scope="col">Cuenta</th><th scope="col" className="numero">Base IFRS</th><th scope="col" className="numero">Base tributaria</th><th scope="col" className="numero">Diferencia</th><th scope="col" className="numero">Tasa</th>
            <th scope="col">Genera</th><th scope="col" className="numero">Impuesto diferido</th>
          </tr>
        </thead>
        <tbody>
          {diferencias.length === 0 && <tr><td colSpan={7} className="tenue centrado">No hay diferencias temporarias a la fecha.</td></tr>}
          {diferencias.map((x) => (
            <tr key={x.cuenta.id}>
              <td><span className="codigo-cuenta">{x.cuenta.codigo}</span> {x.cuenta.nombre}</td>
              <td className="numero">{monto(x.baseIfrs)}</td>
              <td className="numero">{monto(x.baseTributaria)}</td>
              <td className="numero">{monto(x.diferencia)}</td>
              <td className="numero">{porcentaje(x.tasa)}</td>
              <td>{x.activoPasivo === 'activo' ? 'Activo' : 'Pasivo'}</td>
              <td className="numero">{monto(x.monto)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th scope="row" colSpan={6}>Activo por impuestos diferidos (saldo actual {monto(detalle.saldoActivo)})</th><th role="cell" className="numero">{monto(detalle.objetivoActivo)}</th></tr>
          <tr><th scope="row" colSpan={6}>Pasivo por impuestos diferidos (saldo actual {monto(detalle.saldoPasivo)})</th><th role="cell" className="numero">{monto(detalle.objetivoPasivo)}</th></tr>
        </tfoot>
      </table>
    </div>
  );
}

export function DetalleImpuestos({ detalle, tasaEfectiva: t }: { detalle: DetalleImpuestosDiferidos; tasaEfectiva: TasaEfectiva | undefined }) {
  return (
    <>
      <p className="tenue chico">
        Diferencia entre el saldo IFRS y el tributario de cada cuenta de balance, por la tasa del impuesto a la renta ({porcentaje(detalle.tasa)}). Se calcula después de los
        otros ajustes del mes{detalle.incluyePendientes ? ', suponiendo registrados los que siguen pendientes' : ''}. El activo y el pasivo se presentan sin compensar.
      </p>
      <TablaDiferencias detalle={detalle} />
      {t && <ConciliacionTasa t={t} />}
    </>
  );
}

function ConciliacionTasa({ t }: { t: TasaEfectiva }) {
  return (
    <div className="tabla-desplazable">
      <table className="tabla compacta tabla-ajuste">
        <thead>
          <tr><th scope="col">Conciliación de la tasa efectiva, del {fechaDia(t.desde)} al {fechaDia(t.hasta)} (informativa)</th><th scope="col" className="numero">Monto</th></tr>
        </thead>
        <tbody>
          <tr><td>Resultado antes de impuestos (IFRS)</td><td className="numero">{monto(t.resultadoAntesImpuestos)}</td></tr>
          <tr><td>Impuesto teórico a la tasa legal ({porcentaje(t.tasaLegalPct)})</td><td className="numero">{monto(t.impuestoTeorico)}</td></tr>
          <tr><td>Gasto (ingreso) por impuestos diferidos registrado</td><td className="numero">{monto(t.impuestoDiferido)}</td></tr>
          <tr><td>Impuesto corriente</td><td className="numero">{t.impuestoCorriente === null ? <span className="tenue">{t.impuestoCorrienteEstado || 'pendiente (C9)'}</span> : monto(t.impuestoCorriente)}</td></tr>
          <tr><td>Diferencia (teórico − registrado)</td><td className="numero">{monto(t.diferencia)}</td></tr>
          <tr className="fila-calculada"><td>Tasa efectiva</td><td className="numero">{porcentaje(t.tasaEfectivaPct)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}
