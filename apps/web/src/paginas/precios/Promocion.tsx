import { FormEvent, type ReactNode, useEffect, useState } from 'react';
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatearPesos, momentoEnChile, parsearMonto, type TipoPromocion } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, type CampoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import { fechaDia, plural } from '../../formato';
import type { Producto, Sucursal } from '../../tipos';
import { ElegirAlcance, type ProductoElegido, type TipoAlcance, useCategorias } from './Alcance';
import ResultadosPromocion from './Resultados';
import { useListasPrecios } from './SelectorLista';
import { DIAS, ESTADOS_PROMOCION, fraseDe, leerPorcentaje, type PromoDetalle, type Simulacion } from './tipos';

/** Lo que edita el formulario; los números, como los escribe la persona. */
interface Datos {
  nombre: string;
  tipo: TipoPromocion;
  porcentaje: string;
  precio: string;
  lleva: string;
  paga: string;
  combinable: boolean;
  alcance: TipoAlcance;
  productos: ProductoElegido[];
  categorias: string[];
  sucursalIds: string[];
  listaId: string | null;
  desde: string;
  hasta: string;
  dias: number[];
  horaDesde: string;
  horaHasta: string;
}

const hoy = () => momentoEnChile().fecha;

const vacia = (): Datos => ({
  nombre: '', tipo: 'porcentaje', porcentaje: '', precio: '', lleva: '3', paga: '2', combinable: false, alcance: 'productos', productos: [], categorias: [], sucursalIds: [], listaId: null,
  desde: hoy(), hasta: '', dias: [], horaDesde: '', horaHasta: '',
});

const datosDe = (p: PromoDetalle): Datos => ({
  nombre: p.nombre, tipo: p.tipo, porcentaje: p.porcentaje === null ? '' : String(p.porcentaje).replace('.', ','), precio: String(p.precio ?? ''), lleva: String(p.lleva ?? 3),
  paga: String(p.paga ?? 2), combinable: p.combinable, alcance: p.alcance, productos: p.productos.map(({ id, nombre, sku, unidad }) => ({ id, nombre, sku, unidad })),
  categorias: p.categorias.map((c) => c.id), sucursalIds: p.sucursales.map((s) => s.id), listaId: p.lista?.id ?? null, desde: p.desde, hasta: p.hasta ?? '', dias: p.dias,
  horaDesde: p.horaDesde ?? '', horaHasta: p.horaHasta ?? '',
});

const entero = (t: string) => (t.trim() ? Number(t) : null);
const cuerpoDe = (f: Datos) => ({
  tipo: f.tipo,
  porcentaje: f.tipo === 'porcentaje' && f.porcentaje.trim() ? leerPorcentaje(f.porcentaje) : null,
  precio: f.tipo === 'precio_fijo' && f.precio.trim() ? parsearMonto(f.precio) : null,
  lleva: f.tipo === 'lleva_paga' ? entero(f.lleva) : null,
  paga: f.tipo === 'lleva_paga' ? entero(f.paga) : null,
  combinable: f.combinable, alcance: f.alcance, productoIds: f.productos.map((p) => p.id), categoriaIds: f.categorias, sucursalIds: f.sucursalIds, listaId: f.listaId,
  desde: f.desde, hasta: f.hasta || null, dias: f.dias, horaDesde: f.horaDesde || null, horaHasta: f.horaHasta || null,
});

/** Qué falta para poder decir qué hará la promoción. Lo demás lo valida la API, campo por campo. */
function faltaEn(f: Datos): string | null {
  const c = cuerpoDe(f);
  if (f.tipo === 'porcentaje' && !((c.porcentaje ?? 0) > 0)) return 'el porcentaje de descuento';
  if (f.tipo === 'precio_fijo' && !((c.precio ?? 0) > 0)) return 'el precio de la promoción';
  if (f.tipo === 'lleva_paga' && !((c.lleva ?? 0) > 0 && (c.paga ?? 0) > 0)) return 'cuántas lleva y cuántas paga';
  if (f.alcance === 'productos' && !f.productos.length) return 'al menos un producto';
  if (f.alcance === 'categorias' && !f.categorias.length) return 'al menos una categoría';
  return f.desde ? null : 'la fecha de inicio';
}

