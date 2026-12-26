import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, rutVisible } from '../../formato';
import type { Cotizacion as TCotizacion } from '../../tipos';
import { BuscadorCliente, refrescarVenta } from '../pedidos/comun';
import Modal from '../../componentes/Modal';
import { ESTADOS_COTIZACION } from './Cotizaciones';

/**
 * Una cotización en hoja carta, lista para imprimir o guardar como PDF desde el navegador. Con ?imprimir=1 abre
 * el diálogo de impresión apenas carga (así se abre desde el POS).
 */
export default function Cotizacion() {
  const { id } = useParams();
  const [parametros] = useSearchParams();
  const { yo, puede } = useAuth();
  const navegar = useNavigate();
  const [eligiendo, setEligiendo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const { confirmar } = useConfirmar();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const consulta = useQuery({ queryKey: ['cotizacion', id], queryFn: async () => (await api.get<TCotizacion>(`/cotizaciones/${id}`)).data });
  const c = consulta.data;

  useEffect(() => {
    if (c && parametros.get('imprimir')) setTimeout(() => window.print(), 300);
  }, [c, parametros]);

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!c || !yo) return <div className="pagina tenue">Cargando…</div>;
  const empresa = yo.empresa;
  const estado = c.estado === 'vigente' && c.vencida ? { texto: 'Vencida', tono: 'peligro' } : ESTADOS_COTIZACION[c.estado];

  const anular = async () => {
    if (!(await confirmar({ titulo: `¿Anular la cotización N° ${c.numero}?`, detalle: 'Ya no se podrá vender.', accion: 'Anular cotización', peligro: true }))) return;
    setError('');
    try {
      await api.post(`/cotizaciones/${c.id}/anular`);
      await qc.invalidateQueries({ queryKey: ['cotizacion', id] });
      await qc.invalidateQueries({ queryKey: ['cotizaciones'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const crearPedido = async (clienteId?: string) => {
    setEligiendo(false);
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post<{ id: string }>('/pedidos/desde-cotizacion', { cotizacionId: c.id, clienteId });
      await refrescarVenta(qc);
      navegar(`/pedidos/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion no-imprimir">
        <div>
          <Link to="/cotizaciones" className="tenue chico">← Cotizaciones</Link>
          <h1>Cotización N° {c.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          {c.venta && <p className="tenue">Vendida en la venta N° {c.venta.numero}.</p>}
          {c.pedido && <p className="tenue">En el {puede('pedidos.ver') ? <Link to={`/pedidos/${c.pedido.id}`}>pedido N° {c.pedido.numero}</Link> : `pedido N° ${c.pedido.numero}`}.</p>}
        </div>
        <div className="acciones-linea">
          {c.estado === 'vigente' && <button className="boton secundario" onClick={anular}>Anular</button>}
          {c.estado === 'vigente' && !c.vencida && puede('pedidos.crear') && (
            <button className="boton secundario" disabled={ocupado} onClick={() => (c.cliente ? crearPedido() : setEligiendo(true))}>{ocupado ? 'Creando…' : 'Crear pedido'}</button>
          )}
          <button className="boton primario" onClick={() => window.print()}>Imprimir o guardar PDF</button>
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {eligiendo && (
        <Modal titulo="¿Para qué cliente es el pedido?" alCerrar={() => setEligiendo(false)}>
          <div className="formulario">
            <BuscadorCliente alElegir={(cliente) => crearPedido(cliente.id)} />
            <div className="acciones"><button type="button" className="boton secundario" onClick={() => setEligiendo(false)}>Cancelar</button></div>
          </div>
        </Modal>
      )}

      <article className="hoja-carta tarjeta">
        <div className="hoja-encabezado">
          <div>
            <strong className="hoja-empresa">{empresa.razonSocial}</strong>
            <div>RUT {rutVisible(empresa.rut)}</div>
            {empresa.giro && <div>{empresa.giro}</div>}
            <div>{c.sucursal.nombre}{c.sucursal.direccion ? ` · ${c.sucursal.direccion}` : ''}</div>
          </div>
          <div className="hoja-recuadro">
            <strong>COTIZACIÓN</strong>
            <div>N° {c.numero}</div>
          </div>
        </div>

        <div className="hoja-datos">
          <div>
            <span className="tenue">Cliente</span>
            {c.cliente ? (
              <>
                <strong>{c.cliente.razonSocial}</strong>
                <div>RUT {rutVisible(c.cliente.rut)}</div>
                {c.cliente.giro && <div>{c.cliente.giro}</div>}
                {c.cliente.direccion && <div>{c.cliente.direccion}{c.cliente.comuna ? `, ${c.cliente.comuna}` : ''}</div>}
              </>
            ) : (
              <div>—</div>
            )}
          </div>
          <div>
            <span className="tenue">Fecha</span>
            <div>{fechaHora(c.creadaEn)}</div>
            <span className="tenue">Válida hasta</span>
            <div><strong>{fechaDia(c.validaHasta)}</strong></div>
            <span className="tenue">Documento</span>
            <div>{c.tipoDocumento === 'factura' ? 'Factura' : 'Boleta'}</div>
          </div>
        </div>

        <table className="tabla hoja-tabla">
          <thead>
            <tr><th scope="col">Descripción</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Desc.</th><th scope="col" className="numero">Total</th></tr>
          </thead>
          <tbody>
            {c.lineas.map((l) => (
              <tr key={l.linea}>
                <td>{l.descripcion}{l.exento ? ' (exento)' : ''}{l.promocion && <div className="tenue chico">{l.promocion.nombre}</div>}</td>
                <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                <td className="numero">{formatearPesos(l.precioUnitario)}{l.promocion && !!l.precioBase && l.precioBase > l.precioUnitario && <div className="tenue chico">Normal {formatearPesos(l.precioBase)}</div>}</td>
                <td className="numero">{l.descuentoPorcentaje ? `${l.descuentoPorcentaje.toLocaleString('es-CL')} %` : ''}</td>
                <td className="numero">{formatearPesos(l.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="hoja-totales">
          {c.totales.descuento > 0 && <div className="fila"><span>Descuentos</span><span>-{formatearPesos(c.totales.descuento)}</span></div>}
          <div className="fila"><span>Neto</span><span>{formatearPesos(c.totales.neto)}</span></div>
          {c.totales.exento > 0 && <div className="fila"><span>Exento</span><span>{formatearPesos(c.totales.exento)}</span></div>}
          <div className="fila"><span>IVA</span><span>{formatearPesos(c.totales.iva)}</span></div>
          {!!c.totales.impuestoAdicional && <div className="fila"><span>Impuesto adicional (ILA)</span><span>{formatearPesos(c.totales.impuestoAdicional)}</span></div>}
          <div className="fila total"><span>Total</span><strong>{formatearPesos(c.totales.total)}</strong></div>
        </div>

        {c.nota && <p className="hoja-nota">{c.nota}</p>}
        <p className="tenue chico">
          Precios en pesos chilenos, IVA incluido en el total. Sujeto a stock disponible al momento de la compra. Atendió: {c.vendedor}.
        </p>
      </article>
      <Relacionados tipo="cotizacion" documento={c} />
    </div>
  );
}
