import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { EstadoConsulta } from '../../componentes/Cargando';
import { fechaDia } from '../../formato';
import { type CotizacionCompra, ESTADOS_COTIZACION_COMPRA } from './abastecimiento';

export default function CotizacionesProveedores() {
  const { puede } = useAuth();
  const consulta = useQuery({ queryKey: ['cotizaciones-compra'], queryFn: async () => (await api.get<{ datos: CotizacionCompra[]; total: number }>('/cotizaciones-compra')).data });
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Cotizaciones a proveedores</h1>
          <p className="tenue">Pide precios a varios, compáralos y adjudica.</p>
        </div>
        {puede('compras.editar') && <Link className="boton primario" to="/cotizaciones-compra/nueva">Nueva cotización</Link>}
      </header>
      <section className="tarjeta sin-relleno">
        {!consulta.data ? <EstadoConsulta consulta={consulta} /> : consulta.data.datos.length === 0 ? (
          <p className="vacio tenue">Todavía no hay cotizaciones. Crea una para comparar precios antes de comprar.</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Cotización</th><th scope="col">Proveedores</th><th scope="col">Fecha límite</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {consulta.data.datos.map((c) => {
                  const e = ESTADOS_COTIZACION_COMPRA[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
                  return (
                    <tr key={c.id}>
                      <td><Link to={`/cotizaciones-compra/${c.id}`}>N° {c.numero}</Link><div className="tenue chico">{c.sucursal.nombre}</div></td>
                      <td>{c.proveedores.map((p) => p.razonSocial).join(', ')}</td>
                      <td>{c.limite ? fechaDia(c.limite) : '—'}</td>
                      <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
