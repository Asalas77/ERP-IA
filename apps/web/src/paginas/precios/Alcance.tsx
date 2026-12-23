import { useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import type { Categoria, Unidad } from '../../tipos';
import { BuscadorProducto } from '../produccion/comun';

export type TipoAlcance = 'todo' | 'categorias' | 'productos';
export interface ProductoElegido {
  id: string;
  nombre: string;
  sku: string;
  unidad: Unidad;
}

export const useCategorias = () => useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });

const OPCIONES: [TipoAlcance, string][] = [['todo', 'Todos los productos'], ['categorias', 'Por categoría'], ['productos', 'Productos elegidos']];

/** A qué productos alcanza una promoción o un cambio de precios: todos, algunas categorías (con sus subcategorías) o una selección. */
export function ElegirAlcance({ alcance, categorias, productos, alCambiar }: {
  alcance: TipoAlcance;
  categorias: string[];
  productos: ProductoElegido[];
  alCambiar(c: { alcance?: TipoAlcance; categorias?: string[]; productos?: ProductoElegido[] }): void;
}) {
  const todas = useCategorias();
  const visibles = (todas.data ?? []).filter((c) => c.activa || categorias.includes(c.id));
  const nombre = (id: string | null) => todas.data?.find((c) => c.id === id)?.nombre;
  return (
    <>
      <div className="segmentos" role="radiogroup" aria-label="A qué productos">
        {OPCIONES.map(([valor, texto]) => (
          <button key={valor} type="button" role="radio" aria-checked={alcance === valor} className={alcance === valor ? 'activo' : ''} onClick={() => alCambiar({ alcance: valor })}>
            {texto}
          </button>
        ))}
      </div>
      {alcance === 'categorias' && (
        <fieldset className="sin-borde">
          <legend className="tenue chico">Incluye también sus subcategorías.</legend>
          {todas.error && <p className="texto-peligro">{mensajeError(todas.error)}</p>}
          {todas.data && !visibles.length && <p className="tenue">Todavía no hay categorías.</p>}
          <div className="precios-casillas">
            {visibles.map((c) => (
              <label key={c.id} className="casilla">
                <input
                  type="checkbox"
                  checked={categorias.includes(c.id)}
                  onChange={(e) => alCambiar({ categorias: e.target.checked ? [...categorias, c.id] : categorias.filter((x) => x !== c.id) })}
                />
                <span>{c.nombre}{c.padreId && <span className="tenue chico"> · {nombre(c.padreId)}</span>}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {alcance === 'productos' && (
        // Un Enter en el buscador no debe enviar el formulario que lo contiene.
        <div onKeyDown={(e) => e.key === 'Enter' && e.target instanceof HTMLInputElement && e.preventDefault()}>
          <BuscadorProducto
            etiqueta="Agregar producto"
            tipos={['simple', 'pesable', 'servicio', 'pack']}
            excluir={productos.map((p) => p.id)}
            alElegir={({ id, nombre: n, sku, unidad }) => alCambiar({ productos: [...productos, { id, nombre: n, sku, unidad }] })}
          />
          {productos.length > 0 && (
            <ul className="lista-simple precios-elegidos">
              {productos.map((p) => (
                <li key={p.id}>
                  <span>{p.nombre} <span className="tenue chico">{p.sku}</span></span>
                  <button type="button" className="boton fantasma chico" aria-label={`Quitar ${p.nombre}`} onClick={() => alCambiar({ productos: productos.filter((x) => x.id !== p.id) })}>Quitar</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
