import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import SelectorUbicacion from '../../componentes/SelectorUbicacion';
import { cantidad } from '../../formato';
import { useSucursales } from '../../sucursales';
import type { ProductoDetalle, Sucursal } from '../../tipos';
import type { UbicacionesDeProducto } from '../inventario/ubicaciones-tipos';

/** Dónde está el producto en cada sucursal que usa ubicaciones. */
export default function SeccionUbicaciones({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const sucursales = useSucursales();
  const usan = sucursales.data?.filter((s) => s.activa && s.usaUbicaciones) ?? [];
  if (producto.tipo === 'pack' || producto.tipo === 'servicio' || !usan.length) return null;
  if (!puede('stock.ajustar') && !puede('stock.trasladar') && !puede('ventas.crear')) return null;
  return (
    <section className="tarjeta">
      <h2>Dónde está</h2>
      {usan.map((s) => <Sucursal_ key={s.id} producto={producto} sucursal={s} />)}
    </section>
  );
}

function Sucursal_({ producto, sucursal }: { producto: ProductoDetalle; sucursal: Sucursal }) {
  const { puede } = useAuth();
  const consulta = useQuery({
    queryKey: ['ubicaciones', 'producto', producto.id, sucursal.id],
    queryFn: async () => (await api.get<UbicacionesDeProducto>(`/productos/${producto.id}/ubicaciones`, { params: { sucursalId: sucursal.id } })).data,
  });
  const d = consulta.data;
  return (
    <div>
      <h3>{sucursal.nombre}</h3>
      {!d ? (
        <EstadoConsulta consulta={consulta} />
      ) : (
        <>
          <ul className="lista-simple">
            {d.ubicaciones.map((f) => (
              <li key={`${f.ubicacion.id}-${f.lote?.id ?? ''}`}>
                <span><Link to={`/inventario/ubicaciones/${f.ubicacion.id}`}>{f.ubicacion.codigo}</Link>{f.lote && <span className="tenue chico"> · lote {f.lote.codigo}</span>}{f.habitual && <span className="insignia neutra">Habitual</span>}</span>
                <span>{cantidad(f.cantidad, producto.unidad)}</span>
              </li>
            ))}
            <li><span className="tenue">Sin ubicar</span><span>{cantidad(d.sinUbicar, producto.unidad)}</span></li>
          </ul>
          {puede('configuracion.editar') ? <Habitual producto={producto} sucursalId={sucursal.id} actual={d.ubicaciones.find((f) => f.habitual)} /> : null}
        </>
      )}
    </div>
  );
}

function Habitual({ producto, sucursalId, actual }: { producto: ProductoDetalle; sucursalId: string; actual?: UbicacionesDeProducto['ubicaciones'][number] }) {
  const qc = useQueryClient();
  const texto = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n).replace('.', ','));
  const [id, setId] = useState(actual?.ubicacion.id ?? '');
  const [minimo, setMinimo] = useState(texto(actual?.minimo));
  const [maximo, setMaximo] = useState(texto(actual?.maximo));
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const [min, max] = [minimo.trim() ? parsearCantidad(minimo) : null, maximo.trim() ? parsearCantidad(maximo) : null];
    if ((minimo.trim() && min === null) || (maximo.trim() && max === null)) return setMensaje({ tipo: 'error', texto: 'Revisa el mínimo y el máximo' });
    setOcupado(true);
    setMensaje(null);
    try {
      await api.put(`/productos/${producto.id}/ubicaciones/${sucursalId}/habitual`, { ubicacionId: id || null, ...(id ? { minimo: min, maximo: max } : {}) });
      await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
      setMensaje({ tipo: 'exito', texto: 'Guardado' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  return (
    <form className="formulario" onSubmit={enviar}>
      <div className="rejilla-3">
        <SelectorUbicacion sucursalId={sucursalId} valor={id} alCambiar={setId} etiqueta="Ubicación habitual" vacio="Sin ubicación habitual" />
        <label className="campo"><span>Mínimo ahí</span><input inputMode="decimal" value={minimo} disabled={!id} onChange={(e) => setMinimo(e.target.value)} /></label>
        <label className="campo"><span>Máximo ahí</span><input inputMode="decimal" value={maximo} disabled={!id} onChange={(e) => setMaximo(e.target.value)} /></label>
      </div>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button className="boton secundario chico" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar ubicación habitual'}</button></div>
    </form>
  );
}
