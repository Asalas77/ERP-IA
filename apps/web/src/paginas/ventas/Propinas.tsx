import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos, parsearMonto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { fechaDia, fechaHora, plural } from '../../formato';
import type { Sucursal } from '../../tipos';
import { SelectorCuentaTesoreria } from '../tesoreria/comun';

type Reparto = 'por_persona' | 'en_partes';
interface Persona {
  id: string;
  nombre: string;
  activa: boolean;
  ventas: number;
  cobrado: number;
  entregado: number;
  pendiente: number;
}
interface Reporte {
  reparto: Reparto;
  desde: string | null;
  cobrado: number;
  entregado: number;
  pendiente: number;
  personas: Persona[];
  turnos: { id: string; caja: string }[];
  entregas: { id: string; medio: 'efectivo' | 'transferencia'; total: number; anulada: boolean; motivo: string | null; creadaEn: string; entregadaPor: string; de: string; lineas: { nombre: string; monto: number }[] }[];
}

/** El efectivo no tiene monedas de menos de $10: lo que falta queda pendiente. */
const aDiez = (n: number) => Math.max(0, Math.floor(n / 10) * 10);

/** Propinas del personal: cuánto le toca a cada uno, y lo que ya se le entregó. */
export default function Propinas() {
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const qc = useQueryClient();
  const [sucursalId, setSucursalId] = useState('');
  const [entregando, setEntregando] = useState(false);
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const sucursal = activas.find((s) => s.id === sucursalId) ?? activas[0];
  const reporte = useQuery({ queryKey: ['propinas', sucursal?.id], queryFn: async () => (await api.get<Reporte>('/propinas', { params: { sucursalId: sucursal!.id } })).data, enabled: !!sucursal });
  const r = reporte.data;

  const hacer = async (texto: string, accion: () => Promise<unknown>) => {
    setMensaje(null);
    try {
      await accion();
      await qc.invalidateQueries({ queryKey: ['propinas'] });
      setMensaje({ tipo: 'exito', texto });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    }
  };
  const anular = async (id: string, total: number) => {
    const motivo = await preguntar({
      titulo: `¿Anular la entrega de ${formatearPesos(total)}?`, detalle: 'Las propinas vuelven a quedar por entregar y, si fue en efectivo, el monto vuelve a la caja.', etiqueta: 'Motivo', ejemplo: 'Se anotó dos veces', accion: 'Anular entrega', peligro: true,
    });
    if (motivo) await hacer('Entrega anulada.', () => api.post(`/propinas/entregas/${id}/anular`, { motivo }));
  };

  const conMovimiento = r?.personas.filter((p) => p.cobrado || p.entregado) ?? [];
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Propinas</h1>
          <p className="tenue">Son del personal: se cobran aparte de la venta, sin descuentos ni comisiones. Aquí ves cuánto le toca a cada uno y anotas lo que le entregas.</p>
        </div>
        {r && <button className="boton primario" disabled={r.pendiente <= 0} onClick={() => { setMensaje(null); setEntregando(true); }}>Entregar propinas</button>}
      </header>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {(reporte.error || sucursales.error) && <Aviso tipo="error">{mensajeError(reporte.error ?? sucursales.error)}</Aviso>}
      {activas.length > 1 && (
        <div className="campo">
          <label htmlFor="propinas-sucursal">Sucursal</label>
          <select id="propinas-sucursal" value={sucursal?.id ?? ''} onChange={(e) => setSucursalId(e.target.value)}>{activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
        </div>
      )}
      {r && (
        <>
          <section className="tarjeta propinas-cifras">
            <div><span className="tenue">Por entregar</span><strong>{formatearPesos(r.pendiente)}</strong></div>
            <div><span className="tenue">Cobradas{r.desde ? ` desde el ${fechaDia(r.desde)}` : ''}</span><strong>{formatearPesos(r.cobrado)}</strong></div>
            <div><span className="tenue">Entregadas</span><strong>{formatearPesos(r.entregado)}</strong></div>
          </section>

          <section className="tarjeta">
            <h2>Cómo se reparten</h2>
            <div className="opciones-modificadores mesas-reparto" role="radiogroup" aria-label="Cómo se reparten">
              {([['por_persona', 'A quien atendió', 'Cada uno recibe las de sus mesas o, en el mostrador, las de sus ventas.'], ['en_partes', 'Fondo común', 'Se juntan y se reparten entre todos, también la cocina, en partes iguales o con otros montos.']] as const).map(([v, nombre, detalle]) => (
                <button key={v} type="button" role="radio" aria-checked={r.reparto === v} disabled={!puede('configuracion.editar')} className={r.reparto === v ? 'activo' : ''}
                  onClick={() => r.reparto !== v && void hacer('Reparto cambiado.', () => api.put('/propinas/configuracion', { reparto: v }))}>
                  <strong>{nombre}</strong><span className="chico">{detalle}</span>
                </button>
              ))}
            </div>
            <p className="chico tenue">El reparto lo acuerda el personal, no la empresa.</p>
          </section>

          <section className="tarjeta sin-relleno">
            {conMovimiento.length ? (
              <table className="tabla">
                <thead><tr><th scope="col">Persona</th><th scope="col" className="numero solo-escritorio">Cuentas</th><th scope="col" className="numero">Generadas</th><th scope="col" className="numero">Entregadas</th>{r.reparto === 'por_persona' && <th scope="col" className="numero">Por entregar</th>}</tr></thead>
                <tbody>
                  {conMovimiento.map((p) => (
                    <tr key={p.id}>
                      <td>{p.nombre}{!p.activa && <span className="tenue"> · ya no está en el equipo</span>}</td>
                      <td className="numero solo-escritorio">{p.ventas}</td>
                      <td className="numero">{formatearPesos(p.cobrado)}</td>
                      <td className="numero">{formatearPesos(p.entregado)}</td>
                      {r.reparto === 'por_persona' && <td className="numero"><strong>{formatearPesos(Math.max(0, p.pendiente))}</strong></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="vacio tenue">Todavía no hay propinas. Aparecen aquí cuando se cobran en la caja.</p>}
          </section>

          {r.entregas.length > 0 && (
            <section className="tarjeta">
              <h2>Entregas</h2>
              <ul className="lista-simple">
                {r.entregas.map((e) => (
                  <li key={e.id} className={e.anulada ? 'inactiva' : ''}>
                    <span>
                      <strong>{formatearPesos(e.total)}</strong> · {e.medio === 'efectivo' ? 'efectivo' : 'transferencia'} de {e.de} · {fechaHora(e.creadaEn)}
                      {e.anulada && <span className="texto-peligro"> · anulada: {e.motivo}</span>}
                      <div className="chico tenue">{e.lineas.map((l) => `${l.nombre} ${formatearPesos(l.monto)}`).join(' · ')} — anotó {e.entregadaPor}</div>
                    </span>
                    {!e.anulada && <button className="boton fantasma chico" onClick={() => void anular(e.id, e.total)}>Anular</button>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {entregando && r && sucursal && (
        <Entregar
          reporte={r}
          sucursalId={sucursal.id}
          alCerrar={() => setEntregando(false)}
          alEntregar={async (total) => { setEntregando(false); await qc.invalidateQueries({ queryKey: ['propinas'] }); setMensaje({ tipo: 'exito', texto: `Entrega de ${formatearPesos(total)} anotada.` }); }}
        />
      )}
    </div>
  );
}

interface Fila {
  clave: string;
  usuarioId?: string;
  nombre: string;
  incluida: boolean;
  monto: string;
}

function Entregar({ reporte: r, sucursalId, alCerrar, alEntregar }: { reporte: Reporte; sucursalId: string; alCerrar(): void; alEntregar(total: number): Promise<void> }) {
  const { puede } = useAuth();
  const [id] = useState(() => crypto.randomUUID());
  const comun = r.reparto === 'en_partes';
  /** En un fondo común, partes iguales entre quienes están marcados. */
  const enPartes = (filas: Fila[]) => {
    const n = filas.filter((f) => f.incluida).length;
    return filas.map((f) => ({ ...f, monto: f.incluida ? String(aDiez(r.pendiente / n)) : '' }));
  };
  const [filas, setFilas] = useState<Fila[]>(() =>
    comun
      ? enPartes(r.personas.filter((p) => p.activa).map((p) => ({ clave: p.id, usuarioId: p.id, nombre: p.nombre, incluida: p.cobrado > 0, monto: '' })))
      : r.personas.filter((p) => aDiez(p.pendiente) > 0).map((p) => ({ clave: p.id, usuarioId: p.id, nombre: p.nombre, incluida: true, monto: String(aDiez(p.pendiente)) })));
  const [otra, setOtra] = useState('');
  const [medio, setMedio] = useState<'efectivo' | 'transferencia'>(r.turnos.length ? 'efectivo' : 'transferencia');
  const [turnoId, setTurnoId] = useState(r.turnos[0]?.id ?? '');
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const elegidas = filas.filter((f) => f.incluida && (parsearMonto(f.monto) ?? 0) > 0);
  const total = elegidas.reduce((t, f) => t + parsearMonto(f.monto)!, 0);

  const marcar = (clave: string, incluida: boolean) => {
    const nuevas = filas.map((f) => (f.clave === clave ? { ...f, incluida } : f));
    setFilas(comun ? enPartes(nuevas) : nuevas);
  };
  const agregar = () => {
    const nombre = otra.trim();
    if (!nombre) return;
    setFilas(enPartes([...filas, { clave: crypto.randomUUID(), nombre, incluida: true, monto: '' }]));
    setOtra('');
  };
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (filas.some((f) => f.incluida && parsearMonto(f.monto) === null)) return setError('Revisa los montos: van en pesos, por ejemplo 12.500');
    setEnviando(true);
    setError('');
    try {
      await api.post('/propinas/entregas', {
        id, sucursalId, medio, ...(medio === 'efectivo' ? { turnoId } : cuentaId ? { cuentaTesoreriaId: cuentaId } : {}),
        lineas: elegidas.map((f) => ({ ...(f.usuarioId ? { usuarioId: f.usuarioId } : { nombre: f.nombre }), monto: parsearMonto(f.monto)! })),
      });
      await alEntregar(total);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos anotar la entrega. Inténtalo de nuevo: no se anotará dos veces.'));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Entregar propinas" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Hay {formatearPesos(r.pendiente)} por entregar.{comun ? ' Marca a quienes participan: se reparte en partes iguales y puedes cambiar los montos.' : ''}</p>
        <ul className="lista-simple propinas-personas">
          {filas.map((f) => (
            <li key={f.clave}>
              <label><input type="checkbox" checked={f.incluida} onChange={(e) => marcar(f.clave, e.target.checked)} /> {f.nombre}</label>
              <input className="entrada-corta" inputMode="numeric" aria-label={`Monto para ${f.nombre}`} disabled={!f.incluida} value={f.monto} onChange={(e) => setFilas(filas.map((x) => (x.clave === f.clave ? { ...x, monto: e.target.value } : x)))} />
            </li>
          ))}
        </ul>
        {comun && (
          <div className="fila-entrada">
            <Campo etiqueta="Otra persona, sin cuenta en la app" valor={otra} alCambiar={setOtra} maxLength={80} placeholder="Ayudante de cocina" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } }} />
            <button type="button" className="boton secundario" onClick={agregar}>Agregar</button>
          </div>
        )}
        <div className="segmentos" role="radiogroup" aria-label="Cómo se entrega">
          <button type="button" role="radio" aria-checked={medio === 'efectivo'} className={medio === 'efectivo' ? 'activo' : ''} disabled={!r.turnos.length} onClick={() => setMedio('efectivo')}>Efectivo de la caja</button>
          <button type="button" role="radio" aria-checked={medio === 'transferencia'} className={medio === 'transferencia' ? 'activo' : ''} onClick={() => setMedio('transferencia')}>Transferencia</button>
        </div>
        {!r.turnos.length && <p className="chico tenue">Para entregar en efectivo, la caja necesita un turno abierto.</p>}
        {medio === 'efectivo' && r.turnos.length > 1 && (
          <div className="campo">
            <label htmlFor="propinas-turno">Caja</label>
            <select id="propinas-turno" value={turnoId} onChange={(e) => setTurnoId(e.target.value)}>{r.turnos.map((t) => <option key={t.id} value={t.id}>{t.caja}</option>)}</select>
          </div>
        )}
        {medio === 'transferencia' && puede('tesoreria.ver') && <SelectorCuentaTesoreria etiqueta="Desde" valor={cuentaId} alCambiar={setCuentaId} opcional="Banco principal" />}
        <p className="chico tenue">{medio === 'efectivo' ? 'Sale de la caja ahora, y el cierre del turno lo descuenta.' : 'La app no transfiere: haz las transferencias en tu banco. Esto las deja anotadas.'}</p>
        <div className="cobro-total"><span>Total para {plural(elegidas.length, 'persona')}</span><strong>{formatearPesos(total)}</strong></div>
        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !elegidas.length}>{enviando ? 'Anotando…' : 'Anotar entrega'}</button>
        </div>
      </form>
    </Modal>
  );
}
