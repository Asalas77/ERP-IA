import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos, netoDesdeBruto, parsearMonto } from '@erpia/dominio';
import { useTasaIva } from '../../impuestos';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { plural } from '../../formato';
import { porcentaje } from '../produccion/tipos';
import { useCategorias } from './Alcance';
import { Paginacion } from './Paginacion';
import { bajoElCosto, leerPorcentaje, type ListaDetalle, type ProductoEnLista, REDONDEOS, textoRedondeo } from './tipos';

/** /precios/listas/nueva o /precios/listas/:id: los datos de la lista y, ya creada, el precio de cada producto en ella. */
export default function Lista() {
  const { id = 'nueva' } = useParams();
  const nueva = id === 'nueva';
  const detalle = useQuery({
    queryKey: ['precios', 'lista', id],
    queryFn: async () => (await api.get<ListaDetalle>(`/precios/listas/${id}`)).data,
    enabled: !nueva,
  });
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/precios/listas">Listas de precios</Link></p>
        <h1>{nueva ? 'Nueva lista' : (detalle.data?.nombre ?? 'Lista de precios')}</h1>
        {detalle.data && (
          <p className="tenue">
            {detalle.data.clientes || detalle.data.sucursales
              ? `La usan ${[detalle.data.clientes && plural(detalle.data.clientes, 'cliente'), detalle.data.sucursales && plural(detalle.data.sucursales, 'sucursal', 'sucursales')].filter(Boolean).join(' y ')}.`
              : 'Nadie la usa todavía: elígela en la ficha de un cliente o en Sucursales y cajas.'}
          </p>
        )}
      </header>
      {detalle.error && <Aviso tipo="error">{mensajeError(detalle.error)}</Aviso>}
      {!nueva && detalle.isLoading && <p className="tenue">Cargando…</p>}
      {(nueva || detalle.data) && <Datos key={id} lista={detalle.data} />}
      {!nueva && detalle.data && <Productos key={`p-${id}`} listaId={id} />}
    </div>
  );
}

