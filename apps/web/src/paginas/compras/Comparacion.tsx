import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { formatearPesos, parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import Modal from '../../componentes/Modal';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, fechaDia } from '../../formato';
import { BuscadorProducto } from '../pedidos/comun';
import type { CotizacionCompra, ProductoCorto, ProveedorInvitado } from './abastecimiento';

const numero = (s: string) => Number(s.replace(',', '.'));
const escrito = (n: number) => String(n).replace('.', ',');

/** La tabla comparativa de las ofertas y la adjudicación por línea. */
export default function Comparacion({ cotizacion: c, edita, alCambiar }: { cotizacion: CotizacionCompra; edita: boolean; alCambiar(): Promise<void> }) {
  const { confirmar } = useConfirmar();
  const [respondiendo, setRespondiendo] = useState<ProveedorInvitado | null>(null);
  // Cantidad adjudicada por línea y proveedor: una línea se puede repartir.
  const [elegido, setElegido] = useState<Record<string, string>>({});
  // El producto elegido para una línea escrita a mano.
  const [productos, setProductos] = useState<Record<number, ProductoCorto>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const oferta = (p: ProveedorInvitado, linea: number) => p.ofertas.find((o) => o.linea === linea);
  const clave = (linea: number, proveedorId: string) => `${linea}|${proveedorId}`;

  const adjudicaciones = c.lineas.flatMap((l) => c.proveedores.map((p) => ({ l, p, o: oferta(p, l.linea), n: parsearCantidad(elegido[clave(l.linea, p.id)] ?? '') })))
    .filter((x) => x.o && x.n !== null && x.n > 0);
  const porProveedor = c.proveedores.map((p) => ({ p, lineas: adjudicaciones.filter((x) => x.p.id === p.id) })).filter((x) => x.lineas.length);
  const total = (xs: typeof adjudicaciones) => xs.reduce((t, x) => t + Math.round(x.n! * x.o!.precio), 0);

  const adjudicar = async () => {
    const sinProducto = adjudicaciones.find((x) => !x.l.producto && !productos[x.l.linea]);
    if (sinProducto) return setError(`Elige el producto del catálogo para «${sinProducto.l.descripcion}» (créalo en Productos si no existe).`);
    if (!(await confirmar({ titulo: '¿Adjudicar la cotización?', detalle: `Se ${porProveedor.length === 1 ? 'crea 1 orden' : `crean ${porProveedor.length} órdenes`} de compra, con las reglas normales de aprobación.`, accion: 'Adjudicar' }))) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/cotizaciones-compra/${c.id}/adjudicar`, {
        adjudicaciones: adjudicaciones.map((x) => ({ linea: x.l.linea, proveedorId: x.p.id, cantidad: x.n })),
        productos: c.lineas.filter((l) => !l.producto && adjudicaciones.some((x) => x.l.linea === l.linea)).map((l) => ({ linea: l.linea, productoId: productos[l.linea].id })),
      });
      setElegido({});
      await alCambiar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla"><h2>Comparación</h2></div>
      <div className="tabla-desplazable" role="region" aria-label="Comparación de ofertas" tabIndex={0}>
        <table className="tabla compacta">
          <caption className="visualmente-oculto">Ofertas por línea y proveedor. El mejor precio y el mejor plazo van marcados con texto.</caption>
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col" className="numero">Último costo</th>
              {c.proveedores.map((p) => (
                <th key={p.id} scope="col" className="numero">
                  {p.razonSocial}
                  {edita && <div><button type="button" className="boton fantasma chico" aria-label={`Anotar respuesta de ${p.razonSocial}`} onClick={() => setRespondiendo(p)}>{p.respondida ? 'Corregir' : 'Anotar respuesta'}</button></div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.lineas.map((l) => {
              const ofertas = c.proveedores.map((p) => oferta(p, l.linea)).filter((o) => !!o);
              const mejorPrecio = Math.min(...ofertas.map((o) => o!.precio));
              const plazos = ofertas.flatMap((o) => (o!.plazoDias === null ? [] : [o!.plazoDias]));
              const mejorPlazo = Math.min(...plazos);
              return (
                <tr key={l.linea}>
                  <th scope="row">
                    {l.descripcion}
                    <div className="tenue chico">{cantidad(l.cantidad, l.producto?.unidad ?? 'UN')}</div>
                    {!l.producto && edita && (
                      productos[l.linea]
                        ? <div className="chico">{productos[l.linea].nombre} <button type="button" className="enlace-boton" onClick={() => setProductos(({ [l.linea]: _, ...r }) => r)}>Cambiar</button></div>
                        : <details><summary className="chico">Elegir producto</summary><BuscadorProducto sucursalId={c.sucursal.id} alElegir={(p) => { setProductos((x) => ({ ...x, [l.linea]: p })); return null; }} /><Link className="chico" to="/productos/nuevo">Crear producto</Link></details>
                    )}
                  </th>
                  <td className="numero">{l.ultimoCosto === null ? '—' : formatearPesos(l.ultimoCosto)}</td>
                  {c.proveedores.map((p) => {
                    const o = oferta(p, l.linea);
                    if (!o) return <td key={p.id} className="numero tenue">{p.respondida ? 'No ofrece' : 'Sin respuesta'}</td>;
                    const k = clave(l.linea, p.id);
                    return (
                      <td key={p.id} className="numero">
                        <strong>{formatearPesos(o.precio)}</strong>
                        {o.precio === mejorPrecio && <div className="chico"><span className="insignia exito">★ Mejor precio</span></div>}
                        <div className="tenue chico">{cantidad(o.cantidad, l.producto?.unidad ?? 'UN')}{o.plazoDias !== null && ` · ${o.plazoDias} días`}</div>
                        {o.plazoDias !== null && o.plazoDias === mejorPlazo && <div className="chico">⏱ Mejor plazo</div>}
                        {edita && (
                          <label className="casilla chico">
                            <input type="checkbox" aria-label={`Comprar ${l.descripcion} a ${p.razonSocial}`} checked={k in elegido} onChange={(e) => setElegido(({ [k]: _, ...r }) => (e.target.checked ? { ...r, [k]: escrito(Math.min(o.cantidad, l.cantidad)) } : r))} />
                            <span>Comprar</span>
                          </label>
                        )}
                        {k in elegido && <input className="corto" inputMode="decimal" aria-label={`Cantidad de ${l.descripcion} para ${p.razonSocial}`} value={elegido[k]} onChange={(e) => setElegido((x) => ({ ...x, [k]: e.target.value }))} />}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total ofertado</th><td />
              {c.proveedores.map((p) => (
                <td key={p.id} className="numero">{p.total === null ? '—' : <strong>{formatearPesos(p.total)}</strong>}{p.validez && <div className="tenue chico">Vale hasta {fechaDia(p.validez)}</div>}{p.nota && <div className="tenue chico">{p.nota}</div>}</td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {edita && porProveedor.length > 0 && (
        <div className="pie-grilla">
          <h3>Órdenes que se crearán</h3>
          <ul className="lista-simple">
            {porProveedor.map(({ p, lineas }) => <li key={p.id}><span>{p.razonSocial} · {lineas.length} {lineas.length === 1 ? 'producto' : 'productos'}</span><strong>{formatearPesos(total(lineas))} neto</strong></li>)}
          </ul>
          <button type="button" className="boton primario" disabled={ocupado} onClick={() => void adjudicar()}>{ocupado ? 'Adjudicando…' : 'Adjudicar y crear órdenes'}</button>
        </div>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {respondiendo && <Respuesta cotizacion={c} proveedor={respondiendo} alCerrar={() => setRespondiendo(null)} alListo={async () => { setRespondiendo(null); await alCambiar(); }} />}
    </section>
  );
}

function Respuesta({ cotizacion: c, proveedor: p, alCerrar, alListo }: { cotizacion: CotizacionCompra; proveedor: ProveedorInvitado; alCerrar(): void; alListo(): Promise<void> }) {
  const [validez, setValidez] = useState(p.validez ?? '');
  const [nota, setNota] = useState(p.nota ?? '');
  const [filas, setFilas] = useState(() => c.lineas.map((l) => {
    const o = p.ofertas.find((x) => x.linea === l.linea);
    return { linea: l.linea, descripcion: l.descripcion, precio: o ? escrito(o.precio) : '', cantidad: escrito(o?.cantidad ?? l.cantidad), plazo: o?.plazoDias == null ? '' : String(o.plazoDias) };
  }));
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (linea: number, x: Partial<(typeof filas)[number]>) => setFilas((f) => f.map((y) => (y.linea === linea ? { ...y, ...x } : y)));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const ofertas = filas.filter((f) => f.precio.trim()).map((f) => ({ linea: f.linea, precio: numero(f.precio), cantidad: numero(f.cantidad), plazoDias: f.plazo.trim() ? Number(f.plazo) : null }));
    if (ofertas.some((o) => !(o.precio >= 0) || !(o.cantidad > 0) || (o.plazoDias !== null && !(Number.isInteger(o.plazoDias) && o.plazoDias >= 0)))) return setError('Revisa precios, cantidades y plazos');
    setError('');
    setOcupado(true);
    try {
      await api.put(`/cotizaciones-compra/${c.id}/respuestas/${p.id}`, { validez: validez || null, nota: nota.trim() || null, lineas: ofertas });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={`Respuesta de ${p.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue chico">Precio neto. Deja el precio en blanco si no ofrece la línea.</p>
        {filas.map((f) => (
          <fieldset key={f.linea} className="grupo-permisos">
            <legend>{f.descripcion}</legend>
            <div className="rejilla-3">
              <Campo etiqueta="Precio neto" inputMode="decimal" valor={f.precio} alCambiar={(precio) => cambiar(f.linea, { precio })} />
              <Campo etiqueta="Cantidad que ofrece" inputMode="decimal" valor={f.cantidad} alCambiar={(x) => cambiar(f.linea, { cantidad: x })} />
              <Campo etiqueta="Plazo en días" inputMode="numeric" valor={f.plazo} alCambiar={(plazo) => cambiar(f.linea, { plazo })} />
            </div>
          </fieldset>
        ))}
        <div className="rejilla-2">
          <Campo etiqueta="Vale hasta (opcional)" type="date" valor={validez} alCambiar={setValidez} />
          <Campo etiqueta="Nota (opcional)" maxLength={500} valor={nota} alCambiar={setNota} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar respuesta'}</button>
        </div>
      </form>
    </Modal>
  );
}
