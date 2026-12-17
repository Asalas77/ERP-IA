import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import type { Producto, TipoProducto } from '../../tipos';
import { porcentaje } from './tipos';

/**
 * Barra del % que pesa una línea en el costo: una sola serie en el color de acento sobre una pista gris, con el
 * porcentaje escrito al lado (la barra no es la única señal).
 */
export function BarraCosto({ pct, etiqueta }: { pct: number | null; etiqueta: string }) {
  const ancho = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div className="barra-costo" title={`${etiqueta}: ${porcentaje(pct)} del costo`}>
      <svg width="100%" height={12} aria-hidden="true">
        <rect x={0} y={2} width="100%" height={8} rx={4} className="barra-costo-pista" />
        {ancho > 0 && <rect x={0} y={2} width={`${Math.max(2, ancho)}%`} height={8} rx={4} className="barra-costo-valor" />}
      </svg>
      <span>{porcentaje(pct)}</span>
    </div>
  );
}

/**
 * Busca un producto para usarlo como insumo o como producto de una receta. A diferencia de SelectorProducto, devuelve
 * el producto completo (unidad, costo promedio y si tiene receta), que el editor necesita para calcular en vivo.
 */
export function BuscadorProducto({
  etiqueta,
  alElegir,
  tipos,
  excluir = [],
  autoFocus,
}: {
  etiqueta: string;
  alElegir(p: Producto): void;
  tipos: TipoProducto[];
  excluir?: string[];
  autoFocus?: boolean;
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
  const opciones = (resultados.data ?? []).filter((p) => tipos.includes(p.tipo) && p.activo && !excluir.includes(p.id));

  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>{etiqueta}</label>
      <input id={id} type="search" placeholder="Escribe para buscar…" value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" autoFocus={autoFocus} />
      {buscar.length >= 2 && (
        <ul className="resultados" role="listbox" aria-label={`Resultados de ${etiqueta.toLowerCase()}`}>
          {opciones.length ? (
            opciones.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => { alElegir(p); setTexto(''); setBuscar(''); }}>
                  {p.nombre} <span className="tenue chico">{p.sku}{p.conReceta ? ' · con receta' : ''}</span>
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