function Datos({ lista }: { lista?: ListaDetalle }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const { confirmar } = useConfirmar();
  const categorias = useCategorias();
  // Si se corta la conexión y se reintenta, la lista no se crea dos veces.
  const [idNuevo] = useState(() => crypto.randomUUID());
  const [nombre, setNombre] = useState(lista?.nombre ?? '');
  const [ajuste, setAjuste] = useState(String(lista?.ajustePorcentaje ?? 0).replace('.', ','));
  const [redondeo, setRedondeo] = useState(lista?.redondeo ?? 10);
  const [activa, setActiva] = useState(lista?.activa ?? true);
  const [ajustes, setAjustes] = useState((lista?.categorias ?? []).map((c) => ({ id: c.categoriaId, pct: String(c.ajustePorcentaje).replace('.', ',') })));
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [guardada, setGuardada] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const libres = (categorias.data ?? []).filter((c) => !ajustes.some((a) => a.id === c.id));
  const nombreCategoria = (id: string) => categorias.data?.find((c) => c.id === id)?.nombre ?? lista?.categorias.find((c) => c.categoriaId === id)?.nombre ?? '…';

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setGuardada(false);
    const general = leerPorcentaje(ajuste || '0');
    if (Number.isNaN(general)) return setErrores({ ajustePorcentaje: 'Escribe un número: -10 para cobrar un 10 % menos' });
    const malo = ajustes.find((a) => Number.isNaN(leerPorcentaje(a.pct)));
    if (malo) return setError(`Escribe el ajuste de ${nombreCategoria(malo.id)}`);
    setError('');
    setOcupado(true);
    const cuerpo = { nombre, ajustePorcentaje: general, redondeo, activa, categorias: ajustes.map((a) => ({ categoriaId: a.id, ajustePorcentaje: leerPorcentaje(a.pct) })) };
    try {
      const { data } = lista ? await api.patch<ListaDetalle>(`/precios/listas/${lista.id}`, cuerpo) : await api.post<ListaDetalle>('/precios/listas', { id: idNuevo, ...cuerpo });
      qc.setQueryData(['precios', 'lista', data.id], data);
      qc.invalidateQueries({ queryKey: ['precios'] });
      if (!lista) return navegar(`/precios/listas/${data.id}`, { replace: true });
      setGuardada(true);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  const eliminar = async () => {
    if (!(await confirmar({ titulo: `¿Eliminar la lista «${lista!.nombre}»?`, detalle: 'Se borran también sus precios propios.', accion: 'Eliminar lista', peligro: true }))) return;
    try {
      await api.delete(`/precios/listas/${lista!.id}`);
      navegar('/precios/listas', { replace: true });
      qc.invalidateQueries({ queryKey: ['precios', 'listas'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <form className="tarjeta formulario" onSubmit={guardar}>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" required minLength={2} maxLength={60} valor={nombre} alCambiar={setNombre} error={errores.nombre} placeholder="Mayorista" />
        <Campo etiqueta="Ajuste sobre el precio de góndola (%)" valor={ajuste} alCambiar={setAjuste} error={errores.ajustePorcentaje} ayuda="-10 cobra un 10 % menos; 10, un 10 % más; 0, lo mismo." />
        <div className="campo">
          <label htmlFor="redondeo-lista">Redondeo</label>
          <select id="redondeo-lista" value={redondeo} onChange={(e) => setRedondeo(Number(e.target.value))}>
            {REDONDEOS.map((r) => <option key={r} value={r}>{textoRedondeo(r)}</option>)}
          </select>
        </div>
        <label className="casilla">
          <input type="checkbox" checked={activa} onChange={(e) => setActiva(e.target.checked)} />
          <span>Activa<small className="tenue"> (si no, quienes la tienen pagan el precio de su sucursal)</small></span>
        </label>
      </div>
      <fieldset className="sin-borde precios-ajustes">
        <legend className="etiqueta">Ajustes por categoría</legend>
        <p className="tenue chico">Reemplazan al ajuste general en esa categoría y sus subcategorías. Un precio propio del producto manda sobre todo lo demás.</p>
        {categorias.error && <Aviso tipo="error">{mensajeError(categorias.error)}</Aviso>}
        {ajustes.map((a) => (
          <div key={a.id} className="precios-ajuste">
            <span>{nombreCategoria(a.id)}</span>
            <span className="entrada-unidad">
              <input aria-label={`Ajuste de ${nombreCategoria(a.id)} en porcentaje`} value={a.pct} onChange={(e) => setAjustes(ajustes.map((x) => (x.id === a.id ? { ...x, pct: e.target.value } : x)))} />
              <span>%</span>
            </span>
            <button type="button" className="boton fantasma chico" aria-label={`Quitar el ajuste de ${nombreCategoria(a.id)}`} onClick={() => setAjustes(ajustes.filter((x) => x.id !== a.id))}>Quitar</button>
          </div>
        ))}
        {libres.length > 0 && (
          <select aria-label="Agregar el ajuste de una categoría" value="" onChange={(e) => setAjustes([...ajustes, { id: e.target.value, pct: '' }])}>
            <option value="" disabled>Agregar una categoría…</option>
            {libres.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        )}
      </fieldset>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {guardada && <Aviso tipo="exito">Lista guardada.</Aviso>}
      <div className="acciones">
        {lista && <button type="button" className="boton peligro" onClick={eliminar}>Eliminar lista</button>}
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : lista ? 'Guardar lista' : 'Crear lista'}</button>
      </div>
      {!lista && <p className="tenue chico">Después de crearla podrás poner precios propios a cada producto.</p>}
    </form>
  );
}

const POR_PAGINA = 50;

/** Precio de cada producto en la lista. Lo que se escribe queda marcado hasta guardarlo, aunque se cambie de página. */
function Productos({ listaId }: { listaId: string }) {
  const tasaIva = useTasaIva();
  const qc = useQueryClient();
  const categorias = useCategorias();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [categoriaId, setCategoriaId] = useState('');
  const [soloPropios, setSoloPropios] = useState(false);
  const [desde, setDesde] = useState(0);
  const [cambios, setCambios] = useState<Record<string, string>>({});
  const [aviso, setAviso] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => { setBuscar(texto.trim()); setDesde(0); }, 300);
    return () => clearTimeout(espera);
  }, [texto]);
  const productos = useQuery({
    queryKey: ['precios', 'lista', listaId, 'productos', buscar, categoriaId, soloPropios, desde],
    queryFn: async () =>
      (await api.get<{ datos: ProductoEnLista[]; total: number }>(`/precios/listas/${listaId}/productos`, {
        params: { buscar: buscar || undefined, categoriaId: categoriaId || undefined, soloPropios: soloPropios || undefined, limite: POR_PAGINA, desde },
      })).data,
    placeholderData: keepPreviousData,
  });

  const pendientes = Object.entries(cambios);
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const filas = pendientes.map(([productoId, t]) => ({ productoId, precio: t.trim() ? parsearMonto(t) : null, invalido: !!t.trim() && !((parsearMonto(t) ?? -1) >= 0) }));
    if (filas.some((f) => f.invalido)) return setAviso({ tipo: 'error', texto: 'Hay un precio mal escrito: usa solo números, o déjalo vacío para quitarlo.' });
    setOcupado(true);
    setAviso(null);
    try {
      const { data } = await api.put<{ cambiados: number }>(`/precios/listas/${listaId}/productos`, { productos: filas.map(({ productoId, precio }) => ({ productoId, precio })) });
      await qc.invalidateQueries({ queryKey: ['precios'] });
      setCambios({});
      setAviso({ tipo: 'exito', texto: data.cambiados ? `Se ${data.cambiados === 1 ? 'guardó 1 precio' : `guardaron ${data.cambiados} precios`}.` : 'No había nada que cambiar.' });
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  const datos = productos.data?.datos ?? [];
  const conCosto = datos.some((p) => p.costo !== undefined);
  return (
    <form className="tarjeta sin-relleno" onSubmit={guardar}>
      <div className="tarjeta-titulo-relleno">
        <h2>Precios de los productos</h2>
        <p className="tenue chico">Escribe un precio propio para fijarlo en esta lista, o déjalo vacío para usar el ajuste. Con IVA incluido.</p>
      </div>
      <div className="filtros precios-filtros">
        <input type="search" aria-label="Buscar por nombre, SKU o código" placeholder="Buscar producto…" value={texto} onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
        <select aria-label="Categoría" value={categoriaId} onChange={(e) => { setCategoriaId(e.target.value); setDesde(0); }}>
          <option value="">Todas las categorías</option>
          {categorias.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
        <label className="casilla">
          <input type="checkbox" checked={soloPropios} onChange={(e) => { setSoloPropios(e.target.checked); setDesde(0); }} />
          <span>Solo con precio propio</span>
        </label>
      </div>
      {productos.error && <Aviso tipo="error">{mensajeError(productos.error)}</Aviso>}
      {productos.isLoading && <p className="cargando tenue">Cargando…</p>}
      {productos.data && !datos.length && (
        <p className="vacio tenue">{buscar || categoriaId || soloPropios ? 'No hay productos que coincidan.' : 'Todavía no hay productos activos.'}</p>
      )}
      {datos.length > 0 && (
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <caption className="visualmente-oculto">Precio de góndola y precio en la lista de cada producto</caption>
            <thead>
              <tr><th scope="col">Producto</th><th scope="col" className="numero">Góndola</th><th scope="col" className="numero">En esta lista</th>{conCosto && <th scope="col" className="numero">Margen</th>}<th scope="col" className="numero">Precio propio</th></tr>
            </thead>
            <tbody>
              {datos.map((p) => {
                const escrito = cambios[p.id];
                const propio = escrito === undefined ? p.precioPropio : escrito.trim() ? parsearMonto(escrito) : null;
                // Al vaciar un precio propio, el precio de la lista se sabe recién al guardar.
                const precio = propio ?? (p.precioPropio === null ? p.precioLista : null);
                const neto = precio === null ? null : p.exento ? precio : netoDesdeBruto(precio, tasaIva);
                const bajo = precio !== null && bajoElCosto(precio, p.exento, p.costo, tasaIva);
                return (
                  <tr key={p.id} className={escrito === undefined ? undefined : 'precios-cambiada'}>
                    <td>{p.nombre}<div className="tenue chico">{[p.sku, p.categoria].filter(Boolean).join(' · ')}</div></td>
                    <td className="numero">{formatearPesos(p.precio)}</td>
                    <td className="numero"><strong>{precio === null ? '—' : formatearPesos(precio)}</strong></td>
                    {conCosto && (
                      <td className={`numero${bajo ? ' texto-peligro' : ''}`}>
                        {p.costo && neto ? porcentaje(((neto - p.costo) / neto) * 100) : '—'}
                        {bajo && <div className="chico">Bajo el costo ({formatearPesos(p.costo!)})</div>}
                      </td>
                    )}
                    <td className="numero">
                      <input
                        className="entrada-corta"
                        inputMode="numeric"
                        aria-label={`Precio propio de ${p.nombre}`}
                        placeholder="Sin precio propio"
                        value={escrito ?? p.precioPropio ?? ''}
                        onChange={(e) => {
                          const { [p.id]: _, ...resto } = cambios;
                          setCambios(e.target.value === String(p.precioPropio ?? '') ? resto : { ...resto, [p.id]: e.target.value });
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Paginacion desde={desde} porPagina={POR_PAGINA} total={productos.data?.total ?? 0} alCambiar={setDesde} />
      <div className="precios-pie">
        {aviso && <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>}
        <div className="acciones">
          {pendientes.length > 0 && <button type="button" className="boton secundario" onClick={() => setCambios({})}>Descartar cambios</button>}
          <button className="boton primario" disabled={ocupado || !pendientes.length}>
            {ocupado ? 'Guardando…' : pendientes.length ? `Guardar ${plural(pendientes.length, 'precio')}` : 'Guardar precios'}
          </button>
        </div>
      </div>
    </form>
  );
}
