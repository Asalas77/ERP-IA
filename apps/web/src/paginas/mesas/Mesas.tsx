import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { plural, primerNombre } from '../../formato';
import { sonarAviso } from '../../sonido';
import type { Sucursal } from '../../tipos';
import ElegirPlatos, { LineasNuevas } from './ElegirPlatos';
import { type Avance, type Carta, type CuentaMesa, cuerpoDe, type LineaNueva, type ListaMesas, nuevoId, type PedidoMesa, totalNuevo, unidadesDe } from './tipos';

const CLAVE = 'erpia.mesas.sucursal';
const minutos = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
const tiempo = (iso: string) => {
  const m = minutos(iso);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const AVANCES: Record<Avance, string> = { por_aprobar: 'Por aprobar', por_pagar: 'Falta cobrarlo', en_preparacion: 'En preparación', listo: 'Listo', rechazado: 'Rechazado', anulado: 'Anulado' };

/** Pantalla del mozo: las mesas del local y la cuenta de cada una. Pensada para el celular; se actualiza sola cada 5 segundos. */
export default function Mesas() {
  const { cuentaId } = useParams();
  const [sucursalId, setSucursalId] = useState(() => localStorage.getItem(CLAVE) ?? '');
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const sucursal = activas.find((s) => s.id === sucursalId) ?? activas[0];
  const lista = useQuery({
    queryKey: ['mesas', sucursal?.id],
    queryFn: async () => (await api.get<ListaMesas>('/mesas', { params: { sucursalId: sucursal!.id } })).data,
    enabled: !!sucursal,
    refetchInterval: 5000,
  });

  // Suena cuando algo nuevo espera a este mozo: un pedido por aprobar, un llamado o un plato listo.
  const mias = lista.data?.mesas.filter((m) => m.cuenta?.puedoAtender) ?? [];
  const pendientes = mias.map((m) => `${m.cuenta!.id}:${m.cuenta!.porAprobar}:${m.cuenta!.llamado ?? ''}:${m.cuenta!.listos}`).join('|');
  const antes = useRef<Map<string, [number, string, number]> | null>(null);
  useEffect(() => {
    if (!lista.data) return;
    const ahora = new Map(mias.map((m) => [m.cuenta!.id, [m.cuenta!.porAprobar, m.cuenta!.llamado ?? '', m.cuenta!.listos] as [number, string, number]]));
    if (antes.current) {
      const hayNuevo = [...ahora].some(([id, [p, l, f]]) => {
        const [p0, l0, f0] = antes.current!.get(id) ?? [0, '', 0];
        return p > p0 || (l && l !== l0) || f > f0;
      });
      if (hayNuevo) sonarAviso();
    }
    antes.current = ahora;
    // `pendientes` resume lo que importa: sin él, se compararía en cada lectura aunque nada cambie.
  }, [pendientes, !!lista.data]);

  return (
    <div className="mesas">
      <header className="pos-barra">
        <Link to="/" className="marca"><span className="marca-logo">E</span><span className="solo-escritorio">ERP-IA</span></Link>
        {cuentaId ? <Link to="/mesas" className="boton fantasma">‹ Todas las mesas</Link> : <strong>Mesas</strong>}
        <div className="espaciador" />
        {activas.length > 1 && !cuentaId && (
          <select aria-label="Sucursal" value={sucursal?.id ?? ''} onChange={(e) => { setSucursalId(e.target.value); localStorage.setItem(CLAVE, e.target.value); }}>
            {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
        <Link to="/ayuda/restaurante-y-cocina" target="_blank" className="boton fantasma chico">Ayuda</Link>
      </header>
      {cuentaId ? <Cuenta key={cuentaId} id={cuentaId} mesas={lista.data?.mesas ?? []} /> : <Tablero lista={lista.data} error={lista.error ?? sucursales.error} />}
    </div>
  );
}

function Tablero({ lista, error }: { lista?: ListaMesas; error: unknown }) {
  const { yo, puede } = useAuth();
  const ir = useNavigate();
  const qc = useQueryClient();
  const [abriendo, setAbriendo] = useState<{ id: string; nombre: string } | null>(null);
  const [soloMias, setSoloMias] = useState(false);
  // Lo propio de quien atiende; lo de los demás se ve en Ventas › Propinas.
  const propinas = useQuery({ queryKey: ['propinas', 'mias'], queryFn: async () => (await api.get<{ hoy: number; pendiente: number | null }>('/propinas/mias')).data, refetchInterval: 60_000 });
  if (error) return <div className="aviso aviso-error" role="alert">{mensajeError(error)}</div>;
  if (!lista) return <p className="vacio tenue" role="status">Cargando las mesas…</p>;
  if (!lista.mesas.length) {
    return (
      <div className="vacio">
        <strong>Todavía no hay mesas</strong>
        {puede('configuracion.editar') ? <Link to="/configuracion/mesas" className="boton primario">Crear las mesas y sus QR</Link> : <span className="tenue">Quien administra el local las crea en Configuración › Mesas y QR.</span>}
      </div>
    );
  }
  const mesas = soloMias ? lista.mesas.filter((m) => m.cuenta?.mozo?.id === yo?.usuario.id) : lista.mesas;
  const abiertas = lista.mesas.filter((m) => m.cuenta).length;
  return (
    <main className="mesas-cuerpo">
      <div className="mesas-resumen">
        <span>{plural(abiertas, 'mesa abierta', 'mesas abiertas')} de {lista.mesas.length}</span>
        <label><input type="checkbox" checked={soloMias} onChange={(e) => setSoloMias(e.target.checked)} /> Solo las mías</label>
      </div>
      {!!propinas.data && (propinas.data.hoy > 0 || !!propinas.data.pendiente) && (
        <p className="mesas-propinas">Tus propinas de hoy: {formatearPesos(propinas.data.hoy)}{propinas.data.pendiente !== null && ` · por recibir: ${formatearPesos(propinas.data.pendiente)}`}</p>
      )}
      {soloMias && !mesas.length && <p className="vacio tenue">No tienes mesas abiertas.</p>}
      <div className="mesas-tablero">
        {mesas.map(({ id, nombre, cuenta: c }) => {
          const estado = !c ? 'libre' : c.porAprobar ? 'por-aprobar' : c.llamado ? 'llama' : c.listos ? 'listo' : 'abierta';
          return (
            <button key={id} type="button" className={`mesa mesa-${estado}`} onClick={() => (c ? ir(`/mesas/${c.id}`) : setAbriendo({ id, nombre }))}>
              <span className="mesa-nombre">{nombre}</span>
              {c ? (
                <>
                  <strong>{c.porAprobar ? `${plural(c.porAprobar, 'pedido')} por aprobar` : c.llamado === 'cuenta' ? 'Pide la cuenta' : c.llamado ? 'Llama al mozo' : c.listos ? `${plural(c.listos, 'pedido listo', 'pedidos listos')}` : formatearPesos(c.total)}</strong>
                  <span className="chico">{c.mozo ? primerNombre(c.mozo.nombre) : 'Sin mozo'} · {tiempo(c.abiertaEn)}</span>
                </>
              ) : <span className="chico">Libre</span>}
            </button>
          );
        })}
      </div>
      {abriendo && <Abrir mesa={abriendo} alCerrar={() => setAbriendo(null)} alAbrir={(cuenta) => { qc.setQueryData(['mesas', 'cuenta', cuenta.id], cuenta); void qc.invalidateQueries({ queryKey: ['mesas'] }); ir(`/mesas/${cuenta.id}`); }} />}
    </main>
  );
}

function Abrir({ mesa, alCerrar, alAbrir }: { mesa: { id: string; nombre: string }; alCerrar(): void; alAbrir(c: CuentaMesa): void }) {
  const [personas, setPersonas] = useState(2);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const abrir = async () => {
    setEnviando(true);
    try {
      alAbrir((await api.post<CuentaMesa>(`/mesas/${mesa.id}/abrir`, { comensales: personas })).data);
    } catch (e) {
      setError(mensajeError(e));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Abrir la mesa ${mesa.nombre}`} alCerrar={alCerrar}>
      <div className="formulario">
        <div className="campo">
          <span className="etiqueta">Personas</span>
          <div className="contador">
            <button type="button" className="boton secundario" aria-label="Una persona menos" onClick={() => setPersonas((n) => Math.max(1, n - 1))}>−</button>
            <strong>{personas}</strong>
            <button type="button" className="boton secundario" aria-label="Una persona más" onClick={() => setPersonas((n) => Math.min(100, n + 1))}>+</button>
          </div>
        </div>
        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button type="button" className="boton primario" autoFocus disabled={enviando} onClick={abrir}>Abrir mesa</button>
        </div>
      </div>
    </Modal>
  );
}

function Cuenta({ id, mesas }: { id: string; mesas: ListaMesas['mesas'] }) {
  const { puede } = useAuth();
  const { confirmar, preguntar } = useConfirmar();
  const ir = useNavigate();
  const qc = useQueryClient();
  const clave = ['mesas', 'cuenta', id];
  const cuenta = useQuery({ queryKey: clave, queryFn: async () => (await api.get<CuentaMesa>(`/mesas/cuentas/${id}`)).data, refetchInterval: 5000 });
  const [tomando, setTomando] = useState<{ pedido?: PedidoMesa } | null>(null);
  const [moviendo, setMoviendo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');

  /** Manda un cambio y deja a la vista la cuenta como quedó. */
  const mandar = async (ruta: string, cuerpo: object = {}): Promise<CuentaMesa | null> => {
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.post<CuentaMesa>(ruta, cuerpo);
      await qc.cancelQueries({ queryKey: clave });
      qc.setQueryData(clave, data);
      void qc.invalidateQueries({ queryKey: ['mesas'] });
      return data;
    } catch (e) {
      setError(mensajeError(e));
      void cuenta.refetch();
      return null;
    } finally {
      setOcupado(false);
    }
  };

  if (cuenta.error && !cuenta.data) return <div className="aviso aviso-error" role="alert">{mensajeError(cuenta.error)}</div>;
  if (!cuenta.data) return <p className="vacio tenue" role="status">Cargando la mesa…</p>;
  const c = cuenta.data;
  if (c.estado === 'cerrada') {
    return (
      <div className="vacio">
        <strong>La cuenta de la mesa {c.mesa.nombre} ya se cerró</strong>
        <Link to="/mesas" className="boton primario">Ver las mesas</Link>
      </div>
    );
  }
  if (tomando) return <Tomar cuenta={c} pedido={tomando.pedido} alVolver={() => setTomando(null)} mandar={mandar} error={error} ocupado={ocupado} />;

  const porCobrar = c.pedidos.some((p) => (p.avance === 'por_pagar' || p.avance === 'en_preparacion' || p.avance === 'listo') && !p.cobrado);
  const porAprobar = c.pedidos.filter((p) => p.avance === 'por_aprobar');
  const demas = c.pedidos.filter((p) => p.avance !== 'por_aprobar').reverse();
  const rechazar = async (p: PedidoMesa) => {
    const motivo = await preguntar({ titulo: '¿Rechazar este pedido?', detalle: 'El comensal ve el motivo en su celular.', etiqueta: 'Motivo', ejemplo: 'Se acabó el lomo', accion: 'Rechazar', peligro: true });
    if (motivo) await mandar(`/mesas/pedidos/${p.id}/rechazar`, { motivo: motivo.slice(0, 140) });
  };
  const anular = async (p: PedidoMesa) => {
    const motivo = await preguntar({ titulo: '¿Anular este pedido?', detalle: 'Sale de la cuenta y de la pantalla de cocina. Queda en la auditoría.', etiqueta: 'Motivo', ejemplo: 'Se arrepintieron', accion: 'Anular pedido', peligro: true });
    if (motivo) await mandar(`/mesas/pedidos/${p.id}/anular`, { motivo: motivo.slice(0, 140) });
  };
  const liberar = async () => {
    if (await confirmar({ titulo: `¿Liberar la mesa ${c.mesa.nombre}?`, detalle: 'Queda libre para otras personas. No tiene nada por cobrar.', accion: 'Liberar mesa' })) if (await mandar(`/mesas/cuentas/${id}/liberar`)) ir('/mesas');
  };

  return (
    <main className="mesas-cuerpo mesa-cuenta">
      <header className="mesa-encabezado">
        <div>
          <h1>Mesa {c.mesa.nombre}</h1>
          <p className="tenue">{c.mozo ? `Atiende ${primerNombre(c.mozo.nombre)}` : 'Sin mozo'}{c.comensales ? ` · ${plural(c.comensales, 'persona')}` : ''} · abierta hace {tiempo(c.abiertaEn)}</p>
        </div>
        <div className="mesa-total"><span className="chico">Por cobrar</span><strong>{formatearPesos(c.total)}</strong></div>
      </header>
      {error && <div className="aviso aviso-error" role="alert">{error}</div>}
      {!c.puedoAtender && <div className="aviso aviso-info">Esta mesa la atiende {c.mozo?.nombre}. Puedes verla, pero no cambiarla.</div>}
      {c.llamado && (
        <div className="aviso aviso-practica mesa-llamado" role="status">
          <strong>{c.llamado === 'cuenta' ? 'Piden la cuenta' : 'Llaman al mozo'}</strong>
          {c.puedoAtender && <button className="boton secundario chico" disabled={ocupado} onClick={() => mandar(`/mesas/cuentas/${id}/atender`)}>Atendido</button>}
        </div>
      )}

      {porAprobar.map((p) => (
        <Pedido key={p.id} p={p}>
          {c.puedoAtender && (
            <>
              <button className="boton peligro" disabled={ocupado} onClick={() => rechazar(p)}>Rechazar</button>
              <button className="boton secundario" disabled={ocupado} onClick={() => { setError(''); setTomando({ pedido: p }); }}>Corregir</button>
              <button className="boton primario" disabled={ocupado} onClick={() => mandar(`/mesas/pedidos/${p.id}/aprobar`)}>Aprobar</button>
            </>
          )}
        </Pedido>
      ))}

      {c.puedoAtender && (
        <div className="mesa-acciones">
          <button className="boton primario grande" onClick={() => { setError(''); setTomando({}); }}>Tomar pedido</button>
          {porCobrar && (puede('ventas.crear')
            ? <Link className="boton secundario grande" to={`/pos?mesa=${id}`}>Cobrar en la caja</Link>
            : <span className="chico tenue">Se cobra en la caja, con el nombre de la mesa.</span>)}
        </div>
      )}

      {demas.map((p) => (
        <Pedido key={p.id} p={p}>
          {c.puedoAtender && !p.cobrado && ['por_pagar', 'en_preparacion', 'listo'].includes(p.avance) && (p.avance === 'por_pagar' || puede('ventas.anular')) && (
            <button className="boton fantasma chico" disabled={ocupado} onClick={() => anular(p)}>Anular</button>
          )}
        </Pedido>
      ))}
      {!c.pedidos.length && <p className="vacio tenue">Esta mesa todavía no pide nada.</p>}

      {c.puedoAtender && (
        <footer className="acciones-linea">
          <button className="boton fantasma" disabled={ocupado} onClick={() => mandar(`/mesas/cuentas/${id}/tomar`)}>Atenderla yo</button>
          <button className="boton fantasma" onClick={() => setMoviendo(true)}>Cambiar de mesa</button>
          {!porCobrar && !porAprobar.length && <button className="boton fantasma" disabled={ocupado} onClick={liberar}>Liberar mesa</button>}
        </footer>
      )}
      {moviendo && (
        <Modal titulo={`Cambiar la mesa ${c.mesa.nombre} a…`} alCerrar={() => setMoviendo(false)}>
          <div className="mesas-tablero">
            {mesas.filter((m) => !m.cuenta).map((m) => (
              <button key={m.id} type="button" className="mesa mesa-libre" onClick={async () => { setMoviendo(false); await mandar(`/mesas/cuentas/${id}/mover`, { mesaId: m.id }); }}>
                <span className="mesa-nombre">{m.nombre}</span><span className="chico">Libre</span>
              </button>
            ))}
          </div>
          {!mesas.some((m) => !m.cuenta) && <p className="tenue">No hay mesas libres.</p>}
        </Modal>
      )}
    </main>
  );
}

function Pedido({ p, children }: { p: PedidoMesa; children?: React.ReactNode }) {
  return (
    <article className={`pedido-estado avance-${p.avance}`}>
      <header>
        <strong>{AVANCES[p.avance]}{p.numero ? ` · pedido ${p.numero}` : ''}</strong>
        <span>{p.origen === 'comensal' ? (p.comensal ? `${p.comensal}, desde el celular` : 'Desde el celular') : `Lo tomó ${primerNombre(p.resueltoPor ?? '')}`} · hace {tiempo(p.creadoEn)}{p.cobrado ? ' · pagado' : ''}</span>
      </header>
      {p.avance === 'por_aprobar' && p.conAlcohol && <p className="pedido-alcohol"><strong>Lleva alcohol:</strong> verifica que sean mayores de 18 años.</p>}
      {p.motivo && <p className="chico">Motivo: {p.motivo}</p>}
      <ul>
        {p.lineas.map((l, i) => (
          <li key={i}>
            <strong>{l.cantidad} × {l.descripcion}</strong> <span className="chico">{formatearPesos(l.precio * l.cantidad)}</span>
            {l.modificadores.length > 0 && <div className="chico tenue">{l.modificadores.map((m) => m.nombre).join(' · ')}</div>}
            {l.nota && <div className="chico nota">» {l.nota}</div>}
          </li>
        ))}
      </ul>
      {children && <div className="acciones-linea">{children}</div>}
    </article>
  );
}

/** Toma un pedido nuevo, o corrige el que envió un comensal antes de aprobarlo. */
function Tomar({ cuenta, pedido, alVolver, mandar, error, ocupado }: {
  cuenta: CuentaMesa; pedido?: PedidoMesa; alVolver(): void; mandar(ruta: string, cuerpo?: object): Promise<CuentaMesa | null>; error: string; ocupado: boolean;
}) {
  const qc = useQueryClient();
  const [idPedido] = useState(nuevoId);
  const [lineas, setLineas] = useState<LineaNueva[]>(() =>
    (pedido?.lineas ?? []).map((l) => ({ uid: nuevoId(), productoId: l.productoId, nombre: l.descripcion, cantidad: l.cantidad, modificadores: l.modificadores, nota: l.nota ?? '', precio: l.precio })));
  const [falla, setFalla] = useState('');
  const carta = useQuery({ queryKey: ['mesas', 'carta', cuenta.sucursalId], queryFn: async () => (await api.get<Carta>('/mesas/carta', { params: { sucursalId: cuenta.sucursalId } })).data });
  const enviar = async () => {
    const ok = pedido ? await mandar(`/mesas/pedidos/${pedido.id}/aprobar`, { lineas: cuerpoDe(lineas) }) : await mandar(`/mesas/cuentas/${cuenta.id}/pedidos`, { id: idPedido, lineas: cuerpoDe(lineas) });
    if (ok) alVolver();
    else void carta.refetch();
  };
  const agotar = async (productoId: string, agotado: boolean) => {
    setFalla('');
    try {
      await api.post('/mesas/agotados', { sucursalId: cuenta.sucursalId, productoId, agotado });
      await qc.invalidateQueries({ queryKey: ['mesas', 'carta'] });
    } catch (e) {
      setFalla(mensajeError(e));
    }
  };
  return (
    <main className="mesas-cuerpo mesa-tomar">
      <header className="mesa-encabezado">
        <h1>{pedido ? 'Corregir el pedido' : 'Tomar pedido'} · mesa {cuenta.mesa.nombre}</h1>
        <button className="boton secundario" onClick={alVolver}>Volver sin guardar</button>
      </header>
      {carta.error && <div className="aviso aviso-error" role="alert">{mensajeError(carta.error)}</div>}
      <div className="mesa-tomar-cuerpo">
        {carta.data ? <ElegirPlatos carta={carta.data} lineas={lineas} alAgregar={(l) => setLineas((x) => [...x, l])} alAgotar={(p) => void agotar(p.id, !p.agotado)} /> : <p className="vacio tenue">Cargando la carta…</p>}
        <aside className="mesa-pedido">
          <h2>Pedido</h2>
          {lineas.length ? <LineasNuevas lineas={lineas} alCambiar={setLineas} /> : <p className="tenue">Toca un plato para agregarlo.</p>}
          {(error || falla) && <div className="aviso aviso-error" role="alert">{error || falla}</div>}
          <button className="boton primario grande" disabled={!lineas.length || ocupado} onClick={enviar}>
            <span>{pedido ? 'Aprobar corregido' : cuenta.pago === 'al_final' ? 'Enviar a la cocina' : 'Guardar pedido'} ({unidadesDe(lineas)})</span>
            <strong>{formatearPesos(totalNuevo(lineas))}</strong>
          </button>
        </aside>
      </div>
    </main>
  );
}