/** /precios/promociones/nueva (acepta ?productos=<id>,<id>&nombre=<texto>) o /precios/promociones/:id. */
export default function Promocion() {
  const { id = 'nueva' } = useParams();
  const copia = (useLocation().state as { copia?: PromoDetalle } | null)?.copia;
  const [parametros] = useSearchParams();
  const pedidos = id === 'nueva' && !copia ? [...new Set((parametros.get('productos') ?? '').split(',').filter(Boolean))] : [];
  const detalle = useQuery({
    queryKey: ['precios', 'promocion', id],
    queryFn: async () => (await api.get<PromoDetalle>(`/precios/promociones/${id}`)).data,
    enabled: id !== 'nueva',
  });
  const productos = useQueries({ queries: pedidos.map((x) => ({ queryKey: ['producto', x], queryFn: async () => (await api.get<Producto>(`/productos/${x}`)).data })) });

  if (id === 'nueva') {
    if (productos.some((p) => p.isLoading)) return <div className="pagina"><p className="tenue">Cargando…</p></div>;
    const elegidos = productos.flatMap(({ data: p }) => (p ? [{ id: p.id, nombre: p.nombre, sku: p.sku, unidad: p.unidad }] : []));
    // Una copia parte hoy y sin término: las fechas de la original ya pasaron.
    const inicial = copia ? { ...datosDe(copia), desde: hoy(), hasta: '' } : { ...vacia(), nombre: parametros.get('nombre')?.slice(0, 80) ?? '', productos: elegidos };
    return (
      <div className="pagina">
        <Encabezado titulo="Nueva promoción" />
        {elegidos.length < pedidos.length && <Aviso tipo="practica">{plural(pedidos.length - elegidos.length, 'producto no se pudo cargar', 'productos no se pudieron cargar')}: agrégalos a mano si hace falta.</Aviso>}
        <Formulario key={copia ? `copia-${copia.id}` : 'nueva'} inicial={inicial} />
      </div>
    );
  }
  if (!detalle.data) {
    return (
      <div className="pagina">
        <Encabezado titulo="Promoción" />
        {detalle.error ? <Aviso tipo="error">{mensajeError(detalle.error)}</Aviso> : <p className="tenue">Cargando…</p>}
      </div>
    );
  }
  return <Existente key={id} promo={detalle.data} />;
}

function Encabezado({ titulo, promo, children }: { titulo: string; promo?: PromoDetalle; children?: ReactNode }) {
  return (
    <header className="pagina-encabezado con-accion">
      <div>
        <p className="miga"><Link to="/precios/promociones">Promociones</Link></p>
        <h1>{titulo} {promo && <span className={`insignia ${ESTADOS_PROMOCION[promo.estado].tono}`}>{ESTADOS_PROMOCION[promo.estado].texto}</span>}</h1>
      </div>
      {children}
    </header>
  );
}

