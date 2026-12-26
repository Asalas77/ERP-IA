import { type FormEvent, useState } from 'react';
import { formatearPesos, parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { aCampo, BuscadorProducto } from '../pedidos/comun';
import type { OrdenDetalle } from './tipos';

interface Fila {
  uid: string;
  productoId: string;
  descripcion: string;
  servicio: boolean;
  cantidad: string;
  cubre: 'cliente' | 'garantia';
  /** Con IVA. Se escribe solo en la mano de obra. */
  precio: string;
  descuento: number;
}

const deOrden = (o: OrdenDetalle): Fila[] =>
  o.lineas.map((l) => ({
    uid: `${l.cubre} ${l.productoId}`, productoId: l.productoId, descripcion: l.descripcion, servicio: l.tipo === 'servicio', cantidad: aCampo(l.cantidad), cubre: l.cubre,
    precio: String(l.precioUnitario), descuento: l.descuentoPorcentaje,
  }));
const totalFila = (f: Fila) => (f.cubre === 'garantia' ? 0 : Math.round((parsearCantidad(f.cantidad) ?? 0) * Number(f.precio || 0) * (1 - f.descuento / 100)));

/** Lo que se usó en la reparación: qué paga el cliente y qué cubre la garantía. */
export default function Repuestos({ orden, editable, alGuardar, alEditar }: { orden: OrdenDetalle; editable: boolean; alGuardar(o: OrdenDetalle): void; alEditar(sinGuardar: boolean): void }) {
  const [filas, setFilas] = useState(() => deOrden(orden));
  const [cambiado, setCambiado] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const editar = (nuevas: Fila[], hayCambios = true) => {
    setFilas(nuevas);
    setCambiado(hayCambios);
    alEditar(hayCambios);
  };
  const cambiar = (uid: string, c: Partial<Fila>) => editar(filas.map((f) => (f.uid === uid ? { ...f, ...c } : f)));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const lineas = filas.map((f) => ({
      productoId: f.productoId, cantidad: parsearCantidad(f.cantidad) ?? 0, cubre: f.cubre, ...(f.servicio && f.cubre === 'cliente' ? { precio: Number(f.precio || 0) } : {}),
    }));
    if (lineas.some((l) => !(l.cantidad > 0))) return setError('Revisa las cantidades: deben ser mayores que cero');
    setOcupado(true);
    try {
      const { data } = await api.put<OrdenDetalle>(`/servicio/ordenes/${orden.id}/lineas`, { lineas });
      // Los precios de los repuestos los pone la lista del cliente: se muestran los que quedaron.
      editar(deOrden(data), false);
      alGuardar(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section className="tarjeta">
      <h2>Repuestos y mano de obra</h2>
      <form className="formulario" onSubmit={guardar}>
        {editable && (
          <BuscadorProducto
            sucursalId={orden.sucursal.id}
            alElegir={(p, n) => {
              const cubre = orden.enGarantia ? 'garantia' : 'cliente';
              if (filas.some((f) => f.productoId === p.id && f.cubre === cubre)) return `${p.nombre} ya está en la orden: cambia su cantidad`;
              editar([...filas, { uid: crypto.randomUUID(), productoId: p.id, descripcion: p.nombre, servicio: p.tipo === 'servicio', cantidad: aCampo(n), cubre, precio: String(p.precio), descuento: 0 }]);
              return null;
            }}
          />
        )}
        {filas.length === 0 ? (
          <p className="tenue">{editable ? 'Agrega los repuestos que uses y la mano de obra. La mano de obra es un producto de tipo «servicio».' : 'No se usaron repuestos ni se cobró mano de obra.'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Descripción</th><th scope="col">Cantidad</th><th scope="col">Lo paga</th><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Total</th>{editable && <th scope="col"><span className="visualmente-oculto">Quitar</span></th>}</tr></thead>
              <tbody>
                {filas.map((f, i) => (
                  <tr key={f.uid}>
                    <td>{f.descripcion}{!!orden.lineas[i]?.costo && !cambiado && <div className="tenue chico">Costo {formatearPesos(orden.lineas[i].costo!)}</div>}</td>
                    <td>{editable ? <input className="campo-corto" inputMode="decimal" aria-label={`Cantidad de ${f.descripcion}`} value={f.cantidad} onChange={(e) => cambiar(f.uid, { cantidad: e.target.value })} /> : f.cantidad}</td>
                    <td>
                      {editable ? (
                        <select aria-label={`Quién paga ${f.descripcion}`} value={f.cubre} onChange={(e) => cambiar(f.uid, { cubre: e.target.value as Fila['cubre'] })}>
                          <option value="cliente">El cliente</option>
                          <option value="garantia">La garantía</option>
                        </select>
                      ) : f.cubre === 'cliente' ? 'El cliente' : 'La garantía'}
                    </td>
                    <td className="numero">
                      {f.cubre === 'garantia' ? '—'
                        : editable && f.servicio ? <input className="campo-corto" inputMode="numeric" aria-label={`Precio de ${f.descripcion}`} value={f.precio} onChange={(e) => cambiar(f.uid, { precio: e.target.value.replace(/\D/g, '').slice(0, 9) })} />
                          : formatearPesos(Number(f.precio))}
                      {f.cubre === 'cliente' && f.descuento > 0 && <div className="tenue chico">-{f.descuento.toLocaleString('es-CL')} %</div>}
                    </td>
                    <td className="numero">{formatearPesos(totalFila(f))}</td>
                    {editable && <td><button type="button" className="boton fantasma chico" aria-label={`Quitar ${f.descripcion}`} onClick={() => editar(filas.filter((x) => x.uid !== f.uid))}>×</button></td>}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={4}>Total del cliente, con IVA</td><td className="numero"><strong>{formatearPesos(cambiado ? filas.reduce((t, f) => t + totalFila(f), 0) : orden.total)}</strong></td>{editable && <td />}</tr></tfoot>
            </table>
          </div>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        {editable && (filas.length > 0 || cambiado) && (
          <div className="acciones">
            {cambiado && <button type="button" className="boton secundario" onClick={() => { editar(deOrden(orden), false); setError(''); }}>Descartar</button>}
            <button className="boton primario" disabled={ocupado || !cambiado}>{ocupado ? 'Guardando…' : 'Guardar repuestos'}</button>
          </div>
        )}
      </form>
    </section>
  );
}
