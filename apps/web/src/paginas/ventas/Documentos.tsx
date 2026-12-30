import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { BotonCorreo, NotaCorreo } from '../../componentes/Correos';
import { BotonRelacionados } from '../../componentes/Relacionados';
import { ESTADOS_DOCUMENTO, fechaHora, NOMBRES_DTE, nombreDocumento } from '../../formato';
import type { Documento } from '../../tipos';

const POR_PAGINA = 50;

/** Boletas, facturas, guías de despacho y notas de crédito emitidas, con su estado en el SII. */
export default function Documentos() {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const [estado, setEstado] = useState('');
  const [tipo, setTipo] = useState('');
  const [desde, setDesde] = useState(0);
  const [error, setError] = useState('');
  const lista = useQuery({
    queryKey: ['documentos', estado, tipo, desde],
    queryFn: async () =>
      (await api.get<{ datos: Documento[]; total: number }>('/documentos', { params: { estado: estado || undefined, tipoDte: tipo || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const accion = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['documentos'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const total = lista.data?.total ?? 0;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Documentos tributarios</h1>
        <p className="tenue">Se envían al SII en lotes y su estado se actualiza solo cada pocos minutos.</p>
        <NotaCorreo que="las facturas" />
      </header>
      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => { setEstado(e.target.value); setDesde(0); }}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_DOCUMENTO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <select aria-label="Tipo" value={tipo} onChange={(e) => { setTipo(e.target.value); setDesde(0); }}>
          <option value="">Todos los tipos</option>
          {Object.entries(NOMBRES_DTE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </section>
      {(error || lista.error) && <Aviso tipo="error">{error || mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.data && total === 0 ? (
          <p className="vacio tenue">No hay documentos{estado || tipo ? ' con esos filtros' : ' todavía'}.</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Documento</th><th scope="col" className="solo-escritorio">Origen</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th><th /></tr>
            </thead>
            <tbody>
              {lista.data?.datos.map((d) => {
                const e = ESTADOS_DOCUMENTO[d.estado] ?? { texto: d.estado, tono: 'neutra' };
                return (
                  <tr key={d.id}>
                    <td>
                      <strong>{nombreDocumento(d.tipoDte, d.folio)}</strong>
                      <div className="tenue chico">{fechaHora(d.creadoEn)}{d.cliente ? ` · ${d.cliente}` : ''}</div>
                    </td>
                    <td className="solo-escritorio tenue">{d.despacho ? (
                      puede('pedidos.ver') ? <Link to={`/despachos/${d.despacho.id}`}>Guía N° {d.despacho.numero}</Link> : `Guía N° ${d.despacho.numero}`
                    ) : d.ventaNumero ? `Venta N° ${d.ventaNumero}` : d.devolucionId ? 'Devolución' : '—'}</td>
                    <td className="numero">{formatearPesos(d.montoTotal)}</td>
                    <td>
                      <span className={`insignia ${e.tono}`}>{e.texto}</span>
                      {d.despacho?.anulado && d.estado !== 'anulado' && <div className="tenue chico">Guía anulada</div>}
                      {(d.ultimoError && d.estado === 'por_emitir') || d.glosaSii ? <div className="tenue chico">{d.estado === 'por_emitir' ? d.ultimoError : d.glosaSii}</div> : null}
                    </td>
                    <td className="numero">
                      <div className="acciones-fila">
                        <BotonRelacionados tipo="documento" id={d.id} />
                        {d.folio ? (
                          <button className="boton fantasma chico" onClick={() => accion(() => abrirPdf(d.id))}>PDF</button>
                        ) : d.estado !== 'anulado' && (
                          <button className="boton secundario chico" onClick={() => accion(() => api.post(`/documentos/${d.id}/reintentar`))}>Reintentar</button>
                        )}
                        {!!d.folio && !['anulado', 'rechazado'].includes(d.estado) && <BotonCorreo tipo="documento" id={d.id} nombre={nombreDocumento(d.tipoDte, d.folio)} clase="fantasma chico" texto="Correo" />}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      {total > POR_PAGINA && (
        <div className="paginacion">
          <span className="tenue">{desde + 1}–{Math.min(desde + POR_PAGINA, total)} de {total}</span>
          <button className="boton secundario chico" disabled={desde === 0} onClick={() => setDesde(desde - POR_PAGINA)}>Anterior</button>
          <button className="boton secundario chico" disabled={desde + POR_PAGINA >= total} onClick={() => setDesde(desde + POR_PAGINA)}>Siguiente</button>
        </div>
      )}
    </div>
  );
}
