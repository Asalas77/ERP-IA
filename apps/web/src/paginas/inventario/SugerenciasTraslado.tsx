import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { cantidad } from '../../formato';
import { useAccesoSucursales } from '../../sucursales';
import type { Sucursal } from '../../tipos';
import type { Sugerencias, TrasladoDetalle } from './tipos';
import { useParametros } from '../../parametros';

/** Qué traer a una sucursal desde las demás; con un clic queda armado el borrador del traslado. */
export default function SugerenciasTraslado({ sucursales }: { sucursales: Sucursal[] }) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const [parametros, setParametros] = useSearchParams();
  const { permitida } = useAccesoSucursales();
  const destinoId = parametros.get('destinoId') ?? (sucursales.length === 1 ? sucursales[0].id : '');
  const { coberturaDias } = useParametros();
  const dias = parametros.get('dias') ?? String(coberturaDias);
  const [error, setError] = useState('');
  const [creando, setCreando] = useState(false);
  const cambiar = (clave: string, valor: string) => {
    const p = new URLSearchParams(parametros);
    p.set(clave, valor);
    setParametros(p, { replace: true });
  };
  const consulta = useQuery({
    queryKey: ['traslados', 'sugerencias', destinoId, dias],
    queryFn: async () => (await api.get<Sugerencias>('/inventario/traslados/sugerencias', { params: { destinoId, dias } })).data,
    enabled: !!destinoId,
    placeholderData: keepPreviousData,
  });
  const s = destinoId ? consulta.data : undefined;

  const crear = async (g: Sugerencias['grupos'][number]) => {
    setError('');
    setCreando(true);
    try {
      const { data } = await api.post<TrasladoDetalle>('/inventario/traslados', { origenId: g.origen.id, destinoId, lineas: g.lineas.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad })) });
      await qc.invalidateQueries({ queryKey: ['traslados'] });
      navegar(`/inventario/traslados/${data.id}`);
    } catch (e) {
      setError(mensajeError(e));
      setCreando(false);
    }
  };

  return (
    <>
      <section className="tarjeta filtros">
        <select aria-label="Sucursal que recibe" value={destinoId} onChange={(e) => cambiar('destinoId', e.target.value)}>
          <option value="" disabled>Elige la sucursal que recibe</option>
          {sucursales.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select>
        <select aria-label="Para cuántos días" value={dias} onChange={(e) => cambiar('dias', e.target.value)}>
          {[...new Set([7, 14, 21, 30, Number(dias)])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>Para {n} días de venta</option>)}
        </select>
      </section>
      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {!destinoId && <p className="vacio tenue">Elige una sucursal para ver qué le falta y de dónde traerlo.</p>}
      {destinoId && !s && !consulta.error && <p className="vacio tenue">Calculando…</p>}
      {s && (
        <p className="tenue chico">Según lo que salió en los últimos {s.historico} días. Descuenta lo que ya va en camino, suma lo pedido por clientes y no deja al origen con menos de lo que necesita.</p>
      )}
      {s?.grupos.length === 0 && <p className="vacio tenue">Nada que traer: {s.destino.nombre} tiene suficiente, o las demás sucursales no tienen de sobra.</p>}
      {s?.grupos.map((g) => (
        <section key={g.origen.id} className="tarjeta sin-relleno">
          <div className="tarjeta-encabezado">
            <h2>Desde {g.origen.nombre}</h2>
            {permitida(g.origen.id) ? (
              <button type="button" className="boton primario chico" disabled={creando || consulta.isPlaceholderData} onClick={() => crear(g)}>Crear borrador</button>
            ) : <span className="tenue chico">Pídeselo a alguien de {g.origen.nombre}</span>}
          </div>
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Traer</th><th scope="col" className="numero">Hay en {s.destino.nombre}</th><th scope="col" className="numero">Sale al día</th><th scope="col" className="numero">Hay en {g.origen.nombre}</th><th scope="col" className="numero">Sale al día</th></tr></thead>
              <tbody>
                {g.lineas.map((l) => (
                  <tr key={l.producto.id}>
                    <td>{l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div></td>
                    <td className="numero"><strong>{cantidad(l.cantidad, l.producto.unidad)}</strong></td>
                    <td className="numero">
                      {l.stockDestino.toLocaleString('es-CL')}
                      {l.enCamino > 0 && <div className="tenue chico">+{l.enCamino.toLocaleString('es-CL')} en camino</div>}
                      {l.comprometido > 0 && <div className="tenue chico">{l.comprometido.toLocaleString('es-CL')} pedidos</div>}
                    </td>
                    <td className="numero">{l.salidaDiaria.toLocaleString('es-CL')}</td>
                    <td className="numero">{l.stockOrigen.toLocaleString('es-CL')}</td>
                    <td className="numero">{l.salidaDiariaOrigen.toLocaleString('es-CL')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
