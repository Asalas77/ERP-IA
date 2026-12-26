import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { textoPedido } from '../../formato';
import { useParametros } from '../../parametros';
import type { Comanda, Sucursal } from '../../tipos';
import ImpresionComandas from './ImpresionComandas';

const CLAVE = 'erpia.cocina';
const minutos = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));

/**
 * Pantalla de cocina o bar: muestra las comandas pendientes de la estación, de la más antigua a la más nueva, y
 * las marca listas con un toque. Se actualiza sola cada 5 segundos. Cada comanda también se puede imprimir.
 */
export default function Cocina() {
  const qc = useQueryClient();
  const { cocinaMinutosAtencion, cocinaMinutosAtraso } = useParametros();
  const guardado = JSON.parse(localStorage.getItem(CLAVE) ?? '{}') as { sucursalId?: string; estacion?: 'cocina' | 'bar' };
  const [sucursalId, setSucursalId] = useState(guardado.sucursalId ?? '');
  const [estacion, setEstacion] = useState<'cocina' | 'bar'>(guardado.estacion ?? 'cocina');
  const [imprimir, setImprimir] = useState<Comanda | null>(null);
  const [error, setError] = useState('');
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const sucursal = activas.find((s) => s.id === sucursalId) ?? activas[0];

  const comandas = useQuery({
    queryKey: ['comandas', sucursal?.id, estacion],
    queryFn: async () => (await api.get<Comanda[]>('/comandas', { params: { sucursalId: sucursal!.id, estacion } })).data,
    enabled: !!sucursal,
    refetchInterval: 5000,
  });

  const elegir = (s: string, e: 'cocina' | 'bar') => {
    setSucursalId(s);
    setEstacion(e);
    localStorage.setItem(CLAVE, JSON.stringify({ sucursalId: s, estacion: e }));
  };
  const lista = async (c: Comanda) => {
    setError('');
    try {
      await api.post(`/comandas/${c.id}/lista`);
      await qc.invalidateQueries({ queryKey: ['comandas'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const imprimirComanda = (c: Comanda) => {
    setImprimir(c);
    setTimeout(() => { window.print(); setImprimir(null); }, 50);
  };

  const pendientes = comandas.data?.filter((c) => c.estado === 'pendiente') ?? [];
  const listas = comandas.data?.filter((c) => c.estado === 'lista') ?? [];

  return (
    <div className={`cocina cocina-${estacion}`}>
      <header className="pos-barra">
        <Link to="/" className="marca"><span className="marca-logo">E</span><span className="solo-escritorio">ERP-IA</span></Link>
        <div className="segmentos" role="radiogroup" aria-label="Estación">
          {(['cocina', 'bar'] as const).map((e) => (
            <button key={e} type="button" role="radio" aria-checked={estacion === e} className={estacion === e ? 'activo' : ''} onClick={() => elegir(sucursal?.id ?? '', e)}>
              {e === 'cocina' ? 'Cocina' : 'Bar'}
            </button>
          ))}
        </div>
        {activas.length > 1 && (
          <select aria-label="Sucursal" value={sucursal?.id ?? ''} onChange={(ev) => elegir(ev.target.value, estacion)}>
            {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
        <div className="espaciador" />
        <span className={pendientes.length ? 'cocina-cuenta' : 'tenue'}>{pendientes.length ? `${pendientes.length} por preparar` : 'Sin pedidos pendientes'}</span>
      </header>
      {(error || comandas.error) && <div className="aviso aviso-error">{error || mensajeError(comandas.error)}</div>}
      <main className="cocina-tablero">
        {pendientes.map((c) => {
          const espera = minutos(c.creadaEn);
          const estado = espera >= cocinaMinutosAtraso ? 'atrasada' : espera >= cocinaMinutosAtencion ? 'atencion' : '';
          return (
            <article key={c.id} className={`comanda-tarjeta ${estado}`}>
              <header>
                <strong>Pedido {textoPedido(c.pedido, c.pedidoSerie)}</strong>
                {c.mesa && <span className="comanda-mesa">Mesa {c.mesa}</span>}
                <span className="chico">{espera ? `hace ${espera} min` : 'recién'}{estado === 'atrasada' && ' · atrasado'}</span>
              </header>
              <ul>
                {c.lineas.map((l, i) => (
                  <li key={i}>
                    <strong>{l.cantidad.toLocaleString('es-CL')} × {l.descripcion}</strong>
                    {l.modificadores.map((m) => <div key={m} className="chico">· {m}</div>)}
                    {l.nota && <div className="chico nota">» {l.nota}</div>}
                  </li>
                ))}
              </ul>
              <div className="acciones-linea">
                <button className="boton fantasma chico" onClick={() => imprimirComanda(c)}>Imprimir</button>
                <button className="boton primario" onClick={() => lista(c)}>Listo</button>
              </div>
            </article>
          );
        })}
        {comandas.data && pendientes.length === 0 && <p className="vacio tenue">Cuando la caja cobre, o un mozo apruebe, un pedido con productos {estacion === 'cocina' ? 'de la cocina' : 'del bar'}, aparecerá aquí.</p>}
      </main>
      {listas.length > 0 && (
        <footer className="cocina-listas">
          <span className="tenue">Despachados:</span>
          {listas.map((c) => <span key={c.id} className="insignia exito">{textoPedido(c.pedido, c.pedidoSerie)}</span>)}
        </footer>
      )}
      {imprimir && <ImpresionComandas comandas={[{ estacion, pedido: imprimir.pedido, pedidoSerie: imprimir.pedidoSerie, mesa: imprimir.mesa, creadaEn: imprimir.creadaEn, lineas: imprimir.lineas }]} />}
    </div>
  );
}
