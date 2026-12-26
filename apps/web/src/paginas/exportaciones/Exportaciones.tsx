import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { ESTADOS_DOCUMENTO, fechaDia, formatearMoneda } from '../../formato';
import { ESTADOS_COBRO } from '../cobranza/tipos';
import { nombreExportacion, type ExportacionResumen } from './tipos';

/** Facturas de exportación (DTE 110): ventas en dólares o euros a clientes extranjeros, exentas de IVA. */
export default function Exportaciones() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const [estadoCobro, setEstadoCobro] = useState('');
  const lista = useQuery({
    queryKey: ['exportaciones', estadoCobro],
    queryFn: async () => (await api.get<{ datos: ExportacionResumen[] }>('/exportaciones', { params: { estadoCobro: estadoCobro || undefined } })).data.datos,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Exportaciones</h1>
          <p className="tenue">Facturas de exportación en dólares o euros: exentas de IVA, se cobran en su moneda desde Cobranza.</p>
        </div>
        {puede('ventas.crear') && <Link to="/exportaciones/nueva" className="boton primario"><IconoMas tam={16} /> Nueva exportación</Link>}
      </header>

      <section className="tarjeta filtros">
        <select aria-label="Estado de cobro" value={estadoCobro} onChange={(e) => setEstadoCobro(e.target.value)}>
          <option value="">Todas</option>
          <option value="pendiente">Por cobrar</option>
          <option value="pagada">Pagadas</option>
        </select>
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.isLoading ? (
          <p className="cargando tenue">Cargando exportaciones…</p>
        ) : lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">{estadoCobro ? 'No hay exportaciones con ese filtro.' : 'Todavía no hay exportaciones.'}</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Documento</th><th scope="col">Cliente</th><th scope="col" className="numero">Total</th><th scope="col" className="numero solo-escritorio">Saldo</th><th scope="col">Estado</th></tr>
            </thead>
            <tbody>
              {lista.data?.map((x) => {
                const doc = x.documento ? ESTADOS_DOCUMENTO[x.documento.estado] ?? { texto: x.documento.estado, tono: 'neutra' as const } : null;
                const cobro = x.estadoCobro ? ESTADOS_COBRO[x.estadoCobro] : null;
                return (
                  <tr key={x.id} className={`fila-enlace${x.estado === 'anulada' ? ' inactiva' : ''}`} onClick={() => navegar(`/exportaciones/${x.id}`)}>
                    <td>
                      <Link to={`/exportaciones/${x.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{nombreExportacion(x)}</strong></Link>
                      <div className="tenue chico">{fechaDia(x.fecha)} · {x.condicion === 'contado' ? 'Contado' : `Crédito, vence el ${fechaDia(x.vencimiento)}`}</div>
                    </td>
                    <td>{x.cliente.razonSocial}{x.cliente.paisNombre && <div className="tenue chico">{x.cliente.paisNombre}</div>}</td>
                    <td className="numero">{formatearMoneda(x.totalOrigen, x.moneda)}<div className="tenue chico">{formatearPesos(x.total)}</div></td>
                    <td className="numero solo-escritorio">{x.saldoOrigen > 0 ? formatearMoneda(x.saldoOrigen, x.moneda) : <span className="tenue">—</span>}</td>
                    <td>
                      {x.estado === 'anulada' ? (
                        <span className="insignia neutra">Anulada</span>
                      ) : (
                        <>
                          {doc && <span className={`insignia ${doc.tono}`}>{doc.texto}</span>}{' '}
                          {cobro && <span className={`insignia ${cobro.tono}`}>{cobro.texto}</span>}
                        </>
                      )}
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
