import { FormEvent, KeyboardEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { tasaEn, formatearPesos, parsearMonto, TIPOS_PRODUCTO, UNIDADES } from '@erpia/dominio';
import { textoTasa, useImpuestos, useTasaIva } from '../../impuestos';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { hoy } from '../compras/tipos';
import { Aviso, Campo } from '../../componentes/Campos';
import CamposPropios from '../../componentes/CamposPropios';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import FotoProducto from './FotoProducto';
import type { Categoria, GrupoModificadores, ProductoDetalle, TipoProducto, Unidad } from '../../tipos';
import PanelStock from './PanelStock';
import SeccionLotes from './SeccionLotes';
import SeccionSeries from './SeccionSeries';
import SeccionPrecios from './SeccionPrecios';
import SeccionUbicaciones from './SeccionUbicaciones';
import SeccionReposicion from './SeccionReposicion';
import SeccionAlternativos from './SeccionAlternativos';

/** Crear (ruta /productos/nuevo) o ver y editar un producto, con su stock y kardex. */
export default function Producto() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { vuelta, aviso, rehacer } = useRehacer();
  const nuevo = !id || id === 'nuevo';
  const detalle = useQuery({
    queryKey: ['producto', id],
    queryFn: async () => (await api.get<ProductoDetalle>(`/productos/${id}`)).data,
    enabled: !nuevo,
  });
  if (!nuevo && detalle.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(detalle.error, 'No encontramos el producto')}</Aviso></div>;
  if (!nuevo && !detalle.data) return <div className="pagina"><p className="tenue">Cargando…</p></div>;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/productos">Productos</Link></p>
        <h1>{nuevo ? 'Nuevo producto' : detalle.data!.nombre}</h1>
        {!nuevo && <p className="tenue">{detalle.data!.sku}{detalle.data!.activo ? '' : ' · Inactivo'}</p>}
        {!nuevo && <EnlaceReceta producto={detalle.data!} verRecetas={puede('recetas.ver')} editarRecetas={puede('recetas.editar')} />}
      </header>
      {!nuevo && <FotoProducto id={detalle.data!.id} foto={detalle.data!.foto} editable={puede('productos.editar')} />}
      <div className={nuevo ? '' : 'dos-columnas'}>
        <Formulario
          key={`${detalle.data?.id ?? 'nuevo'}-${vuelta}`} producto={detalle.data} aviso={aviso}
          alRehacer={async (por) => {
            await qc.invalidateQueries({ queryKey: ['producto', id] });
            rehacer(por);
          }}
        />
        {!nuevo && detalle.data!.tipo !== 'servicio' && <PanelStock producto={detalle.data!} />}
      </div>
      {!nuevo && <CamposPropios key={detalle.data!.id} entidad="producto" id={detalle.data!.id} />}
      {!nuevo && <SeccionPrecios producto={detalle.data!} />}
      {!nuevo && <SeccionLotes producto={detalle.data!} />}
      {!nuevo && <SeccionSeries producto={detalle.data!} />}
      {!nuevo && <SeccionUbicaciones key={`u-${detalle.data!.id}`} producto={detalle.data!} />}
      {!nuevo && <SeccionReposicion key={`r-${detalle.data!.id}`} producto={detalle.data!} />}
      {!nuevo && <SeccionAlternativos key={`a-${detalle.data!.id}`} producto={detalle.data!} />}
    </div>
  );
}

/** Enlace a la receta del producto (C8.2): «Receta» si tiene una vigente, «Crear receta» si se puede crear. Packs y servicios no llevan receta. */
function EnlaceReceta({ producto, verRecetas, editarRecetas }: { producto: ProductoDetalle; verRecetas: boolean; editarRecetas: boolean }) {
  if (!verRecetas || producto.tipo === 'pack' || producto.tipo === 'servicio') return null;
  const r = producto.receta;
  if (!r) {
    return editarRecetas ? <p><Link to={`/recetas/${producto.id}`} className="boton secundario chico">Crear receta</Link></p> : null;
  }
  return (
    <p className="chico">
      <Link to={`/recetas/${producto.id}`}>Receta</Link>
      <span className="tenue">
        {' '}· {r.modo === 'venta' ? 'se arma al venderlo' : 'se elabora con órdenes de producción'}
        {r.costoActual !== null ? ` · costo actual ${formatearPesos(r.costoActual)} por unidad` : ''}
      </span>
    </p>
  );
}

