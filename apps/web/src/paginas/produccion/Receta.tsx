import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { type AvisoFicha, FichaRecargada, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import { IconoMas } from '../../componentes/Iconos';
import { cantidad, fechaHora, plural } from '../../formato';
import type { Producto, Unidad } from '../../tipos';
import Modal from '../../componentes/Modal';
import { BarraCosto, BuscadorProducto } from './comun';
import {
  consumoPorUnidad,
  leerNumero,
  MODOS_RECETA,
  numero,
  pesosUnitarios,
  porcentaje,
  type DondeSeUsa,
  type ModoReceta,
  type NodoArbol,
  type OrigenCosto,
  type ProductoCorto,
  type RecetaDetalle,
} from './tipos';

const SUFIJO_UNIDAD: Record<Unidad, string> = { UN: 'un.', KG: 'kg', LT: 'L', MT: 'm' };
const sufijo = (u: Unidad) => SUFIJO_UNIDAD[u] ?? u;

/** /recetas/nueva (elegir el producto) o /recetas/:productoId (ver y editar su receta). */
export default function Receta() {
  const { productoId } = useParams();
  if (!productoId) return <NuevaReceta />;
  return <EditorReceta key={productoId} productoId={productoId} />;
}

/** Primero se elige el producto; después se abre su editor (con la receta vigente, si ya tenía). */
function NuevaReceta() {
  const navegar = useNavigate();
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/recetas">Recetas</Link></p>
        <h1>Nueva receta</h1>
        <p className="tenue">Elige el plato o el elaborado. Los packs y los servicios no llevan receta.</p>
      </header>
      <section className="tarjeta">
        <BuscadorProducto etiqueta="Producto" tipos={['simple', 'pesable']} alElegir={(p) => navegar(`/recetas/${p.id}`, { replace: true })} autoFocus />
        <p className="tenue chico">Si el producto ya tiene receta, se abre para editarla: cada cambio crea una versión nueva.</p>
      </section>
    </div>
  );
}

function EditorReceta({ productoId }: { productoId: string }) {
  const { puede } = useAuth();
  const editable = puede('recetas.editar');
  const qc = useQueryClient();
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [desactivando, setDesactivando] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const detalle = useQuery({
    queryKey: ['receta', productoId],
    queryFn: async () => (await api.get<RecetaDetalle>(`/recetas/${productoId}`)).data,
  });

  if (detalle.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/recetas">Recetas</Link></p>
        <Aviso tipo="error">{mensajeError(detalle.error, 'No encontramos el producto')}</Aviso>
      </div>
    );
  }
  if (!detalle.data) return <div className="pagina"><p className="tenue">Cargando…</p></div>;
  const d = detalle.data;
  const p = d.producto;
  const sinReceta = p.tipo === 'pack' || p.tipo === 'servicio';

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['recetas'] });
    await qc.invalidateQueries({ queryKey: ['producto', productoId] });
    await qc.invalidateQueries({ queryKey: ['productos'] });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/recetas">Recetas</Link></p>
          <h1>{p.nombre}</h1>
          <p className="tenue">
            {[p.sku, p.categoria?.nombre, d.receta ? `versión ${d.receta.version}` : 'sin receta vigente'].filter(Boolean).join(' · ')}
            {' · '}<Link to={`/productos/${p.id}`}>Ficha del producto</Link>
          </p>
        </div>
        {editable && d.receta && (
          <div className="acciones-linea">
            <button className="boton secundario" onClick={() => setDesactivando(true)}>Desactivar receta</button>
          </div>
        )}
      </header>

      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {sinReceta ? (
        <Aviso tipo="info">Los {p.tipo === 'pack' ? 'packs' : 'servicios'} no llevan receta{p.tipo === 'pack' ? ': se descuentan como su producto base' : ''}.</Aviso>
      ) : (
        <FormularioReceta
          key={`${d.receta?.id ?? 'nueva'}-${vuelta}`}
          detalle={d}
          editable={editable}
          aviso={mensaje ? null : aviso}
          alDescartar={async (por) => {
            setMensaje(null);
            await qc.invalidateQueries({ queryKey: ['receta', productoId] });
            rehacer(por);
          }}
          alGuardar={async (nuevo) => {
            qc.setQueryData(['receta', productoId], nuevo);
            setMensaje({ tipo: 'exito', texto: `Se guardó la versión ${nuevo.receta?.version ?? ''} con un costo estándar de ${pesosUnitarios(nuevo.receta?.costoEstandar ?? 0)} por ${cantidad(1, p.unidad)}.` });
            await refrescar();
          }}
        />
      )}

      <div className="dos-columnas">
        <Historial detalle={d} />
        <div>
          <DondeSeUsaTarjeta productoId={productoId} />
          {d.arbol.some((n) => n.hijos.length > 0) && (
            <section className="tarjeta">
              <h2>Subrecetas</h2>
              <p className="tenue chico">Los insumos elaborados y lo que lleva cada uno, por unidad del producto que los usa.</p>
              <ArbolSubrecetas nodos={d.arbol} />
            </section>
          )}
        </div>
      </div>

      {desactivando && d.receta && (
        <DialogoDesactivar
          producto={p}
          alCerrar={() => setDesactivando(false)}
          alListo={async () => {
            setDesactivando(false);
            setMensaje({ tipo: 'exito', texto: 'La receta quedó desactivada. El producto vuelve a funcionar como antes: si se vende, descuenta su propio stock.' });
            await qc.invalidateQueries({ queryKey: ['receta', productoId] });
            await refrescar();
          }}
        />
      )}
    </div>
  );
}

