import { type FormEvent, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import type { Sucursal } from '../../tipos';
import type { ConfiguracionMesas } from '../mesas/tipos';

interface Mesa {
  id: string;
  sucursalId: string;
  nombre: string;
  codigo: string;
  activa: boolean;
}
type Datos = ConfiguracionMesas & { mesas: Mesa[]; direccion: string | null };

/** El QR como SVG: nítido a cualquier tamaño y sin depender de un servicio externo. */
function Qr({ texto }: { texto: string }) {
  const { lado, camino } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(texto);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { lado: n + 8, camino: d };
  }, [texto]);
  return (
    <svg viewBox={`0 0 ${lado} ${lado}`} role="img" aria-label={`Código QR de ${texto}`} shapeRendering="crispEdges">
      <path fill="#fff" d={`M0 0h${lado}v${lado}H0z`} />
      <path fill="#000" d={camino} />
    </svg>
  );
}

/** Mesas del restaurante: cómo se atienden y se pagan, y el QR que cada una lleva encima. */
export default function ConfigMesas() {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const { confirmar, preguntar } = useConfirmar();
  const datos = useQuery({ queryKey: ['mesas', 'configuracion'], queryFn: async () => (await api.get<Datos>('/mesas/configuracion')).data });
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const [sucursalId, setSucursalId] = useState('');
  const sucursal = activas.find((s) => s.id === sucursalId) ?? activas[0];
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [imprimir, setImprimir] = useState<Mesa[] | null>(null);

  const hacer = async (texto: string, accion: () => Promise<unknown>) => {
    setMensaje(null);
    try {
      await accion();
      await qc.invalidateQueries({ queryKey: ['mesas'] });
      setMensaje({ tipo: 'exito', texto });
      return true;
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
      return false;
    }
  };

  if (datos.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(datos.error)}</Aviso></div>;
  if (!datos.data) return <div className="pagina"><p className="tenue" role="status">Cargando…</p></div>;
  const d = datos.data;
  const base = d.direccion ?? window.location.origin;
  const enlace = (m: Mesa) => `${base}/m/${m.codigo}`;
  const deEsta = d.mesas.filter((m) => m.sucursalId === sucursal?.id);
  const soloLocal = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(base);

  const cambiar = (c: Partial<ConfiguracionMesas>) => {
    const { pago, mozos, pedidosQr, qrAbreMesa } = { ...d, ...c };
    void hacer('Cambio guardado. Vale desde ahora.', () => api.put('/mesas/configuracion', { pago, mozos, pedidosQr, qrAbreMesa }));
  };
  const crear = async (e: FormEvent) => {
    e.preventDefault();
    const [a, b] = [Number(desde), Number(hasta || desde)];
    const nombres = /^\d+$/.test(desde.trim()) && b >= a ? Array.from({ length: Math.min(100, b - a + 1) }, (_, i) => String(a + i)) : [desde.trim()];
    if (await hacer(nombres.length === 1 ? 'Mesa creada.' : `${nombres.length} mesas creadas.`, () => api.post('/mesas', { sucursalId: sucursal!.id, nombres }))) {
      setDesde('');
      setHasta('');
    }
  };
  const imprimirQr = (mesas: Mesa[]) => {
    setImprimir(mesas);
    setTimeout(() => { window.print(); setImprimir(null); }, 80);
  };
  const renombrar = async (m: Mesa) => {
    const nombre = await preguntar({ titulo: `Cambiar el nombre de la mesa ${m.nombre}`, etiqueta: 'Nombre', valor: m.nombre, accion: 'Guardar' });
    if (nombre) await hacer('Nombre cambiado.', () => api.patch(`/mesas/${m.id}`, { nombre }));
  };
  const renovar = async (m: Mesa) => {
    if (await confirmar({ titulo: `¿Cambiar el QR de la mesa ${m.nombre}?`, detalle: 'El QR impreso deja de servir y tendrás que imprimir el nuevo.', accion: 'Cambiar QR', peligro: true })) await hacer('QR cambiado: imprímelo de nuevo.', () => api.patch(`/mesas/${m.id}`, { nuevoCodigo: true }));
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Mesas y QR</h1>
        <p className="tenue">Cada mesa lleva su QR. Quien lo escanea ve la carta en su celular y deja su pedido; el mozo lo aprueba y recién ahí llega a la cocina.</p>
      </header>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}

      <section className="tarjeta">
        <h2>Cómo se atiende</h2>
        <div className="formulario mesas-opciones">
          <Opciones titulo="Cuándo se paga" valor={d.pago} alElegir={(pago) => cambiar({ pago })} opciones={[
            ['al_final', 'Al final', 'Lo aprobado va a la cocina y la mesa paga todo junto al terminar.'],
            ['al_pedir', 'Al pedir', 'Lo aprobado espera en la caja, y va a la cocina cuando se paga.'],
          ]} />
          <Opciones titulo="Qué mesas atiende cada mozo" valor={d.mozos} alElegir={(mozos) => cambiar({ mozos })} opciones={[
            ['todas', 'Cualquiera', 'Todos los mozos pueden atender todas las mesas.'],
            ['propias', 'Solo las suyas', 'Cada mozo atiende las que abrió o tomó. Quien tiene el permiso de atender las de otros, todas.'],
          ]} />
          <Opciones titulo="Pedidos desde el QR" valor={d.pedidosQr ? 'si' : 'no'} alElegir={(v) => cambiar({ pedidosQr: v === 'si' })} opciones={[
            ['si', 'Pueden pedir', 'El comensal arma su pedido y el mozo lo aprueba.'],
            ['no', 'Solo ver la carta', 'El QR muestra la carta y los pedidos los toma el mozo.'],
          ]} />
          {d.pedidosQr && (
            <Opciones titulo="Quién abre la mesa" valor={d.qrAbreMesa ? 'qr' : 'mozo'} alElegir={(v) => cambiar({ qrAbreMesa: v === 'qr' })} opciones={[
              ['mozo', 'El mozo', 'Nadie puede pedir en una mesa que el mozo no ha abierto. Evita bromas con una foto del QR.'],
              ['qr', 'También el primer pedido', 'El primer pedido desde el QR abre la mesa.'],
            ]} />
          )}
        </div>
      </section>

      <section className="tarjeta">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Mesas</h2>
            <p className="tenue">Los QR llevan a {base}/m/…</p>
          </div>
          {deEsta.some((m) => m.activa) && <button className="boton primario" onClick={() => imprimirQr(deEsta.filter((m) => m.activa))}>Imprimir todos los QR</button>}
        </div>
        {soloLocal && <Aviso tipo="info">Esta dirección solo funciona en este computador. Para que un celular la abra, instala la app en su dirección pública y define WEB_URL; después imprime los QR.</Aviso>}
        {activas.length > 1 && (
          <div className="campo">
            <label htmlFor="mesas-sucursal">Sucursal</label>
            <select id="mesas-sucursal" value={sucursal?.id ?? ''} onChange={(e) => setSucursalId(e.target.value)}>{activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
          </div>
        )}
        <form className="fila-entrada" onSubmit={crear}>
          <Campo etiqueta="Mesa" valor={desde} alCambiar={setDesde} required maxLength={30} placeholder="1, o Terraza 1" />
          <Campo etiqueta="Hasta (para crear varias)" valor={hasta} alCambiar={setHasta} inputMode="numeric" placeholder="12" pattern="\d*" title="Un número" />
          <button className="boton secundario" disabled={!sucursal}>Crear</button>
        </form>
        {deEsta.length ? (
          <ul className="mesas-qr">
            {deEsta.map((m) => (
              <li key={m.id} className={m.activa ? '' : 'inactiva'}>
                <Qr texto={enlace(m)} />
                <div>
                  <strong>Mesa {m.nombre}</strong>{!m.activa && <span className="tenue"> · inactiva</span>}
                  <div className="acciones-linea">
                    <a className="boton fantasma chico" href={`/m/${m.codigo}`} target="_blank" rel="noreferrer">Ver la carta</a>
                    <button className="boton fantasma chico" onClick={() => imprimirQr([m])}>Imprimir</button>
                    <button className="boton fantasma chico" onClick={() => renombrar(m)}>Renombrar</button>
                    <button className="boton fantasma chico" onClick={() => renovar(m)}>Cambiar QR</button>
                    <button className="boton fantasma chico" onClick={() => void hacer(m.activa ? 'Mesa desactivada.' : 'Mesa activada.', () => api.patch(`/mesas/${m.id}`, { activa: !m.activa }))}>{m.activa ? 'Desactivar' : 'Activar'}</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="vacio tenue">Todavía no hay mesas. Crea la primera, o varias de una vez: de la 1 a la 12.</p>}
      </section>

      {imprimir && createPortal(
        <div className="qr-impresion" aria-hidden="true">
          {imprimir.map((m) => (
            <div key={m.id}>
              <strong>{yo?.empresa.nombreFantasia || yo?.empresa.razonSocial}</strong>
              <Qr texto={enlace(m)} />
              <span className="qr-mesa">Mesa {m.nombre}</span>
              <span>{d.pedidosQr ? 'Escanea para ver la carta y pedir' : 'Escanea para ver la carta'}</span>
              <small>{enlace(m).replace(/^https?:\/\//, '')}</small>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

function Opciones<T extends string>({ titulo, valor, opciones, alElegir }: { titulo: string; valor: T; opciones: [T, string, string][]; alElegir(v: T): void }) {
  return (
    <fieldset className="grupo-modificadores">
      <legend>{titulo}</legend>
      <div className="opciones-modificadores">
        {opciones.map(([v, nombre, detalle]) => (
          <button key={v} type="button" role="radio" aria-checked={v === valor} className={v === valor ? 'activo' : ''} onClick={() => v !== valor && alElegir(v)}>
            <strong>{nombre}</strong>
            <span className="chico">{detalle}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
