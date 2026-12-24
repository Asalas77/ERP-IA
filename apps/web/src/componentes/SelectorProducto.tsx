import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Producto, TipoProducto } from '../tipos';

/** Busca y elige un producto (para el envase de un retornable o el producto base de un pack). */
export function SelectorProducto({
  etiqueta,
  valor,
  alCambiar,
  tipos,
  excluirId,
  deshabilitado,
}: {
  etiqueta: string;
  valor: { id: string; nombre: string | null } | null;
  alCambiar(p: { id: string; nombre: string; codigoImpuestoAdicional: number | null; controlSeries: boolean } | null): void;
  tipos: TipoProducto[];
  excluirId?: string;
  deshabilitado?: boolean;
}) {
  const id = useId();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const resultados = useQuery({
    queryKey: ['productos', 'selector', buscar],
    queryFn: async () => (await api.get<{ datos: Producto[] }>('/productos', { params: { buscar, limite: 8 } })).data.datos,
    enabled: buscar.length >= 2,
  });
  const opciones = (resultados.data ?? []).filter((p) => tipos.includes(p.tipo) && p.id !== excluirId);

  if (valor) {
    return (
      <div className="campo">
        <span className="etiqueta">{etiqueta}</span>
        <div className="elegido-linea">
          <strong>{valor.nombre ?? 'Producto'}</strong>
          {!deshabilitado && <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)}>Cambiar</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>{etiqueta}</label>
      <input id={id} type="search" placeholder="Escribe para buscar…" value={texto} onChange={(e) => setTexto(e.target.value)} disabled={deshabilitado} autoComplete="off" />
      {buscar.length >= 2 && (
        <ul className="resultados" role="listbox">
          {opciones.length ? (
            opciones.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => { alCambiar({ id: p.id, nombre: p.nombre, codigoImpuestoAdicional: p.codigoImpuestoAdicional, controlSeries: !!p.controlSeries }); setTexto(''); }}>
                  {p.nombre} <span className="tenue chico">{p.sku}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="tenue chico">{resultados.isFetching ? 'Buscando…' : 'Sin resultados'}</li>
          )}
        </ul>
      )}
    </div>
  );
}
