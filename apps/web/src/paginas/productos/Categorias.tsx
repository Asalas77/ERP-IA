import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import type { Categoria } from '../../tipos';

export default function Categorias() {
  const { puede, yo } = useAuth();
  const editable = puede('productos.editar');
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const [nombre, setNombre] = useState('');
  const [error, setError] = useState('');
  const refrescar = () => qc.invalidateQueries({ queryKey: ['categorias'] });

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post('/categorias', { nombre });
      setNombre('');
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/productos">Productos</Link></p>
        <h1>Categorías</h1>
        <p className="tenue">Ordenan el catálogo y los botones del punto de venta.</p>
      </header>
      {editable && (
        <form className="tarjeta form-linea dos" onSubmit={crear}>
          <div className="campo">
            <label htmlFor="nueva-cat">Nueva categoría</label>
            <input id="nueva-cat" required maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Congelados" />
          </div>
          <button className="boton primario">Agregar</button>
          {error && <Aviso tipo="error">{error}</Aviso>}
        </form>
      )}
      <section className="tarjeta sin-relleno">
        <ul className="lista-categorias">
          {data?.map((c) => (
            <FilaCategoria key={c.id} categoria={c} editable={editable} conEstacion={yo?.empresa.rubro === 'restaurante' || data.some((x) => x.estacion)} alCambiar={refrescar} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function FilaCategoria({ categoria, editable, conEstacion, alCambiar }: { categoria: Categoria; editable: boolean; conEstacion: boolean; alCambiar(): Promise<void> }) {
  const [editando, setEditando] = useState(false);
  const [nombre, setNombre] = useState(categoria.nombre);
  const [error, setError] = useState('');
  const guardar = async (cambios: Partial<Pick<Categoria, 'nombre' | 'activa' | 'estacion'>>) => {
    setError('');
    try {
      await api.patch(`/categorias/${categoria.id}`, cambios);
      setEditando(false);
      await alCambiar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <li className={categoria.activa ? '' : 'inactiva'}>
      {editando ? (
        <form className="fila-entrada" onSubmit={(e) => { e.preventDefault(); guardar({ nombre }); }}>
          <input aria-label="Nombre de la categoría" required maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} autoFocus />
          <button className="boton primario chico">Guardar</button>
          <button type="button" className="boton fantasma chico" onClick={() => { setEditando(false); setNombre(categoria.nombre); }}>Cancelar</button>
        </form>
      ) : (
        <>
          <div>
            <strong>{categoria.nombre}</strong>
            <div className="tenue chico">
              {plural(categoria.productos, 'producto')}{categoria.activa ? '' : ' · Inactiva'}
              {!editable && categoria.estacion ? ` · comanda a ${categoria.estacion === 'cocina' ? 'cocina' : 'bar'}` : ''}
            </div>
          </div>
          {editable && (
            <div className="acciones-linea">
              {conEstacion && (
                <select aria-label={`Comanda de ${categoria.nombre}`} title="Dónde se imprime su comanda" value={categoria.estacion ?? ''}
                  onChange={(e) => guardar({ estacion: (e.target.value || null) as Categoria['estacion'] })}>
                  <option value="">Sin comanda</option>
                  <option value="cocina">Comanda a cocina</option>
                  <option value="bar">Comanda al bar</option>
                </select>
              )}
              <button className="boton fantasma chico" onClick={() => setEditando(true)}>Renombrar</button>
              <button className="boton fantasma chico" onClick={() => guardar({ activa: !categoria.activa })}>{categoria.activa ? 'Desactivar' : 'Activar'}</button>
            </div>
          )}
        </>
      )}
      {error && <span className="campo-error">{error}</span>}
    </li>
  );
}
