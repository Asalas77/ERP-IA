import { type FormEvent, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad as textoCantidad } from '../../formato';
import type { ProductoDetalle, Sucursal } from '../../tipos';
import { aEntradas, errorLotes, LotesQueSalen, type LoteEscrito } from '../inventario/EditorLotes';
import EntradaSeries from '../inventario/EntradaSeries';
import { aCampo } from '../inventario/tipos';
import { BuscadorProducto } from '../pedidos/comun';
import FormTransporte, { aTransporte, transporteVacio } from '../pedidos/FormTransporte';
import { refrescarDevoluciones } from './Devolucion';
import { SelectorProveedor } from './SelectorProveedor';
import { nombreCompra, type Devolucion, type Devolvible, type Proveedor } from './tipos';

interface Linea {
  producto: Devolvible['lineas'][number]['producto'];
  /** De la compra de origen; null si la devolución no viene de una compra. */
  compra: { comprada: number; devuelta: number; disponible: number; stock: number } | null;
  cantidad: string;
  lotes: LoteEscrito[];
  series: string[];
}

const leer = (l: Linea) => (l.cantidad.trim() ? parsearCantidad(l.cantidad) : 0);

/** Devolver mercadería a un proveedor. Con ?compraId= trae los productos de la compra y cuánto se puede devolver. */
export default function NuevaDevolucion() {
  const compraId = useSearchParams()[0].get('compraId');
  const origen = useQuery({
    queryKey: ['compra', compraId, 'devolvible'],
    queryFn: async () => (await api.get<Devolvible>(`/compras/${compraId}/devolvible`)).data,
    enabled: !!compraId,
    // Mientras se llena el formulario no se vuelve a pedir: borraría lo escrito.
    staleTime: Infinity,
    gcTime: 0,
  });
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/devoluciones-proveedor">Devoluciones a proveedores</Link></p>
        <h1>Devolver mercadería</h1>
        <p className="tenue">
          {origen.data ? <>De la <Link to={`/compras/${origen.data.compra.id}`}>{nombreCompra(origen.data.compra.tipo, origen.data.compra.folio)}</Link>, {origen.data.proveedor.razonSocial}. </> : ''}
          Sale del stock al costo de hoy y queda a la espera de la nota de crédito del proveedor.
        </p>
      </header>
      {origen.error && <Aviso tipo="error">{mensajeError(origen.error)} <button type="button" className="boton secundario chico" onClick={() => void origen.refetch()}>Reintentar</button></Aviso>}
      {compraId && !origen.data ? !origen.error && <p className="tenue">Cargando…</p> : <Formulario key={compraId ?? 'libre'} origen={origen.data ?? null} />}
    </div>
  );
}

