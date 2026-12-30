import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { hoy } from '../contabilidad/tipos';
import { nombreMes } from '../impuestos/tipos';
import type { CifrasMes, MesAMes } from './tipos';

const F29: Record<string, { texto: string; tono: string }> = {
  borrador: { texto: 'Por presentar', tono: 'practica' }, presentada: { texto: 'Presentado', tono: 'neutra' }, pagada: { texto: 'Pagado', tono: 'exito' },
};
const Cifra = ({ n }: { n: number }) => <td className={`numero${n < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(n)}</td>;

/** Los meses de un año, uno bajo el otro: cuánto se vendió, cuánto costó, qué quedó y si el mes ya está cerrado y declarado. */
export default function Meses() {
  const { puede } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const hoyDia = hoy();
  const anioHoy = Number(hoyDia.slice(0, 4));
  const pedido = Number(parametros.get('anio'));
  const anio = Number.isInteger(pedido) && pedido > 2000 && pedido <= anioHoy ? pedido : anioHoy;
  const consulta = useQuery({
    queryKey: ['reportes', 'meses', anio],
    queryFn: async () => (await api.get<MesAMes>('/reportes/meses', { params: { anio } })).data,
    placeholderData: keepPreviousData,
  });
  const d = consulta.data;
  const anios = Array.from({ length: anioHoy - Math.min(d?.desdeAnio ?? anio, anio) + 1 }, (_, i) => anioHoy - i);
  const finDe = (periodo: string) => {
    const fin = `${periodo}-${String(new Date(Number(periodo.slice(0, 4)), Number(periodo.slice(5, 7)), 0).getDate()).padStart(2, '0')}`;
    return fin > hoyDia ? hoyDia : fin;
  };
  // «Otros» son intereses, diferencias de cambio y similares: casi nunca hay.
  const conOtros = !!d?.meses.some((m) => m.otros !== 0);
  const cifras = (c: CifrasMes) => (
    <>
      <Cifra n={c.ventas} />
      <Cifra n={c.costo} />
      <Cifra n={c.margen} />
      <td className="numero solo-escritorio">{c.ventas > 0 ? `${((c.margen / c.ventas) * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })} %` : '—'}</td>
      <Cifra n={c.gastos} />
      {conOtros && <Cifra n={c.otros} />}
    </>
  );

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/">Inicio</Link></p>
          <h1>Mes a mes</h1>
          <p className="tenue">Ventas, costos, gastos y resultado de cada mes, según la contabilidad. Los montos van sin IVA. Elige un mes para ver sus productos.</p>
        </div>
        <label className="campo">
          <span>Año</span>
          <select value={anio} onChange={(e) => setParametros({ anio: e.target.value }, { replace: true })}>{anios.map((a) => <option key={a} value={a}>{a}</option>)}</select>
        </label>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {d && !d.meses.some((m) => m.conDatos) && <Aviso>Todavía no hay movimientos en {anio}. Las boletas entran al cerrar cada turno de caja.</Aviso>}
      {d && d.meses.some((m) => m.conDatos) && (
        <section className="tarjeta sin-relleno tabla-ancha">
          <table className="tabla">
            <thead>
              <tr>
                <th scope="col">Mes</th><th scope="col" className="numero">Ventas</th><th scope="col" className="numero">Costo</th><th scope="col" className="numero">Margen</th>
                <th scope="col" className="numero solo-escritorio">% margen</th><th scope="col" className="numero">Gastos</th>{conOtros && <th scope="col" className="numero">Otros</th>}
                <th scope="col" className="numero">Resultado</th><th scope="col">F29</th><th scope="col">Cierre</th>
              </tr>
            </thead>
            <tbody>
              {d.meses.map((m) => {
                const f29 = m.f29 && F29[m.f29];
                return (
                  <tr key={m.periodo}>
                    <td><Link to={`/reportes/margen?desde=${m.periodo}-01&hasta=${finDe(m.periodo)}`}>{nombreMes(m.periodo).slice(0, -5)}</Link></td>
                    {cifras(m)}
                    <td className={`numero${m.resultado < 0 ? ' texto-peligro' : ''}`}><strong>{formatearPesos(m.resultado)}</strong></td>
                    <td>{f29 ? (puede('impuestos.ver') ? <Link to={`/impuestos/f29/${m.periodo}`}>{f29.texto}</Link> : f29.texto) : <span className="tenue">—</span>}</td>
                    <td><span className={`insignia ${m.cerrado ? 'exito' : 'neutra'}`}>{m.cerrado ? 'Cerrado' : 'Abierto'}</span></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Año {anio}</th>
                {cifras(d.total)}
                <td className={`numero${d.total.resultado < 0 ? ' texto-peligro' : ''}`}><strong>{formatearPesos(d.total.resultado)}</strong></td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </section>
      )}
      {puede('contabilidad.ver') && (
        <p className="tenue chico">El detalle por cuenta está en <Link to={`/contabilidad/estados?ver=resultados&hasta=${anio === anioHoy ? hoyDia : `${anio}-12-31`}`}>Estados financieros</Link>, y los meses se cierran en <Link to="/contabilidad/cierre">Cierre de mes</Link>.</p>
      )}
    </div>
  );
}
