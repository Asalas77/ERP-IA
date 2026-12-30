import type { ReactNode } from 'react';
import { BuscadorProducto } from '../paginas/pedidos/comun';
import type { Producto } from '../tipos';

export interface FilaProducto {
  producto: { id: string; sku: string; nombre: string; unidad: string };
}

/** Buscar productos y editar una línea por cada uno, con las columnas que ponga cada pantalla. */
export default function LineasProducto<T extends FilaProducto>({ filas, alCambiar, nueva, columnas, sucursalId, fija }: {
  filas: T[];
  alCambiar(f: T[]): void;
  nueva(p: Producto, n: number): T;
  columnas: { titulo: string; celda(f: T, cambiar: (c: Partial<T>) => void): ReactNode }[];
  sucursalId: string;
  /** Las que no se pueden quitar. */
  fija?(f: T): boolean;
}) {
  return (
    <>
      <BuscadorProducto
        sucursalId={sucursalId}
        alElegir={(p, n) => {
          if (filas.some((f) => f.producto.id === p.id)) return `${p.nombre} ya está en la lista`;
          alCambiar([...filas, nueva(p, n)]);
          return `Se agregó ${p.nombre}`;
        }}
      />
      {filas.length === 0 ? <p className="tenue">Todavía no hay productos.</p> : (
        <div className="tabla-ancha">
          <table className="tabla">
            <thead><tr><th scope="col">Producto</th>{columnas.map((c) => <th key={c.titulo} scope="col" className="numero">{c.titulo}</th>)}<th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
            <tbody>
              {filas.map((f) => (
                <tr key={f.producto.id}>
                  <td>{f.producto.nombre}<div className="tenue chico">{f.producto.sku}</div></td>
                  {columnas.map((c) => <td key={c.titulo} className="numero">{c.celda(f, (x) => alCambiar(filas.map((y) => (y === f ? { ...y, ...x } : y))))}</td>)}
                  <td className="numero">{!fija?.(f) && <button type="button" className="boton fantasma chico" aria-label={`Quitar ${f.producto.nombre}`} onClick={() => alCambiar(filas.filter((y) => y !== f))}>Quitar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
