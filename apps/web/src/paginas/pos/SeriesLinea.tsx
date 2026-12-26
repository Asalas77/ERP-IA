import { useState } from 'react';
import { seriesPorLinea } from '@erpia/dominio';
import EntradaSeries from '../inventario/EntradaSeries';
import Modal from '../../componentes/Modal';
import type { LineaCarrito } from './tipos';

/** Cuántos números de serie pide una línea del carrito: cero si el producto no los lleva. */
export const seriesQuePide = (l: LineaCarrito) => (l.producto.controlSeries ? seriesPorLinea(l.cantidad, l.producto.packCantidad) : 0);

/** Lo que se envía de una línea: solo los números que pide su cantidad. */
export const seriesDeLinea = (l: LineaCarrito) => (l.series ?? []).slice(0, seriesQuePide(l));

export default function SeriesLinea({ linea, textoAceptar, alAceptar, alCerrar }: { linea: LineaCarrito; textoAceptar: string; alAceptar(series: string[]): void; alCerrar(): void }) {
  const pide = seriesQuePide(linea);
  const [series, setSeries] = useState(seriesDeLinea(linea));
  return (
    <Modal titulo={`Números de serie de ${linea.producto.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); alAceptar(series); }}>
        <EntradaSeries valor={series} alCambiar={setSeries} maximo={pide} />
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={series.length < pide}>{textoAceptar}</button>
        </div>
      </form>
    </Modal>
  );
}
