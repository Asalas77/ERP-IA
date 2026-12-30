import { formatearPesos } from '@erpia/dominio';
import { fechaDia } from '../../formato';
import type { DevolucionBreve } from './tipos';

/** Al aceptar una nota de crédito: a qué devolución de mercadería corresponde y qué va a pasar con ella. */
export default function AcreditarDevolucion({ devoluciones, neto, valor, alCambiar }: { devoluciones: DevolucionBreve[]; neto: number; valor: string; alCambiar(id: string): void }) {
  if (!devoluciones.length) return null;
  const elegida = devoluciones.find((d) => d.id === valor);
  return (
    <section className="tarjeta">
      <h2>¿Es por mercadería que devolviste?</h2>
      <label className="campo">
        <span className="etiqueta">Devolución que acredita</span>
        <select value={valor} onChange={(e) => alCambiar(e.target.value)}>
          <option value="">Ninguna: es por otra cosa</option>
          {devoluciones.map((d) => <option key={d.id} value={d.id}>N° {d.numero} · {fechaDia(d.fecha)} · {formatearPesos(d.pendiente)} por acreditar · {d.motivo}</option>)}
        </select>
      </label>
      {elegida ? (
        <p className="tenue">
          Al aceptar la nota ({formatearPesos(neto)} netos) se acreditan los productos que trae, hasta lo que falta de la devolución N° {elegida.numero}. Si no trae ninguno de ellos, se acredita todo lo pendiente
          ({formatearPesos(elegida.pendiente)} al costo). La diferencia entre ese costo y el neto de la nota queda como diferencia de precio. No mueve stock: la mercadería ya salió.
        </p>
      ) : (
        <p className="tenue">Este proveedor tiene devoluciones que esperan su nota de crédito. Si esta nota corresponde a una, elígela antes de aceptar.</p>
      )}
    </section>
  );
}