function Formulario({ origen }: { origen: Devolvible | null }) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const { yo } = useAuth();
  // El mismo id en cada intento: repetir una petición que no respondió no devuelve dos veces.
  const [id] = useState(() => crypto.randomUUID());
  const [elegido, setElegido] = useState<Proveedor | null>(null);
  const proveedorId = origen?.proveedor.id ?? elegido?.id;
  // Se vuelve a leer al regresar a esta pestaña: sus datos para la guía se completan en otra.
  const ficha = useQuery({
    queryKey: ['proveedor', proveedorId], queryFn: async () => (await api.get<Proveedor>(`/proveedores/${proveedorId}`)).data, enabled: !!proveedorId, refetchOnWindowFocus: 'always',
  });
  const proveedor = ficha.data ?? elegido;
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = sucursales.data?.filter((s) => s.activa || s.id === origen?.compra.sucursalId) ?? [];
  const [sucursalElegida, setSucursal] = useState(origen?.compra.sucursalId ?? '');
  const sucursalId = sucursalElegida || activas[0]?.id || '';
  const [lineas, setLineas] = useState<Linea[]>(() => origen?.lineas.map(({ producto, ...compra }) => ({ producto, compra, cantidad: '', lotes: [], series: [] })) ?? []);
  const [motivo, setMotivo] = useState('');
  const [nota, setNota] = useState('');
  const electronica = Boolean(yo?.empresa.facturacionActiva);
  const [conGuia, setConGuia] = useState(true);
  /** null: la dirección del proveedor. */
  const [destinoEscrito, setDestino] = useState<{ direccion: string; comuna: string; ciudad: string } | null>(null);
  const [transporte, setTransporte] = useState(transporteVacio);
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const emitirGuia = electronica && conGuia && !proveedor?.extranjero;
  const destino = destinoEscrito ?? { direccion: (proveedor?.direccion ?? '').slice(0, 70), comuna: (proveedor?.comuna ?? '').slice(0, 20), ciudad: '' };

  // La compra trae el stock de su sucursal; de otra, o sin compra, sale de la ficha de cada producto.
  const porBuscar = !origen || sucursalId !== origen.compra.sucursalId ? lineas.map((l) => l.producto.id) : [];
  const detalles = useQueries({
    queries: porBuscar.map((productoId) => ({ queryKey: ['producto', productoId], queryFn: async () => (await api.get<ProductoDetalle>(`/productos/${productoId}`)).data })),
  });
  const stockDe = (l: Linea): number | null => {
    if (!porBuscar.length) return l.compra?.stock ?? null;
    return detalles[porBuscar.indexOf(l.producto.id)]?.data?.stockPorSucursal.find((s) => s.sucursal.id === sucursalId)?.cantidad ?? null;
  };
  const topeDe = (l: Linea) => Math.max(0, Math.min(l.compra?.disponible ?? Infinity, stockDe(l) ?? Infinity));

  const cambiar = (productoId: string, p: Partial<Linea>) => setLineas((ls) => ls.map((l) => (l.producto.id === productoId ? { ...l, ...p } : l)));
  const problema = (l: Linea): string | null => {
    const n = leer(l);
    if (n === null || n < 0) return 'Escribe una cantidad, por ejemplo 12 o 2,5';
    if (!n) return null;
    if (l.producto.unidad === 'UN' && !Number.isInteger(n)) return 'Va por unidades: escribe un número entero';
    if (l.compra && n > l.compra.disponible) return `De esta compra quedan ${textoCantidad(l.compra.disponible, l.producto.unidad)} por devolver`;
    const stock = stockDe(l);
    if (stock !== null && n > stock) return `En la sucursal hay ${textoCantidad(Math.max(0, stock), l.producto.unidad)}`;
    return null;
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedorId) return setError('Elige el proveedor');
    const mala = lineas.find(problema);
    if (mala) return setError(`Revisa la cantidad de ${mala.producto.nombre}`);
    const van = lineas.filter((l) => (leer(l) ?? 0) > 0);
    if (!van.length) return setError(lineas.length ? 'Indica cuánto devuelves de al menos un producto' : 'Agrega al menos un producto');
    const conLotes = van.find((l) => l.lotes.length > 0 && errorLotes(l.lotes, leer(l)!));
    if (conLotes) return setError(`Corrige los lotes de ${conLotes.producto.nombre}`);
    const conSeries = van.find((l) => l.series.length > leer(l)!);
    if (conSeries) return setError(`De ${conSeries.producto.nombre} hay más números de serie que unidades: quita los que sobran`);
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      const { data } = await api.post<Devolucion>('/devoluciones-proveedor', {
        id, proveedorId, sucursalId, compraId: origen?.compra.id, motivo: motivo.trim(), nota: nota.trim() || undefined, emitirGuia,
        lineas: van.map((l) => ({
          productoId: l.producto.id, cantidad: leer(l), ...(l.producto.controlLotes && l.lotes.length ? { lotes: aEntradas(l.lotes) } : {}), ...(l.producto.controlSeries && l.series.length ? { series: l.series } : {}),
        })),
        ...(emitirGuia ? { destino, transporte: aTransporte(transporte, yo!.empresa.rut) } : {}),
      });
      navegar(`/devoluciones-proveedor/${data.id}`, { replace: true });
      void refrescarDevoluciones(qc);
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
      setOcupado(false);
    }
  };

  if (origen && !origen.lineas.some((l) => l.disponible > 0)) {
    return <section className="tarjeta"><p className="vacio tenue">{origen.lineas.length ? 'De esta compra ya se devolvió todo.' : 'Esta compra no tiene productos de inventario que devolver.'}</p></section>;
  }

  return (
    <form className="formulario" onSubmit={enviar}>
      <section className="tarjeta">
        {!origen && <p className="tenue chico">Si viene de una factura, ábrela en <Link to="/compras">Documentos de proveedores</Link> y presiona «Devolver mercadería»: trae sus productos y cuida que no devuelvas de más.</p>}
        <div className="rejilla-2">
          {origen ? <div className="campo"><span className="etiqueta">Proveedor</span><strong className="valor-fijo">{origen.proveedor.razonSocial}</strong></div> : <SelectorProveedor valor={elegido} alCambiar={(p) => { setElegido(p); setDestino(null); }} />}
          {activas.length > 1 && (
            <label className="campo">
              <span className="etiqueta">Sale de la sucursal</span>
              {/* Los lotes y los números de serie son de cada sucursal. */}
              <select value={sucursalId} onChange={(e) => { setSucursal(e.target.value); setLineas((ls) => ls.map((l) => ({ ...l, lotes: [], series: [] }))); }}>
                {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </label>
          )}
          <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={200} error={errores.motivo} placeholder="Ej.: llegó dañada" />
        </div>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla saldo-favor-encabezado">
          <h2>Productos</h2>
          {origen && <button type="button" className="boton fantasma chico" onClick={() => setLineas((ls) => ls.map((l) => ({ ...l, cantidad: topeDe(l) > 0 ? aCampo(topeDe(l)) : '' })))}>Devolver todo lo posible</button>}
        </div>
        {!origen && (
          <div className="encabezado-tabla">
            <BuscadorProducto
              sucursalId={sucursalId}
              alElegir={(p, n) => {
                if (p.tipo === 'pack') return `${p.nombre} es un pack: devuelve el producto suelto`;
                if (p.tipo === 'servicio' || p.stock === null) return `${p.nombre} no lleva stock: no se puede devolver`;
                setLineas((ls) => {
                  const ya = ls.find((l) => l.producto.id === p.id);
                  if (ya) return ls.map((l) => (l === ya ? { ...l, cantidad: aCampo((leer(l) ?? 0) + n) } : l));
                  return [...ls, { producto: { id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad, controlLotes: !!p.controlLotes, controlSeries: !!p.controlSeries }, compra: null, cantidad: aCampo(n), lotes: [], series: [] }];
                });
                return null;
              }}
            />
          </div>
        )}
        {lineas.length === 0 ? <p className="vacio tenue">Agrega los productos que devuelves.</p> : (
          <div className="tabla-ancha">
            <table className="tabla">
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  {origen && <><th scope="col" className="numero solo-escritorio">Comprado</th><th scope="col" className="numero solo-escritorio">Ya devuelto</th><th scope="col" className="numero">Se puede devolver</th></>}
                  <th scope="col" className="numero">En stock</th><th scope="col" className="numero">Devuelves</th>
                  {!origen && <th scope="col"><span className="visualmente-oculto">Acciones</span></th>}
                </tr>
              </thead>
              <tbody>
                {lineas.map((l) => {
                  const n = leer(l) ?? 0;
                  const mal = problema(l);
                  const stock = stockDe(l);
                  const agotada = l.compra !== null && l.compra.disponible <= 0;
                  return (
                    <tr key={l.producto.id} className={agotada ? 'inactiva' : undefined}>
                      <td>
                        {l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div>
                        {n > 0 && l.producto.controlLotes && <LotesQueSalen productoId={l.producto.id} sucursalId={sucursalId} lotes={l.lotes} alCambiar={(lotes) => cambiar(l.producto.id, { lotes })} total={n} unidad={l.producto.unidad} de={l.producto.nombre} />}
                        {n > 0 && l.producto.controlSeries && <EntradaSeries id={`devuelve-${l.producto.id}`} etiqueta="Números de serie que devuelves" maximo={n} valor={l.series} alCambiar={(series) => cambiar(l.producto.id, { series })} />}
                      </td>
                      {l.compra && (
                        <>
                          <td className="numero solo-escritorio">{textoCantidad(l.compra.comprada, l.producto.unidad)}</td>
                          <td className="numero solo-escritorio">{l.compra.devuelta > 0 ? textoCantidad(l.compra.devuelta, l.producto.unidad) : <span className="tenue">—</span>}</td>
                          <td className="numero">{textoCantidad(l.compra.disponible, l.producto.unidad)}</td>
                        </>
                      )}
                      <td className="numero">{stock === null ? <span className="tenue">…</span> : textoCantidad(stock, l.producto.unidad)}</td>
                      <td className="numero">
                        <input className="corto" inputMode="decimal" aria-label={`Cantidad que devuelves de ${l.producto.nombre}`} aria-invalid={mal ? true : undefined} disabled={agotada} value={l.cantidad} onChange={(e) => cambiar(l.producto.id, { cantidad: e.target.value })} />
                        {mal && <div className="chico texto-peligro error-cantidad">{mal}</div>}
                      </td>
                      {!origen && <td className="numero"><button type="button" className="boton fantasma chico" aria-label={`Quitar ${l.producto.nombre}`} onClick={() => setLineas((ls) => ls.filter((x) => x !== l))}>Quitar</button></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="tarjeta">
        <h2>Guía de despacho</h2>
        {!electronica ? <p className="tenue">La facturación electrónica no está conectada: la devolución se registra sin guía.</p>
          : proveedor?.extranjero ? <p className="tenue">A un proveedor extranjero no se le emite guía de despacho electrónica.</p> : (
            <>
              <label className="casilla">
                <input type="checkbox" checked={conGuia} onChange={(e) => setConGuia(e.target.checked)} />
                <span>Emitir guía de despacho electrónica<small className="tenue"> (la mercadería debe viajar con ella, salvo que el proveedor la retire con su propio documento)</small></span>
              </label>
              {conGuia && proveedor && !(proveedor.giro && proveedor.direccion && proveedor.comuna) && (
                <Aviso tipo="practica">Para emitir la guía, el proveedor necesita giro, dirección y comuna. Complétalos en <Link to={`/proveedores?ver=${proveedor.id}`} target="_blank">su ficha</Link>.</Aviso>
              )}
              {conGuia && (
                <>
                  <div className="rejilla-3">
                    <Campo etiqueta="Se entrega en" required maxLength={70} valor={destino.direccion} alCambiar={(v) => setDestino({ ...destino, direccion: v })} error={errores['destino.direccion']} />
                    <Campo etiqueta="Comuna" required maxLength={20} valor={destino.comuna} alCambiar={(v) => setDestino({ ...destino, comuna: v })} error={errores['destino.comuna']} />
                    <Campo etiqueta="Ciudad (opcional)" maxLength={20} valor={destino.ciudad} alCambiar={(v) => setDestino({ ...destino, ciudad: v })} />
                  </div>
                  <FormTransporte valor={transporte} alCambiar={setTransporte} errores={errores} />
                </>
              )}
            </>
          )}
      </section>

      <section className="tarjeta">
        <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={300} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <Link to={origen ? `/compras/${origen.compra.id}` : '/devoluciones-proveedor'} className="boton secundario">Cancelar</Link>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Registrando…' : emitirGuia ? 'Devolver y emitir guía' : 'Registrar devolución'}</button>
        </div>
      </section>
    </form>
  );
}
