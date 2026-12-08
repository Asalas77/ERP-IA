import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { rutVisible } from '../../formato';
import type { Proveedor } from './tipos';

/** Busca y elige un proveedor por nombre o RUT. */
export function SelectorProveedor({ valor, alCambiar }: { valor: Proveedor | null; alCambiar(p: Proveedor | null): void }) {
  const id = useId();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const resultados = useQuery({
    queryKey: ['proveedores', 'selector', buscar],
    queryFn: async () => (await api.get<Proveedor[]>('/proveedores', { params: { buscar } })).data.slice(0, 8),
    enabled: buscar.length >= 2,
  });

  if (valor) {
    return (
      <div className="campo">
        <span className="etiqueta">Proveedor</span>
        <div className="elegido-linea">
          <strong>{valor.razonSocial}</strong> <span className="tenue chico">{rutVisible(valor.rut)}</span>
          <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)}>Cambiar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>Proveedor</label>
      <input id={id} type="search" placeholder="Nombre o RUT…" value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" />
      {buscar.length >= 2 && (
        <ul className="resultados" role="listbox">
          {resultados.data?.length ? (
            resultados.data.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => { alCambiar(p); setTexto(''); }}>
                  {p.razonSocial} <span className="tenue chico">{rutVisible(p.rut)}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="tenue chico">{resultados.isFetching ? 'Buscando…' : 'Sin resultados: regístralo en Proveedores'}</li>
          )}
        </ul>
      )}
    </div>
  );
}
