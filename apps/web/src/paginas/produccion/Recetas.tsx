import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { cantidad, fechaHora, plural } from '../../formato';
import { useParametros } from '../../parametros';
import Modal from '../../componentes/Modal';
import {
  MODOS_RECETA,
  pesosUnitarios,
  porcentaje,
  umbralMargenPorRubro,
  type ModoReceta,
  type RecetaResumen,
  type RespuestaRecalcular,
} from './tipos';

/**
 * Recetas vigentes: qué cuesta hoy cada plato contra su costo estándar y cuánto deja. Arriba, las cifras que piden
 * atención (platos bajo el margen mínimo, costos que subieron); abajo, la lista para profundizar.
 */
export default function Recetas() {
  const { puede, yo } = useAuth();
  const { recetaAlertaCosto } = useParametros();
  const editable = puede('recetas.editar');
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const modoParam = parametros.get('modo');
  const modo: ModoReceta | '' = modoParam === 'venta' || modoParam === 'produccion' ? modoParam : '';
  const [texto, setTexto] = useState(parametros.get('buscar') ?? '');
  const [buscar, setBuscar] = useState(texto.trim());
  const [umbral, setUmbral] = useState(String(umbralMargenPorRubro(yo?.empresa.rubro)));
  const [recalculando, setRecalculando] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 300);
    return () => clearTimeout(espera);
  }, [texto]);

  const lista = useQuery({
    queryKey: ['recetas', modo, buscar],
    queryFn: async () => (await api.get<RecetaResumen[]>('/recetas', { params: { modo: modo || undefined, buscar: buscar || undefined } })).data,
    placeholderData: keepPreviousData,
  });
  const umbralNum = Number(umbral.replace(',', '.'));
  const umbralValido = Number.isFinite(umbralNum) && umbralNum >= 0 && umbralNum <= 100;
  const bajoUmbral = (r: RecetaResumen) => umbralValido && r.modo === 'venta' && r.margenActualPct !== null && r.margenActualPct < umbralNum;
  const filtrado = !!(modo || buscar);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Recetas</h1>
          <p className="tenue">
            Lo que lleva cada plato o elaborado, con mermas y rendimiento. El costo actual se calcula con los costos de hoy y
            se compara con el estándar, que queda congelado al guardar o recalcular.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton secundario" onClick={() => setRecalculando(true)}>Recalcular costos</button>
            <Link to="/recetas/nueva" className="boton primario"><IconoMas tam={16} /> Nueva receta</Link>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar por producto o SKU" placeholder="Buscar por producto o SKU…" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <select
          aria-label="Modo"
          value={modo}
          onChange={(e) => setParametros(e.target.value ? { modo: e.target.value } : {}, { replace: true })}
        >
          <option value="">Todos los modos</option>
          <option value="venta">De venta (platos)</option>
          <option value="produccion">De producción (elaborados)</option>
        </select>
        <label className="umbral-margen">
          <span className="chico">Margen mínimo (%)</span>
          <input type="number" min={0} max={100} step="any" value={umbral} onChange={(e) => setUmbral(e.target.value)} aria-invalid={!umbralValido || undefined} />
        </label>
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      {lista.isLoading && <div className="cifras-clave">{Array.from({ length: 4 }, (_, i) => <div key={i} className="cifra-clave esqueleto" />)}</div>}
      {lista.data && lista.data.length > 0 && <CifrasRecetas recetas={lista.data} umbral={umbralValido ? umbralNum : null} filtrado={filtrado} />}

      <section className="tarjeta sin-relleno">
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {lista.data && lista.data.length === 0 && (
          <div className="vacio">
            {filtrado ? (
              <p className="tenue">No hay recetas que coincidan con la búsqueda.</p>
            ) : (
              <>
                <p className="tenue">Todavía no hay recetas. Sin recetas, los productos se venden y cuestan como siempre.</p>
                {editable && <Link to="/recetas/nueva" className="boton secundario">Crear la primera receta</Link>}
              </>
            )}
          </div>
        )}
        {lista.data && lista.data.length > 0 && (
          <div className="tabla-desplazable">
            <table className="tabla">
              <caption className="visualmente-oculto">Recetas vigentes con su costo y margen</caption>
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  <th scope="col">Modo</th>
                  <th scope="col" className="numero">Costo estándar</th>
                  <th scope="col" className="numero">Costo actual</th>
                  <th scope="col" className="numero">Precio neto</th>
                  <th scope="col" className="numero">Margen actual</th>
                </tr>
              </thead>
              <tbody>
                {lista.data.map((r) => {
                  const bajo = bajoUmbral(r);
                  const sube = r.variacionPct !== null && r.variacionPct >= recetaAlertaCosto;
                  const baja = r.variacionPct !== null && r.variacionPct <= -recetaAlertaCosto;
                  return (
                    <tr key={r.id} className={`fila-enlace${r.producto.activo ? '' : ' inactiva'}`} onClick={() => navegar(`/recetas/${r.producto.id}`)}>
                      <td>
                        <Link to={`/recetas/${r.producto.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{r.producto.nombre}</strong></Link>
                        <div className="tenue chico">
                          {[r.producto.sku, r.producto.categoria?.nombre, `versión ${r.version}`, plural(r.insumos, 'insumo'), r.producto.activo ? null : 'inactivo'].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td>
                        {MODOS_RECETA[r.modo]?.texto ?? r.modo}
                        <div className="tenue chico">rinde {cantidad(r.rendimiento, r.producto.unidad)}</div>
                      </td>
                      <td className="numero">
                        {pesosUnitarios(r.costoEstandar)}
                        <div className="tenue chico" title={`Congelado el ${fechaHora(r.costoCalculadoEn)}`}>{new Date(r.costoCalculadoEn).toLocaleDateString('es-CL')}</div>
                      </td>
                      <td className="numero">
                        {pesosUnitarios(r.costoActual)}
                        {r.variacionPct !== null && r.variacionPct !== 0 && (
                          <div className={`chico ${sube ? 'costo-sube' : baja ? 'costo-baja' : 'tenue'}`}>
                            <span aria-hidden="true">{r.variacionPct > 0 ? '▲ ' : '▼ '}</span>
                            {r.variacionPct > 0 ? 'sube' : 'baja'} {porcentaje(Math.abs(r.variacionPct))}
                          </div>
                        )}
                      </td>
                      <td className="numero">
                        {r.precioNeto !== null ? formatearPesos(r.precioNeto) : <span className="tenue">—</span>}
                        {r.modo === 'venta' && <div className="tenue chico">{formatearPesos(r.precio)} con IVA</div>}
                      </td>
                      <td className="numero">
                        {r.modo !== 'venta' || r.margenActual === null ? (
                          <span className="tenue" title="Los elaborados no se venden: su costo pasa al plato que los usa">—</span>
                        ) : (
                          <>
                            <span className={bajo ? 'margen-bajo' : undefined}>
                              {bajo && <span className="margen-bajo-icono" aria-hidden="true">▼</span>}
                              {porcentaje(r.margenActualPct)}
                            </span>
                            <div className={`chico ${r.margenActual < 0 ? 'texto-peligro' : 'tenue'}`}>
                              {pesosUnitarios(r.margenActual)}{bajo ? ' · bajo el mínimo' : ''}
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {recalculando && <DialogoRecalcular alCerrar={() => setRecalculando(false)} />}
    </div>
  );
}

/** Las cifras que piden atención: cuántas recetas hay, el margen típico de los platos y cuántos están en problemas. */
function CifrasRecetas({ recetas, umbral, filtrado }: { recetas: RecetaResumen[]; umbral: number | null; filtrado: boolean }) {
  const { recetaAlertaCosto } = useParametros();
  const platos = recetas.filter((r) => r.modo === 'venta' && r.margenActualPct !== null);
  const elaborados = recetas.filter((r) => r.modo === 'produccion').length;
  const ventaNeta = platos.reduce((t, r) => t + (r.precioNeto ?? 0), 0);
  const margenTotal = platos.reduce((t, r) => t + (r.margenActual ?? 0), 0);
  const margenMedio = ventaNeta > 0 ? Math.round((margenTotal / ventaNeta) * 1000) / 10 : null;
  const bajos = umbral === null ? [] : platos.filter((r) => (r.margenActualPct ?? 0) < umbral);
  const suben = recetas.filter((r) => r.variacionPct !== null && r.variacionPct >= recetaAlertaCosto);
  const ambito = filtrado ? ' (en la búsqueda)' : '';

  return (
    <section className="cifras-clave" aria-label="Cifras clave de las recetas">
      <div className="cifra-clave">
        <span className="cifra-rotulo">Recetas vigentes{ambito}</span>
        <span className="cifra-valor">{recetas.length.toLocaleString('es-CL')}</span>
        <span className="cifra-contexto tenue">{plural(recetas.length - elaborados, 'de venta', 'de venta')} · {plural(elaborados, 'elaborado')}</span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Margen medio de los platos</span>
        <span className="cifra-valor">{porcentaje(margenMedio)}</span>
        <span className="cifra-contexto tenue">
          {platos.length ? `Vendiendo uno de cada plato, con los costos de hoy${umbral !== null ? `; mínimo ${porcentaje(umbral)}` : ''}.` : 'Sin platos con precio.'}
        </span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Platos bajo el mínimo</span>
        <span className={`cifra-valor${bajos.length ? ' texto-peligro' : ''}`}>{bajos.length ? <><span aria-hidden="true">▼ </span>{bajos.length}</> : '0'}</span>
        <span className="cifra-contexto tenue">
          {umbral === null ? 'Indica un margen mínimo válido.' : bajos.length ? bajos.slice(0, 3).map((r) => r.producto.nombre).join(', ') + (bajos.length > 3 ? '…' : '') : `Todos dejan ${porcentaje(umbral)} o más.`}
        </span>
      </div>
      <div className="cifra-clave">
        <span className="cifra-rotulo">Costo subió {recetaAlertaCosto} % o más</span>
        <span className={`cifra-valor${suben.length ? ' texto-peligro' : ''}`}>{suben.length ? <><span aria-hidden="true">▲ </span>{suben.length}</> : '0'}</span>
        <span className="cifra-contexto tenue">
          {suben.length ? 'Contra su costo estándar. Revisa el precio o recalcula los costos.' : 'Los costos de hoy siguen cerca del estándar.'}
        </span>
      </div>
    </section>
  );
}

/** Recalcular: congela el costo estándar de todas las recetas vigentes con los costos de hoy y muestra cuánto cambió cada una. */
function DialogoRecalcular({ alCerrar }: { alCerrar(): void }) {
  const qc = useQueryClient();
  const [resultado, setResultado] = useState<RespuestaRecalcular | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const recalcular = async () => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaRecalcular>('/recetas/recalcular');
      setResultado(data);
      await qc.invalidateQueries({ queryKey: ['recetas'] });
      await qc.invalidateQueries({ queryKey: ['receta'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  const cambiadas = resultado?.recetas.filter((r) => r.variacion !== 0) ?? [];
  return (
    <Modal titulo="Recalcular costos estándar" alCerrar={alCerrar} ancho>
      {!resultado ? (
        <>
          <p>
            El costo estándar de <strong>todas las recetas vigentes</strong> pasa a ser el costo de hoy. No se crean versiones
            nuevas y los costos de las ventas y órdenes ya hechas no cambian.
          </p>
          <p className="tenue chico">Desde ahora, la variación de las órdenes de producción se mide contra el estándar nuevo.</p>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
            <button type="button" className="boton primario" onClick={recalcular} disabled={enviando}>{enviando ? 'Recalculando…' : 'Recalcular'}</button>
          </div>
        </>
      ) : (
        <>
          <Aviso tipo="exito">
            Se actualizaron {plural(resultado.actualizadas, 'receta')}.{cambiadas.length ? ` ${plural(cambiadas.length, 'cambió', 'cambiaron')} de costo.` : ' Ninguna cambió de costo.'}
          </Aviso>
          {cambiadas.length > 0 && (
            <div className="tabla-desplazable vista-previa-consumos">
              <table className="tabla compacta">
                <caption className="visualmente-oculto">Costo estándar anterior y nuevo por receta</caption>
                <thead><tr><th scope="col">Receta</th><th scope="col" className="numero">Anterior</th><th scope="col" className="numero">Nuevo</th><th scope="col" className="numero">Variación</th></tr></thead>
                <tbody>
                  {cambiadas.map((r) => (
                    <tr key={r.recetaId}>
                      <td>{r.producto.nombre}<div className="tenue chico">{MODOS_RECETA[r.modo]?.texto ?? r.modo} · versión {r.version}</div></td>
                      <td className="numero">{pesosUnitarios(r.anterior)}</td>
                      <td className="numero">{pesosUnitarios(r.nuevo)}</td>
                      <td className={`numero ${r.variacion > 0 ? 'costo-sube' : 'costo-baja'}`}>
                        <span aria-hidden="true">{r.variacion > 0 ? '▲ ' : '▼ '}</span>
                        {r.variacion > 0 ? '+' : '−'}{pesosUnitarios(Math.abs(r.variacion))}
                        {r.variacionPct !== null && <div className="chico">{porcentaje(r.variacionPct)}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="acciones">
            <button type="button" className="boton primario" onClick={alCerrar}>Listo</button>
          </div>
        </>
      )}
    </Modal>
  );
}
