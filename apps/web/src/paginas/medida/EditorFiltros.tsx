import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { IconoMas } from '../../componentes/Iconos';
import { textoOperador, type CampoCatalogo, type ConjuntoCatalogo, type Definicion, type Filtro, type Operador } from './tipos';

const MAX_FILTROS = 12;

export default function EditorFiltros({ conjunto, definicion, alCambiar }: { conjunto: ConjuntoCatalogo; definicion: Definicion; alCambiar(filtros: Filtro[]): void }) {
  const { filtros } = definicion;
  const campos = [...conjunto.dimensiones.filter((c) => c.operadores.length), ...conjunto.filtros];
  const medidas = definicion.dimensiones.length ? conjunto.medidas : [];
  const buscar = (clave: string) => [...campos, ...conjunto.medidas].find((c) => c.clave === clave);
  const reemplazar = (i: number, f: Filtro) => alCambiar(filtros.map((x, j) => (j === i ? f : x)));
  const nuevo = (c: CampoCatalogo): Filtro => ({ campo: c.clave, operador: c.operadores[0], ...(c.tipo === 'booleano' ? { valor: true } : c.porDefecto ? { valor: c.porDefecto } : {}) });

  return (
    <fieldset className="sin-borde medida-filtros">
      <legend>Solo contar…</legend>
      {filtros.map((f, i) => {
        const campo = buscar(f.campo);
        return (
          // Al agregar o quitar uno se vuelven a armar: cada campo conserva lo que se escribió en él.
          <div key={`${filtros.length}-${i}-${f.campo}-${f.operador}`} className="medida-filtro">
            <div className="medida-filtro-campo">
              <select aria-label={`Filtro ${i + 1}: qué se filtra`} value={f.campo} onChange={(e) => reemplazar(i, nuevo(buscar(e.target.value)!))}>
                {!campo && <option value={f.campo}>Un dato que no puedes ver</option>}
                {campos.map((c) => <option key={c.clave} value={c.clave}>{c.nombre}</option>)}
                {medidas.length > 0 && <optgroup label="Mostrar solo filas con…">{medidas.map((c) => <option key={c.clave} value={c.clave}>{c.nombre}</option>)}</optgroup>}
              </select>
              <button type="button" className="boton fantasma chico" aria-label={`Quitar el filtro ${campo?.nombre ?? i + 1}`} onClick={() => alCambiar(filtros.filter((_, j) => j !== i))}>Quitar</button>
            </div>
            {campo && (
              <>
                {campo.operadores.length > 1 && (
                  <select aria-label={`Filtro ${i + 1}: condición`} value={f.operador} onChange={(e) => reemplazar(i, { campo: f.campo, operador: e.target.value as Operador })}>
                    {campo.operadores.map((o) => <option key={o} value={o}>{textoOperador(o, campo.tipo)}</option>)}
                  </select>
                )}
                <ValorFiltro conjunto={conjunto.clave} campo={campo} filtro={f} alCambiar={(valor) => reemplazar(i, { ...f, valor })} />
              </>
            )}
          </div>
        );
      })}
      {filtros.length < MAX_FILTROS && (
        <button type="button" className="boton secundario chico" onClick={() => alCambiar([...filtros, nuevo(campos[0])])}><IconoMas tam={14} /> Agregar filtro</button>
      )}
    </fieldset>
  );
}

