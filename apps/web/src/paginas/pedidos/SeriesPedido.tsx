import { parsearCantidad } from '@erpia/dominio';
import { plural } from '../../formato';
import EntradaSeries from '../inventario/EntradaSeries';
import type { Cantidades } from './CantidadesPedido';
import type { LineaPedido } from './tipos';

type LineaConSeries = Pick<LineaPedido, 'linea' | 'descripcion' | 'pendiente' | 'seriesPorUnidad'>;

export interface SeriesEscritas {
  /** Números por línea del pedido. */
  numeros: Record<number, string[]>;
  /** Se entregan sin todos sus números: se anotan después en la venta. */
  despues: boolean;
}
export const SIN_SERIES: SeriesEscritas = { numeros: {}, despues: false };

const pide = (l: LineaConSeries, cantidades: Cantidades) => Math.round((parsearCantidad(cantidades[l.linea] ?? '') ?? 0) * l.seriesPorUnidad);

/** Suma los números a lo que se va a enviar, o dice cuáles faltan. */
export function agregarSeries(lineas: LineaConSeries[], cantidades: Cantidades, elegidas: { linea: number; cantidad: number }[], s: SeriesEscritas) {
  for (const { linea } of elegidas) {
    const l = lineas.find((x) => x.linea === linea)!;
    const [van, piden] = [s.numeros[linea]?.length ?? 0, pide(l, cantidades)];
    if (van > piden) return `De ${l.descripcion} van ${plural(piden, 'número')} de serie y hay ${van} anotados: quita los que sobran`;
    if (van < piden && !s.despues) return `${piden - van === 1 ? 'Falta' : 'Faltan'} ${plural(piden - van, 'número')} de serie de ${l.descripcion}. Escanea lo que falta o marca que lo anotarás después`;
  }
  return elegidas.map((x) => ({ ...x, ...(s.numeros[x.linea]?.length ? { series: s.numeros[x.linea] } : {}) }));
}

/** Los números de serie de lo que sale, para los productos que los llevan. */
export default function SeriesPedido({ lineas, cantidades, valor, alCambiar, documento }: {
  lineas: LineaConSeries[];
  cantidades: Cantidades;
  valor: SeriesEscritas;
  alCambiar(s: SeriesEscritas): void;
  documento: string;
}) {
  const conSeries = lineas.filter((l) => l.pendiente > 0 && l.seriesPorUnidad > 0 && pide(l, cantidades) > 0);
  if (!conSeries.length) return null;
  const faltan = conSeries.some((l) => (valor.numeros[l.linea]?.length ?? 0) < pide(l, cantidades));
  return (
    <div className="formulario" role="group" aria-labelledby="series-pedido">
      <strong id="series-pedido">Números de serie que se entregan</strong>
      {conSeries.map((l) => (
        <EntradaSeries
          key={l.linea} id={`series-pedido-${l.linea}`} etiqueta={l.descripcion} maximo={pide(l, cantidades)} valor={valor.numeros[l.linea] ?? []}
          alCambiar={(x) => alCambiar({ ...valor, numeros: { ...valor.numeros, [l.linea]: x } })}
        />
      ))}
      {(faltan || valor.despues) && (
        <label className="casilla">
          <input type="checkbox" checked={valor.despues} onChange={(e) => alCambiar({ ...valor, despues: e.target.checked })} /> Anotar después los que faltan ({documento} saldrá sin ellos)
        </label>
      )}
    </div>
  );
}
