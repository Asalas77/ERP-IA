import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { cantidad, fechaDia, plural } from '../../formato';
import { DocumentoTributario, Precio, refrescarVenta, Totales } from './comun';
import Despachar from './Despachar';
import FacturarPedido from './FacturarPedido';
import { estadoDespacho, type PedidoDetalle } from './tipos';

/** Un pedido confirmado, cerrado o anulado: qué sigue, cuánto va de cada producto, sus guías y sus facturas. */
export default function DetallePedido({ pedido: p }: { pedido: PedidoDetalle }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const [dialogo, setDialogo] = useState<'despachar' | 'facturar' | null>(null);
  const [exito, setExito] = useState('');
  const listo = async (mensaje: string) => {
    setDialogo(null);
    setExito(mensaje);
    await refrescarVenta(qc);
  };

  const vivo = p.estado !== 'anulado';
  const abierto = p.estado === 'confirmado';
  const porEntregar = abierto ? p.lineas.filter((l) => l.pendiente > 0) : [];
  const porFacturar = p.guias.filter((g) => g.estado === 'emitido');
  const porCobrar = p.facturas.reduce((t, f) => t + f.saldo, 0);
  const cortas = porEntregar.filter((l) => l.falta > 0);
  // El paso que toca: el primero sin terminar.
  const pasos = [
    { nombre: 'Confirmar', listo: p.estado !== 'borrador', detalle: p.estado === 'borrador' ? 'Todavía no compromete mercadería' : 'Mercadería comprometida' },
    { nombre: 'Entregar', listo: porEntregar.length === 0, detalle: porEntregar.length ? `Faltan ${plural(porEntregar.length, 'producto')}` : p.estadoEntrega === 'entregado' ? 'Todo entregado' : 'El resto no se entregará' },
    { nombre: 'Facturar', listo: !porEntregar.length && !porFacturar.length, detalle: porFacturar.length ? `${plural(porFacturar.length, 'guía')} por facturar` : p.facturas.length ? plural(p.facturas.length, 'factura') : 'Aún nada' },
    { nombre: 'Cobrar', listo: !porEntregar.length && !porFacturar.length && porCobrar === 0, detalle: porCobrar > 0 ? `Por cobrar ${formatearPesos(porCobrar)}` : p.facturas.length ? 'Todo cobrado' : 'Aún nada' },
  ];
  const actual = pasos.findIndex((x) => !x.listo);

  return (
    <>
      {vivo && (
        <section className="tarjeta">
          <h2>Qué sigue</h2>
          <ol className="pasos-pedido">
            {pasos.map((x, i) => (
              <li key={x.nombre} className={x.listo ? 'listo' : i === actual ? 'actual' : ''} aria-current={i === actual ? 'step' : undefined}>
                <strong>{x.nombre}</strong><span className="tenue chico">{x.detalle}</span>
              </li>
            ))}
          </ol>
          <div className="acciones-linea">
            {porEntregar.length > 0 && puede('despachos.emitir') && <button type="button" className="boton primario" onClick={() => setDialogo('despachar')}>Despachar</button>}
            {porEntregar.length > 0 && puede('pedidos.facturar') && <button type="button" className="boton secundario" onClick={() => setDialogo('facturar')}>Facturar sin guía</button>}
            {porFacturar.length > 0 && puede('pedidos.facturar') && (
              <Link className={`boton ${porEntregar.length ? 'secundario' : 'primario'}`} to={`/despachos/por-facturar?cliente=${p.cliente.id}`}>Facturar {plural(porFacturar.length, 'guía')}</Link>
            )}
            {porCobrar > 0 && puede('cobranza.ver') && <Link className={`boton ${porEntregar.length || porFacturar.length ? 'secundario' : 'primario'}`} to={`/cobranza/clientes/${p.cliente.id}`}>Cobrar</Link>}
          </div>
          {exito && <Aviso tipo="exito">{exito}</Aviso>}
          {cortas.length > 0 && <Aviso tipo="practica">No alcanza lo disponible para entregar todo: {cortas.map((l) => `faltan ${cantidad(l.falta, l.unidad)} de ${l.descripcion}`).join('; ')}.</Aviso>}
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Productos</h2>
        <div className="tabla-ancha">
          <table className="tabla">
            <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Pedido</th><th scope="col" className="numero">Entregado</th><th scope="col" className="numero">Facturado</th><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Total</th></tr></thead>
            <tbody>
              {p.lineas.map((l) => (
                <tr key={l.linea}>
                  <td>{l.descripcion}{l.exento ? ' (exento)' : ''}<div className="tenue chico">{l.sku}</div></td>
                  <td className="numero">{cantidad(l.cantidad, l.unidad)}</td>
                  <td className="numero">{cantidad(l.despachada, l.unidad)}{abierto && l.pendiente > 0 && l.despachada > 0 && <div className="tenue chico">Faltan {cantidad(l.pendiente, l.unidad)}</div>}</td>
                  <td className="numero">{cantidad(l.facturada, l.unidad)}</td>
                  <td className="numero"><Precio linea={l} />{l.descuentoPorcentaje > 0 && <div className="tenue chico">Descuento {l.descuentoPorcentaje.toLocaleString('es-CL')} %</div>}</td>
                  <td className="numero">{formatearPesos(l.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Totales totales={p.totales} />
      </section>

      {p.guias.length > 0 && (
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Guías de despacho</h2>
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Guía</th><th scope="col">Documento</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {p.guias.map((g) => (
                  <tr key={g.id}>
                    <td><Link to={`/despachos/${g.id}`}>N° {g.numero}</Link><div className="tenue chico">{fechaDia(g.fecha)}</div></td>
                    <td><DocumentoTributario documento={g.documento} interno="Nota de entrega interna" /></td>
                    <td className="numero">{formatearPesos(g.total)}</td>
                    <td><span className={`insignia ${estadoDespacho(g).tono}`}>{estadoDespacho(g).texto}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {p.facturas.length > 0 && (
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Facturas</h2>
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Venta</th><th scope="col">Documento</th><th scope="col" className="numero">Total</th><th scope="col" className="numero">Por cobrar</th></tr></thead>
              <tbody>
                {p.facturas.map((f) => (
                  <tr key={f.id}>
                    <td>N° {f.numero}<div className="tenue chico">{fechaDia(f.fecha)}</div></td>
                    <td><DocumentoTributario documento={f.documento} interno="Factura interna" /></td>
                    <td className="numero">{formatearPesos(f.total)}</td>
                    <td className="numero">{f.saldo > 0 ? formatearPesos(f.saldo) : <span className="insignia exito">Pagada</span>}{f.saldo > 0 && f.vencimiento && <div className="tenue chico">Vence el {fechaDia(f.vencimiento)}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {dialogo === 'despachar' && (
        <Despachar pedido={p} alCerrar={() => setDialogo(null)} alGuardar={(g) => listo(g.documento ? (g.documento.folio ? `Guía de despacho N° ${g.documento.folio} emitida.` : 'La guía quedó por emitir: se reintenta sola.') : `Entrega N° ${g.numero} registrada.`)} />
      )}
      {dialogo === 'facturar' && (
        <FacturarPedido pedido={p} alCerrar={() => setDialogo(null)} alGuardar={(v) => listo(v.documento?.folio ? `Factura N° ${v.documento.folio} emitida.` : v.documento ? 'La factura quedó por emitir: se reintenta sola.' : `Venta N° ${v.numero} registrada.`)} />
      )}
    </>
  );
}