function Existente({ promo }: { promo: PromoDetalle }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const { confirmar } = useConfirmar();
  const guardarFicha = useGuardarFicha();
  const [error, setError] = useState('');
  // La promoción con que se llenó el formulario, o la que dejó el último guardado hecho aquí.
  const [abierta, setAbierta] = useState(promo);
  const { vuelta, aviso, rehacer } = useRehacer();

  const guardada = (p: PromoDetalle) => {
    qc.setQueryData(['precios', 'promocion', p.id], p);
    qc.invalidateQueries({ queryKey: ['precios'] });
  };
  const recargar = async (por: AvisoFicha) => {
    const nueva = await qc.fetchQuery({ queryKey: ['precios', 'promocion', promo.id], queryFn: async () => (await api.get<PromoDetalle>(`/precios/promociones/${promo.id}`)).data, staleTime: 0 });
    setAbierta(nueva);
    rehacer(por);
  };
  const activar = async () => {
    setError('');
    if (promo.activa && !(await confirmar({ titulo: `¿Desactivar «${promo.nombre}»?`, detalle: 'La caja deja de aplicarla. Puedes volver a activarla cuando quieras.', accion: 'Desactivar promoción' }))) return;
    try {
      const activa = !promo.activa;
      const r = await guardarFicha<PromoDetalle>({
        que: 'esta promoción', metodo: 'patch', ruta: `/precios/promociones/${promo.id}`, cuerpo: { activa },
        // Se cambia lo que muestra la página, que puede estar más al día que el formulario.
        abierta: { ...promo, version: abierta.version }, campos: [{ dato: 'Activa', en: (p) => p.activa, mio: activa, claves: ['activa'] }],
      });
      if (r.fin === 'descartada') return await recargar(r.aviso);
      if (r.fin === 'pendiente') return;
      guardada(r.datos);
      // Si otra persona la había cambiado, el formulario sigue con lo de antes: al guardarlo se vuelve a preguntar.
      if (!r.encima) setAbierta(r.datos);
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const eliminar = async () => {
    setError('');
    if (!(await confirmar({ titulo: `¿Eliminar «${promo.nombre}»?`, detalle: 'Todavía no se ha usado en ninguna venta.', accion: 'Eliminar promoción', peligro: true }))) return;
    try {
      await api.delete(`/precios/promociones/${promo.id}`);
      navegar('/precios/promociones', { replace: true });
      qc.invalidateQueries({ queryKey: ['precios', 'promociones'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <div className="pagina">
      <Encabezado titulo={promo.nombre} promo={promo}>
        <div className="acciones-linea">
          <button className="boton secundario" onClick={() => navegar('/precios/promociones/nueva', { state: { copia: promo } })}>Duplicar</button>
          {promo.estado !== 'terminada' && <button className="boton secundario" onClick={activar}>{promo.activa ? 'Desactivar' : 'Activar'}</button>}
          {!promo.usada && <button className="boton peligro" onClick={eliminar}>Eliminar</button>}
        </div>
      </Encabezado>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {(promo.usada || promo.desde <= hoy()) && <ResultadosPromocion id={promo.id} />}
      {promo.usada && (
        <Aviso tipo="practica">Ya se usó. Si cambias la rebaja o los productos, los resultados mezclarán lo de antes y lo nuevo: para medir bien, duplícala.</Aviso>
      )}
      <Formulario key={vuelta} inicial={datosDe(abierta)} promo={abierta} aviso={aviso} alRehacer={recargar} alGuardar={(p) => { guardada(p); setAbierta(p); }} />
    </div>
  );
}

const NOMBRES_ALCANCE: Record<TipoAlcance, string> = { todo: 'Todos los productos', categorias: 'Por categoría', productos: 'Productos elegidos' };
const TIPOS: [TipoPromocion, string][] = [['porcentaje', '% de descuento'], ['precio_fijo', 'Precio fijo'], ['lleva_paga', 'Lleva y paga (3x2)']];

/** Lo que se edita de una promoción. La rebaja, su alcance y su horario se entienden solo enteros: si se cambia una parte, va todo. */
function camposPromocion(f: Datos, activa: boolean, nombres: { categoria(id: string): string; sucursal(id: string): string; lista(id: string): string }): CampoFicha<PromoDetalle>[] {
  const pesos = (n: number | null) => n && formatearPesos(n);
  const dia = (d: string) => d && fechaDia(d);
  const campo = (dato: string, claves: string[], de: (d: Datos, c: ReturnType<typeof cuerpoDe>) => CampoFicha<PromoDetalle>['mio']): CampoFicha<PromoDetalle> => ({
    dato, claves, mio: de(f, cuerpoDe(f)), en: (p) => de(datosDe(p), cuerpoDe(datosDe(p))),
  });
  const REBAJA = ['tipo', 'porcentaje', 'precio', 'lleva', 'paga', 'combinable'];
  const ALCANCE = ['alcance', 'productoIds', 'categoriaIds'];
  const HORARIO = ['horaDesde', 'horaHasta'];
  return [
    campo('Nombre', ['nombre'], (d) => d.nombre),
    campo('Tipo', REBAJA, (d) => TIPOS.find(([t]) => t === d.tipo)?.[1]),
    campo('Descuento (%)', REBAJA, (_, c) => c.porcentaje),
    campo('Precio', REBAJA, (_, c) => pesos(c.precio)),
    campo('Lleva', REBAJA, (_, c) => c.lleva),
    campo('Paga', REBAJA, (_, c) => c.paga),
    campo('Mezcla productos distintos', REBAJA, (_, c) => c.combinable),
    campo('Vale para', ALCANCE, (d) => NOMBRES_ALCANCE[d.alcance]),
    campo('Productos', ALCANCE, (d) => d.productos.map((x) => `${x.nombre} (${x.sku})`)),
    campo('Categorías', ALCANCE, (d) => d.categorias.map(nombres.categoria)),
    { ...campo('Sucursales', ['sucursalIds'], (d) => d.sucursalIds), conjunto: { nombre: (x) => nombres.sucursal(String(x)), vacio: 'Todas' } },
    campo('Para quiénes', ['listaId'], (d) => (d.listaId ? { id: d.listaId, nombre: nombres.lista(d.listaId) } : null)),
    campo('Desde', ['desde'], (d) => dia(d.desde)),
    campo('Hasta', ['hasta'], (d) => dia(d.hasta)),
    { ...campo('Días', ['dias'], (d) => d.dias), conjunto: { nombre: (x) => DIAS[Number(x) - 1], vacio: 'Todos' } },
    campo('Desde las', HORARIO, (d) => d.horaDesde),
    campo('Hasta las', HORARIO, (d) => d.horaHasta),
    { dato: 'Activa', en: (p) => p.activa, mio: activa, claves: ['activa'] },
  ];
}

function Formulario({ inicial, promo, aviso, alGuardar, alRehacer }: { inicial: Datos; promo?: PromoDetalle; aviso?: AvisoFicha | null; alGuardar?(p: PromoDetalle): void; alRehacer?(por: AvisoFicha): Promise<void> }) {
  const guardarFicha = useGuardarFicha();
  // El aviso de que se volvió a armar con lo guardado: se quita al guardar, para que no reaparezca.
  const [recien, setRecien] = useState(aviso ?? null);
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [idNuevo] = useState(() => crypto.randomUUID());
  const [f, setF] = useState(inicial);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (c: Partial<Datos>) => { setF((a) => ({ ...a, ...c })); setMensaje(''); };
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const categorias = useCategorias();
  const listas = useListasPrecios().data?.filter((l) => l.activa || l.id === f.listaId) ?? [];
  const locales = (sucursales.data ?? []).filter((s) => s.activa || f.sucursalIds.includes(s.id));
  const falta = faltaEn(f);
  const cuerpo = cuerpoDe(f);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setMensaje('');
    setError(falta ? `Falta indicar ${falta}` : '');
    if (falta) return;
    setOcupado(true);
    const datos = { nombre: f.nombre, ...cuerpo, activa: promo?.activa ?? true };
    try {
      if (promo) {
        const nombres = {
          categoria: (id: string) => categorias.data?.find((c) => c.id === id)?.nombre ?? promo.categorias.find((c) => c.id === id)?.nombre ?? 'Otra categoría',
          sucursal: (id: string) => sucursales.data?.find((s) => s.id === id)?.nombre ?? 'Otra sucursal',
          lista: (id: string) => listas.find((l) => l.id === id)?.nombre ?? 'Otra lista',
        };
        const r = await guardarFicha<PromoDetalle>({ que: 'esta promoción', metodo: 'put', ruta: `/precios/promociones/${promo.id}`, cuerpo: datos, abierta: promo, campos: camposPromocion(f, datos.activa, nombres), completo: (p) => ({ nombre: p.nombre, ...cuerpoDe(datosDe(p)), activa: p.activa }) });
        if (r.fin === 'pendiente') return;
        if (r.fin === 'descartada') return await alRehacer!(r.aviso);
        alGuardar!(r.datos);
        if (r.encima) return await alRehacer!(JUNTADA);
        setRecien(null);
        setMensaje('Promoción guardada.');
      } else {
        const { data } = await api.post<PromoDetalle>('/precios/promociones', { id: idNuevo, ...datos });
        qc.setQueryData(['precios', 'promocion', data.id], data);
        qc.invalidateQueries({ queryKey: ['precios'] });
        navegar(`/precios/promociones/${data.id}`, { replace: true });
      }
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  const frase = !falta && fraseDe(
    {
      tipo: f.tipo, porcentaje: cuerpo.porcentaje, precio: cuerpo.precio, lleva: cuerpo.lleva, paga: cuerpo.paga, combinable: f.combinable, alcance: f.alcance, desde: f.desde,
      hasta: f.hasta || null, dias: f.dias, horaDesde: f.horaDesde || null, horaHasta: f.horaHasta || null,
      sucursales: locales.filter((s) => f.sucursalIds.includes(s.id)), lista: listas.find((l) => l.id === f.listaId) ?? null,
    },
    { productos: f.productos.length, categorias: f.categorias.map((c) => categorias.data?.find((x) => x.id === c)?.nombre ?? '…') },
  );

  return (
    <form className="precios-promocion" onSubmit={guardar}>
      <div className="precios-columna">
        {recien && <FichaRecargada aviso={recien} />}
        <section className="tarjeta formulario">
          <h2>Qué rebaja</h2>
          <Campo etiqueta="Nombre" required minLength={2} maxLength={80} valor={f.nombre} alCambiar={(nombre) => cambiar({ nombre })} error={errores.nombre} placeholder="Lunes de bebidas" ayuda="Lo ve el cliente en el comprobante." />
          <div className="segmentos" role="radiogroup" aria-label="Tipo de promoción">
            {TIPOS.map(([valor, texto]) => (
              <button key={valor} type="button" role="radio" aria-checked={f.tipo === valor} className={f.tipo === valor ? 'activo' : ''} onClick={() => cambiar({ tipo: valor })}>{texto}</button>
            ))}
          </div>
          {f.tipo === 'porcentaje' && <Campo etiqueta="Descuento (%)" inputMode="decimal" valor={f.porcentaje} alCambiar={(porcentaje) => cambiar({ porcentaje })} error={errores.porcentaje} placeholder="20" />}
          {f.tipo === 'precio_fijo' && <Campo etiqueta="Precio de cada unidad o kilo ($)" inputMode="numeric" valor={f.precio} alCambiar={(precio) => cambiar({ precio })} error={errores.precio} placeholder="990" />}
          {f.tipo === 'lleva_paga' && (
            <>
              <div className="rejilla-2">
                <Campo etiqueta="Lleva" type="number" min={2} max={100} valor={f.lleva} alCambiar={(lleva) => cambiar({ lleva })} error={errores.lleva} />
                <Campo etiqueta="Paga" type="number" min={1} max={99} valor={f.paga} alCambiar={(paga) => cambiar({ paga })} error={errores.paga} />
              </div>
              <label className="casilla">
                <input type="checkbox" checked={f.combinable} onChange={(e) => cambiar({ combinable: e.target.checked })} />
                <span>Se pueden mezclar productos distintos<small className="tenue"> (salen gratis los más baratos)</small></span>
              </label>
            </>
          )}
        </section>

        <section className="tarjeta formulario">
          <h2>En qué productos</h2>
          <ElegirAlcance alcance={f.alcance} categorias={f.categorias} productos={f.productos} alCambiar={(c) => cambiar(c)} />
          {(errores.productoIds || errores.categoriaIds) && <small className="campo-error">{errores.productoIds ?? errores.categoriaIds}</small>}
        </section>

        <section className="tarjeta formulario">
          <h2>Cuándo y dónde</h2>
          <div className="rejilla-2">
            <Campo etiqueta="Desde" type="date" required valor={f.desde} alCambiar={(desde) => cambiar({ desde })} error={errores.desde} />
            <Campo etiqueta="Hasta" type="date" valor={f.hasta} min={f.desde} alCambiar={(hasta) => cambiar({ hasta })} error={errores.hasta} ayuda="Vacío: hasta que la desactives." />
          </div>
          <fieldset className="sin-borde">
            <legend className="etiqueta">Días</legend>
            <div className="precios-dias">
              {DIAS.map((d, i) => (
                <label key={d} className="casilla">
                  <input type="checkbox" checked={f.dias.includes(i + 1)} onChange={(e) => cambiar({ dias: e.target.checked ? [...f.dias, i + 1].sort() : f.dias.filter((x) => x !== i + 1) })} />
                  <span>{d}</span>
                </label>
              ))}
            </div>
            {errores.dias ? <small className="campo-error">{errores.dias}</small> : <small className="campo-ayuda">Sin marcar: todos los días.</small>}
          </fieldset>
          <div className="rejilla-2">
            <Campo etiqueta="Desde las" type="time" valor={f.horaDesde} alCambiar={(horaDesde) => cambiar({ horaDesde })} error={errores.horaDesde} />
            <Campo etiqueta="Hasta las" type="time" valor={f.horaHasta} alCambiar={(horaHasta) => cambiar({ horaHasta })} error={errores.horaHasta} ayuda="Vacío: todo el día." />
          </div>
          {locales.length > 1 && (
            <fieldset className="sin-borde">
              <legend className="etiqueta">Sucursales</legend>
              <div className="precios-casillas">
                {locales.map((s) => (
                  <label key={s.id} className="casilla">
                    <input type="checkbox" checked={f.sucursalIds.includes(s.id)} onChange={(e) => cambiar({ sucursalIds: e.target.checked ? [...f.sucursalIds, s.id] : f.sucursalIds.filter((x) => x !== s.id) })} />
                    <span>{s.nombre}</span>
                  </label>
                ))}
              </div>
              <small className="campo-ayuda">Sin marcar: en todas.</small>
            </fieldset>
          )}
          {listas.length > 0 && (
            <div className="campo">
              <label htmlFor="lista-promocion">Para quiénes</label>
              <select id="lista-promocion" value={f.listaId ?? ''} onChange={(e) => cambiar({ listaId: e.target.value || null })}>
                <option value="">Todos los clientes</option>
                {listas.map((l) => <option key={l.id} value={l.id}>Solo quienes compran con la lista {l.nombre}</option>)}
              </select>
            </div>
          )}
        </section>
      </div>

      <aside className="tarjeta formulario precios-simulacion">
        <h2>Cómo queda</h2>
        {frase ? <p><strong>{frase}</strong></p> : <p className="tenue">Indica {falta} para ver qué hará.</p>}
        {!falta && <VistaSimulacion cuerpo={cuerpo} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : promo ? 'Guardar promoción' : 'Crear promoción'}</button>
      </aside>
    </form>
  );
}

/** Simula lo que está escrito, sin guardarlo: a cuántos productos llega, un ejemplo y lo que se vendería perdiendo plata. */
function VistaSimulacion({ cuerpo }: { cuerpo: ReturnType<typeof cuerpoDe> }) {
  const actual = JSON.stringify(cuerpo);
  const [estable, setEstable] = useState(actual);
  useEffect(() => {
    const espera = setTimeout(() => setEstable(actual), 400);
    return () => clearTimeout(espera);
  }, [actual]);
  const simulacion = useQuery({
    queryKey: ['precios', 'simular', estable],
    queryFn: async () => (await api.post<Simulacion>('/precios/promociones/simular', JSON.parse(estable))).data,
    placeholderData: keepPreviousData,
    retry: false,
  });
  if (simulacion.error) {
    const campos = Object.values(erroresDeCampos(simulacion.error));
    return <Aviso tipo="error">{campos.length ? campos.join('. ') : mensajeError(simulacion.error)}</Aviso>;
  }
  const s = simulacion.data;
  if (!s) return <p className="tenue" role="status">Calculando…</p>;
  const { bajoCosto, ignorados } = s;
  return (
    <div className="formulario" aria-live="polite">
      {s.productos ? <p>Rebaja {plural(s.productos, 'producto')}.{s.ejemplo && <> Por ejemplo: {s.ejemplo}.</>}</p> : <Aviso tipo="practica">Así no rebaja ningún producto.</Aviso>}
      {s.sinRebaja > 0 && <p className="tenue chico">{plural(s.sinRebaja, 'producto ya cuesta', 'productos ya cuestan')} lo mismo o menos: ahí no cambia nada.</p>}
      {ignorados.total > 0 && (
        <Aviso tipo="practica">
          No vale para lo que se vende por peso o medida: {ignorados.nombres.join(', ')}{ignorados.total > ignorados.nombres.length ? ` y ${ignorados.total - ignorados.nombres.length} más` : ''}.
        </Aviso>
      )}
      {bajoCosto && bajoCosto.total > 0 && (
        <>
          <Aviso tipo="error">{plural(bajoCosto.total, 'producto se vendería', 'productos se venderían')} bajo el costo.</Aviso>
          <div className="tabla-desplazable precios-previa">
            <table className="tabla compacta">
              <caption className="visualmente-oculto">Productos que quedarían bajo el costo</caption>
              <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Sin IVA</th><th scope="col" className="numero">Costo</th></tr></thead>
              <tbody>
                {bajoCosto.datos.map((p) => (
                  <tr key={p.id}><td>{p.nombre}</td><td className="numero texto-peligro">{formatearPesos(p.netoPorUnidad)}</td><td className="numero">{formatearPesos(p.costo)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {bajoCosto.datos.length < bajoCosto.total && <p className="tenue chico">Se muestran los primeros {bajoCosto.datos.length}.</p>}
        </>
      )}
      {!!s.sinCosto && <p className="tenue chico">De {plural(s.sinCosto, 'producto')} no se conoce el costo: revísalo tú.</p>}
    </div>
  );
}