function ValorFiltro({ conjunto, campo, filtro, alCambiar }: { conjunto: string; campo: CampoCatalogo; filtro: Filtro; alCambiar(valor: Filtro['valor']): void }) {
  const { operador, valor } = filtro;
  const etiqueta = `${campo.nombre} ${textoOperador(operador, campo.tipo)}`;
  if (operador === 'vacio' || operador === 'no_vacio') return null;
  const lista = (Array.isArray(valor) ? valor : valor === undefined ? [] : [valor]) as (string | number)[];

  if (campo.tipo === 'booleano') {
    return (
      <select aria-label={etiqueta} value={String(valor)} onChange={(e) => alCambiar(e.target.value === 'true')}>
        <option value="true">Sí</option>
        <option value="false">No</option>
      </select>
    );
  }
  if (campo.valores && operador === 'en') {
    return (
      <div className="medida-casillas" role="group" aria-label={etiqueta}>
        {Object.entries(campo.valores).map(([k, nombre]) => (
          <label key={k} className="casilla">
            <input type="checkbox" checked={lista.includes(k)} onChange={(e) => alCambiar(e.target.checked ? [...lista, k] : lista.filter((x) => x !== k))} /> {nombre}
          </label>
        ))}
      </div>
    );
  }
  if (campo.esEntidad && operador !== 'contiene') return <SelectorOpciones conjunto={conjunto} campo={campo} elegidos={lista.map(String)} varios={operador === 'en'} alCambiar={alCambiar} />;
  if (operador === 'en') return <Escrito etiqueta={`${etiqueta} (separados por coma)`} tipo="text" valor={lista.join(', ')} alCambiar={(t) => alCambiar(t.split(',').map((x) => x.trim()).filter(Boolean))} />;

  const uno = (v: string | number | undefined, i: number, cambiar: (v: string | number) => void) => {
    const nombre = operador === 'entre' ? `${etiqueta}: ${i ? 'hasta' : 'desde'}` : etiqueta;
    return campo.valores ? (
      <select key={i} aria-label={nombre} value={v ?? ''} onChange={(e) => cambiar(e.target.value)}>
        <option value="" disabled>Elige…</option>
        {Object.entries(campo.valores).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
      </select>
    ) : (
      <Escrito
        key={i} etiqueta={nombre} tipo={campo.tipo === 'fecha' ? 'date' : campo.tipo === 'texto' ? 'text' : 'number'} valor={v === undefined ? '' : String(v)}
        alCambiar={(t) => cambiar(t === '' || campo.tipo === 'texto' || campo.tipo === 'fecha' ? t : Number(t))}
      />
    );
  };
  if (operador !== 'entre') return uno(lista[0], 0, alCambiar);
  return (
    <div className="medida-entre">
      {uno(lista[0], 0, (v) => alCambiar([v, lista[1] ?? '']))}
      <span className="tenue chico">y</span>
      {uno(lista[1], 1, (v) => alCambiar([lista[0] ?? '', v]))}
    </div>
  );
}

/** Conserva lo que se escribe tal cual («1.», «a,») y avisa el valor limpio. */
function Escrito({ etiqueta, tipo, valor, alCambiar }: { etiqueta: string; tipo: string; valor: string; alCambiar(t: string): void }) {
  const [texto, setTexto] = useState(valor);
  return <input type={tipo} step={tipo === 'number' ? 'any' : undefined} aria-label={etiqueta} value={texto} maxLength={200} onChange={(e) => { setTexto(e.target.value); alCambiar(e.target.value); }} />;
}

/** Busca productos, clientes, cuentas… por una parte de su nombre. */
function SelectorOpciones({ conjunto, campo, elegidos, varios, alCambiar }: { conjunto: string; campo: CampoCatalogo; elegidos: string[]; varios: boolean; alCambiar(v: string | string[] | undefined): void }) {
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [abierto, setAbierto] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const pedir = async (params: Record<string, string>) => (await api.get<{ id: string; nombre: string }[]>('/reportes/medida/opciones', { params: { conjunto, campo: campo.clave, ...params } })).data;
  // Un filtro puede guardar un id o, si lo escribió el asistente, un nombre.
  const ids = elegidos.filter((x) => /^[0-9a-f-]{36}$/i.test(x)).sort();
  const nombres = useQuery({ queryKey: ['medida', 'nombres', campo.clave, ids], queryFn: () => pedir({ ids: ids.join(',') }), enabled: ids.length > 0, placeholderData: keepPreviousData });
  const opciones = useQuery({ queryKey: ['medida', 'opciones', conjunto, campo.clave, buscar], queryFn: () => pedir({ buscar }), enabled: abierto, placeholderData: keepPreviousData });
  const nombreDe = (x: string) => (ids.includes(x) ? (nombres.data?.find((n) => n.id === x)?.nombre ?? (nombres.isFetching ? '…' : 'Ya no existe')) : x);
  const quitar = (x: string) => alCambiar(varios && elegidos.length > 1 ? elegidos.filter((y) => y !== x) : undefined);
  const elegir = (id: string) => {
    alCambiar(varios ? [...elegidos, id] : id);
    setTexto('');
    setAbierto(false);
  };

  return (
    <div className="selector-producto" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setAbierto(false)} onKeyDown={(e) => e.key === 'Escape' && setAbierto(false)}>
      {elegidos.length > 0 && (
        <ul className="etiquetas">
          {elegidos.map((x) => <li key={x}>{nombreDe(x)} <button type="button" className="medida-quitar" aria-label={`Quitar ${nombreDe(x)}`} onClick={() => quitar(x)}>×</button></li>)}
        </ul>
      )}
      {(varios || !elegidos.length) && (
        <input type="search" aria-label={`Buscar ${campo.nombre.toLowerCase()}`} placeholder="Escribe para buscar…" value={texto} autoComplete="off" onFocus={() => setAbierto(true)} onChange={(e) => { setTexto(e.target.value); setAbierto(true); }} />
      )}
      {abierto && (
        <ul className="resultados medida-opciones">
          {opciones.error && <li className="texto-peligro chico">{mensajeError(opciones.error)}</li>}
          {opciones.data?.filter((o) => !elegidos.includes(o.id)).map((o) => <li key={o.id}><button type="button" onClick={() => elegir(o.id)}>{o.nombre}</button></li>)}
          {opciones.data?.length === 0 && <li className="tenue chico">Nada coincide</li>}
        </ul>
      )}
    </div>
  );
}
