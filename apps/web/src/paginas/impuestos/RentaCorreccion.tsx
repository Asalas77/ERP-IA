import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { montoConSigno } from './comun-renta';
import { nombreMes } from './tipos';
import { textoFactor, type Determinacion } from './tipos-renta';
import { type Ejecutar, MontoManual } from './RentaPiezas';

/* ------------------------------------------------------------------ Corrección monetaria */

export function PestanaCorreccion({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const cm = d.correccionMonetaria;
  if (!cm.aplica) return <p className="vacio tenue">La corrección monetaria solo se calcula en el régimen semi integrado.</p>;
  const sumaAumentos = cm.aumentos.reduce((t, a) => t + a.correccion, 0);
  const sumaDisminuciones = cm.disminuciones.reduce((t, a) => t + a.correccion, 0);
  const sumaActivos = cm.activos.reduce((t, a) => t + a.correccion, 0);
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Capital propio inicial</span><strong>{formatearPesos(cm.cptInicial)}</strong></div>
        <div><span className="tenue chico">Factor inicial</span><strong>{textoFactor(cm.factorInicial)}</strong></div>
        <div><span className="tenue chico">Activo fijo y existencias</span><strong>{montoConSigno(sumaActivos + cm.existencias)}</strong></div>
        <div className="con-aviso"><span className="tenue chico">Efecto en la renta</span><strong>{montoConSigno(cm.total)}</strong></div>
      </div>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Resumen</h2>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th scope="col">Concepto</th><th scope="col" className="numero col-monto">Corrección</th><th scope="col" className="numero col-monto">Efecto en la renta</th></tr></thead>
          <tbody>
            <tr>
              <td>Capital propio tributario inicial <span className="tenue chico">({formatearPesos(cm.cptInicial)} × {textoFactor(cm.factorInicial)})</span></td>
              <td className="numero">{montoConSigno(cm.cmCpt)}</td>
              <td className="numero">{montoConSigno(-cm.cmCpt)}</td>
            </tr>
            <tr><td>Aumentos de capital</td><td className="numero">{montoConSigno(sumaAumentos)}</td><td className="numero">{montoConSigno(-sumaAumentos)}</td></tr>
            <tr><td>Retiros (disminuciones)</td><td className="numero">{montoConSigno(sumaDisminuciones)}</td><td className="numero">{montoConSigno(sumaDisminuciones)}</td></tr>
            <tr><td>Activo fijo</td><td className="numero">{montoConSigno(sumaActivos)}</td><td className="numero">{montoConSigno(sumaActivos)}</td></tr>
            <tr>
              <td>
                Existencias <span className="tenue chico">(costo de reposición, se ingresa a mano)</span>
                <MontoManual d={d} clave="cm_existencias" titulo="Corrección de las existencias" monto={cm.existencias} ayuda="Diferencia entre el costo de reposición y el valor tributario: positiva si aumenta el activo." editable={editable} ejecutar={ejecutar} ocupado={ocupado} />
              </td>
              <td className="numero">{montoConSigno(cm.existencias)}</td>
              <td className="numero">{montoConSigno(cm.existencias)}</td>
            </tr>
            <tr className="fila-calculada"><td colSpan={2}><strong>Total: efecto en la renta</strong></td><td className="numero"><strong>{montoConSigno(cm.total)}</strong></td></tr>
          </tbody>
        </table>
      </section>

      <div className="rejilla-2 rejilla-renta">
        <TablaMovimientosCm titulo="Aumentos de capital" filas={cm.aumentos} vacio="Sin aportes de capital en el año." />
        <TablaMovimientosCm titulo="Retiros de socios" filas={cm.disminuciones} vacio="Sin retiros en el año." />
      </div>

      <section className="tarjeta sin-relleno">
        <div className="encabezado-tabla">
          <h2>Activo fijo</h2>
          <p className="tenue chico">Valor neto tributario al inicio del año por el factor inicial, o costo de las altas del año por el factor de su mes.</p>
        </div>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th scope="col">Código</th><th scope="col">Activo</th><th scope="col" className="numero">Base</th><th scope="col" className="numero">Factor</th><th scope="col" className="numero">Corrección</th></tr></thead>
          <tbody>
            {cm.activos.length === 0 && <tr><td colSpan={5} className="tenue centrado">Sin activos fijos vigentes.</td></tr>}
            {cm.activos.map((a) => (
              <tr key={a.activoId}>
                <td>{a.codigo}</td>
                <td>{a.descripcion}</td>
                <td className="numero">{formatearPesos(a.base)}</td>
                <td className="numero">{textoFactor(a.factor)}</td>
                <td className="numero">{montoConSigno(a.correccion)}</td>
              </tr>
            ))}
          </tbody>
          {cm.activos.length > 1 && (
            <tfoot><tr><th scope="row" colSpan={4}>Total</th><th role="cell" className="numero">{montoConSigno(sumaActivos)}</th></tr></tfoot>
          )}
        </table>
      </section>

      <TablaFactores d={d} />
    </>
  );
}

function TablaMovimientosCm({ titulo, filas, vacio }: { titulo: string; filas: CorreccionFila[]; vacio: string }) {
  return (
    <section className="tarjeta sin-relleno">
      <h2 className="encabezado-tabla">{titulo}</h2>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Monto</th><th scope="col" className="numero">Factor</th><th scope="col" className="numero">Corrección</th></tr></thead>
        <tbody>
          {filas.length === 0 && <tr><td colSpan={4} className="tenue centrado">{vacio}</td></tr>}
          {filas.map((f) => (
            <tr key={f.periodo}>
              <td>{nombreMes(f.periodo)}</td>
              <td className="numero">{formatearPesos(f.monto)}</td>
              <td className="numero">{textoFactor(f.factor)}</td>
              <td className="numero">{montoConSigno(f.correccion)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

type CorreccionFila = Determinacion['correccionMonetaria']['aumentos'][number];

function TablaFactores({ d }: { d: Determinacion }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Factores de actualización {d.anio}</h2>
        <p className="tenue chico">IPC de noviembre dividido por el IPC del mes anterior al movimiento. Los IPC se ingresan en <Link to="/impuestos/configuracion">Configuración tributaria</Link>.</p>
      </div>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th scope="col">Mes del movimiento</th><th scope="col" className="numero">Factor</th></tr></thead>
        <tbody>
          {d.factores.map((f) => (
            <tr key={f.periodo}>
              <td>{nombreMes(f.periodo)}{d.ipcFaltantes.length > 0 && f.factor === 0 && f.periodo.slice(5) !== '12' && <span className="insignia practica">Falta IPC</span>}</td>
              <td className="numero">{textoFactor(f.factor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
