import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parsearCantidad } from '@erpia/dominio';
import { api } from '../../api';
import { cantidad, fechaDia } from '../../formato';
import type { ProductoDetalle } from '../../tipos';
import { aCampo, type LotesProducto } from './tipos';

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

/**
 * Los lotes de donde sale la mercadería: se eligen entre los que quedan en la sucursal. También son opcionales: lo que no
 * se indica sale de lo que está sin lote y después de lo que vence primero.
 */
export function LotesQueSalen({ productoId, sucursalId, lotes, alCambiar, total, unidad, de }: Props & { productoId: string; sucursalId: string }) {
  const id = useId();
  const consulta = useQuery({
    queryKey: ['lotes', 'producto', productoId],
    queryFn: async () => (await api.get<LotesProducto>('/inventario/lotes', { params: { productoId } })).data,
  });
  const quedan = consulta.data?.sucursales.find((s) => s.id === sucursalId)?.lotes.filter((l) => l.cantidad > 0) ?? [];
  const cambiar = (i: number, p: Partial<LoteEscrito>) => alCambiar(lotes.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const resto = Math.round((total - sumar(lotes)) * 1000) / 1000;
  const libres = quedan.filter((l) => !lotes.some((x) => x.codigo === l.codigo));
  const agregar = () => alCambiar([...lotes, { codigo: libres[0].codigo, vencimiento: '', cantidad: resto > 0 ? aCampo(Math.min(resto, libres[0].cantidad)) : '' }]);
  const corto = lotes.find((l) => (parsearCantidad(l.cantidad) ?? 0) > (quedan.find((x) => x.codigo === l.codigo)?.cantidad ?? Infinity));
  const error = corto ? `Del lote ${corto.codigo} quedan ${cantidad(quedan.find((x) => x.codigo === corto.codigo)!.cantidad, unidad)}` : lotes.length ? errorLotes(lotes, total) : null;
  if (!consulta.data) return <small className={consulta.error ? 'campo-error' : 'campo-ayuda'}>{consulta.error ? 'No pudimos traer los lotes: puedes seguir sin indicarlos' : 'Buscando los lotes…'}</small>;
  if (!quedan.length && !lotes.length) return <small className="campo-ayuda">No hay lotes anotados en esta sucursal: sale sin lote.</small>;
  return (
    <fieldset className="editor-lotes">
      <legend>Lotes</legend>
      {lotes.map((l, i) => (
        <div key={i} className="fila-lote fila-lote-sale">
          <div className="campo">
            <label htmlFor={`${id}-c${i}`}>Lote</label>
            <select id={`${id}-c${i}`} value={l.codigo} onChange={(e) => cambiar(i, { codigo: e.target.value })}>
              {quedan.filter((x) => x.codigo === l.codigo || libres.includes(x)).map((x) => (
                <option key={x.id} value={x.codigo}>{x.codigo}{x.vencimiento ? ` · vence ${fechaDia(x.vencimiento)}` : ''} · quedan {x.cantidad.toLocaleString('es-CL')}</option>
              ))}
            </select>
          </div>
          <div className="campo">
            <label htmlFor={`${id}-n${i}`}>Cantidad</label>
            <input id={`${id}-n${i}`} inputMode="decimal" value={l.cantidad} onChange={(e) => cambiar(i, { cantidad: e.target.value })} />
          </div>
          <button type="button" className="boton fantasma chico" aria-label={`Quitar el lote ${l.codigo} de ${de}`} onClick={() => alCambiar(lotes.filter((_, j) => j !== i))}>Quitar</button>
        </div>
      ))}
      <div className="pie-lotes">
        {libres.length > 0 && <button type="button" className="boton secundario chico" onClick={agregar} aria-label={`Agregar un lote de ${de}`}>{lotes.length ? 'Agregar otro lote' : 'Indicar el lote'}</button>}
        {error ? <small className="campo-error" role="status">{error}</small> : resto > 0 && <small className="campo-ayuda">{cantidad(resto, unidad)} sin indicar: sale primero lo que está sin lote y lo que vence antes</small>}
      </div>
    </fieldset>
  );
}

/** El editor en la línea de una compra: aparece solo si el producto controla lotes. */
export function LotesDeLinea({ productoId, ...props }: Omit<Props, 'unidad'> & { productoId: string }) {
  const { data } = useQuery({ queryKey: ['producto', productoId], queryFn: async () => (await api.get<ProductoDetalle>(`/productos/${productoId}`)).data, staleTime: 60_000 });
  return data?.controlLotes ? <EditorLotes {...props} unidad={data.unidad} /> : null;
}
