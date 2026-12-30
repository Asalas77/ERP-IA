import { useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Relacionados from '../../componentes/Relacionados';
import { cantidad, fechaDia, fechaHora, plural, rutVisible } from '../../formato';
import { useParametros } from '../../parametros';
import { ESTADOS_COMPRA, ESTADOS_DEVOLUCION, nombreCompra, type Devolucion as TDevolucion } from './tipos';

/** Lo que cambia cuando mercadería sale hacia un proveedor o vuelve al anular. */
export async function refrescarDevoluciones(qc: QueryClient) {
  const claves = ['devoluciones-proveedor', 'devolucion-proveedor', 'compra', 'compras', 'despachos', 'despacho', 'libro-guias', 'productos', 'producto', 'kardex', 'lotes', 'series', 'alertas-stock'];
  await Promise.all(claves.map((clave) => qc.invalidateQueries({ queryKey: [clave] })));
}

/** Una devolución a proveedor: qué se devolvió, con qué guía viajó y qué nota de crédito la cubrió. */
export default function Devolucion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const qc = useQueryClient();
  const { devolucionProveedorDias: plazo } = useParametros();
  const consulta = useQuery({ queryKey: ['devolucion-proveedor', id], queryFn: async () => (await api.get<TDevolucion>(`/devoluciones-proveedor/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const d = consulta.data;
  if (!d) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/devoluciones-proveedor">Devoluciones a proveedores</Link></p>
        {consulta.error ? <Aviso tipo="error">{mensajeError(consulta.error)} <button type="button" className="boton secundario chico" onClick={() => void consulta.refetch()}>Reintentar</button></Aviso> : <p className="tenue">Cargando…</p>}
      </div>
    );
  }
  const estado = ESTADOS_DEVOLUCION[d.estado];
  const abierta = d.estado === 'emitida';
  const conNota = d.lineas.some((l) => l.acreditada > 0);
  // Cerrada sin nota ya no tiene pendiente: lo que alcanzó a acreditarse se ve en sus líneas.
  const acreditado = abierta ? d.costo - d.pendiente : d.estado === 'acreditada' ? d.costo : d.lineas.reduce((t, l) => t + Math.round((l.costo * l.acreditada) / l.cantidad), 0);

  const accion = async (ruta: 'cerrar' | 'anular', motivo: string) => {
    setError('');
    setOcupado(true);
    try {
      await api.post(`/devoluciones-proveedor/${d.id}/${ruta}`, { motivo });
      await refrescarDevoluciones(qc);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const cerrar = async () => {
    const motivo = await preguntar({
      titulo: `¿Cerrar la devolución N° ${d.numero} sin nota de crédito?`, etiqueta: 'Motivo', ejemplo: 'El proveedor no la va a emitir', accion: 'Cerrar devolución', peligro: true,
      detalle: `Los ${formatearPesos(d.pendiente)} por acreditar pasan a merma: es una pérdida para la empresa. No se puede deshacer.`,
    });
    if (motivo) await accion('cerrar', motivo);
  };
  const anular = async () => {
    const guia = !d.guia ? '' : d.guia.folio ? ' Su guía queda como anulada en tu libro de guías; al SII no se le informa.' : ' Su guía todavía no tiene folio y no se emitirá.';
    const motivo = await preguntar({
      titulo: `¿Anular la devolución N° ${d.numero}?`, etiqueta: 'Motivo', accion: 'Anular devolución', peligro: true, detalle: `La mercadería vuelve al stock de ${d.sucursal.nombre} y se reversa su asiento.${guia}`,
    });
    if (motivo) await accion('anular', motivo);
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/devoluciones-proveedor">Devoluciones a proveedores</Link></p>
          <h1>Devolución N° {d.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p><Link to={`/proveedores?ver=${d.proveedor.id}`}>{d.proveedor.razonSocial}</Link> <span className="tenue">{rutVisible(d.proveedor.rut)}</span></p>
          <p className="tenue chico">
            {fechaDia(d.fecha)} · Sale de {d.sucursal.nombre} · Registrada por {d.creadoPor} el {fechaHora(d.creadoEn)}
            {d.compra && <> · De la <Link to={`/compras/${d.compra.id}`}>{nombreCompra(d.compra.tipo, d.compra.folio).replace(/^./, (l) => l.toLowerCase())}</Link></>}
          </p>
        </div>
        <div className="acciones-linea">
          {d.asientoId && puede('contabilidad.ver') && <Link to={`/contabilidad/asientos/${d.asientoId}`} className="boton fantasma">Asiento</Link>}
          {abierta && !conNota && puede('compras.editar') && <button type="button" className="boton secundario" disabled={ocupado} onClick={anular}>Anular</button>}
          {abierta && puede('compras.aprobar') && <button type="button" className="boton secundario" disabled={ocupado} onClick={cerrar}>Cerrar sin nota de crédito</button>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {abierta && (d.dias > plazo
        ? <Aviso tipo="practica">Pasaron {plural(d.dias, 'día')} y todavía falta la nota de crédito. Pídesela al proveedor o, si no la va a emitir, cierra la devolución.</Aviso>
        : <Aviso>Cuando llegue la nota de crédito, ábrela en <Link to="/compras">Documentos de proveedores</Link>, elige esta devolución y acéptala.</Aviso>)}
      {d.estado === 'cerrada' && <Aviso>Cerrada sin nota de crédito: lo que faltaba acreditar pasó a merma.{d.motivoCierre ? ` Motivo: ${d.motivoCierre}` : ''}</Aviso>}

      <section className="tarjeta cifras">
        <div><span className="tenue chico">Costo de lo devuelto</span><strong>{formatearPesos(d.costo)}</strong></div>
        <div><span className="tenue chico">Acreditado por el proveedor</span><strong>{formatearPesos(acreditado)}</strong></div>
        <div><span className="tenue chico">Por acreditar</span><strong className={abierta && d.pendiente > 0 ? undefined : 'tenue'}>{formatearPesos(abierta ? d.pendiente : 0)}</strong></div>
      </section>

      <section className="tarjeta">
        <dl className="datos-guia">
          <div><dt>Motivo</dt><dd>{d.motivo}</dd></div>
          <div>
            <dt>Guía de despacho</dt>
            <dd>
              {!d.guia ? 'Sin guía' : (
                <>
                  {puede('pedidos.ver') ? <Link to={`/despachos/${d.guia.despachoId}`}>Guía N° {d.guia.numero}</Link> : `Guía N° ${d.guia.numero}`}
                  {d.guia.folio ? `, folio ${d.guia.folio}` : ''}{' '}
                  {d.guia.estado === 'anulado' ? <span className="insignia neutra">Anulada</span> : !d.guia.folio && <span className="insignia practica">Sin folio todavía</span>}
                </>
              )}
            </dd>
          </div>
          {d.nota && <div><dt>Nota</dt><dd>{d.nota}</dd></div>}
        </dl>
      </section>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Productos</h2>
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Devuelto</th><th scope="col" className="numero">Acreditado</th><th scope="col" className="numero">Costo unitario</th><th scope="col" className="numero">Costo</th></tr></thead>
            <tbody>
              {d.lineas.map((l) => (
                <tr key={l.linea}>
                  <td>
                    {l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div>
                    {l.lotes.length > 0 && <div className="tenue chico">Lotes: {l.lotes.map((x) => `${x.numero} (${x.cantidad.toLocaleString('es-CL')})`).join(', ')}</div>}
                    {l.series.length > 0 && <div className="tenue chico">N° de serie: {l.series.join(', ')}</div>}
                  </td>
                  <td className="numero">{cantidad(l.cantidad, l.producto.unidad)}</td>
                  <td className="numero">{l.acreditada > 0 ? cantidad(l.acreditada, l.producto.unidad) : <span className="tenue">—</span>}</td>
                  <td className="numero">{formatearPesos(Math.round(l.costoUnitario))}</td>
                  <td className="numero">{formatearPesos(l.costo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {d.notasCredito.length > 0 && (
        <section className="tarjeta">
          <h2>Notas de crédito</h2>
          <ul className="lista-simple">
            {d.notasCredito.map((n) => (
              <li key={n.id}>
                <span><Link to={`/compras/${n.id}`}>{nombreCompra('nota_credito', n.folio)}</Link> <span className="tenue chico">{fechaDia(n.fecha)} · {ESTADOS_COMPRA[n.estado]?.texto ?? n.estado}</span></span>
                <span>{formatearPesos(n.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Relacionados tipo="devolucion_proveedor" documento={d} />
    </div>
  );
}
