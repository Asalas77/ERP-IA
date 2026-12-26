import { createContext, type ReactNode, useContext } from 'react';
import { Link } from 'react-router';

/**
 * A qué página lleva un texto en negrita, si nombra una. Lo decide quien muestra el texto, nunca el texto: un enlace o una
 * imagen escritos por un dato malicioso quedan como texto.
 */
const Destino = createContext<(texto: string) => string | undefined>(() => undefined);

function Negrita({ texto }: { texto: string }) {
  const a = useContext(Destino)(texto);
  return <strong>{a ? <Link to={a}>{texto}</Link> : texto}</strong>;
}

const conNegrita = (t: string): ReactNode[] => t.split(/\*\*(.+?)\*\*/g).map((x, i) => (i % 2 ? <Negrita key={i} texto={x} /> : x));
const SIN_DESTINO = () => undefined;

const VINETA = /^\s*[-*•]\s+/;
const NUMERO = /^\s*\d+[.)]\s+/;
const FILA = /^\s*\|.*\|\s*$/;
const clase = (linea: string) => (!linea.trim() ? 'vacia' : VINETA.test(linea) ? 'vineta' : NUMERO.test(linea) ? 'numero' : FILA.test(linea) ? 'fila' : 'parrafo');
const celdas = (linea: string) => linea.trim().slice(1, -1).split('|').map((c) => c.trim());

/** Muestra una respuesta con formato mínimo: párrafos, negrita, listas y tablas. No interpreta HTML. */
export default function Texto({ children, destino = SIN_DESTINO }: { children: string; destino?: (texto: string) => string | undefined }) {
  const bloques: { tipo: string; lineas: string[] }[] = [];
  for (const linea of children.split('\n')) {
    const tipo = clase(linea);
    const ultimo = bloques[bloques.length - 1];
    if (ultimo?.tipo === tipo) ultimo.lineas.push(linea);
    else bloques.push({ tipo, lineas: [linea] });
  }
  return (
    <Destino.Provider value={destino}>
      <div className="asistente-texto">
        {bloques.map(({ tipo, lineas }, i) => {
          if (tipo === 'vacia') return null;
          if (tipo === 'vineta') return <ul key={i}>{lineas.map((l, j) => <li key={j}>{conNegrita(l.replace(VINETA, ''))}</li>)}</ul>;
          if (tipo === 'numero') return <ol key={i} start={parseInt(lineas[0], 10)}>{lineas.map((l, j) => <li key={j}>{conNegrita(l.replace(NUMERO, ''))}</li>)}</ol>;
          if (tipo === 'fila') {
            const [titulos, ...filas] = lineas.map(celdas).filter((f) => !f.every((c) => /^:?-+:?$/.test(c)));
            return (
              <div key={i} className="tabla-desplazable">
                <table className="tabla compacta">
                  <thead><tr>{titulos?.map((c, j) => <th key={j} scope="col">{conNegrita(c)}</th>)}</tr></thead>
                  <tbody>{filas.map((f, j) => <tr key={j}>{f.map((c, k) => <td key={k}>{conNegrita(c)}</td>)}</tr>)}</tbody>
                </table>
              </div>
            );
          }
          return <p key={i}>{lineas.map((l, j) => <span key={j}>{j > 0 && <br />}{conNegrita(l.replace(/^#+\s+/, ''))}</span>)}</p>;
        })}
      </div>
    </Destino.Provider>
  );
}
