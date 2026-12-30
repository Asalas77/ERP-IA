import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { EstadoConsulta } from '../../componentes/Cargando';
import { fechaDia } from '../../formato';
import { TEXTOS_FRECUENCIA } from './fechas';
import { GENERA, type Recurrente } from './tipos';

export default function Recurrentes() {
  const { puede } = useAuth();
  const consulta = useQuery({ queryKey: ['recurrentes'], queryFn: async () => (await api.get<{ datos: Recurrente[]; total: number }>('/recurrentes', { params: { limite: 200 } })).data });
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Ventas y compras recurrentes</h1>
          <p className="tenue">Pedidos, facturas y órdenes que se repiten solos.</p>
        </div>
        {puede('recurrentes.gestionar') && <Link className="boton primario" to="/recurrentes/nueva">Nueva recurrencia</Link>}
      </header>
      <section className="tarjeta sin-relleno">
        {!consulta.data ? <EstadoConsulta consulta={consulta} /> : consulta.data.datos.length === 0 ? (
          <p className="vacio tenue">Todavía no hay recurrencias. Crea una para no escribir lo mismo cada mes.</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Nombre</th><th scope="col">Genera</th><th scope="col">Para</th><th scope="col">Cada cuánto</th><th scope="col">Próxima fecha</th></tr></thead>
              <tbody>
                {consulta.data.datos.map((r) => (
                  <tr key={r.id}>
                    <td><Link to={`/recurrentes/${r.id}`}>{r.nombre}</Link></td>
                    <td>{GENERA[r.genera]}{r.modo === 'automatico' && <div className="tenue chico">Automática</div>}</td>
                    <td>{(r.cliente ?? r.proveedor)?.razonSocial}</td>
                    <td>{TEXTOS_FRECUENCIA[r.frecuencia].texto}{r.cada > 1 ? ` (cada ${r.cada})` : ''}</td>
                    <td>{r.estado === 'pausada' ? <span className="insignia practica">Pausada</span> : r.proxima ? fechaDia(r.proxima) : <span className="insignia neutra">Terminada</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
