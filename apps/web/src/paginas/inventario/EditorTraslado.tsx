import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import BuscadorCodigos from './BuscadorCodigos';
import PedirSeries, { type SeriesPorIndicar } from './PedirSeries';
import { aCampo, datosError, type ProductoCorto, type TrasladoDetalle } from './tipos';

interface Linea {
  producto: ProductoCorto;
  cantidad: string;
  /** En la sucursal de origen; null si se cambió el origen y todavía no se guarda. */
  stock: number | null;
}
interface Faltante {
  productoId: string;
  nombre: string;
  pedida: number;
  stock: number;
}

type SeriesElegidas = { productoId: string; numeros: string[] }[];

/** Arma un traslado nuevo o cambia un borrador, y lo envía. */
export default function EditorTraslado({ traslado }: { traslado?: TrasladoDetalle }) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  // Si el envío falla después de crear el borrador, se pasa a su página con el motivo a la vista.
  const heredado = (useLocation().state as { error?: string } | null)?.error ?? '';
  useEffect(() => {
    if (heredado) navegar('.', { replace: true, state: null });
  }, [heredado, navegar]);
  // El mismo id en cada intento: repetir una petición que no respondió no crea otro traslado.
  const [idNuevo] = useState(() => crypto.randomUUID());
  const [origenElegido, setOrigenId] = useState(traslado?.origen.id ?? '');
  const [destinoId, setDestinoId] = useState(traslado?.destino.id ?? '');
  const [nota, setNota] = useState(traslado?.nota ?? '');
  const [lineas, setLineas] = useState<Linea[]>(() => traslado?.lineas.map((l) => ({ producto: l.producto, cantidad: aCampo(l.cantidad), stock: l.stockOrigen })) ?? []);
  const [cambiado, setCambiado] = useState(!traslado);
  const [error, setError] = useState(heredado);
  const [ocupado, setOcupado] = useState(false);
  const [pedir, setPedir] = useState<{ productos: SeriesPorIndicar[]; responder(series: SeriesElegidas | null): void } | null>(null);
  // Puede ir a cualquier sucursal, pero sale solo de las que esta persona tiene a cargo.
  const sucursales = useSucursales({ todas: true });
  const { permitida } = useAccesoSucursales();
  const activas = sucursales.data?.filter((s) => s.activa || s.id === origenElegido || s.id === destinoId) ?? [];
  const origenes = activas.filter((s) => permitida(s.id) || s.id === origenElegido);
  const origenId = origenElegido || (origenes.length === 1 ? origenes[0].id : '');
  const nombreOrigen = sucursales.data?.find((s) => s.id === origenId)?.nombre ?? 'el origen';

  const cambiar = (fn: (ls: Linea[]) => Linea[]) => {
    setLineas(fn);
    setCambiado(true);
  };
  const cambiarOrigen = (id: string) => {
    setOrigenId(id);
    cambiar((ls) => ls.map((l) => ({ ...l, stock: null })));
  };
  const problemaDe = (l: Linea) => {
    const n = parsearCantidad(l.cantidad);
    if (n === null || n <= 0) return 'Escribe una cantidad mayor que cero';
    return l.producto.unidad === 'UN' && !Number.isInteger(n) ? 'Debe ser un número entero' : null;
  };
  const falta = (l: Linea) => (l.stock === null ? 0 : Math.max(0, (parsearCantidad(l.cantidad) ?? 0) - Math.max(l.stock, 0)));
  const cortas = lineas.filter((l) => falta(l) > 0).length;

  const guardar = async () => {
    if (traslado && !cambiado) return traslado;
    const cuerpo = { origenId, destinoId, nota: nota.trim() || null, lineas: lineas.map((l) => ({ productoId: l.producto.id, cantidad: parsearCantidad(l.cantidad) })) };
    const { data } = traslado ? await api.patch<TrasladoDetalle>(`/inventario/traslados/${traslado.id}`, cuerpo) : await api.post<TrasladoDetalle>('/inventario/traslados', { id: idNuevo, ...cuerpo });
    return data;
  };
  const mostrar = async (t: TrasladoDetalle, mensaje = '') => {
    qc.setQueryData(['traslado', t.id], t);
    await qc.invalidateQueries({ queryKey: ['traslados'] });
    if (!traslado) return navegar(`/inventario/traslados/${t.id}`, { replace: true, state: { error: mensaje } });
    setLineas(t.lineas.map((l) => ({ producto: l.producto, cantidad: aCampo(l.cantidad), stock: l.stockOrigen })));
    setCambiado(false);
    setError(mensaje);
  };
  /**
   * Envía. Si en el origen no alcanza el stock, muestra qué falta y pregunta antes de dejarlo negativo; si van productos con
   * número de serie, pide cuáles.
   */
  const despachar = async (id: string, cuerpo: { permitirNegativo?: boolean; series?: SeriesElegidas } = {}): Promise<TrasladoDetalle> => {
    const ruta = `/inventario/traslados/${id}/enviar`;
    try {
      return (await api.post<TrasladoDetalle>(ruta, cuerpo)).data;
    } catch (e) {
      const datos = datosError<{ faltantes: Faltante[]; productos: SeriesPorIndicar[] }>(e);
      if (datos?.codigo === 'faltan_series' && datos.productos && !cuerpo.series) {
        const productos = datos.productos;
        const series = await new Promise<SeriesElegidas | null>((responder) => setPedir({ productos, responder }));
        setPedir(null);
        if (!series) throw e;
        return despachar(id, { ...cuerpo, series });
      }
      if (datos?.codigo !== 'sin_stock' || !datos.faltantes) throw e;
      const seguir = await confirmar({
        titulo: '¿Enviar aunque falte stock?', accion: 'Enviar de todas formas', peligro: true,
        detalle: (
          <>
            En {nombreOrigen} el stock de estos productos quedará negativo:
            {datos.faltantes.slice(0, 10).map((f) => <span key={f.productoId} className="linea-dialogo">{f.nombre}: van {aCampo(f.pedida)} y hay {aCampo(f.stock)}</span>)}
            {datos.faltantes.length > 10 && <span className="linea-dialogo">Y {datos.faltantes.length - 10} más</span>}
          </>
        ),
      });
      if (!seguir) throw e;
      return despachar(id, { ...cuerpo, permitirNegativo: true });
    }
  };
  const ejecutar = async (enviar: boolean) => {
    if (!origenId || !destinoId) return setError('Elige de dónde sale y a dónde va');
    if (origenId === destinoId) return setError('Elige dos sucursales distintas');
    if (!lineas.length) return setError('Agrega al menos un producto');
    const mala = lineas.find(problemaDe);
    if (mala) return setError(`Revisa la cantidad de ${mala.producto.nombre}`);
    setError('');
    setOcupado(true);
    let guardado: TrasladoDetalle | null = null;
    try {
      guardado = await guardar();
      if (!enviar) return await mostrar(guardado);
      await mostrar(await despachar(guardado.id));
      for (const clave of [['producto'], ['productos'], ['alertas-stock'], ['lotes']]) void qc.invalidateQueries({ queryKey: clave });
    } catch (e) {
      if (guardado) await mostrar(guardado, mensajeError(e));
      else setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <>
      {pedir && <PedirSeries productos={pedir.productos} alElegir={pedir.responder} alCerrar={() => pedir.responder(null)} />}
      <section className="tarjeta">
        <div className="rejilla-2">
          <div className="campo">
            <label htmlFor="origen">Sale de</label>
            <select id="origen" value={origenId} onChange={(e) => cambiarOrigen(e.target.value)}>
              <option value="" disabled>Elige una sucursal</option>
              {origenes.map((s) => <option key={s.id} value={s.id} disabled={s.id === destinoId}>{s.nombre}</option>)}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="destino">Va a</label>
            <select id="destino" value={destinoId} onChange={(e) => { setDestinoId(e.target.value); setCambiado(true); }}>
              <option value="" disabled>Elige una sucursal</option>
              {activas.map((s) => <option key={s.id} value={s.id} disabled={s.id === origenId}>{s.nombre}</option>)}
            </select>
          </div>
        </div>
        <Campo etiqueta="Nota (opcional)" maxLength={300} valor={nota} alCambiar={(v) => { setNota(v); setCambiado(true); }} />
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-titulo-relleno">
          <h2>Productos</h2>
          {origenId ? (
            <BuscadorCodigos
              etiqueta="Agregar producto"
              sucursalId={origenId}
              alElegir={(p, n) => {
                cambiar((ls) =>
                  ls.some((l) => l.producto.id === p.id)
                    ? ls.map((l) => (l.producto.id === p.id ? { ...l, stock: p.stock, cantidad: aCampo(Math.round(((parsearCantidad(l.cantidad) ?? 0) + n) * 1000) / 1000) } : l))
                    : [...ls, { producto: p, cantidad: aCampo(n), stock: p.stock }],
                );
                return null;
              }}
            />
          ) : (
            <p className="tenue">Elige primero de dónde sale la mercadería.</p>
          )}
        </div>
        {lineas.length > 0 && (
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Hay en el origen</th><th scope="col" className="numero">Cantidad</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
              <tbody>
                {lineas.map((l) => {
                  const problema = problemaDe(l);
                  return (
                    <tr key={l.producto.id}>
                      <td>{l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div></td>
                      <td className="numero">{l.stock === null ? <span className="tenue">Se ve al guardar</span> : cantidad(l.stock, l.producto.unidad)}</td>
                      <td className="numero">
                        <input
                          className="corto"
                          inputMode="decimal"
                          aria-label={`Cantidad de ${l.producto.nombre}`}
                          aria-invalid={problema ? true : undefined}
                          value={l.cantidad}
                          onChange={(e) => cambiar((ls) => ls.map((x) => (x.producto.id === l.producto.id ? { ...x, cantidad: e.target.value } : x)))}
                        />
                        {problema ? <div className="chico texto-peligro">{problema}</div> : falta(l) > 0 && <div className="chico texto-peligro">Faltan {cantidad(falta(l), l.producto.unidad)}</div>}
                      </td>
                      <td className="numero"><button type="button" className="boton fantasma chico" aria-label={`Quitar ${l.producto.nombre}`} onClick={() => cambiar((ls) => ls.filter((x) => x.producto.id !== l.producto.id))}>Quitar</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {cortas > 0 && <Aviso tipo="practica">{cortas === 1 ? 'Un producto lleva' : `${cortas} productos llevan`} más de lo que hay en {nombreOrigen}.</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {cambiado && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => ejecutar(false)}>Guardar borrador</button>}
        <button type="button" className="boton primario" disabled={ocupado} onClick={() => ejecutar(true)}>{ocupado ? 'Guardando…' : 'Enviar mercadería'}</button>
      </div>
    </>
  );
}
