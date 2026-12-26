import { formatearPesos } from '@erpia/dominio';
import type { NotaEeff, TablaNota } from './tipos';

/**
 * Columnas con números que no son pesos (nivel de la jerarquía de valor razonable, meses, años, tasas, cantidades): se
 * muestran tal cual, sin el signo $.
 */
const NO_MONETARIA = /nivel|meses|años|anios|plazo|tasa|%|cantidad|n°|uf\b/i;

/** Celda de una tabla de nota: los números como montos (negativos entre paréntesis), salvo en columnas no monetarias. */
const celda = (v: string | number | null, monetaria = true) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (!monetaria) return v.toLocaleString('es-CL', { maximumFractionDigits: 4 });
    return v < 0 ? `(${formatearPesos(-v)})` : formatearPesos(v);
  }
  return v;
};

/** Una tabla de los datos de una nota; las columnas con números se alinean a la derecha. */
export function TablaDeNota({ tabla }: { tabla: TablaNota }) {
  const numerica = tabla.columnas.map((_, i) => tabla.filas.some((f) => typeof f[i] === 'number') || typeof tabla.total?.[i] === 'number');
  const monetaria = tabla.columnas.map((c) => !NO_MONETARIA.test(c));
  return (
    <div className="tabla-desplazable">
      <table className="tabla compacta">
        {tabla.titulo && <caption className="chico">{tabla.titulo}</caption>}
        <thead>
          <tr>{tabla.columnas.map((c, i) => <th scope="col" key={i} className={numerica[i] ? 'numero' : undefined}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {tabla.filas.length === 0 && <tr><td colSpan={tabla.columnas.length || 1} className="tenue centrado">Sin datos.</td></tr>}
          {tabla.filas.map((f, j) => (
            <tr key={j}>{f.map((v, i) => <td key={i} className={numerica[i] ? 'numero' : undefined}>{celda(v, monetaria[i])}</td>)}</tr>
          ))}
        </tbody>
        {tabla.total && (
          <tfoot>
            <tr>{tabla.total.map((v, i) => <th {...(i === 0 ? { scope: 'row' } : { role: 'cell' })} key={i} className={numerica[i] ? 'numero' : undefined}>{celda(v, monetaria[i])}</th>)}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** Una nota para leer o imprimir: título, tablas y texto. */
export function NotaLectura({ nota }: { nota: NotaEeff }) {
  return (
    <section className="nota-eeff">
      <h2>{nota.orden}. {nota.titulo}</h2>
      {nota.texto && <p className="nota-texto">{nota.texto}</p>}
      {nota.datos?.tablas?.map((t, i) => <TablaDeNota key={i} tabla={t} />)}
    </section>
  );
}
