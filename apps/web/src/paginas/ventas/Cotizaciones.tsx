import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import type { CotizacionResumen } from '../../tipos';

export const ESTADOS_COTIZACION: Record<string, { texto: string; tono: 'exito' | 'neutra' | 'practica' | 'peligro' }> = {
  vigente: { texto: 'Vigente', tono: 'practica' },
  vendida: { texto: 'Vendida', tono: 'exito' },
  pedida: { texto: 'En un pedido', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

/** Cotizaciones hechas en el mesón, para revisarlas, imprimirlas o anularlas. Se venden desde el POS. */
export default function Cotizaciones() {
  const [estado, setEstado] = useState('');
  const [buscar, setBuscar] = useState('');
  const lista = useQuery({
    queryKey: ['cotizaciones', estado, buscar],
    queryFn: async () => (await api.get<CotizacionResumen[]>('/cotizaciones', { params: { estado: estado || undefined, buscar: buscar.trim() || undefined, limite: 100 } })).data,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Cotizaciones</h1>
        <p className="tenue">Se hacen en el punto de venta y se venden ahí mismo o en un pedido, con los precios del día en que se cotizó.</p>
      </header>
      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_COTIZACION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <input aria-label="Buscar por cliente" placeholder="Buscar por cliente" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
      </section>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">No hay cotizaciones{estado || buscar ? ' con esos filtros' : ' todavía'}.</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Cotización</th><th scope="col" className="solo-escritorio">Cliente</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th></tr>
            </thead>
            <tbody>
              {lista.data?.map((c) => {
                const e = c.estado === 'vigente' && c.vencida ? { texto: 'Vencida', tono: 'peligro' as const } : ESTADOS_COTIZACION[c.estado];
                return (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/cotizaciones/${c.id}`}><strong>N° {c.numero}</strong></Link>
                      <div className="tenue chico">{fechaHora(c.creadaEn)} · {c.vendedor}</div>
                    </td>
                    <td className="solo-escritorio">{c.cliente ?? <span className="tenue">Sin cliente</span>}</td>
                    <td className="numero">{formatearPesos(c.total)}</td>
                    <td>
                      <span className={`insignia ${e.tono}`}>{e.texto}</span>
                      {c.estado === 'vigente' && !c.vencida && <div className="tenue chico">hasta el {fechaDia(c.validaHasta)}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
