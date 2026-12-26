import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, rutVisible } from '../../formato';
import { hoy } from '../compras/tipos';
import { MontoConSigno, useCuentasTesoreria } from './comun';
import { nombreBanco, TIPOS_REFERENCIA, type InformeConciliacion } from './tipos';

/** Informe de conciliación bancaria a una fecha: saldos de la cartola y del libro, y las partidas que explican la diferencia. */
export default function Conciliacion() {
  const { id = '' } = useParams();
  const { yo } = useAuth();
  const [hasta, setHasta] = useState(hoy());
  const cuentas = useCuentasTesoreria();
  const cuenta = cuentas.data?.find((c) => c.id === id);
  const informe = useQuery({
    queryKey: ['tesoreria', 'conciliacion', id, hasta],
    queryFn: async () => (await api.get<InformeConciliacion>(`/tesoreria/cuentas/${id}/conciliacion`, { params: { hasta } })).data,
  });
  const r = informe.data;
  const sumaBanco = r?.bancoNoConciliado.reduce((t, m) => t + m.monto, 0) ?? 0;
  const sumaLibro = r?.libroNoConciliado.reduce((t, m) => t + m.monto, 0) ?? 0;

  return (
    <div className="pagina imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/tesoreria">Tesorería</Link><Link to={`/tesoreria/cuentas/${id}`}>{cuenta?.nombre ?? 'Cuenta'}</Link></p>
          <h1>Conciliación bancaria</h1>
          <p className="tenue">
            {cuenta ? `${cuenta.nombre}${cuenta.banco ? ` · ${nombreBanco(cuenta.banco)}` : ''}${cuenta.numero ? ` · N° ${cuenta.numero}` : ''} · ` : ''}
            al {fechaDia(hasta)}
          </p>
          {yo && <p className="solo-impresion chico">{yo.empresa.razonSocial} · RUT {rutVisible(yo.empresa.rut)}</p>}
        </div>
        <div className="acciones-linea">
          <label className="filtro-fecha"><span>Al</span><input type="date" value={hasta} onChange={(e) => e.target.value && setHasta(e.target.value)} /></label>
          <button className="boton secundario" onClick={() => window.print()} disabled={!r}>Imprimir</button>
        </div>
      </header>
      {informe.error && <Aviso tipo="error">{mensajeError(informe.error)}</Aviso>}
      {!r && !informe.error && <p className="tenue">Cargando…</p>}

      {r && (
        <>
          <section className="tarjeta">
            <dl className="cuadro-conciliacion">
              <dt>Saldo según cartola del banco</dt>
              <dd>{formatearPesos(r.saldoCartola)}</dd>
              <dt>Menos: movimientos del banco sin registrar en el sistema</dt>
              <dd>{formatearPesos(-sumaBanco)}</dd>
              <dt>Más: partidas registradas que el banco aún no muestra</dt>
              <dd>{formatearPesos(sumaLibro)}</dd>
              <dt className="total">Saldo contable</dt>
              <dd className="total">{formatearPesos(r.saldoContable)}</dd>
              <dt className="total">Diferencia sin explicar</dt>
              <dd className={`total ${r.diferencia === 0 ? 'texto-exito' : 'texto-peligro'}`}>{formatearPesos(r.diferencia)}</dd>
            </dl>
            {r.diferencia === 0 ? (
              <Aviso tipo="exito">La cuenta cuadra: toda la diferencia entre el banco y la contabilidad está explicada por las partidas de abajo.</Aviso>
            ) : (
              <Aviso tipo="practica">Hay una diferencia sin explicar. Revisa movimientos ignorados, asientos manuales contra la cuenta del banco o cartolas sin importar.</Aviso>
            )}
          </section>

          <section className="tarjeta sin-relleno">
            <div className="tarjeta-encabezado encabezado-tabla"><h2>Movimientos del banco sin conciliar ({r.bancoNoConciliado.length})</h2></div>
            {r.bancoNoConciliado.length === 0 ? (
              <p className="vacio tenue">Ninguno.</p>
            ) : (
              <table className="tabla">
                <thead><tr><th scope="col">Fecha</th><th scope="col">Glosa</th><th scope="col" className="numero">Monto</th></tr></thead>
                <tbody>
                  {r.bancoNoConciliado.map((m) => (
                    <tr key={m.id}><td className="sin-salto">{fechaDia(m.fecha)}</td><td>{m.glosa}{m.documento ? <span className="tenue chico"> · Doc. {m.documento}</span> : null}</td><td className="numero"><MontoConSigno monto={m.monto} /></td></tr>
                  ))}
                </tbody>
                <tfoot><tr><th scope="row" colSpan={2}>Total</th><th role="cell" className="numero">{formatearPesos(sumaBanco)}</th></tr></tfoot>
              </table>
            )}
          </section>

          <section className="tarjeta sin-relleno">
            <div className="tarjeta-encabezado encabezado-tabla"><h2>Registrado en el sistema, sin movimiento en el banco ({r.libroNoConciliado.length})</h2></div>
            {r.libroNoConciliado.length === 0 ? (
              <p className="vacio tenue">Ninguna.</p>
            ) : (
              <table className="tabla">
                <thead><tr><th scope="col">Fecha</th><th scope="col">Partida</th><th scope="col" className="numero">Monto</th></tr></thead>
                <tbody>
                  {r.libroNoConciliado.map((p) => (
                    <tr key={`${p.tipo}-${p.id}`}><td className="sin-salto">{fechaDia(p.fecha)}</td><td>{TIPOS_REFERENCIA[p.tipo] ?? p.tipo} · {p.texto}</td><td className="numero"><MontoConSigno monto={p.monto} /></td></tr>
                  ))}
                </tbody>
                <tfoot><tr><th scope="row" colSpan={2}>Total</th><th role="cell" className="numero">{formatearPesos(sumaLibro)}</th></tr></tfoot>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
