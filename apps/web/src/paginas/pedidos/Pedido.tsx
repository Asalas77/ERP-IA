import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import CamposPropios from '../../componentes/CamposPropios';
import { Aviso } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { useConfirmar } from '../../componentes/Confirmar';
import { useRehacer } from '../../componentes/EdicionSimultanea';
import { fechaDia, fechaHora, rutVisible } from '../../formato';
import { AprobacionDeFicha } from '../aprobaciones/piezas';
import { enCurso } from '../aprobaciones/tipos';
import AnticiposPedido from './AnticiposPedido';
import { refrescarVenta } from './comun';
import DetallePedido from './DetallePedido';
import EditorPedido from './EditorPedido';
import { ESTADOS_PEDIDO, type PedidoDetalle } from './tipos';

/** Un pedido de venta: escribirlo, confirmarlo, entregarlo y facturarlo. */
export default function Pedido() {
  const { id } = useParams();
  if (id) return <Existente key={id} id={id} />;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/pedidos">Pedidos</Link></p>
        <h1>Nuevo pedido</h1>
      </header>
      <EditorPedido key="nuevo" />
    </div>
  );
}

function Existente({ id }: { id: string }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const { confirmar, preguntar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['pedido', id], queryFn: async () => (await api.get<PedidoDetalle>(`/pedidos/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const p = consulta.data;
  if (!p) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/pedidos">Pedidos</Link></p>
        {consulta.error ? <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso> : <p className="tenue">Cargando…</p>}
      </div>
    );
  }
  const estado = ESTADOS_PEDIDO[p.estado];
  const conEntregas = p.lineas.some((l) => l.despachada > 0 || l.facturada > 0);
  // Mientras se aprueba su confirmación sigue en borrador, pero ya no se cambia.
  const esperaAprobacion = p.estado === 'borrador' && enCurso(p.aprobacion);
  const editable = p.estado === 'borrador' && !esperaAprobacion && puede('pedidos.crear');

  const accion = async (ruta: 'anular' | 'cerrar', cuerpo: { motivo?: string }) => {
    setError('');
    setOcupado(true);
    try {
      qc.setQueryData(['pedido', id], (await api.post<PedidoDetalle>(`/pedidos/${id}/${ruta}`, cuerpo)).data);
      await refrescarVenta(qc);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const anular = async () => {
    const titulo = `¿Anular el pedido N° ${p.numero}?`;
    const detalle = p.cotizacion ? `La cotización N° ${p.cotizacion.numero} vuelve a quedar vigente.` : undefined;
    if (p.estado === 'borrador') {
      if (await confirmar({ titulo, detalle, accion: 'Anular pedido', peligro: true })) await accion('anular', {});
      return;
    }
    const motivo = await preguntar({ titulo, detalle: detalle ?? 'Su mercadería deja de estar comprometida.', etiqueta: 'Motivo', accion: 'Anular pedido', peligro: true });
    if (motivo) await accion('anular', { motivo });
  };
  const cerrar = async () => {
    const motivo = await preguntar({
      titulo: `¿Cerrar el pedido N° ${p.numero}?`, detalle: 'Lo que falta ya no se entregará y deja de estar comprometido. Lo entregado con guía todavía se puede facturar.', etiqueta: 'Motivo', accion: 'Cerrar pedido', peligro: true,
    });
    if (motivo) await accion('cerrar', { motivo });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/pedidos">Pedidos</Link></p>
          <h1>Pedido N° {p.numero} <span className={`insignia ${estado.tono}`}>{esperaAprobacion ? 'Por aprobar' : estado.texto}</span>{p.atrasado && <> <span className="insignia peligro">Atrasado</span></>}</h1>
          {!editable && (
            <p>
              {p.cliente.razonSocial} <span className="tenue">{rutVisible(p.cliente.rut)}</span>
              <span className="tenue"> · {p.condicion === 'credito' ? 'Crédito' : 'Contado'} · Sale de {p.sucursal}{p.fechaEntrega ? ` · Entrega el ${fechaDia(p.fechaEntrega)}` : ''}{p.ordenCliente ? ` · Orden de compra ${p.ordenCliente}` : ''}</span>
            </p>
          )}
          <p className="tenue chico">
            Creado por {p.vendedor} el {fechaHora(p.creadoEn)}
            {p.cotizacion && <> desde la <Link to={`/cotizaciones/${p.cotizacion.id}`}>cotización N° {p.cotizacion.numero}</Link></>}
            {p.confirmacion && ` · Confirmado por ${p.confirmacion.por ?? 'el sistema'} el ${fechaHora(p.confirmacion.en)}`}
          </p>
        </div>
        {puede('pedidos.crear') && (
          <div className="acciones-linea">
            {(p.estado === 'borrador' || (p.estado === 'confirmado' && !conEntregas)) && <button type="button" className="boton secundario" disabled={ocupado} onClick={anular}>Anular</button>}
            {p.estado === 'confirmado' && conEntregas && <button type="button" className="boton secundario" disabled={ocupado} onClick={cerrar}>Cerrar pedido</button>}
          </div>
        )}
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {p.cierre?.motivo && <Aviso>Cerrado por {p.cierre.por} el {fechaHora(p.cierre.en)}: {p.cierre.motivo}</Aviso>}
      {p.anulacion && <Aviso>Anulado por {p.anulacion.por} el {fechaHora(p.anulacion.en)}{p.anulacion.motivo ? `: ${p.anulacion.motivo}` : '.'}</Aviso>}
      {p.aprobacion && <AprobacionDeFicha aprobacion={p.aprobacion} />}
      {!editable && p.nota && <p className="tenue">Nota: {p.nota}</p>}
      {editable ? (
        <EditorPedido
          key={vuelta} pedido={p} aviso={aviso}
          alRehacer={async (por) => {
            await refrescarVenta(qc);
            rehacer(por);
          }}
        />
      ) : p.estado === 'borrador' && !esperaAprobacion ? <Aviso>Este pedido sigue en borrador: todavía no compromete mercadería.</Aviso> : null}
      {!editable && <DetallePedido pedido={p} />}
      <AnticiposPedido pedido={p} />
      <CamposPropios entidad="pedido" id={p.id} />
      <Relacionados tipo="pedido" documento={p} />
      <Adjuntos entidad="pedido" id={p.id} />
    </div>
  );
}
