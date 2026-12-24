import { useState } from 'react';
import { leerSeries, NUMERO_SERIE } from '@erpia/dominio';

/** Números de serie escritos, pegados de una planilla o escaneados uno tras otro (el lector termina con Enter). */
export default function EntradaSeries({ valor, alCambiar, maximo, etiqueta = 'Número de serie', id = 'series' }: {
  valor: string[];
  alCambiar(series: string[]): void;
  maximo?: number;
  etiqueta?: string;
  id?: string;
}) {
  const [texto, setTexto] = useState('');
  const [error, setError] = useState('');
  const lleno = maximo !== undefined && valor.length >= maximo;

  const agregar = (escrito: string) => {
    const leidos = leerSeries(escrito);
    if (!leidos.length) return setTexto('');
    const malo = leidos.find((n) => !NUMERO_SERIE.test(n));
    if (malo) return setError(`«${malo.slice(0, 30)}…» es demasiado largo: hasta 60 caracteres`);
    const nuevos = leidos.filter((n) => !valor.includes(n));
    if (!nuevos.length) {
      setTexto('');
      return setError(leidos.length === 1 ? `${leidos[0]} ya está en la lista` : 'Esos números ya están en la lista');
    }
    if (maximo !== undefined && valor.length + nuevos.length > maximo) return setError(`Solo ${maximo - valor.length === 1 ? 'falta 1 número' : `faltan ${maximo - valor.length} números`}`);
    setError('');
    setTexto('');
    alCambiar([...valor, ...nuevos]);
  };

  return (
    <div className="campo">
      <label htmlFor={id}>{etiqueta}{maximo !== undefined ? ` (${valor.length} de ${maximo})` : valor.length ? ` (${valor.length})` : ''}</label>
      <input
        id={id}
        autoComplete="off"
        autoCapitalize="characters"
        value={texto}
        // Lleno no se deshabilita: perdería el foco, y con él el Enter que confirma.
        readOnly={lleno}
        placeholder={lleno ? 'Están todos' : 'Escanéalo, o escríbelo y pulsa Enter'}
        onChange={(e) => { setTexto(e.target.value.toUpperCase()); setError(''); }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !texto.trim()) return;
          e.preventDefault();
          agregar(texto);
        }}
        // Un campo de una línea junta los renglones que se pegan: se leen antes de que eso pase.
        onPaste={(e) => {
          const pegado = e.clipboardData.getData('text');
          if (!/[\s,;]/.test(pegado.trim())) return;
          e.preventDefault();
          agregar(pegado);
        }}
        onBlur={() => texto.trim() && agregar(texto)}
      />
      {error && <small className="campo-error" role="alert">{error}</small>}
      {valor.length > 0 && (
        <ul className="etiquetas etiquetas-series">
          {valor.map((n) => (
            <li key={n}>{n} <button type="button" className="quitar" aria-label={`Quitar ${n}`} onClick={() => alCambiar(valor.filter((x) => x !== n))}>×</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
