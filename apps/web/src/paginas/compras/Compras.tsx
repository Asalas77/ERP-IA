import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, fechaHora, plural } from '../../formato';
import { ESTADOS_COMPRA, nombreCompra, type Compra, type ResumenCompras } from './tipos';

/**
 * Bandeja de documentos de proveedores. Las facturas electrónicas llegan solas desde el SII; aquí se revisan,
 * se clasifican (mercadería o gasto) y se aceptan o reclaman dentro de los 8 días que da la ley.
 */
export default function Compras() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [estado, setEstado] = useState('por_revisar');
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [trayendo, setTrayendo] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);

  const resumen = useQuery({ queryKey: ['compras', 'resumen'], queryFn: async () => (await api.get<ResumenCompras>('/compras/resumen')).data });
  const lista = useQuery({
    queryKey: ['compras', estado, buscar],
    queryFn: async () => (await api.get<Compra[]>('/compras', { params: { estado: estado || undefined, buscar: buscar || undefined, limite: 100 } })).data,
    placeholderData: keepPreviousData,
  });

  const traer = async () => {
    setError('');
    setAviso('');
    setTrayendo(true);
    try {
      const { data } = await api.post<{ revisados: number; nuevos: number; actualizados: number }>('/compras/sincronizar');
      setAviso(data.nuevos ? `Llegaron ${plural(data.nuevos, 'documento nuevo', 'documentos nuevos')} del SII.` : 'No hay documentos nuevos en el SII.');
      await qc.invalidateQueries({ queryKey: ['compras'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setTrayendo(false);
    }
  };

  const r = resumen.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Compras</h1>
          <p className="tenue">
            Facturas, boletas y notas de tus proveedores.
            {r?.sincronizadoEn ? ` Última revisión en el SII: ${fechaHora(r.sincronizadoEn)}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {puede('compras.editar') && r?.facturacionActiva && (
            <button className="boton secundario" onClick={traer} disabled={trayendo}>{trayendo ? 'Consultando el SII…' : 'Traer del SII'}</button>
          )}
          {puede('compras.editar') && (
            <Link to="/compras/nueva" className="boton primario"><IconoMas tam={16} /> Registrar documento</Link>
          )}
        </div>
      </header>

      {r && !r.facturacionActiva && (
        <Aviso tipo="info">
          Conecta la <Link to="/configuracion/facturacion">facturación electrónica</Link> para recibir automáticamente las facturas de tus proveedores. Mientras, puedes registrarlas a mano.
        </Aviso>
      )}
      {r && r.plazoPronto > 0 && (
        <Aviso tipo="practica">
          {plural(r.plazoPronto, 'documento vence', 'documentos vencen')} su plazo de reclamo en 2 días o menos. Pasado el plazo, el SII los da por aceptados.
        </Aviso>
      )}
      {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
      {(error || lista.error) && <Aviso tipo="error">{error || mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos</option>
          {Object.entries(ESTADOS_COMPRA).map(([k, v]) => (
            <option key={k} value={k}>{v.texto}{k === 'por_revisar' && r ? ` (${r.porRevisar})` : ''}</option>
          ))}
        </select>
        <input type="search" placeholder="Buscar por proveedor, RUT o folio…" aria-label="Buscar documentos" value={texto} onChange={(e) => setTexto(e.target.value)} />
      </section>

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">
            {estado === 'por_revisar' && !buscar ? 'No hay documentos por revisar. ¡Al día!' : 'No hay documentos con esos filtros.'}
          </p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Documento</th><th scope="col">Proveedor</th><th scope="col" className="numero">Total</th><th scope="col" className="numero solo-escritorio">Saldo</th><th scope="col">Estado</th></tr>
            </thead>
            <tbody>
              {lista.data?.map((c) => {
                const e = ESTADOS_COMPRA[c.estado] ?? { texto: c.estado, tono: 'neutra' };
                const plazo = c.estado === 'por_revisar' && c.plazoReclamo && c.estadoSii === 'pendiente' ? c.plazoReclamo : null;
                return (
                  <tr key={c.id} className="fila-enlace" onClick={() => navegar(`/compras/${c.id}`)}>
                    <td>
                      <Link to={`/compras/${c.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{nombreCompra(c.tipo, c.folio)}</strong></Link>
                      <div className="tenue chico">{fechaDia(c.fechaEmision)}{c.origen === 'api_sii' ? ' · SII' : ''}</div>
                    </td>
                    <td>{c.proveedor?.razonSocial}</td>
                    <td className="numero">{formatearPesos(c.tipo === 'nota_credito' ? -c.total : c.total)}</td>
                    <td className="numero solo-escritorio">{c.saldo ? formatearPesos(c.saldo) : '—'}</td>
                    <td>
                      <span className={`insignia ${e.tono}`}>{e.texto}</span>
                      {plazo && <div className="tenue chico">Reclamo hasta {fechaDia(plazo)}</div>}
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
