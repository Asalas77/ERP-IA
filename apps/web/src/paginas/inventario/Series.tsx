import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora } from '../../formato';
import type { Sucursal } from '../../tipos';
import Modal from '../../componentes/Modal';
import { Paginacion } from '../precios/Paginacion';
import EntradaSeries from './EntradaSeries';
import { ESTADO_SERIE, type Serie, type SerieDetalle } from './tipos';

const POR_PAGINA = 50;

export const Garantia = ({ serie }: { serie: Pick<Serie, 'estado' | 'garantia'> }) =>
  serie.garantia ? (
    <span className={`insignia ${serie.garantia.vigente ? 'exito' : 'neutra'}`}>{serie.garantia.vigente ? 'Vigente' : 'Venció'} {serie.garantia.vigente ? 'hasta el' : 'el'} {fechaDia(serie.garantia.hasta)}</span>
  ) : (
    <span className="tenue">{serie.estado === 'vendida' ? 'Sin garantía indicada' : '—'}</span>
  );

/** Buscar un número de serie: de qué producto es, a quién se le vendió y si su garantía sigue vigente. */
export default function Series() {
  const { puede } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const leer = (clave: string) => parametros.get(clave) ?? '';
  const [buscar, estado, productoId, sucursalId] = [leer('buscar'), leer('estado'), leer('productoId'), leer('sucursalId')];
  const desde = Number(leer('desde')) || 0;
  const [texto, setTexto] = useState(buscar);
  const [anotando, setAnotando] = useState(leer('venta'));
  const [dialogo, setDialogo] = useState(!!leer('venta'));
  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    p.delete('desde');
    p.delete('venta');
    for (const [clave, valor] of Object.entries(cambios)) {
      if (valor) p.set(clave, valor);
      else p.delete(clave);
    }
    setParametros(p, { replace: true });
  };
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const consulta = useQuery({
    queryKey: ['series', 'lista', buscar, estado, productoId, sucursalId, desde],
    queryFn: async () =>
      (
        await api.get<{ datos: Serie[]; total: number }>('/inventario/series', {
          params: { buscar: buscar || undefined, estado: estado || undefined, productoId: productoId || undefined, sucursalId: sucursalId || undefined, limite: POR_PAGINA, desde },
        })
      ).data,
    placeholderData: keepPreviousData,
  });
  const r = consulta.data;
  const filtrado = !!(buscar || estado || productoId || sucursalId);

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Series y garantías</h1>
        <p className="tenue">Busca un número de serie para ver a quién se le vendió y si su garantía sigue vigente. Los números se activan en la ficha de cada producto.</p>
      </header>
      <form className="tarjeta filtros" onSubmit={(e) => { e.preventDefault(); cambiar({ buscar: texto.trim() }); }}>
        <input type="search" aria-label="Número de serie" placeholder="Número de serie o su comienzo" autoFocus value={texto} onChange={(e) => { setTexto(e.target.value); if (!e.target.value) cambiar({ buscar: '' }); }} />
        <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADO_SERIE).map(([clave, x]) => <option key={clave} value={clave}>{x.texto}</option>)}
        </select>
        {(sucursales.data?.length ?? 0) > 1 && (
          <select aria-label="Sucursal" value={sucursalId} onChange={(e) => cambiar({ sucursalId: e.target.value })}>
            <option value="">Todas las sucursales</option>
            {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
        <button className="boton primario">Buscar</button>
        {productoId && <button type="button" className="boton fantasma" onClick={() => cambiar({ productoId: '' })}>Ver todos los productos</button>}
        {puede('ventas.crear') && <button type="button" className="boton secundario" onClick={() => { setAnotando(''); setDialogo(true); }}>Anotar en una venta</button>}
      </form>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {!r ? (
          !consulta.error && <p className="cargando tenue">Cargando…</p>
        ) : r.datos.length === 0 ? (
          <p className="vacio tenue">{filtrado ? 'Ningún número coincide con la búsqueda.' : 'Todavía no hay números de serie.'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Serie</th><th scope="col">Producto</th><th scope="col">Estado</th><th scope="col">Venta</th><th scope="col">Garantía</th></tr></thead>
              <tbody>
                {r.datos.map((x) => (
                  <tr key={x.id}>
                    <td><Link to={`/inventario/series/${x.id}`}>{x.numero}</Link></td>
                    <td>{x.producto.nombre}<div className="tenue chico">{x.producto.sku}</div></td>
                    <td><span className={`insignia ${ESTADO_SERIE[x.estado].tono}`}>{ESTADO_SERIE[x.estado].texto}</span><div className="tenue chico">{x.sucursal.nombre}</div></td>
                    <td>{x.venta ? <>N° {x.venta.numero} · {fechaDia(x.venta.fecha)}<div className="tenue chico">{x.venta.cliente?.razonSocial ?? 'Sin cliente'}</div></> : x.guia ? <>Guía N° {x.guia.numero} · {fechaDia(x.guia.fecha)}<div className="tenue chico">{x.guia.cliente?.razonSocial}</div></> : <span className="tenue">—</span>}</td>
                    <td><Garantia serie={x} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {r && <Paginacion desde={desde} porPagina={POR_PAGINA} total={r.total} alCambiar={(d) => cambiar({ desde: d ? String(d) : '' })} />}
      {dialogo && <AnotarEnVenta inicial={anotando} alCerrar={() => { setDialogo(false); cambiar({}); }} />}
    </div>
  );
}

interface VentaConSeries {
  id: string;
  numero: number;
  cliente: { razonSocial: string } | null;
  lineas: { linea: number; descripcion: string; cantidad: number; seriesVendidas: string[]; seriesPorAnotar: number }[];
}

/** Los números que faltan en una venta ya hecha: la factura de un pedido, o una venta sin conexión que no calzó. */
function AnotarEnVenta({ inicial, alCerrar }: { inicial: string; alCerrar(): void }) {
  const qc = useQueryClient();
  const [numero, setNumero] = useState(inicial);
  const [venta, setVenta] = useState<VentaConSeries | null>(null);
  const [series, setSeries] = useState<Record<number, string[]>>({});
  const [error, setError] = useState('');
  const [listo, setListo] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const faltan = venta?.lineas.filter((l) => l.seriesPorAnotar > 0) ?? [];

  const buscar = async () => {
    const { data } = await api.get<VentaConSeries>('/ventas', { params: { numero } });
    setVenta(data);
    setSeries({});
  };
  const hacer = (f: () => Promise<void>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setListo('');
    setOcupado(true);
    try {
      await f();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };
  const guardar = async () => {
    try {
      for (const l of faltan) if (series[l.linea]?.length) await api.post(`/inventario/series/ventas/${venta!.id}`, { linea: l.linea, series: series[l.linea] });
    } finally {
      // Si una línea falla, las anteriores ya quedaron: se vuelve a leer lo que falta.
      await buscar();
      void qc.invalidateQueries({ queryKey: ['series'] });
    }
    setListo('Números guardados. La garantía corre desde la fecha de la venta.');
  };

  return (
    <Modal titulo={venta ? `Venta N° ${venta.numero}` : 'Anotar números en una venta'} alCerrar={alCerrar}>
      {!venta ? (
        <form className="formulario" onSubmit={hacer(buscar)}>
          <div className="campo">
            <label htmlFor="venta-series">N° de venta o código SC-…</label>
            <input id="venta-series" required autoComplete="off" value={numero} onChange={(e) => setNumero(e.target.value.toUpperCase().replace(/[^0-9A-FS-]/g, ''))} />
          </div>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
            <button className="boton primario" disabled={ocupado}>Buscar venta</button>
          </div>
        </form>
      ) : (
        <form className="formulario" onSubmit={hacer(guardar)}>
          {venta.cliente && <p className="tenue">{venta.cliente.razonSocial}</p>}
          {listo && <Aviso tipo="exito">{listo}</Aviso>}
          {faltan.length === 0 && <p>A esta venta no le faltan números de serie.</p>}
          {faltan.map((l) => (
            <EntradaSeries key={l.linea} id={`series-${l.linea}`} etiqueta={l.descripcion} maximo={l.seriesPorAnotar} valor={series[l.linea] ?? []} alCambiar={(x) => setSeries({ ...series, [l.linea]: x })} />
          ))}
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => { setVenta(null); setNumero(''); setListo(''); setError(''); }}>Otra venta</button>
            {faltan.length > 0 ? <button className="boton primario" disabled={ocupado || !Object.values(series).some((x) => x.length)}>Guardar números</button> : <button type="button" className="boton primario" onClick={alCerrar}>Listo</button>}
          </div>
        </form>
      )}
    </Modal>
  );
}

const MOVIMIENTO: Record<string, string> = { ingreso: 'Ingreso', venta: 'Venta', devolucion: 'Devolución', baja: 'Baja', alta: 'Recuperada', traslado: 'Traslado', entrega: 'Entrega', devolucion_proveedor: 'Devuelta al proveedor' };

/** Un número de serie, con su garantía y todo lo que le ha pasado. */
export function DetalleSerie() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { preguntar } = useConfirmar();
  const [error, setError] = useState('');
  const [moviendo, setMoviendo] = useState(false);
  const consulta = useQuery({ queryKey: ['series', 'detalle', id], queryFn: async () => (await api.get<SerieDetalle>(`/inventario/series/${id}`)).data });
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const x = consulta.data;
  const miga = <p className="miga"><Link to="/inventario/series">Series y garantías</Link></p>;
  if (consulta.error) return <div className="pagina">{miga}<Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos el número de serie')}</Aviso></div>;
  if (!x) return <div className="pagina tenue">Cargando…</div>;

  const cambiar = async (cuerpo: { estado?: string; sucursalId?: string; motivo: string }) => {
    setError('');
    try {
      await api.patch(`/inventario/series/${x.id}`, cuerpo);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      void qc.invalidateQueries({ queryKey: ['series'] });
    }
  };
  const cambiarEstado = async (estado: 'baja' | 'disponible') => {
    const baja = estado === 'baja';
    const motivo = await preguntar({
      titulo: baja ? `¿Dar de baja la serie ${x.numero}?` : `¿Recuperar la serie ${x.numero}?`, etiqueta: 'Motivo', valor: '', accion: baja ? 'Dar de baja' : 'Recuperar', peligro: baja,
      detalle: baja ? 'No se podrá vender con este número. El stock no cambia: si el equipo se perdió, regístralo mejor como merma en la ficha del producto, que hace las dos cosas.' : 'Se podrá vender otra vez. El stock no cambia.',
    });
    if (motivo) await cambiar({ estado, motivo });
  };
  const otras = sucursales.data?.filter((s) => s.activa && s.id !== x.sucursal.id) ?? [];

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        {miga}
        <h1>{x.numero}</h1>
        <p className="tenue"><Link to={`/productos/${x.producto.id}`}>{x.producto.nombre}</Link> · {x.producto.sku}</p>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <section className="tarjeta cifras cifras-2">
        <div>
          <span className="tenue chico">Garantía</span>
          <strong>{x.garantia ? (x.garantia.vigente ? 'Vigente' : 'Vencida') : x.venta ? 'Sin garantía indicada' : x.guia ? 'Se calcula al facturar' : 'Empieza al vender'}</strong>
          {x.garantia && <span className="tenue chico">{x.garantia.vigente ? 'Hasta el' : 'Venció el'} {fechaDia(x.garantia.hasta)}</span>}
        </div>
        <div>
          <span className="tenue chico">{ESTADO_SERIE[x.estado].texto} · {x.sucursal.nombre}</span>
          <strong>{x.venta ? `Venta N° ${x.venta.numero}` : x.guia ? `Guía N° ${x.guia.numero}` : ESTADO_SERIE[x.estado].detalle}</strong>
          {x.venta && <span className="tenue chico">{fechaDia(x.venta.fecha)} · {x.venta.cliente?.razonSocial ?? 'Sin cliente'}</span>}
          {x.guia && <span className="tenue chico">Entregada el {fechaDia(x.guia.fecha)} · {x.guia.cliente?.razonSocial} · por facturar</span>}
        </div>
      </section>
      {puede('servicio.gestionar') && x.estado === 'vendida' && (
        <div className="acciones-linea"><Link className="boton secundario" to={`/servicio?serieId=${x.id}&estado=`}>Ver sus órdenes de servicio</Link></div>
      )}
      {puede('stock.ajustar') && x.estado !== 'vendida' && x.estado !== 'en_camino' && x.estado !== 'entregada' && (
        <div className="acciones-linea">
          {x.estado === 'disponible' && otras.length > 0 && <button className="boton secundario" onClick={() => setMoviendo(true)}>Cambiar de sucursal</button>}
          {x.estado === 'disponible' ? <button className="boton secundario" onClick={() => cambiarEstado('baja')}>Dar de baja</button> : <button className="boton secundario" onClick={() => cambiarEstado('disponible')}>Recuperar</button>}
        </div>
      )}
      <section className="tarjeta sin-relleno">
        <div className="tarjeta-titulo-relleno"><h2>Historia</h2></div>
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Fecha</th><th scope="col">Qué pasó</th><th scope="col">Sucursal</th><th scope="col">Quién</th></tr></thead>
            <tbody>
              {x.historia.map((m) => (
                <tr key={m.id}>
                  <td>{fechaHora(m.fecha)}</td>
                  <td>{MOVIMIENTO[m.tipo] ?? m.tipo}{m.ventaNumero !== null && ` · venta N° ${m.ventaNumero}`}{m.guiaNumero !== null && ` · guía N° ${m.guiaNumero}`}{m.motivo && <div className="tenue chico">{m.motivo}</div>}</td>
                  <td>{m.sucursal}</td>
                  <td>{m.usuario}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {moviendo && (
        <Modal titulo={`Cambiar ${x.numero} de sucursal`} alCerrar={() => setMoviendo(false)}>
          <form
            className="formulario"
            onSubmit={(e) => {
              e.preventDefault();
              const datos = new FormData(e.currentTarget);
              setMoviendo(false);
              void cambiar({ sucursalId: String(datos.get('sucursal')), motivo: String(datos.get('motivo')) });
            }}
          >
            <p className="tenue">Solo cambia dónde figura este número. Si también se mueve el equipo, haz un traslado: lleva el stock y el número.</p>
            <div className="campo">
              <label htmlFor="serie-sucursal">Sucursal</label>
              <select id="serie-sucursal" name="sucursal">{otras.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
            </div>
            <div className="campo">
              <label htmlFor="serie-motivo">Motivo</label>
              <input id="serie-motivo" name="motivo" required minLength={3} maxLength={200} placeholder="Traslado N° 12" />
            </div>
            <div className="acciones">
              <button type="button" className="boton secundario" onClick={() => setMoviendo(false)}>Cancelar</button>
              <button className="boton primario">Cambiar</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
