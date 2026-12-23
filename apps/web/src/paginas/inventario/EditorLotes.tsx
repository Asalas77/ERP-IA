import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parsearCantidad } from '@erpia/dominio';
import { api } from '../../api';
import { cantidad } from '../../formato';
import type { ProductoDetalle } from '../../tipos';
import { aCampo } from './tipos';

/** Un lote mientras se escribe: la cantidad queda como texto. */
export interface LoteEscrito {
  codigo: string;
  vencimiento: string;
  cantidad: string;
}
export interface LoteEntrada {
  codigo: string;
  vencimiento: string | null;
  cantidad: number;
}

export const aEscritos = (lotes?: LoteEntrada[] | null): LoteEscrito[] => (lotes ?? []).map((l) => ({ codigo: l.codigo, vencimiento: l.vencimiento ?? '', cantidad: aCampo(l.cantidad) }));

/** Como los pide la API. Sin fecha no se envía null: un lote que ya existe conserva la suya. */
export const aEntradas = (lotes: LoteEscrito[]) =>
  lotes.map((l) => ({ codigo: l.codigo.trim(), ...(l.vencimiento ? { vencimiento: l.vencimiento } : {}), cantidad: parsearCantidad(l.cantidad) ?? 0 }));

const sumar = (lotes: LoteEscrito[]) => Math.round(lotes.reduce((t, l) => t + (parsearCantidad(l.cantidad) ?? 0), 0) * 1000) / 1000;

/** Qué falta corregir en los lotes de una línea de `total` unidades; null si están bien. */
export function errorLotes(lotes: LoteEscrito[], total: number): string | null {
  if (lotes.some((l) => !l.codigo.trim())) return 'Escribe el código de cada lote';
  if (lotes.some((l) => !((parsearCantidad(l.cantidad) ?? 0) > 0))) return 'Indica la cantidad de cada lote';
  if (sumar(lotes) > total + 1e-9) return `Los lotes suman ${aCampo(sumar(lotes))} y la línea tiene ${aCampo(total)}`;
  return null;
}

interface Props {
  lotes: LoteEscrito[];
  alCambiar(lotes: LoteEscrito[]): void;
  /** Cuántas unidades del producto entran: los lotes no pueden sumar más. */
  total: number;
  unidad: string;
  /** Nombre del producto, para distinguir los campos con lector de pantalla. */
  de: string;
}

/** Los lotes en que llega la mercadería. Son opcionales: lo que no se indica entra «sin lote» y se puede asignar después. */
export function EditorLotes({ lotes, alCambiar, total, unidad, de }: Props) {
  const id = useId();
  const cambiar = (i: number, p: Partial<LoteEscrito>) => alCambiar(lotes.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const resto = Math.round((total - sumar(lotes)) * 1000) / 1000;
  const agregar = () => alCambiar([...lotes, { codigo: '', vencimiento: '', cantidad: resto > 0 ? aCampo(resto) : '' }]);
  const error = lotes.length ? errorLotes(lotes, total) : null;
  return (
    <fieldset className="editor-lotes">
      <legend>Lotes</legend>
      {lotes.map((l, i) => (
        <div key={i} className="fila-lote">
          <div className="campo">
            <label htmlFor={`${id}-c${i}`}>Código</label>
            <input id={`${id}-c${i}`} value={l.codigo} maxLength={40} onChange={(e) => cambiar(i, { codigo: e.target.value })} />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-v${i}`}>Vence</label>
            <input id={`${id}-v${i}`} type="date" value={l.vencimiento} onChange={(e) => cambiar(i, { vencimiento: e.target.value })} />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-n${i}`}>Cantidad</label>
            <input id={`${id}-n${i}`} inputMode="decimal" value={l.cantidad} onChange={(e) => cambiar(i, { cantidad: e.target.value })} />
          </div>
          <button type="button" className="boton fantasma chico" aria-label={`Quitar el lote ${l.codigo || i + 1} de ${de}`} onClick={() => alCambiar(lotes.filter((_, j) => j !== i))}>Quitar</button>
        </div>
      ))}
      <div className="pie-lotes">
        <button type="button" className="boton secundario chico" onClick={agregar} aria-label={`Agregar un lote de ${de}`}>{lotes.length ? 'Agregar otro lote' : 'Indicar el lote'}</button>
        {error ? <small className="campo-error" role="status">{error}</small> : resto > 0 && <small className="campo-ayuda">{cantidad(resto, unidad)} sin lote</small>}
      </div>
    </fieldset>
  );
}

/** El editor en la línea de una compra: aparece solo si el producto controla lotes. */
export function LotesDeLinea({ productoId, ...props }: Omit<Props, 'unidad'> & { productoId: string }) {
  const { data } = useQuery({ queryKey: ['producto', productoId], queryFn: async () => (await api.get<ProductoDetalle>(`/productos/${productoId}`)).data, staleTime: 60_000 });
  return data?.controlLotes ? <EditorLotes {...props} unidad={data.unidad} /> : null;
}
