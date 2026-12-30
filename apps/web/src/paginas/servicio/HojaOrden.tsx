import { formatearPesos } from '@erpia/dominio';
import { useAuth } from '../../auth';
import { ContactoHoja, LogoHoja, PieHoja } from '../../componentes/Marca';
import { fechaDia, fechaHora, rutVisible } from '../../formato';
import { type OrdenDetalle, RESULTADOS } from './tipos';

/** La hoja que se imprime: comprobante al recibir el equipo y, una vez entregado, de lo que se hizo. */
export default function HojaOrden({ orden: o }: { orden: OrdenDetalle }) {
  const { yo } = useAuth();
  if (!yo) return null;
  const { empresa } = yo;
  return (
    <article className="hoja-carta hoja-servicio">
      <div className="hoja-encabezado">
        <div>
          <LogoHoja />
          <strong className="hoja-empresa">{empresa.razonSocial}</strong>
          <div>RUT {rutVisible(empresa.rut)}</div>
          <div>{o.sucursal.nombre}{o.sucursal.direccion && ` · ${o.sucursal.direccion}`}</div>
          <ContactoHoja />
        </div>
        <div className="hoja-recuadro"><strong>ORDEN DE SERVICIO</strong><div>N° {o.numero}</div></div>
      </div>
      <div className="hoja-datos">
        <div>
          <span className="tenue">Cliente</span>
          <strong>{o.cliente?.razonSocial ?? o.contacto}</strong>
          {o.cliente && o.cliente.razonSocial !== o.contacto && <div>Contacto: {o.contacto}</div>}
          {o.telefono && <div>{o.telefono}</div>}
        </div>
        <div>
          <span className="tenue">Recibida</span>
          <div>{fechaHora(o.creadaEn)}</div>
          {o.comprometidaPara && !o.entregadaEn && <><span className="tenue">Comprometida para</span><strong>{fechaDia(o.comprometidaPara)}</strong></>}
          {o.entregadaEn && <><span className="tenue">Entregada</span><div>{fechaHora(o.entregadaEn)}</div></>}
        </div>
      </div>
      <div>
        <p><strong>Equipo:</strong> {o.equipo}{o.numeroSerie && ` · N° de serie ${o.numeroSerie}`}{o.enGarantia && ' · En garantía'}</p>
        {o.accesorios && <p><strong>Accesorios:</strong> {o.accesorios}</p>}
        <p className="con-saltos"><strong>Problema:</strong> {o.problema}</p>
        {o.diagnostico && <p className="con-saltos"><strong>Diagnóstico y trabajo hecho:</strong> {o.diagnostico}</p>}
        {o.resultado && <p><strong>Resultado:</strong> {RESULTADOS[o.resultado]}</p>}
      </div>
      {o.lineas.length > 0 && (
        <>
          <table className="tabla hoja-tabla">
            <thead><tr><th scope="col">Descripción</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Total</th></tr></thead>
            <tbody>
              {o.lineas.map((l) => (
                <tr key={`${l.cubre} ${l.productoId}`}><td>{l.descripcion}</td><td className="numero">{l.cantidad.toLocaleString('es-CL')}</td><td className="numero">{l.cubre === 'garantia' ? 'Garantía' : formatearPesos(l.total)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="hoja-totales"><div className="fila total"><span>Total, IVA incluido</span><strong>{formatearPesos(o.total)}</strong></div></div>
        </>
      )}
      <div className="hoja-firmas"><span>Firma de quien {o.entregadaEn ? 'retira' : 'entrega el equipo'}</span><span>Firma de la empresa</span></div>
      <p className="tenue chico">Comprobante interno sin validez tributaria. {o.recibidaPor && `Recibió: ${o.recibidaPor}.`}</p>
      <PieHoja />
    </article>
  );
}