interface LineaEditor {
  clave: string;
  producto: ProductoCorto;
  cantidad: string;
  merma: string;
  /** Costo de hoy por unidad del insumo; null si no se conoce hasta guardar (un pack recién agregado). */
  costoUnitario: number | null;
  origen: OrigenCosto | null;
  esElaborado: boolean;
  stock: number | null;
}

let siguienteClave = 0;
const nuevaClave = () => `l${++siguienteClave}`;

/** El editor: cabecera (modo y rendimiento), insumos con sus costos en vivo y el resumen del costo y el margen. */
function FormularioReceta({ detalle: d, editable, aviso, alGuardar, alDescartar }: {
  detalle: RecetaDetalle; editable: boolean; aviso: AvisoFicha | null; alGuardar(nuevo: RecetaDetalle): Promise<void>; alDescartar(por: AvisoFicha): Promise<void>;
}) {
  const qc = useQueryClient();
  const guardarFicha = useGuardarFicha();
  // La receta con que se llenó el editor: al guardar se crea otra versión, y el editor se arma de nuevo.
  const [abierta] = useState(d);
  const p = d.producto;
  const r = d.receta;
  const [modo, setModo] = useState<ModoReceta>(r?.modo ?? 'venta');
  const [rendimiento, setRendimiento] = useState(String(r?.rendimiento ?? 1));
  const [lineas, setLineas] = useState<LineaEditor[]>(
    (r?.insumos ?? []).map((i) => ({
      clave: nuevaClave(),
      producto: i.producto,
      cantidad: String(i.cantidad),
      merma: String(i.mermaPct),
      costoUnitario: i.costoUnitario,
      origen: i.origenCosto,
      esElaborado: i.esElaborado,
      stock: i.stock,
    })),
  );
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [intentado, setIntentado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [agregando, setAgregando] = useState(false);

  const cambiar = (clave: string, cambio: Partial<LineaEditor>) => setLineas((ls) => ls.map((l) => (l.clave === clave ? { ...l, ...cambio } : l)));
  const rend = leerNumero(rendimiento);
  const rendValido = rend > 0;
  const calculadas = lineas.map((l) => {
    const cant = leerNumero(l.cantidad);
    const merma = l.merma.trim() === '' ? 0 : leerNumero(l.merma);
    const cantValida = cant > 0;
    const mermaValida = merma >= 0 && merma <= 99;
    const consumo = cantValida && mermaValida && rendValido ? consumoPorUnidad(cant, merma, rend) : 0;
    const costoLinea = l.costoUnitario !== null ? consumo * l.costoUnitario : 0;
    return { ...l, cant, merma, cantValida, mermaValida, consumo, costoLinea };
  });
  const costoTotal = calculadas.reduce((t, l) => t + l.costoLinea, 0);
  const sinCostoConocido = calculadas.some((l) => l.costoUnitario === null || l.origen === 'sin_costo');
  const esVenta = modo === 'venta';
  const margen = p.precioNeto - costoTotal;
  const margenPct = p.precioNeto > 0 ? (margen / p.precioNeto) * 100 : null;

  /** Agrega un insumo; si es un elaborado sin costo promedio, toma el costo actual de su receta. */
  const agregar = async (prod: Producto) => {
    setError('');
    let costo: number | null = prod.tipo === 'pack' ? null : prod.costoPromedio ?? null;
    let origen: OrigenCosto | null = costo !== null && costo > 0 ? 'promedio' : null;
    let elaborado = false;
    if (prod.conReceta) {
      try {
        const sub = await qc.fetchQuery({
          queryKey: ['receta', prod.id],
          queryFn: async () => (await api.get<RecetaDetalle>(`/recetas/${prod.id}`)).data,
          staleTime: 30_000,
        });
        if (sub.receta?.modo === 'venta') {
          setError(`«${prod.nombre}» tiene receta de venta: se arma al venderlo y no puede ser insumo de otra receta.`);
          return;
        }
        if (sub.receta) {
          elaborado = true;
          if (!(costo && costo > 0)) {
            costo = sub.receta.costoActual;
            origen = 'receta';
          }
        }
      } catch {
        // Sin poder leer la subreceta, el costo queda como el promedio que trae el producto (la API lo valida al guardar).
      }
    }
    if (costo !== null && !(costo > 0) && prod.tipo !== 'pack') origen = 'sin_costo';
    setLineas((ls) => [
      ...ls,
      {
        clave: nuevaClave(),
        producto: { id: prod.id, sku: prod.sku, nombre: prod.nombre, unidad: prod.unidad, tipo: prod.tipo },
        cantidad: '',
        merma: '0',
        costoUnitario: costo,
        origen,
        esElaborado: elaborado,
        stock: prod.stock,
      },
    ]);
    setAgregando(false);
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setIntentado(true);
    if (!rendValido) return setError(`Indica cuánto rinde la receta, en ${cantidad(2, p.unidad).split(' ')[1]}.`);
    if (!lineas.length) return setError('Agrega al menos un insumo.');
    const malo = calculadas.find((l) => !l.cantValida || !l.mermaValida);
    if (malo) return setError(`Revisa «${malo.producto.nombre}»: la cantidad debe ser mayor que cero y la merma, entre 0 y 99 %.`);
    setError('');
    setEnviando(true);
    try {
      const enTexto = (i: { producto: ProductoCorto; cantidad: number; mermaPct: number }) => `${cantidad(i.cantidad, i.producto.unidad)} de ${i.producto.nombre}${i.mermaPct ? ` (merma ${porcentaje(i.mermaPct)})` : ''}`;
      const res = await guardarFicha<RecetaDetalle>({
        que: 'esta receta', metodo: 'put', ruta: `/recetas/${p.id}`, abierta,
        cuerpo: {
          modo,
          rendimiento: rend,
          insumos: calculadas.map((l) => ({ productoId: l.producto.id, cantidad: l.cant, mermaPct: l.merma })),
          nota: nota.trim() || undefined,
        },
        campos: [
          { dato: 'Modo', en: ({ receta }) => receta && MODOS_RECETA[receta.modo].texto, mio: MODOS_RECETA[modo].texto, claves: ['modo'] },
          { dato: 'Rendimiento', en: ({ receta }) => receta && cantidad(receta.rendimiento, p.unidad), mio: cantidad(rend, p.unidad), claves: ['rendimiento'] },
          { dato: 'Insumos', en: ({ receta }) => receta?.insumos.map(enTexto) ?? [], mio: calculadas.map((l) => enTexto({ producto: l.producto, cantidad: l.cant, mermaPct: l.merma })), claves: ['insumos'] },
          // La nota es de la versión que se crea: nunca es la que ya estaba.
          { dato: 'Nota de la versión', en: () => null, mio: nota, claves: ['nota'] },
        ],
        completo: ({ receta }) => ({ modo: receta!.modo, rendimiento: receta!.rendimiento, insumos: receta!.insumos.map((i) => ({ productoId: i.producto.id, cantidad: i.cantidad, mermaPct: i.mermaPct })) }),
        sinBase: ({ receta }) => (receta ? null : 'La receta se desactivó. Si guardas lo tuyo, se crea de nuevo con todo lo que ves aquí.'),
      });
      if (res.fin === 'guardada') await alGuardar(res.datos);
      else if (res.fin === 'descartada') await alDescartar(res.aviso);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos guardar la receta'));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} className="formulario">
      {aviso && <FichaRecargada aviso={aviso} />}
      <section className="tarjeta">
        <fieldset disabled={!editable} className="sin-borde">
          <div className="cabecera-receta">
            <label className="campo">
              <span className="etiqueta">Modo</span>
              <select value={modo} onChange={(e) => setModo(e.target.value as ModoReceta)}>
                <option value="venta">{MODOS_RECETA.venta.texto}: plato o trago</option>
                <option value="produccion">{MODOS_RECETA.produccion.texto}: elaborado con stock</option>
              </select>
              <small className="campo-ayuda">{MODOS_RECETA[modo].ayuda}</small>
            </label>
            <div className="campo">
              <label htmlFor="rendimiento-receta">Rendimiento</label>
              <span className="entrada-unidad">
                <input
                  id="rendimiento-receta"
                  type="number"
                  min={0.001}
                  step="any"
                  value={rendimiento}
                  onChange={(e) => setRendimiento(e.target.value)}
                  aria-invalid={intentado && !rendValido ? true : undefined}
                  aria-describedby="rendimiento-ayuda"
                  required
                />
                <span>{sufijo(p.unidad)}</span>
              </span>
              <small id="rendimiento-ayuda" className="campo-ayuda">Cuánto da la receta: 1 plato, 5 kg de salsa.</small>
            </div>
            <div className="campo">
              <span className="etiqueta">Precio de venta</span>
              <strong>{formatearPesos(p.precio)}</strong>
              <small className="campo-ayuda">{p.exento ? 'Exento de IVA' : `${formatearPesos(p.precioNeto)} neto, sin IVA`}</small>
            </div>
          </div>
          {modo === 'venta' && r?.modo === 'produccion' && p.stock > 0 && (
            <Aviso tipo="practica">Hoy hay {cantidad(p.stock, p.unidad)} en stock. Con receta de venta, el producto deja de descontar su stock al venderlo.</Aviso>
          )}
        </fieldset>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-titulo-relleno">
          <h2>Insumos</h2>
          <p className="tenue chico">
            Cantidad bruta para el rendimiento completo, en la unidad del insumo. La merma es lo que se pierde (cáscaras,
            recortes): el consumo real por unidad es cantidad ÷ (1 − merma) ÷ rendimiento.
          </p>
        </div>
        {lineas.length === 0 ? (
          <p className="vacio tenue">{editable ? 'Agrega los insumos que lleva.' : 'Sin insumos.'}</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla compacta tabla-insumos">
              <caption className="visualmente-oculto">Insumos de la receta con su costo por {cantidad(1, p.unidad)}</caption>
              <thead>
                <tr>
                  <th scope="col">Insumo</th>
                  <th scope="col">Cantidad</th>
                  <th scope="col">Merma</th>
                  <th scope="col" className="numero">Consumo por {sufijo(p.unidad)}</th>
                  <th scope="col" className="numero">Costo unitario</th>
                  <th scope="col" className="numero">Costo de la línea</th>
                  <th scope="col">% del costo</th>
                  {editable && <th scope="col"><span className="visualmente-oculto">Acciones</span></th>}
                </tr>
              </thead>
              <tbody>
                {calculadas.map((l) => {
                  const pct = costoTotal > 0 ? (l.costoLinea / costoTotal) * 100 : null;
                  const sinStock = l.stock !== null && l.stock <= 0;
                  return (
                    <tr key={l.clave}>
                      <td className="celda-insumo">
                        <strong>{l.producto.nombre}</strong>
                        <div className="tenue chico">
                          {[l.producto.sku, l.esElaborado ? 'elaborado' : null, l.producto.tipo === 'pack' ? 'pack: se descuenta su base' : null].filter(Boolean).join(' · ')}
                          {sinStock && <span> · <span aria-hidden="true">▲ </span>sin stock</span>}
                        </div>
                      </td>
                      <td>
                        <span className="entrada-unidad">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={l.cantidad}
                            onChange={(e) => cambiar(l.clave, { cantidad: e.target.value })}
                            aria-label={`Cantidad de ${l.producto.nombre}, en ${sufijo(l.producto.unidad)}`}
                            aria-invalid={(intentado || l.cantidad !== '') && !l.cantValida ? true : undefined}
                            disabled={!editable}
                          />
                          <span>{sufijo(l.producto.unidad)}</span>
                        </span>
                      </td>
                      <td>
                        <span className="entrada-unidad">
                          <input
                            type="number"
                            min={0}
                            max={99}
                            step="any"
                            value={l.merma}
                            onChange={(e) => cambiar(l.clave, { merma: e.target.value })}
                            aria-label={`Merma de ${l.producto.nombre}, en %`}
                            aria-invalid={!l.mermaValida ? true : undefined}
                            disabled={!editable}
                            className="corto"
                          />
                          <span>%</span>
                        </span>
                      </td>
                      <td className="numero">{l.consumo > 0 ? `${numero(l.consumo, 4)} ${sufijo(l.producto.unidad)}` : '—'}</td>
                      <td className="numero">
                        {l.costoUnitario === null ? (
                          <span className="tenue chico">Al guardar</span>
                        ) : (
                          <>
                            {pesosUnitarios(l.costoUnitario)}
                            <div className="tenue chico">
                              {l.origen === 'receta' ? 'de su receta' : l.origen === 'sin_costo' ? <span className="texto-peligro">sin costo</span> : `por ${sufijo(l.producto.unidad)}`}
                            </div>
                          </>
                        )}
                      </td>
                      <td className="numero">{l.consumo > 0 && l.costoUnitario !== null ? pesosUnitarios(l.costoLinea) : '—'}</td>
                      <td><BarraCosto pct={pct} etiqueta={l.producto.nombre} /></td>
                      {editable && (
                        <td>
                          <button type="button" className="boton fantasma chico" onClick={() => setLineas((ls) => ls.filter((x) => x.clave !== l.clave))} aria-label={`Quitar ${l.producto.nombre}`}>
                            Quitar
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {editable && (
          <div className="pie-grilla">
            {agregando ? (
              <div className="rejilla-2">
                <BuscadorProducto
                  etiqueta="Agregar insumo"
                  tipos={['simple', 'pesable', 'pack']}
                  excluir={[p.id, ...lineas.map((l) => l.producto.id)]}
                  alElegir={(prod) => void agregar(prod)}
                  autoFocus
                />
                <div>
                  <button type="button" className="boton fantasma chico" onClick={() => setAgregando(false)}>Cancelar</button>
                </div>
              </div>
            ) : (
              <div>
                <button type="button" className="boton secundario chico" onClick={() => setAgregando(true)}><IconoMas tam={14} /> Agregar insumo</button>
              </div>
            )}
          </div>
        )}
        <dl className="resumen-receta" aria-live="polite">
          <div>
            <dt>Costo por {cantidad(1, p.unidad)} (hoy)</dt>
            <dd>{pesosUnitarios(costoTotal)}</dd>
          </div>
          {r && (
            <div>
              <dt>Costo estándar vigente</dt>
              <dd title={`Congelado el ${fechaHora(r.costoCalculadoEn)}`}>{pesosUnitarios(r.costoEstandar)}</dd>
            </div>
          )}
          {esVenta && (
            <>
              <div>
                <dt>Precio neto</dt>
                <dd>{formatearPesos(p.precioNeto)}</dd>
              </div>
              <div>
                <dt>Margen</dt>
                <dd className={margen < 0 ? 'texto-peligro' : undefined}>
                  {pesosUnitarios(margen)} <span className="chico">({porcentaje(margenPct === null ? null : Math.round(margenPct * 10) / 10)})</span>
                </dd>
              </div>
            </>
          )}
          {!esVenta && (
            <div>
              <dt>Costo de la receta completa</dt>
              <dd>{rendValido ? pesosUnitarios(costoTotal * rend) : '—'}</dd>
            </div>
          )}
        </dl>
        {sinCostoConocido && (
          <p className="tenue chico relleno-lateral">Hay insumos sin costo conocido: el costo se completa al guardar, con el costo que calcule el sistema.</p>
        )}
      </section>

      {editable && (
        <section className="tarjeta">
          <Campo etiqueta="Nota de la versión (opcional)" valor={nota} alCambiar={setNota} maxLength={500} placeholder="Cambio de proveedor de la carne, porción de 250 g…" />
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones acciones-guardar">
            <p className="tenue chico">Guardar crea la versión {(r?.version ?? d.versiones[0]?.version ?? 0) + 1} y congela su costo estándar con los costos de hoy.</p>
            <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : r ? 'Guardar versión nueva' : 'Crear receta'}</button>
          </div>
        </section>
      )}
    </form>
  );
}

/** Las versiones, de la más nueva a la más antigua, con lo que llevaba cada una: así se explican los costos pasados. */
function Historial({ detalle: d }: { detalle: RecetaDetalle }) {
  const u = d.producto.unidad;
  return (
    <section className="tarjeta">
      <h2>Historial de versiones</h2>
      {d.versiones.length === 0 ? (
        <p className="tenue">Todavía no tiene versiones.</p>
      ) : (
        <ul className="lista-simple">
          {d.versiones.map((v) => (
            <li key={v.id}>
              <div>
                <strong>Versión {v.version}</strong>{' '}
                {v.vigente ? <span className="insignia exito">Vigente</span> : <span className="insignia neutra">Desactivada</span>}
              </div>
              <div className="tenue chico">
                {MODOS_RECETA[v.modo]?.texto ?? v.modo} · rinde {cantidad(v.rendimiento, u)} · estándar {pesosUnitarios(v.costoEstandar)} por {cantidad(1, u)}
              </div>
              <div className="tenue chico">
                Creada el {fechaHora(v.creadoEn)} por {v.creadoPor}{v.desactivadaEn ? ` · hasta el ${fechaHora(v.desactivadaEn)}` : ''}
              </div>
              {v.nota && <div className="chico">{v.nota}</div>}
              <details className="datos-grafico">
                <summary>Ver sus {plural(v.insumos.length, 'insumo')}</summary>
                <table className="tabla compacta">
                  <caption className="visualmente-oculto">Insumos de la versión {v.version}</caption>
                  <thead><tr><th scope="col">Insumo</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Merma</th><th scope="col" className="numero">Costo estándar</th></tr></thead>
                  <tbody>
                    {v.insumos.map((i) => (
                      <tr key={i.producto.id}>
                        <td>{i.producto.nombre}</td>
                        <td className="numero">{cantidad(i.cantidad, i.producto.unidad)}</td>
                        <td className="numero">{porcentaje(i.mermaPct)}</td>
                        <td className="numero">{pesosUnitarios(i.costoUnitarioEstandar)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Recetas vigentes que usan este producto como insumo. */
function DondeSeUsaTarjeta({ productoId }: { productoId: string }) {
  const consulta = useQuery({
    queryKey: ['receta', productoId, 'donde-se-usa'],
    queryFn: async () => (await api.get<DondeSeUsa[]>(`/recetas/${productoId}/donde-se-usa`)).data,
  });
  return (
    <section className="tarjeta">
      <h2>Dónde se usa</h2>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}
      {consulta.data && consulta.data.length === 0 && <p className="tenue">Ninguna receta vigente lo usa como insumo.</p>}
      {consulta.data && consulta.data.length > 0 && (
        <ul className="lista-simple">
          {consulta.data.map((u) => (
            <li key={u.recetaId}>
              <Link to={`/recetas/${u.producto.id}`}>{u.producto.nombre}</Link>
              <span className="tenue chico">
                {' '}· {MODOS_RECETA[u.modo]?.texto ?? u.modo} · {numero(u.cantidad)} por receta{u.mermaPct ? ` con ${porcentaje(u.mermaPct)} de merma` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ArbolSubrecetas({ nodos }: { nodos: NodoArbol[] }) {
  return (
    <ul className="arbol-subrecetas">
      {nodos.map((n) => (
        <li key={n.producto.id}>
          {n.hijos.length > 0 ? <Link to={`/recetas/${n.producto.id}`}>{n.producto.nombre}</Link> : n.producto.nombre}
          <span className="tenue chico"> · {numero(n.consumoPorUnidad, 4)} {sufijo(n.producto.unidad)} · {pesosUnitarios(n.costoLinea)}</span>
          {n.hijos.length > 0 && <ArbolSubrecetas nodos={n.hijos} />}
        </li>
      ))}
    </ul>
  );
}

function DialogoDesactivar({ producto, alCerrar, alListo }: { producto: RecetaDetalle['producto']; alCerrar(): void; alListo(): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const desactivar = async () => {
    setError('');
    setEnviando(true);
    try {
      await api.delete(`/recetas/${producto.id}`);
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Desactivar la receta" alCerrar={alCerrar}>
      <p>
        «{producto.nombre}» deja de tener receta: si se vende, descuenta su propio stock como antes, y no se puede producir
        con órdenes de producción. La versión queda en el historial.
      </p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button type="button" className="boton peligro" onClick={desactivar} disabled={enviando}>{enviando ? 'Desactivando…' : 'Desactivar'}</button>
      </div>
    </Modal>
  );
}
