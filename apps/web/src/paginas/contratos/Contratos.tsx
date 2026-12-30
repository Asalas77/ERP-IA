import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { EstadoConsulta } from '../../componentes/Cargando';
import { fechaDia } from '../../formato';
import { avanceContrato, type Contrato, ESTADOS_CONTRATO, type TipoContrato } from './tipos';

/** La misma lista para los contratos de venta y los de compra. */
export default function Contratos() {
  const { puede } = useAuth();
  const { pathname } = useLocation();
  // «/contratos» a secas es el enlace de los avisos: muestra el tipo que la persona puede ver.
  const tipo: TipoContrato = pathname.endsWith('/compra') || (!pathname.endsWith('/venta') && !puede('pedidos.ver')) ? 'compra' : 'venta';
  return <Lista key={tipo} tipo={tipo} />;
}

function Lista({ tipo }: { tipo: TipoContrato }) {
  const { puede } = useAuth();
  const [estado, setEstado] = useState('');
  const [buscar, setBuscar] = useState('');
  const consulta = useQuery({
    queryKey: ['contratos', tipo, estado, buscar],
    queryFn: async () => (await api.get<{ datos: Contrato[]; total: number }>('/contratos', { params: { tipo, estado: estado || undefined, buscar: buscar.trim() || undefined, limite: 100 } })).data,
    placeholderData: keepPreviousData,
  });
  const d = consulta.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Contratos de {tipo === 'venta' ? 'venta' : 'compra'}</h1>
          <p className="tenue">Precio y cantidad pactados con {tipo === 'venta' ? 'un cliente' : 'un proveedor'} por un período.</p>
        </div>
        {puede('contratos.gestionar') && <Link className="boton primario" to={`/contratos/nuevo?tipo=${tipo}`}>Nuevo contrato</Link>}
      </header>
      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por nombre o número…" aria-label="Buscar contratos" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_CONTRATO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
      </section>
      <section className="tarjeta sin-relleno">
        {!d ? <EstadoConsulta consulta={consulta} /> : d.datos.length === 0 ? (
          <p className="vacio tenue">No hay contratos que mostrar. Crea uno para fijar precios y cantidades por un período.</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Contrato</th><th scope="col">{tipo === 'venta' ? 'Cliente' : 'Proveedor'}</th><th scope="col">Vigencia</th><th scope="col">Consumo</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {d.datos.map((c) => {
                  const e = ESTADOS_CONTRATO[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
                  const avance = avanceContrato(c.lineas ?? []);
                  return (
                    <tr key={c.id}>
                      <td><Link to={`/contratos/${c.id}`}>N° {c.numero} · {c.nombre}</Link></td>
                      <td>{(c.cliente ?? c.proveedor)?.razonSocial}</td>
                      <td className="chico">{fechaDia(c.desde)} a {fechaDia(c.hasta)}</td>
                      <td>{avance === null ? <span className="tenue">Sin tope</span> : <><progress max={100} value={Math.min(avance, 100)} aria-label={`Consumo del contrato ${c.numero}`} /> <span className="chico">{avance} %</span></>}</td>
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
