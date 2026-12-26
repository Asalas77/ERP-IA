import { formatearPesos } from '@erpia/dominio';
import { MESES } from '../contabilidad/tipos';
import type { PresupuestoOrden } from './tipos';

const toleranciaTexto = (p: PresupuestoOrden) => (p.toleranciaPct > 0 ? `, con ${p.toleranciaPct.toLocaleString('es-CL')} % de tolerancia` : '');

/**
 * Cómo queda una orden de compra contra el presupuesto vigente: por cuenta, centro y mes, lo disponible antes de la
 * orden, lo que pide y cuánto se pasa. Lo usan el formulario de la orden, su detalle y el diálogo de aprobación.
 */
export function DetallePresupuestoOrden({ presupuesto: p, soloExcesos }: { presupuesto: PresupuestoOrden; soloExcesos?: boolean }) {
  const filas = soloExcesos ? p.detalle.filter((d) => d.excede) : p.detalle;
  return (
    <div className="control-presupuesto">
      {filas.length > 0 && (
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <caption className="visualmente-oculto">Disponible del presupuesto «{p.nombre}» para esta orden</caption>
            <thead>
              <tr>
                <th scope="col">Cuenta</th>
                <th scope="col">Mes</th>
                <th scope="col" className="numero">Presupuesto</th>
                <th scope="col" className="numero">Real y comprometido</th>
                <th scope="col" className="numero">Disponible</th>
                <th scope="col" className="numero">Esta orden</th>
                <th scope="col">Revisión</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((d) => (
                <tr key={`${d.cuenta.id}-${d.centroCosto?.id ?? ''}-${d.anio}-${d.mes}`} className={d.excede ? 'fila-con-error' : undefined}>
                  <td>
                    <span className="codigo-cuenta">{d.cuenta.codigo}</span> {d.cuenta.nombre}
                    <div className="tenue chico">{d.ambito === 'empresa' || !d.centroCosto ? 'Presupuesto de toda la empresa' : d.centroCosto.nombre}</div>
                  </td>
                  <td>{MESES[d.mes - 1]} {d.anio}</td>
                  <td className="numero">{formatearPesos(d.presupuestoConTolerancia)}{d.presupuestoConTolerancia !== d.presupuesto && <div className="tenue chico">sin tolerancia {formatearPesos(d.presupuesto)}</div>}</td>
                  <td className="numero">{formatearPesos(d.real + d.compromisos)}</td>
                  <td className={`numero${d.disponible < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(d.disponible)}</td>
                  <td className="numero">{formatearPesos(d.monto)}</td>
                  <td>
                    {d.excede ? (
                      <span className="texto-peligro chico"><span aria-hidden="true">■ </span>Se pasa por {formatearPesos(d.exceso)}</span>
                    ) : (
                      <span className="insignia exito">Alcanza</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {p.sinPresupuesto.length > 0 && (
        <p className="tenue chico">
          Sin presupuesto, pasan sin control: {p.sinPresupuesto.map((c) => `${c.codigo} ${c.nombre}`).join(', ')}.
        </p>
      )}
    </div>
  );
}

/** Frase corta del control: «Presupuesto «Original» (bloquear, con 5 % de tolerancia)». */
export const textoControlOrden = (p: PresupuestoOrden) =>
  `Presupuesto «${p.nombre}» (control ${p.control === 'bloquear' ? 'bloquear' : 'advertir'}${toleranciaTexto(p)})`;
