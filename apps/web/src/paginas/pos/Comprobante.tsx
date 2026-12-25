import { createPortal } from 'react-dom';
import { formatearPesos, MEDIOS_PAGO } from '@erpia/dominio';
import { fechaHora, textoPedido } from '../../formato';
import type { VentaRegistrada } from './tipos';

/**
 * Comprobante de 80 mm para imprimir. Mientras no esté conectada la facturación electrónica (hito 3), es un
 * comprobante interno sin validez tributaria, y así lo dice.
 */
export default function Comprobante({ venta, empresa }: { venta: VentaRegistrada; empresa: string }) {
  return createPortal(
    <div className="comprobante-impresion" aria-hidden="true">
      <div className="comprobante">
        <strong className="centro">{empresa}</strong>
        <div className="centro">{venta.sucursal} · {venta.caja}</div>
        <div className="centro">{venta.referencia ? `Venta ${venta.referencia}` : `Venta N° ${venta.numero}`}</div>
        {venta.referencia && <div className="centro chico">Venta sin conexión</div>}
        {venta.pedido !== null && <div className="centro total">Pedido {textoPedido(venta.pedido, venta.pedidoSerie)}</div>}
        <div className="centro">{fechaHora(venta.creadaEn)}</div>
        <hr />
        {venta.lineas.map((l, i) => (
          <div key={i}>
            <div>{l.descripcion}</div>
            {!!l.series?.length && <div className="chico">N° de serie: {l.series.join(', ')}</div>}
            {l.promocion && <div className="chico">Promoción: {l.promocion.nombre}</div>}
            <div className="fila">
              <span>{l.cantidad.toLocaleString('es-CL')} x {formatearPesos(l.precioUnitario)}{l.descuento ? ` -${formatearPesos(l.descuento)}` : ''}</span>
              <span>{formatearPesos(l.total)}</span>
            </div>
          </div>
        ))}
        <hr />
        <div className="fila total"><span>TOTAL</span><span>{formatearPesos(venta.totales.total)}</span></div>
        <div className="fila"><span>Neto</span><span>{formatearPesos(venta.totales.neto)}</span></div>
        <div className="fila"><span>IVA</span><span>{formatearPesos(venta.totales.iva)}</span></div>
        {!!venta.totales.impuestoAdicional && <div className="fila"><span>Impuesto adicional (ILA)</span><span>{formatearPesos(venta.totales.impuestoAdicional)}</span></div>}
        {venta.totales.exento > 0 && <div className="fila"><span>Exento</span><span>{formatearPesos(venta.totales.exento)}</span></div>}
        {venta.propina > 0 && <div className="fila"><span>Propina (voluntaria)</span><span>{formatearPesos(venta.propina)}</span></div>}
        {venta.garantias?.map((g, i) => <div key={`g${i}`} className="fila"><span>Garantía: {g.cantidad} {g.descripcion}</span><span>{formatearPesos(g.total)}</span></div>)}
        {venta.redondeo !== 0 && <div className="fila"><span>Redondeo efectivo</span><span>{formatearPesos(venta.redondeo)}</span></div>}
        {venta.pagos.map((p, i) => (
          <div key={i} className="fila">
            <span>{MEDIOS_PAGO.find((m) => m.codigo === p.medio)?.nombre}</span>
            <span>{formatearPesos(p.recibido ?? p.monto)}</span>
          </div>
        ))}
        {venta.pagos.some((p) => p.vuelto) && (
          <div className="fila"><span>Vuelto</span><span>{formatearPesos(venta.pagos.reduce((t, p) => t + (p.vuelto ?? 0), 0))}</span></div>
        )}
        <hr />
        <div className="centro">Atendió: {venta.vendedor}</div>
        {!!venta.garantias?.length && <div className="centro chico">La garantía se devuelve al traer los envases</div>}
        <div className="centro chico">Comprobante interno sin validez tributaria</div>
      </div>
    </div>,
    document.body,
  );
}
