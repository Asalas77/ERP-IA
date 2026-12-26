import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { cantidad, fechaDia } from '../../formato';
import type { Sucursal } from '../../tipos';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import {
  ESTADOS_ORDEN_PRODUCCION,
  leerNumero,
  pesosConSigno,
  pesosUnitarios,
  porcentaje,
  SENTIDOS,
  sentidoDe,
  type EstadoOrdenProduccion,
  type OrdenProduccionDetalle,
  type OrdenProduccionResumen,
  type RecetaResumen,
  type SimulacionOrden,
} from './tipos';

/** Órdenes de producción: lo que se elabora antes (salsas, masas, pan), con su costo estándar y, al terminar, el real. */
export default function OrdenesProduccion() {
  const { puede } = useAuth();
  const operar = puede('produccion.operar');
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const estado = parametros.get('estado') ?? 'abiertas';
  const desde = parametros.get('desde') ?? '';
  const hasta = parametros.get('hasta') ?? '';
  const productoId = parametros.get('productoId') ?? '';
  const [nueva, setNueva] = useState(parametros.get('nueva') === '1');
  const cambiarFiltro = (clave: string, valor: string) => {
    const p = new URLSearchParams(parametros);
    if (valor) p.set(clave, valor);
    else p.delete(clave);
    p.delete('nueva');
    setParametros(p, { replace: true });
  };

  // «Abiertas» no es un estado de la API: se piden todas y se dejan las planificadas y en proceso.
  const lista = useQuery({
    queryKey: ['ordenes-produccion', estado, desde, hasta, productoId],
    queryFn: async () =>
      (await api.get<OrdenProduccionResumen[]>('/produccion/ordenes', {
        params: { estado: estado && estado !== 'abiertas' ? estado : undefined, desde: desde || undefined, hasta: hasta || undefined, productoId: productoId || undefined },
      })).data,
    placeholderData: keepPreviousData,
  });
  const filas = estado === 'abiertas' ? lista.data?.filter((o) => o.estado === 'planificada' || o.estado === 'en_proceso') : lista.data;

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Órdenes de producción</h1>
          <p className="tenue">
            Se planifican con una receta de producción. Al terminarlas se descuentan los insumos reales y el elaborado entra
            al stock a su costo real. La comparación con el estándar está en <Link to="/produccion/variaciones">Estándar contra real</Link>.
          </p>
        </div>
        {operar && !nueva && <button className="boton primario" onClick={() => setNueva(true)}><IconoMas tam={16} /> Nueva orden</button>}
      </header>

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => cambiarFiltro('estado', e.target.value)}>
          <option value="abiertas">Abiertas</option>
          <option value="">Todas</option>
          {Object.entries(ESTADOS_ORDEN_PRODUCCION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <label className="filtro-fecha">
          <span>Desde</span>
          <input type="date" value={desde} max={hasta || undefined} onChange={(e) => cambiarFiltro('desde', e.target.value)} />
        </label>
        <label className="filtro-fecha">
          <span>Hasta</span>
          <input type="date" value={hasta} min={desde || undefined} onChange={(e) => cambiarFiltro('hasta', e.target.value)} />
        </label>
        {productoId && (
          <span className="chico">
            Solo {lista.data?.[0]?.producto.nombre ?? 'un producto'}{' '}
            <button type="button" className="boton fantasma chico" onClick={() => cambiarFiltro('productoId', '')}>Ver todos los productos</button>
          </span>
        )}
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {filas && filas.length === 0 && (
          <div className="vacio">
            <p className="tenue">{estado === 'abiertas' ? 'No hay órdenes abiertas.' : 'No hay órdenes con esos filtros.'}</p>
            {operar && <button className="boton secundario" onClick={() => setNueva(true)}>Planificar una orden</button>}
          </div>
        )}
        {filas && filas.length > 0 && (
          <div className="tabla-desplazable">
            <table className="tabla">
              <caption className="visualmente-oculto">Órdenes de producción</caption>
              <thead>
                <tr>
                  <th scope="col">Orden</th>
                  <th scope="col">Producto</th>
                  <th scope="col" className="numero">Cantidad</th>
                  <th scope="col" className="numero">Costo estándar</th>
                  <th scope="col" className="numero">Costo real</th>
                  <th scope="col" className="numero">Variación</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {filas.map((o) => {
                  const e = ESTADOS_ORDEN_PRODUCCION[o.estado as EstadoOrdenProduccion] ?? { texto: o.estado, tono: 'neutra' as const };
                  const s = o.variacion !== null ? SENTIDOS[sentidoDe(o.variacion)] : null;
                  return (
                    <tr key={o.id} className="fila-enlace" onClick={() => navegar(`/produccion/${o.id}`)}>
                      <td>
                        <Link to={`/produccion/${o.id}`} onClick={(ev) => ev.stopPropagation()}><strong>OP N° {o.numero}</strong></Link>
                        <div className="tenue chico">{fechaDia(o.fecha)} · {o.sucursal.nombre} · {o.creadaPor}</div>
                      </td>
                      <td>{o.producto.nombre}<div className="tenue chico">receta versión {o.receta.version}</div></td>
                      <td className="numero">
                        {cantidad(o.cantidadProducida ?? o.cantidadPlanificada, o.producto.unidad)}
                        {o.cantidadProducida !== null && o.cantidadProducida !== o.cantidadPlanificada && (
                          <div className="tenue chico">de {cantidad(o.cantidadPlanificada, o.producto.unidad)} planificadas</div>
                        )}
                      </td>
                      <td className="numero">{formatearPesos(o.costoEstandar)}</td>
                      <td className="numero">{o.costoReal !== null ? formatearPesos(o.costoReal) : <span className="tenue">—</span>}</td>
                      <td className="numero">
                        {o.variacion !== null && s ? (
                          <span className={s.clase}>
                            <span aria-hidden="true">{s.icono} </span>
                            {pesosConSigno(o.variacion, formatearPesos)}
                            <div className="chico">{s.texto}{o.variacionPct !== null ? ` · ${porcentaje(Math.abs(o.variacionPct))}` : ''}</div>
                          </span>
                        ) : (
                          <span className="tenue">—</span>
                        )}
                      </td>
                      <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {nueva && <DialogoNuevaOrden alCerrar={() => setNueva(false)} alCrear={(o) => navegar(`/produccion/${o.id}`)} />}
    </div>
  );
}

/**
 * Planificar: receta de producción, cantidad, sucursal y fecha. Mientras se escribe, la API simula la orden (sin crear
 * nada) y se ven los consumos teóricos, el stock de cada insumo y el costo estándar.
 */
function DialogoNuevaOrden({ alCerrar, alCrear }: { alCerrar(): void; alCrear(o: OrdenProduccionDetalle): void }) {
  const qc = useQueryClient();
  const recetas = useQuery({
    queryKey: ['recetas', 'produccion', ''],
    queryFn: async () => (await api.get<RecetaResumen[]>('/recetas', { params: { modo: 'produccion' } })).data,
  });
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = (sucursales.data ?? []).filter((s) => s.activa);
  const [productoId, setProductoId] = useState('');
  const [cantidadTexto, setCantidadTexto] = useState('');
  const [sucursalId, setSucursalId] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const disponibles = (recetas.data ?? []).filter((r) => r.producto.activo);
  const producto = productoId || disponibles[0]?.producto.id || '';
  const receta = disponibles.find((r) => r.producto.id === producto);
  const sucursal = sucursalId || activas[0]?.id || '';
  const cant = leerNumero(cantidadTexto);
  const enteroRequerido = receta?.producto.unidad === 'UN';
  const cantValida = cant > 0 && (!enteroRequerido || Number.isInteger(cant));

  // Vista previa: se simula con una pausa para no consultar en cada tecla.
  const cuerpo = producto && sucursal && cantValida ? JSON.stringify({ productoId: producto, sucursalId: sucursal, cantidad: cant }) : '';
  const [pausado, setPausado] = useState(cuerpo);
  useEffect(() => {
    const t = setTimeout(() => setPausado(cuerpo), 350);
    return () => clearTimeout(t);
  }, [cuerpo]);
  const simulacion = useQuery({
    queryKey: ['produccion', 'simular', pausado],
    queryFn: async () => (await api.post<SimulacionOrden>('/produccion/ordenes/simular', JSON.parse(pausado))).data,
    enabled: !!pausado,
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const vista = pausado && cuerpo ? simulacion.data : undefined;
  const faltan = vista?.consumos.filter((c) => c.stock < c.cantidadTeorica) ?? [];

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!producto) return setError('Elige la receta de producción');
    if (!sucursal) return setError('Elige la sucursal donde se produce');
    if (!cantValida) return setError(enteroRequerido ? 'La cantidad debe ser un número entero mayor que cero' : 'La cantidad debe ser mayor que cero');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<OrdenProduccionDetalle>('/produccion/ordenes', {
        productoId: producto,
        sucursalId: sucursal,
        cantidad: cant,
        fecha: fecha || undefined,
        nota: nota.trim() || undefined,
      });
      await qc.invalidateQueries({ queryKey: ['ordenes-produccion'] });
      alCrear(data);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva orden de producción" alCerrar={alCerrar} ancho>
      {recetas.isLoading ? (
        <p className="tenue">Cargando las recetas…</p>
      ) : recetas.error ? (
        <Aviso tipo="error">{mensajeError(recetas.error)}</Aviso>
      ) : disponibles.length === 0 ? (
        <>
          <p className="tenue">No hay recetas de producción. Crea una receta en modo «Producción» para el elaborado (salsa, masa, pan) y vuelve aquí.</p>
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
            <Link to="/recetas/nueva" className="boton primario">Crear una receta</Link>
          </div>
        </>
      ) : (
        <form className="formulario" onSubmit={crear}>
          <div className="rejilla-2">
            <label className="campo">
              <span className="etiqueta">Receta de producción</span>
              <select value={producto} onChange={(e) => setProductoId(e.target.value)}>
                {disponibles.map((r) => (
                  <option key={r.producto.id} value={r.producto.id}>
                    {r.producto.nombre} (rinde {cantidad(r.rendimiento, r.producto.unidad)})
                  </option>
                ))}
              </select>
            </label>
            <Campo
              etiqueta={`Cantidad a producir${receta ? ` (${cantidad(2, receta.producto.unidad).split(' ')[1]})` : ''}`}
              type="number"
              min={enteroRequerido ? 1 : 0.001}
              step={enteroRequerido ? 1 : 'any'}
              valor={cantidadTexto}
              alCambiar={setCantidadTexto}
              error={cantidadTexto && !cantValida ? (enteroRequerido ? 'Un número entero mayor que cero' : 'Mayor que cero') : undefined}
              ayuda={receta ? `Costo estándar ${pesosUnitarios(receta.costoEstandar)} por ${cantidad(1, receta.producto.unidad)}` : undefined}
              required
            />
            {activas.length > 1 && (
              <label className="campo">
                <span className="etiqueta">Se produce en</span>
                <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)}>
                  {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </label>
            )}
            <Campo etiqueta="Fecha planificada" type="date" valor={fecha} alCambiar={setFecha} />
          </div>

          {vista ? (
            <div>
              <h3 className="chico">Consumos teóricos</h3>
              <div className="tabla-desplazable vista-previa-consumos">
                <table className="tabla compacta">
                  <caption className="visualmente-oculto">Consumos teóricos de la orden</caption>
                  <thead><tr><th scope="col">Insumo</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Stock</th><th scope="col" className="numero">Costo estándar</th></tr></thead>
                  <tbody>
                    {vista.consumos.map((c) => {
                      const falta = c.stock < c.cantidadTeorica;
                      return (
                        <tr key={c.linea}>
                          <td>{c.producto.nombre}</td>
                          <td className="numero">{cantidad(c.cantidadTeorica, c.producto.unidad)}</td>
                          <td className={`numero${falta ? ' texto-peligro' : ''}`}>
                            {cantidad(c.stock, c.producto.unidad)}
                            {falta && <div className="chico"><span aria-hidden="true">▲ </span>no alcanza</div>}
                          </td>
                          <td className="numero">{formatearPesos(c.costoTeorico)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p>
                <strong>Costo estándar: {formatearPesos(vista.costoEstandar)}</strong>{' '}
                <span className="tenue chico">({pesosUnitarios(vista.costoEstandarUnitario)} por {cantidad(1, vista.producto.unidad)})</span>
              </p>
              {faltan.length > 0 && (
                <p className="tenue chico">Algunos insumos no alcanzan con el stock de hoy. Igual se puede planificar: al terminar, el stock puede quedar negativo.</p>
              )}
            </div>
          ) : (
            <p className="tenue chico">
              {simulacion.error && pausado ? mensajeError(simulacion.error) : simulacion.isFetching ? 'Calculando los consumos…' : 'Indica la cantidad para ver los consumos y el costo estándar.'}
            </p>
          )}

          <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
          <p className="tenue chico">Planificar no mueve stock: los insumos se descuentan al terminar la orden.</p>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
            <button className="boton primario" disabled={enviando}>{enviando ? 'Planificando…' : 'Planificar orden'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