function Formulario({ producto, aviso, alRehacer }: { producto?: ProductoDetalle; aviso: AvisoFicha | null; alRehacer(por: AvisoFicha): Promise<void> }) {
  const { puede, yo } = useAuth();
  const impuestos = useImpuestos();
  const tasaIva = useTasaIva();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const guardarFicha = useGuardarFicha();
  // La ficha con que se llenó el formulario. `producto` se actualiza solo (al mover stock, por ejemplo) y lo escrito no.
  const [abierta, setAbierta] = useState(producto);
  // El aviso de que se volvió a armar con lo guardado: se quita al guardar, para que no reaparezca.
  const [recien, setRecien] = useState(aviso);
  const esRestaurante = yo?.empresa.rubro === 'restaurante';
  const grupos = useQuery({ queryKey: ['modificadores'], queryFn: async () => (await api.get<GrupoModificadores[]>('/modificadores')).data });
  const editable = puede('productos.editar');
  const puedePrecio = !producto || puede('precios.editar');
  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });

  const [f, setF] = useState({
    nombre: producto?.nombre ?? '',
    descripcion: producto?.descripcion ?? '',
    sku: producto?.sku ?? '',
    categoriaId: producto?.categoria?.id ?? '',
    tipo: (producto?.tipo ?? 'simple') as TipoProducto,
    unidad: (producto?.unidad ?? 'UN') as Unidad,
    precio: producto ? String(producto.precio) : '',
    costo: '',
    exento: producto?.exento ?? false,
    codigoImpuestoAdicional: producto?.codigoImpuestoAdicional ? String(producto.codigoImpuestoAdicional) : '',
    esAlcohol: producto?.esAlcohol ?? false,
    packCantidad: producto?.packCantidad ? String(producto.packCantidad) : '',
    stockMinimo: producto ? String(producto.stockMinimo) : '',
    ubicacion: producto?.ubicacion ?? '',
    // Un pack informa el control de su producto base: el suyo está siempre apagado.
    controlLotes: producto?.tipo !== 'pack' && !!producto?.controlLotes,
    diasAvisoVencimiento: String(producto?.diasAvisoVencimiento ?? 30),
    vidaUtilDias: producto?.vidaUtilDias ? String(producto.vidaUtilDias) : '',
    controlSeries: producto?.tipo !== 'pack' && !!producto?.controlSeries,
    garantiaMeses: producto?.garantiaMeses ? String(producto.garantiaMeses) : '',
    activo: producto?.activo ?? true,
    esEnvase: producto?.esEnvase ?? false,
  });
  const [envase, setEnvase] = useState(producto?.envase ?? null);
  const [base, setBase] = useState(producto?.productoBase ?? null);
  const [codigos, setCodigos] = useState<string[]>(producto?.codigosBarra ?? []);
  const [gruposElegidos, setGruposElegidos] = useState<string[]>(producto?.gruposModificadores ?? []);
  const [nuevoCodigo, setNuevoCodigo] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const llevaStock = f.tipo === 'simple' || f.tipo === 'pesable';
  const nombreGrupo = (g: string | number) => grupos.data?.find((x) => x.id === g)?.nombre ?? 'Otro grupo';
  const nombreImpuesto = (codigo: number | null) => codigo && (impuestos.adicionales.find((i) => i.codigo === codigo)?.nombre ?? `Código ${codigo}`);

  const admiteSeries = f.tipo === 'simple' && f.unidad === 'UN';

  // El lector de códigos termina con Enter: se agrega el código sin enviar el formulario.
  const agregarCodigo = (e?: KeyboardEvent) => {
    if (e && e.key !== 'Enter') return;
    e?.preventDefault();
    const c = nuevoCodigo.trim();
    if (c && !codigos.includes(c)) setCodigos([...codigos, c]);
    setNuevoCodigo('');
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const precio = parsearMonto(f.precio);
    if (precio === null) {
      setErrores({ precio: 'Escribe el precio en pesos, por ejemplo 1.990' });
      return;
    }
    const cuerpo = {
      nombre: f.nombre,
      descripcion: f.descripcion.trim() || null,
      ...(f.sku.trim() ? { sku: f.sku.trim() } : {}),
      categoriaId: f.categoriaId || null,
      tipo: f.tipo,
      unidad: f.tipo === 'pesable' && f.unidad === 'UN' ? 'KG' : f.unidad,
      ...(puedePrecio ? { precio } : {}),
      exento: f.exento,
      codigoImpuestoAdicional: f.codigoImpuestoAdicional ? Number(f.codigoImpuestoAdicional) : null,
      esAlcohol: f.esAlcohol,
      envaseId: envase?.id ?? null,
      esEnvase: admiteSeries && f.esEnvase,
      packDe: f.tipo === 'pack' ? (base?.id ?? null) : null,
      packCantidad: f.tipo === 'pack' && f.packCantidad ? Number(f.packCantidad.replace(',', '.')) : null,
      stockMinimo: f.stockMinimo ? Number(f.stockMinimo.replace(',', '.')) : 0,
      ubicacion: f.ubicacion || null,
      controlLotes: llevaStock && f.controlLotes,
      ...(llevaStock && f.controlLotes ? { diasAvisoVencimiento: Number(f.diasAvisoVencimiento || 0), vidaUtilDias: f.vidaUtilDias ? Number(f.vidaUtilDias) : null } : {}),
      controlSeries: admiteSeries && f.controlSeries,
      ...(admiteSeries && f.controlSeries ? { garantiaMeses: f.garantiaMeses ? Number(f.garantiaMeses) : null } : {}),
      codigosBarra: codigos,
      gruposModificadores: gruposElegidos,
      ...(producto ? { activo: f.activo } : f.costo ? { costo: parsearMonto(f.costo) ?? 0 } : {}),
    };
    setOcupado(true);
    setErrores({});
    setMensaje(null);
    try {
      if (producto) {
        const abrio = abierta!;
        const nombreDe = (lista: readonly { codigo: string; nombre: string }[], codigo: string) => lista.find((x) => x.codigo === codigo)?.nombre;
        const TIPO = ['tipo', 'unidad', 'packDe', 'packCantidad'];
        const dePack = (p: ProductoDetalle) => p.tipo === 'pack';
        const r = await guardarFicha<ProductoDetalle, { version?: string }>({
          que: 'este producto', metodo: 'patch', ruta: `/productos/${producto.id}`, cuerpo, abierta: abrio,
          campos: [
            { dato: 'Nombre', en: (p) => p.nombre, mio: cuerpo.nombre, claves: ['nombre'] },
            { dato: 'Descripción', en: (p) => p.descripcion, mio: cuerpo.descripcion, claves: ['descripcion'] },
            { dato: 'Código interno (SKU)', en: (p) => p.sku, mio: cuerpo.sku ?? abrio.sku, claves: ['sku'] },
            { dato: 'Precio de venta', en: (p) => formatearPesos(p.precio), mio: formatearPesos(puedePrecio ? precio : abrio.precio), claves: ['precio'] },
            { dato: 'Categoría', en: (p) => p.categoria, mio: cuerpo.categoriaId ? { id: cuerpo.categoriaId, nombre: categorias.data?.find((c) => c.id === cuerpo.categoriaId)?.nombre } : null, claves: ['categoriaId'] },
            { dato: 'Tipo', en: (p) => nombreDe(TIPOS_PRODUCTO, p.tipo), mio: nombreDe(TIPOS_PRODUCTO, cuerpo.tipo), claves: TIPO },
            { dato: 'Se vende por', en: (p) => nombreDe(UNIDADES, p.unidad), mio: nombreDe(UNIDADES, cuerpo.unidad), claves: TIPO },
            { dato: 'Producto base', en: (p) => p.productoBase, mio: f.tipo === 'pack' ? base : null, claves: TIPO },
            { dato: 'Unidades por pack', en: (p) => p.packCantidad, mio: cuerpo.packCantidad, claves: TIPO },
            { dato: 'Stock mínimo', en: (p) => p.stockMinimo, mio: cuerpo.stockMinimo, claves: ['stockMinimo'] },
            { dato: 'Ubicación en bodega', en: (p) => p.ubicacion, mio: cuerpo.ubicacion, claves: ['ubicacion'] },
            { dato: 'Códigos de barra', en: (p) => p.codigosBarra, mio: codigos, claves: ['codigosBarra'], conjunto: {} },
            { dato: 'Modificadores', en: (p) => p.gruposModificadores, mio: gruposElegidos, claves: ['gruposModificadores'], conjunto: { nombre: nombreGrupo } },
            { dato: 'Impuesto adicional', en: (p) => nombreImpuesto(p.codigoImpuestoAdicional), mio: nombreImpuesto(cuerpo.codigoImpuestoAdicional), claves: ['codigoImpuestoAdicional'] },
            { dato: 'Envase retornable', en: (p) => p.envase, mio: envase, claves: ['envaseId'] },
            { dato: 'Es un envase', en: (p) => !!p.esEnvase, mio: cuerpo.esEnvase, claves: ['esEnvase'] },
            // Un pack informa el control de su producto base, no uno propio. Los plazos, solo si se controlan.
            { dato: 'Controla lotes', en: (p) => !dePack(p) && !!p.controlLotes, mio: cuerpo.controlLotes, claves: ['controlLotes'] },
            { dato: 'Días de aviso de vencimiento', en: (p) => p.diasAvisoVencimiento, mio: cuerpo.diasAvisoVencimiento ?? abrio.diasAvisoVencimiento, claves: ['diasAvisoVencimiento'] },
            { dato: 'Vida útil (días)', en: (p) => p.vidaUtilDias, mio: cuerpo.vidaUtilDias === undefined ? abrio.vidaUtilDias : cuerpo.vidaUtilDias, claves: ['vidaUtilDias'] },
            { dato: 'Con número de serie', en: (p) => !dePack(p) && !!p.controlSeries, mio: cuerpo.controlSeries, claves: ['controlSeries'] },
            { dato: 'Garantía (meses)', en: (p) => p.garantiaMeses, mio: cuerpo.garantiaMeses === undefined ? abrio.garantiaMeses : cuerpo.garantiaMeses, claves: ['garantiaMeses'] },
            { dato: 'Contiene alcohol', en: (p) => p.esAlcohol, mio: cuerpo.esAlcohol, claves: ['esAlcohol'] },
            { dato: 'Exento de IVA', en: (p) => p.exento, mio: cuerpo.exento, claves: ['exento'] },
            { dato: 'Activo', en: (p) => p.activo, mio: f.activo, claves: ['activo'] },
          ],
        });
        if (r.fin === 'pendiente') return;
        if (r.fin === 'descartada') return await alRehacer(r.aviso);
        if (r.encima) {
          await qc.invalidateQueries({ queryKey: ['productos'] });
          return await alRehacer(JUNTADA);
        }
        await qc.invalidateQueries({ queryKey: ['producto', producto.id] });
        const guardada = qc.getQueryData<ProductoDetalle>(['producto', producto.id]);
        // Si alguien alcanzó a cambiarla después de este guardado, se sigue con la de antes: la próxima vez se nota y se compara bien.
        if (guardada && (!r.datos.version || r.datos.version === guardada.version)) setAbierta(guardada);
        await qc.invalidateQueries({ queryKey: ['lotes'] });
        setRecien(null);
        setMensaje({ tipo: 'exito', texto: 'Cambios guardados' });
      } else {
        const { data } = await api.post<{ id: string }>('/productos', cuerpo);
        navegar(`/productos/${data.id}`, { replace: true });
      }
      await qc.invalidateQueries({ queryKey: ['productos'] });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos guardar el producto') });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta" onSubmit={guardar}>
      {recien && <FichaRecargada aviso={recien} />}
      <fieldset disabled={!editable} className="sin-borde">
        <div className="rejilla-2">
          <Campo etiqueta="Nombre" required minLength={2} maxLength={120} valor={f.nombre} alCambiar={(nombre) => cambiar({ nombre })} error={errores.nombre} placeholder="Cerveza lager lata 470 cc" />
          <Campo etiqueta="Descripción" maxLength={500} valor={f.descripcion} alCambiar={(descripcion) => cambiar({ descripcion })} error={errores.descripcion} ayuda={esRestaurante ? 'Qué lleva el plato. Se ve en la carta del QR.' : 'Opcional'} />
          <Campo etiqueta="Código interno (SKU)" maxLength={40} valor={f.sku} alCambiar={(sku) => cambiar({ sku })} error={errores.sku} placeholder={producto ? '' : 'Automático'} />
          <Campo
            etiqueta="Precio de venta (con IVA)"
            inputMode="numeric"
            required
            valor={f.precio}
            alCambiar={(precio) => cambiar({ precio })}
            error={errores.precio}
            disabled={!puedePrecio}
            ayuda={!puedePrecio ? 'No tienes permiso para cambiar precios' : f.precio && parsearMonto(f.precio) !== null ? formatearPesos(parsearMonto(f.precio)!) : 'En pesos, por ejemplo 1.990'}
          />
          {producto ? (
            producto.costoPromedio !== undefined && (
              <div className="campo">
                <span className="etiqueta">Costo promedio (sin IVA)</span>
                <strong className="valor-fijo">{formatearPesos(producto.costoPromedio)}</strong>
                {producto.costoPromedio > 0 && producto.precio > 0 && (
                  <small className="campo-ayuda">
                    Margen bruto: {Math.round((1 - producto.costoPromedio / (producto.exento ? producto.precio : (producto.precio * 100) / (100 + tasaIva))) * 100)} %
                  </small>
                )}
              </div>
            )
          ) : (
            <Campo etiqueta="Costo inicial (sin IVA)" inputMode="numeric" valor={f.costo} alCambiar={(costo) => cambiar({ costo })} ayuda="Opcional. Después se actualiza con cada ingreso." />
          )}
          <div className="campo">
            <label htmlFor="categoria">Categoría</label>
            <select id="categoria" value={f.categoriaId} onChange={(e) => cambiar({ categoriaId: e.target.value })}>
              <option value="">Sin categoría</option>
              {categorias.data?.filter((c) => c.activa || c.id === f.categoriaId).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="tipo">Tipo</label>
            <select id="tipo" value={f.tipo} onChange={(e) => {
              const tipo = e.target.value as TipoProducto;
              cambiar({ tipo, unidad: tipo === 'pesable' && f.unidad === 'UN' ? 'KG' : tipo !== 'pesable' ? 'UN' : f.unidad });
            }}>
              {TIPOS_PRODUCTO.map((t) => <option key={t.codigo} value={t.codigo}>{t.nombre}: {t.descripcion}</option>)}
            </select>
          </div>
          {f.tipo === 'pesable' && (
            <div className="campo">
              <label htmlFor="unidad">Se vende por</label>
              <select id="unidad" value={f.unidad} onChange={(e) => cambiar({ unidad: e.target.value as Unidad })}>
                {UNIDADES.filter((u) => u.codigo !== 'UN').map((u) => <option key={u.codigo} value={u.codigo}>{u.nombre}</option>)}
              </select>
            </div>
          )}
          {f.tipo === 'pack' && (
            <>
              <SelectorProducto etiqueta="Producto base" valor={base} alCambiar={setBase} tipos={['simple', 'pesable']} excluirId={producto?.id} deshabilitado={!editable} />
              <Campo etiqueta="Unidades por pack" inputMode="decimal" required valor={f.packCantidad} alCambiar={(packCantidad) => cambiar({ packCantidad })} error={errores.packCantidad} placeholder="6" />
            </>
          )}
          {f.tipo !== 'servicio' && f.tipo !== 'pack' && (
            <Campo etiqueta="Stock mínimo" inputMode="decimal" valor={f.stockMinimo} alCambiar={(stockMinimo) => cambiar({ stockMinimo })} ayuda="Bajo este número, el producto aparece en las alertas" />
          )}
          {(!esRestaurante || f.ubicacion) && (
            <Campo etiqueta="Ubicación en bodega" maxLength={40} valor={f.ubicacion} alCambiar={(ubicacion) => cambiar({ ubicacion })} placeholder="Pasillo 3, estante B" />
          )}
        </div>

        {(esRestaurante || gruposElegidos.length > 0) && grupos.data && grupos.data.length > 0 && (
          <div className="campo">
            <span className="etiqueta">Modificadores que se ofrecen al venderlo</span>
            <div className="casillas">
              {grupos.data.filter((g) => g.activo || gruposElegidos.includes(g.id)).map((g) => (
                <label key={g.id} className="casilla">
                  <input
                    type="checkbox"
                    checked={gruposElegidos.includes(g.id)}
                    onChange={(e) => setGruposElegidos(e.target.checked ? [...gruposElegidos, g.id] : gruposElegidos.filter((x) => x !== g.id))}
                  />{' '}
                  {g.nombre} <span className="tenue chico">({g.opciones.filter((o) => o.activo).map((o) => o.nombre).join(', ')}){g.obligatorio ? ' · obligatorio' : ''}</span>
                </label>
              ))}
            </div>
            <small className="campo-ayuda">Se administran en <Link to="/productos/modificadores">Modificadores</Link>.</small>
          </div>
        )}

        <div className="campo">
          <label htmlFor="codigo">Códigos de barra</label>
          <div className="fila-entrada">
            <input id="codigo" value={nuevoCodigo} onChange={(e) => setNuevoCodigo(e.target.value)} onKeyDown={agregarCodigo} placeholder="Escanea o escribe y presiona Enter" />
            <button type="button" className="boton secundario" onClick={() => agregarCodigo()}>Agregar</button>
          </div>
          {codigos.length > 0 && (
            <ul className="etiquetas">
              {codigos.map((c) => (
                <li key={c}>
                  {c} {editable && <button type="button" className="quitar" aria-label={`Quitar ${c}`} onClick={() => setCodigos(codigos.filter((x) => x !== c))}>×</button>}
                </li>
              ))}
            </ul>
          )}
          {errores.codigosBarra && <small className="campo-error">{errores.codigosBarra}</small>}
        </div>

        <div className="rejilla-2">
          <div className="campo">
            <label htmlFor="ila">Impuesto adicional</label>
            <select id="ila" value={f.codigoImpuestoAdicional} onChange={(e) => cambiar({ codigoImpuestoAdicional: e.target.value })}>
              <option value="">No aplica</option>
              {impuestos.adicionales.filter((i) => (i.activo && i.tratamiento !== 'no_suma') || String(i.codigo) === f.codigoImpuestoAdicional).map((i) => <option key={i.codigo} value={i.codigo}>{i.nombre} ({textoTasa(tasaEn(i.tasas, hoy()))})</option>)}
            </select>
          </div>
          <SelectorProducto etiqueta="Envase retornable" valor={envase} alCambiar={setEnvase} tipos={['simple']} excluirId={producto?.id} deshabilitado={!editable} />
        </div>
        {llevaStock && (
          <div className="campo">
            <label className="casilla"><input type="checkbox" checked={f.controlLotes} onChange={(e) => cambiar({ controlLotes: e.target.checked })} /> Controlar lotes y vencimientos</label>
            {errores.controlLotes && <small className="campo-error">{errores.controlLotes}</small>}
            {f.controlLotes && (
              <div className="rejilla-2">
                <Campo etiqueta="Avisar antes de vencer (días)" type="number" required min={1} max={365} step={1} valor={f.diasAvisoVencimiento} alCambiar={(diasAvisoVencimiento) => cambiar({ diasAvisoVencimiento })} error={errores.diasAvisoVencimiento} />
                <Campo etiqueta="Vida útil (días)" type="number" min={1} max={3650} step={1} valor={f.vidaUtilDias} alCambiar={(vidaUtilDias) => cambiar({ vidaUtilDias })} error={errores.vidaUtilDias} ayuda="Opcional: propone la fecha del lote al terminar una producción" />
              </div>
            )}
          </div>
        )}
        {admiteSeries && (
          <div className="campo">
            <label className="casilla"><input type="checkbox" checked={f.controlSeries} onChange={(e) => cambiar({ controlSeries: e.target.checked })} /> Vender con número de serie</label>
            {errores.controlSeries && <small className="campo-error">{errores.controlSeries}</small>}
            {f.controlSeries && (
              <div className="rejilla-2">
                <Campo etiqueta="Garantía (meses)" type="number" min={1} max={240} step={1} valor={f.garantiaMeses} alCambiar={(garantiaMeses) => cambiar({ garantiaMeses })} error={errores.garantiaMeses} ayuda="Opcional. Corre desde la fecha de la venta." />
              </div>
            )}
          </div>
        )}
        <div className="casillas">
          <label className="casilla"><input type="checkbox" checked={f.esAlcohol} onChange={(e) => cambiar({ esAlcohol: e.target.checked })} /> Contiene alcohol: el POS pide verificar la mayoría de edad</label>
          {admiteSeries && <label className="casilla"><input type="checkbox" checked={f.esEnvase} onChange={(e) => cambiar({ esEnvase: e.target.checked })} /> Es un envase retornable que el cliente devuelve</label>}
          <label className="casilla"><input type="checkbox" checked={f.exento} onChange={(e) => cambiar({ exento: e.target.checked })} /> Exento de IVA</label>
          {producto && <label className="casilla"><input type="checkbox" checked={f.activo} onChange={(e) => cambiar({ activo: e.target.checked })} /> Activo (se puede vender)</label>}
        </div>
      </fieldset>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {editable && (
        <div className="acciones">
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : producto ? 'Guardar cambios' : 'Crear producto'}</button>
        </div>
      )}
    </form>
  );
}
