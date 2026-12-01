import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { useAuth } from '../../auth';
import FormCliente from '../../componentes/FormCliente';
import { IconoMas } from '../../componentes/Iconos';
import { rutVisible } from '../../formato';
import type { Cliente } from '../../tipos';

export default function Clientes() {
  const { puede } = useAuth();
  const editable = puede('clientes.editar');
  const qc = useQueryClient();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [editando, setEditando] = useState<Cliente | 'nuevo' | null>(null);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const { data } = useQuery({ queryKey: ['clientes', buscar], queryFn: async () => (await api.get<Cliente[]>('/clientes', { params: { buscar } })).data });
  const listo = async () => {
    setEditando(null);
    await qc.invalidateQueries({ queryKey: ['clientes'] });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Clientes</h1>
          <p className="tenue">Para facturarle a un cliente se necesitan su giro, dirección y comuna.</p>
        </div>
        {editable && !editando && <button className="boton primario" onClick={() => setEditando('nuevo')}><IconoMas tam={16} /> Nuevo cliente</button>}
      </header>
      {editando && (
        <section className="tarjeta">
          <h2>{editando === 'nuevo' ? 'Nuevo cliente' : `Editar ${editando.razonSocial}`}</h2>
          <FormCliente cliente={editando === 'nuevo' ? undefined : editando} alGuardar={listo} alCancelar={() => setEditando(null)} />
        </section>
      )}
      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por nombre o RUT…" aria-label="Buscar clientes" value={texto} onChange={(e) => setTexto(e.target.value)} />
      </section>
      <section className="tarjeta sin-relleno">
        {data && data.length === 0 ? (
          <p className="vacio tenue">{buscar ? 'No hay clientes que coincidan' : 'Todavía no hay clientes'}</p>
        ) : (
          <table className="tabla">
            <thead><tr><th>Cliente</th><th className="solo-escritorio">Giro</th><th className="solo-escritorio">Comuna</th><th>Factura</th><th /></tr></thead>
            <tbody>
              {data?.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.razonSocial}</strong><div className="tenue chico">{rutVisible(c.rut)}</div></td>
                  <td className="solo-escritorio tenue">{c.giro ?? '—'}</td>
                  <td className="solo-escritorio tenue">{c.comuna ?? '—'}</td>
                  <td>{c.facturable ? <span className="insignia exito">Lista</span> : <span className="insignia neutra">Faltan datos</span>}</td>
                  <td className="numero">{editable && <button className="boton fantasma chico" onClick={() => setEditando(c)}>Editar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
