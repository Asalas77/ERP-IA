import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad as textoCantidad, fechaDia, fechaHora } from '../../formato';
import { ESTADOS_COMPRA, ESTADOS_ORDEN, identificacionProveedor, nombreCompra, type OrdenDetalle } from './tipos';

/** Una orden de compra: aprobarla, recibirla en bodega (completa o por partes) y ver sus facturas. */
export default function Orden() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const consulta = useQuery({ queryKey: ['orden-compra', id], queryFn: async () => (await api.get<OrdenDetalle>(`/ordenes-compra/${id}`)).data });
  const [error, setError] = useState('');
  const [recibiendo, setRecibiendo] = useState(false);
  const o = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!o) return <div className="pagina tenue">Cargando…</div>;
  const estado = ESTADOS_ORDEN[o.estado] ?? { texto: o.estado, tono: 'neutra' as const };
  const abierta = ['aprobada', 'recibida_parcial'].includes(o.estado);

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['orden-compra', id] });
    await qc.invalidateQueries({ queryKey: ['ordenes-compra'] });
  };
  const accion = async (ruta: string, confirmar?: string) => {
    if (confirmar && !window.confirm(confirmar)) return;
    setError('');
    try {
      await api.post(`/ordenes-compra/${o.id}/${ruta}`);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to="/ordenes-compra" className="tenue chico">← Órdenes de compra</Link>
          <h1>Orden de compra N° {o.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">
            {o.proveedor.razonSocial} · {identificacionProveedor(o.proveedor)} · Se recibe en {o.sucursal.nombre}
            {o.fechaEntrega ? ` · Entrega esperada el ${fechaDia(o.fechaEntrega)}` : ''}
          </p>
          <p className="tenue chico">
            Creada por {o.creadaPor} el {fechaHora(o.creadaEn)}{o.aprobadaPor && o.aprobadaEn ? ` · Aprobada por ${o.aprobadaPor} el ${fechaHora(o.aprobadaEn)}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {o.estado === 'por_aprobar' && puede('compras.aprobar') && <button className="boton primario" onClick={() => accion('aprobar')}>Aprobar</button>}
          {['por_aprobar', 'aprobada'].includes(o.estado) && !o.recepciones.length && puede('compras.editar') && (
            <button className="boton secundario" onClick={() => accion('anular', `¿Anular la orden N° ${o.numero}?`)}>Anular</button>
          )}
          {o.estado === 'recibida_parcial' && puede('compras.editar') && (
            <button className="boton secundario" onClick={() => accion('cerrar', 'Lo que falta por recibir ya no llegará. ¿Cerrar la orden?')}>Cerrar con lo recibido</button>
          )}
          {abierta && puede('stock.ajustar') && !recibiendo && <button className="boton primario" onClick={() => setRecibiendo(true)}>Recibir mercadería</button>}
          <button className="boton fantasma" onClick={() => window.print()}>Imprimir</button>
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {o.estado === 'por_aprobar' && <Aviso tipo="practica">Espera aprobación: no se puede recibir mercadería contra ella hasta que se apruebe.</Aviso>}

      {recibiendo && <FormRecepcion orden={o} alCancelar={() => setRecibiendo(false)} alListo={async () => { setRecibiendo(false); await refrescar(); }} />}

      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead><tr><th>Producto</th><th className="numero">Pedido</th><th className="numero">Recibido</th><th className="numero">Costo neto</th><th className="numero">Total</th></tr></thead>
          <tbody>
            {o.lineas.map((l) => (
              <tr key={l.linea}>
                <td><strong>{l.descripcion}</strong><div className="tenue chico">{l.sku}</div></td>
                <td className="numero">{textoCantidad(l.cantidad, l.unidad)}</td>
                <td className="numero">{l.recibida >= l.cantidad ? <span className="insignia exito">{l.recibida}</span> : l.recibida || '—'}</td>
                <td className="numero">{formatearPesos(l.costoUnitario)}</td>
                <td className="numero">{formatearPesos(Math.round(l.cantidad * l.costoUnitario))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totales"><dt><strong>Neto</strong></dt><dd><strong>{formatearPesos(o.neto)}</strong></dd><dt>IVA</dt><dd>{formatearPesos(Math.round(o.neto * 0.19))}</dd></dl>
      </section>
      {o.nota && <p className="tenue">Nota: {o.nota}</p>}

      {(o.recepciones.length > 0 || o.documentos.length > 0) && (
        <section className="tarjeta">
          <h2>Recepciones y documentos</h2>
          <ul className="lista-simple">
            {o.recepciones.map((r) => (
              <li key={r.id}>Recepción N° {r.numero} · {fechaHora(r.recibidaEn)} · {r.recibidaPor}{r.documento ? ` · ${r.documento}` : ''}</li>
            ))}
            {o.documentos.map((d) => (
              <li key={d.id}><Link to={`/compras/${d.id}`}>{nombreCompra(d.tipo, d.folio)}</Link> · {formatearPesos(d.total)} · {ESTADOS_COMPRA[d.estado ?? '']?.texto ?? d.estado}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function FormRecepcion({ orden, alCancelar, alListo }: { orden: OrdenDetalle; alCancelar(): void; alListo(): Promise<void> }) {
  const pendientes = orden.lineas.filter((l) => l.recibida < l.cantidad);
  const [cantidades, setCantidades] = useState<Record<string, string>>(Object.fromEntries(pendientes.map((l) => [l.productoId, String(l.cantidad - l.recibida)])));
  const [documento, setDocumento] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const lineas = pendientes.map((l) => ({ productoId: l.productoId, cantidad: Number(cantidades[l.productoId]) || 0 })).filter((l) => l.cantidad > 0);
    if (!lineas.length) return setError('Indica al menos una cantidad recibida');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/ordenes-compra/${orden.id}/recepciones`, { documento: documento.trim() || undefined, lineas });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta no-imprimir">
      <h2>Recibir mercadería</h2>
      <p className="tenue">Cuenta lo que llegó. Entra al stock ahora, al costo de la orden; si después la factura trae otro costo, el cruce lo muestra.</p>
      <form className="formulario" onSubmit={enviar}>
        <table className="tabla">
          <thead><tr><th>Producto</th><th className="numero">Falta</th><th className="numero">Llegó</th></tr></thead>
          <tbody>
            {pendientes.map((l) => (
              <tr key={l.productoId}>
                <td>{l.descripcion}</td>
                <td className="numero">{l.cantidad - l.recibida}</td>
                <td className="numero">
                  <input type="number" min={0} step="any" className="corto" aria-label={`Cantidad recibida de ${l.descripcion}`} value={cantidades[l.productoId] ?? ''} onChange={(e) => setCantidades({ ...cantidades, [l.productoId]: e.target.value })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Campo etiqueta="Guía de despacho u otro documento (opcional)" valor={documento} alCambiar={setDocumento} maxLength={60} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar recepción</button>
        </div>
      </form>
    </section>
  );
}
