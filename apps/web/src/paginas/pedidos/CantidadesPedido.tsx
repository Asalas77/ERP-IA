import { parsearCantidad } from '@erpia/dominio';
import { cantidad } from '../../formato';
import { aCampo } from './comun';
import type { LineaPedido } from './tipos';

export type Cantidades = Record<number, string>;

/** Parte con todo lo que falta entregar. */
export const todoLoPendiente = (lineas: LineaPedido[]): Cantidades => Object.fromEntries(lineas.filter((l) => l.pendiente > 0).map((l) => [l.linea, aCampo(l.pendiente)]));

/** Lo que se pidió de cada línea (en blanco o cero: nada), o qué hay que corregir. */
export function leerCantidades(lineas: LineaPedido[], cantidades: Cantidades): { linea: number; cantidad: number }[] | string {
  const elegidas: { linea: number; cantidad: number }[] = [];
  for (const l of lineas.filter((x) => x.pendiente > 0)) {
    const texto = cantidades[l.linea]?.trim();
    if (!texto) continue;
    const n = parsearCantidad(texto);
    if (n === null || n < 0) return `Revisa la cantidad de ${l.descripcion}`;
    if (l.unidad === 'UN' && !Number.isInteger(n)) return `${l.descripcion} va por unidades: escribe un número entero`;
    if (n > l.pendiente) return `De ${l.descripcion} faltan ${cantidad(l.pendiente, l.unidad)}`;
    if (n > 0) elegidas.push({ linea: l.linea, cantidad: n });
  }
  return elegidas.length ? elegidas : 'Indica la cantidad de al menos un producto';
}

/** Cuánto va de cada producto pendiente de un pedido. */
export default function CantidadesPedido({ lineas, valor, alCambiar }: { lineas: LineaPedido[]; valor: Cantidades; alCambiar(c: Cantidades): void }) {
  return (
    <div className="tabla-ancha">
      <table className="tabla compacta">
        <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Falta entregar</th><th scope="col" className="numero">En stock</th><th scope="col" className="numero">Va ahora</th></tr></thead>
        <tbody>
          {lineas.filter((l) => l.pendiente > 0).map((l) => {
            const corto = l.stock !== null && (parsearCantidad(valor[l.linea] ?? '') ?? 0) > l.stock;
            return (
              <tr key={l.linea}>
                <td>{l.descripcion}</td>
                <td className="numero">{cantidad(l.pendiente, l.unidad)}</td>
                <td className="numero">{l.stock === null ? '—' : cantidad(l.stock, l.unidad)}{corto && <div className="chico texto-peligro">Quedará negativo</div>}</td>
                <td className="numero">
                  <input
                    className="corto" inputMode="decimal" aria-label={`Cantidad de ${l.descripcion}`} value={valor[l.linea] ?? ''} onFocus={(e) => e.target.select()}
                    onChange={(e) => alCambiar({ ...valor, [l.linea]: e.target.value })}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
