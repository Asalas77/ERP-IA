import { useState } from 'react';
import { plural } from '../../formato';
import Modal from '../../componentes/Modal';
import EntradaSeries from './EntradaSeries';

/** Lo que la API responde cuando falta decir qué números salen (`faltan_series`). */
export interface SeriesPorIndicar {
  productoId: string;
  nombre: string;
  minimo: number;
  maximo: number;
}

/** Pide los números de serie que viajan en un traslado, producto por producto. */
export default function PedirSeries({ productos, alElegir, alCerrar }: {
  productos: SeriesPorIndicar[];
  alElegir(series: { productoId: string; numeros: string[] }[]): void;
  alCerrar(): void;
}) {
  const [numeros, setNumeros] = useState<Record<string, string[]>>({});
  const faltan = productos.some((p) => (numeros[p.productoId]?.length ?? 0) < p.minimo);
  return (
    <Modal titulo="Números de serie que viajan" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); if (!faltan) alElegir(Object.entries(numeros).map(([productoId, x]) => ({ productoId, numeros: x }))); }}>
        <p className="tenue">Escanea cada equipo que va en el envío. En camino no se podrán vender.</p>
        {productos.map((p) => (
          <div key={p.productoId}>
            <EntradaSeries id={`viajan-${p.productoId}`} etiqueta={p.nombre} maximo={p.maximo} valor={numeros[p.productoId] ?? []} alCambiar={(x) => setNumeros((n) => ({ ...n, [p.productoId]: x }))} />
            {p.minimo < p.maximo && <small className="tenue">Al menos {plural(p.minimo, 'número')}: el resto puede ir sin anotar.</small>}
          </div>
        ))}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={faltan}>Enviar mercadería</button>
        </div>
      </form>
    </Modal>
  );
}
