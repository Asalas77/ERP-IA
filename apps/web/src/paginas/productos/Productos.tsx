import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import Foto from '../../componentes/Foto';
import { IconoMas } from '../../componentes/Iconos';
import { cantidad } from '../../formato';
import type { Categoria, Producto } from '../../tipos';

const POR_PAGINA = 50;

export default function Productos() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [categoriaId, setCategoriaId] = useState('');
  const [inactivos, setInactivos] = useState(false);
  const [desde, setDesde] = useState(0);

  // Espera a que se deje de escribir; el lector de barras escribe todo de una y también funciona.
  useEffect(() => {
    const espera = setTimeout(() => {
      setBuscar(texto.trim());
      setDesde(0);
    }, 250);
    return () => clearTimeout(espera);
  }, [texto]);

  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const lista = useQuery({
    queryKey: ['productos', buscar, categoriaId, inactivos, desde],
    queryFn: async () =>
      (
        await api.get<{ datos: Producto[]; total: number }>('/productos', {
          params: { buscar: buscar || undefined, categoriaId: categoriaId || undefined, incluirInactivos: inactivos ? 'true' : undefined, limite: POR_PAGINA, desde },
        })
      ).data,
    placeholderData: keepPreviousData,
  });
  const total = lista.data?.total ?? 0;
  const editable = puede('productos.editar');

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Productos</h1>
          <p className="tenue">Busca por nombre, código interno o escaneando el código de barras.</p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <Link to="/productos/importar" className="boton secundario">Importar planilla</Link>
            <Link to="/productos/nuevo" className="boton primario">
              <IconoMas tam={16} /> Nuevo producto
            </Link>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar productos…" value={texto} onChange={(e) => setTexto(e.target.value)} aria-label="Buscar productos" autoFocus />
        <select aria-label="Categoría" value={categoriaId} onChange={(e) => { setCategoriaId(e.target.value); setDesde(0); }}>
          <option value="">Todas las categorías</option>
          {categorias.data?.filter((c) => c.activa).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
        <label className="casilla">
          <input type="checkbox" checked={inactivos} onChange={(e) => { setInactivos(e.target.checked); setDesde(0); }} /> Ver inactivos
        </label>
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.data && total === 0 ? (
          <div className="vacio">
            <strong>{buscar || categoriaId ? 'No hay productos que coincidan' : 'Todavía no hay productos'}</strong>
            {editable && !buscar && !categoriaId && <p className="tenue">Créalos uno a uno o impórtalos desde una planilla de Excel.</p>}
          </div>
        ) : (
          <table className="tabla filas-enlace">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col" className="solo-escritorio">Categoría</th>
                <th scope="col" className="numero">Precio</th>
                <th scope="col" className="numero">Stock</th>
              </tr>
            </thead>
            <tbody>
              {lista.data?.datos.map((p) => {
                const bajo = p.stock !== null && p.stockMinimo > 0 && p.stock < p.stockMinimo;
                return (
                  <tr key={p.id} className={p.activo ? '' : 'inactiva'} onClick={() => navegar(`/productos/${p.id}`)}>
                    <td>
                      <Foto id={p.foto} clase="foto-fila" />
                      <Link to={`/productos/${p.id}`} className="enlace-fila">{p.nombre}</Link>
                      <div className="tenue chico">
                        {p.sku}
                        {p.codigosBarra[0] ? ` · ${p.codigosBarra[0]}` : ''}
                        {p.tipo === 'pack' && ' · Pack'}
                        {p.conReceta && ' · Con receta'}
                        {p.esAlcohol && ' · Alcohol'}
                        {!p.activo && ' · Inactivo'}
                      </div>
                    </td>
                    <td className="solo-escritorio tenue">{p.categoria?.nombre ?? '—'}</td>
                    <td className="numero">{formatearPesos(p.precio)}</td>
                    <td className={`numero${bajo ? ' texto-peligro' : ''}`}>
                      {p.stock === null ? <span className="tenue">—</span> : cantidad(p.stock, p.tipo === 'pack' ? 'UN' : p.unidad)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      {total > POR_PAGINA && (
        <div className="paginacion">
          <span className="tenue">
            {desde + 1}–{Math.min(desde + POR_PAGINA, total)} de {total.toLocaleString('es-CL')}
          </span>
          <button className="boton secundario chico" disabled={desde === 0} onClick={() => setDesde(Math.max(desde - POR_PAGINA, 0))}>Anterior</button>
          <button className="boton secundario chico" disabled={desde + POR_PAGINA >= total} onClick={() => setDesde(desde + POR_PAGINA)}>Siguiente</button>
        </div>
      )}
    </div>
  );
}
