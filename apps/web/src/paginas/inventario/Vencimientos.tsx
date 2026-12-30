import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, fechaDia, plural } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import type { Categoria } from '../../tipos';
import { AvisoPorAprobar, EnEspera } from '../aprobaciones/piezas';
import { type Aprobacion, porAprobarDe } from '../aprobaciones/tipos';
import { Paginacion } from '../precios/Paginacion';
import { textoVencimiento, type Vencimiento, type Vencimientos as Respuesta } from './tipos';

const POR_PAGINA = 50;
const tono = (v: Vencimiento) => (v.dias < 0 ? 'peligro' : v.dias <= v.diasAviso ? 'practica' : 'neutra');

/** Lotes con fecha que quedan en stock: los vencidos, los que vencen pronto y lo que no se alcanzará a vender. */
export default function Vencimientos() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { preguntar } = useConfirmar();
  const [parametros, setParametros] = useSearchParams();
  const leer = (clave: string) => parametros.get(clave) ?? '';
  const [estado, dias, sucursalId, categoriaId] = [leer('estado') || 'todos', leer('dias'), leer('sucursalId'), leer('categoriaId')];
  const desde = Number(leer('desde')) || 0;
  const cambiar = (clave: string, valor: string) => {
    const p = new URLSearchParams(parametros);
    p.delete('desde');
    if (valor) p.set(clave, valor);
    else p.delete(clave);
    setParametros(p, { replace: true });
  };
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const sucursales = useSucursales();
  const { textoTodas } = useAccesoSucursales();
  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const consulta = useQuery({
    queryKey: ['lotes', 'vencimientos', estado, dias, sucursalId, categoriaId, desde],
    queryFn: async () =>
      (
        await api.get<Respuesta>('/inventario/vencimientos', {
          params: { estado, dias: (estado === 'por_vencer' && dias) || undefined, sucursalId: sucursalId || undefined, categoriaId: categoriaId || undefined, limite: POR_PAGINA, desde },
        })
      ).data,
    placeholderData: keepPreviousData,
  });
  const r = consulta.data;

  const darDeBaja = async (v: Vencimiento) => {
    const motivo = await preguntar({
      titulo: `¿Dar de baja el lote ${v.codigo}?`, etiqueta: 'Motivo', valor: v.dias < 0 ? 'Vencido' : '', accion: 'Dar de baja', peligro: true,
      detalle: `Salen del stock de ${v.sucursal.nombre} ${cantidad(v.cantidad, v.producto.unidad)} de ${v.producto.nombre} como merma.`,
    });
    if (!motivo) return;
    setMensaje(null);
    setPorAprobar(null);
    setOcupado(true);
    try {
      const { data } = await api.post('/stock/movimientos', { productoId: v.producto.id, sucursalId: v.sucursal.id, tipo: 'merma', cantidad: v.cantidad, motivo, lotes: [{ loteId: v.id, cantidad: v.cantidad }] });
      const solicitud = porAprobarDe(data);
      if (solicitud) setPorAprobar(solicitud);
      else setMensaje({ tipo: 'exito', texto: `Se dieron de baja ${cantidad(v.cantidad, v.producto.unidad)} de ${v.producto.nombre}` });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      for (const clave of [['lotes'], ['producto'], ['productos'], ['kardex'], ['alertas-stock'], ['aprobaciones']]) void qc.invalidateQueries({ queryKey: clave });
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Lotes y vencimientos</h1>
        <p className="tenue">Lo que vence, cuánto vale y cuánto no se alcanzará a vender al ritmo actual. Activa los lotes en la ficha de cada producto.</p>
      </header>

      {r && (
        <section className="tarjeta cifras cifras-2">
          <div className={r.totales.vencidos.lotes ? 'con-error' : ''}>
            <span className="chico">Vencido y todavía en stock</span>
            <strong>{formatearPesos(r.totales.vencidos.valor)}</strong>
            <span className="chico">{plural(r.totales.vencidos.lotes, 'lote')}</span>
          </div>
          <div>
            <span className="tenue chico">Por vencer</span>
            <strong>{formatearPesos(r.totales.porVencer.valor)}</strong>
            <span className="tenue chico">{plural(r.totales.porVencer.lotes, 'lote')} · {formatearPesos(r.totales.porVencer.valorSobrante)} no se alcanzarían a vender</span>
          </div>
        </section>
      )}

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => cambiar('estado', e.target.value === 'todos' ? '' : e.target.value)}>
          <option value="todos">Todos los lotes con fecha</option>
          <option value="vencidos">Vencidos</option>
          <option value="por_vencer">Por vencer</option>
        </select>
        {estado === 'por_vencer' && (
          <select aria-label="Plazo" value={dias} onChange={(e) => cambiar('dias', e.target.value)}>
            <option value="">Según el aviso de cada producto</option>
            {[7, 15, 30, 60, 90].map((n) => <option key={n} value={n}>En los próximos {n} días</option>)}
          </select>
        )}
        {(sucursales.data?.length ?? 0) > 1 && (
          <select aria-label="Sucursal" value={sucursalId} onChange={(e) => cambiar('sucursalId', e.target.value)}>
            <option value="">{textoTodas}</option>
            {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
        <select aria-label="Categoría" value={categoriaId} onChange={(e) => cambiar('categoriaId', e.target.value)}>
          <option value="">Todas las categorías</option>
          {categorias.data?.filter((c) => c.activa).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </section>

      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {porAprobar && <AvisoPorAprobar aprobacion={porAprobar} />}
      <EnEspera tipo="movimiento_stock" titulo="Mermas y ajustes por aprobar" />
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {!r ? (
          !consulta.error && <p className="cargando tenue">Cargando…</p>
        ) : r.datos.length === 0 ? (
          <p className="vacio tenue">{estado === 'vencidos' ? 'No hay lotes vencidos en stock.' : estado === 'por_vencer' ? 'Ningún lote vence en ese plazo.' : 'No hay lotes con fecha de vencimiento en stock.'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Producto</th><th scope="col">Vence</th><th scope="col" className="numero">Quedan</th><th scope="col" className="numero">Sale al día</th><th scope="col" className="numero">Sobraría</th><th scope="col" className="numero">Valor al costo</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
              <tbody>
                {r.datos.map((v) => (
                  <tr key={`${v.id}:${v.sucursal.id}`}>
                    <td>
                      <Link className="enlace-fila" to={`/productos/${v.producto.id}`}>{v.producto.nombre}</Link>
                      <div className="tenue chico">Lote <Link to={`/inventario/lotes/${v.id}`}>{v.codigo}</Link> · {v.sucursal.nombre}</div>
                    </td>
                    <td><span className={`insignia ${tono(v)}`}>{textoVencimiento(v.dias)}</span><div className="tenue chico">{fechaDia(v.vencimiento)}</div></td>
                    <td className="numero">{cantidad(v.cantidad, v.producto.unidad)}</td>
                    <td className="numero">{v.salidaDiaria.toLocaleString('es-CL')}</td>
                    <td className="numero">{v.sobrante > 0 ? <><span className="texto-peligro">{v.sobrante.toLocaleString('es-CL')}</span><div className="tenue chico">{formatearPesos(v.valorSobrante)}</div></> : '—'}</td>
                    <td className="numero">{formatearPesos(v.valor)}</td>
                    <td>
                      <div className="acciones-linea acciones-vencimiento">
                        {puede('precios.editar') && v.dias >= 0 && (
                          <Link className="boton secundario chico" to={`/precios/promociones/nueva?${new URLSearchParams({ productos: v.producto.id, nombre: `Liquidación ${v.producto.nombre}`.slice(0, 80) })}`}>Crear promoción</Link>
                        )}
                        <button type="button" className="boton secundario chico" aria-label={`Dar de baja el lote ${v.codigo} de ${v.producto.nombre}`} disabled={ocupado} onClick={() => darDeBaja(v)}>Dar de baja</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {r && <Paginacion desde={desde} porPagina={POR_PAGINA} total={r.total} alCambiar={(d) => cambiar('desde', d ? String(d) : '')} />}
      <p className="tenue chico">«Sobraría» se estima con lo que salió en las últimas cuatro semanas en cada sucursal: antes de cada lote sale lo que está sin lote y lo que vence primero.</p>
    </div>
  );
}
