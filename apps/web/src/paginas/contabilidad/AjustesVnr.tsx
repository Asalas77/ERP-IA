import { useState } from 'react';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { plural } from '../../formato';
import Modal from '../../componentes/Modal';
import { leerMonto, type DetalleVnr as TipoDetalleVnr, type ProductoVnr } from './tipos';
import { monto, porcentaje } from './AjustesPiezas';

/* ---------------------------------------------------------------- valor neto realizable */

const unitario = (n: number) => `$${n.toLocaleString('es-CL', { maximumFractionDigits: 2 })}`;

export function DetalleVnr({ detalle, editable, alCambiar }: { detalle: TipoDetalleVnr; editable: boolean; alCambiar(): Promise<void> }) {
  const [manual, setManual] = useState<ProductoVnr | null>(null);
  const productos = detalle.productos;
  return (
    <>
      <p className="tenue chico">
        VNR = precio de venta neto de IVA × (1 − gasto de venta {porcentaje(detalle.gastoVentaPct)}). Si el costo promedio supera el VNR, la diferencia por el stock es el
        ajuste. Los productos sin ventas en {detalle.diasSinRotacion} días no se ajustan solos: evalúa un ajuste manual. Se revisaron{' '}
        {plural(detalle.productosRevisados, 'producto con stock', 'productos con stock')}.
      </p>
      <div className="tabla-desplazable">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr>
              <th scope="col">Producto</th><th scope="col" className="numero">Stock</th><th scope="col" className="numero">Costo unitario</th><th scope="col" className="numero">Precio neto</th><th scope="col" className="numero">VNR unitario</th>
              <th scope="col" className="numero">Ajuste</th><th scope="col">Ajuste manual</th>
            </tr>
          </thead>
          <tbody>
            {productos.length === 0 && <tr><td colSpan={7} className="tenue centrado">Ningún producto con stock necesita ajuste.</td></tr>}
            {productos.map((p) => (
              <tr key={p.productoId}>
                <td>
                  {p.nombre}
                  {p.sku && <span className="tenue chico"> · {p.sku}</span>}
                  {p.sinRotacion && <> <span className="insignia practica">Sin rotación</span></>}
                </td>
                <td className="numero">{p.stock.toLocaleString('es-CL', { maximumFractionDigits: 3 })}</td>
                <td className="numero">{unitario(p.costo)}</td>
                <td className="numero">{unitario(p.precioNeto)}</td>
                <td className="numero">{unitario(p.vnr)}</td>
                <td className="numero">{monto(p.ajuste)}</td>
                <td>
                  {p.manual ? <>{monto(p.manual.monto)} <span className="tenue chico">· {p.manual.motivo}</span></> : <span className="tenue">—</span>}
                  {editable && (
                    <> <button type="button" className="boton fantasma chico" onClick={() => setManual(p)} aria-label={`Ajuste manual de ${p.nombre}`}>{p.manual ? 'Cambiar' : 'Agregar'}</button></>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {productos.length > 0 && (
            <tfoot>
              <tr><th scope="row" colSpan={5}>Total</th><th role="cell" className="numero">{monto(detalle.totalAutomatico)}</th><th role="cell">{monto(detalle.totalManual)}</th></tr>
            </tfoot>
          )}
        </table>
      </div>
      {manual && <DialogoVnrManual producto={manual} alCerrar={() => setManual(null)} alListo={alCambiar} />}
    </>
  );
}

function DialogoVnrManual({ producto, alCerrar, alListo }: { producto: ProductoVnr; alCerrar(): void; alListo(): Promise<void> }) {
  const [valor, setValor] = useState(producto.manual ? String(producto.manual.monto) : '');
  const [motivo, setMotivo] = useState(producto.manual?.motivo ?? '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const guardar = async (n: number) => {
    if (!Number.isFinite(n) || n < 0) return setError('Escribe un monto válido');
    if (n > 0 && motivo.trim().length < 3) return setError('Indica el motivo del ajuste');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/contabilidad/ajustes/vnr-manual/${producto.productoId}`, { monto: n, motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Ajuste manual: ${producto.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); void guardar(leerMonto(valor)); }}>
        <p className="tenue chico">Se suma al objetivo de la estimación de VNR. Úsalo para productos obsoletos, dañados o sin rotación. Un monto 0 lo elimina.</p>
        <Campo etiqueta="Monto del ajuste ($)" valor={valor} alCambiar={setValor} inputMode="numeric" required />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} maxLength={300} placeholder="Ej.: modelo descontinuado, se venderá con descuento" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          {producto.manual && <button type="button" className="boton peligro" onClick={() => void guardar(0)} disabled={enviando}>Quitar ajuste</button>}
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
