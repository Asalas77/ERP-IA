import { type FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { AvisoSinRespuesta, cadaCuanto, DetalleEstado, EstadoCorreo, type ListaCorreos, quien, type TipoCorreo } from '../../componentes/Correos';
import EditorPlantilla, { variablesDesconocidas } from '../../componentes/EditorPlantilla';
import { fechaHora } from '../../formato';
import { Paginacion } from '../precios/Paginacion';

interface Plantilla {
  tipo: TipoCorreo;
  nombre: string;
  asunto: string;
  mensaje: string;
  variables: string[];
  /** Es el texto con que parte la app. */
  esInicial: boolean;
}
interface Configuracion {
  disponible: boolean;
  remitente: string | null;
  facturasAutomaticas: boolean;
  plantillas: Plantilla[];
}
type Mensaje = { tipo: 'exito' | 'error'; texto: string } | null;

const CLAVE = ['correos', 'configuracion'];
const NOMBRES: Record<TipoCorreo, string> = {
  documento: 'Documento tributario', cotizacion: 'Cotización', orden_compra: 'Orden de compra', estado_cuenta: 'Estado de cuenta', aviso_cobranza: 'Aviso de cobranza', solicitud_cotizacion: 'Solicitud de cotización', alerta: 'Alerta',
};

/** /configuracion/correos: si la instalación envía correos, el envío automático de facturas, los textos y lo que ha salido. */
export default function ConfigCorreos() {
  const { puede } = useAuth();
  const config = useQuery({ queryKey: CLAVE, queryFn: async () => (await api.get<Configuracion>('/correos/configuracion')).data });
  const c = config.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Correos</h1>
        <p className="tenue">Las facturas, cotizaciones, órdenes de compra y estados de cuenta que envías a tus clientes y proveedores.</p>
      </header>
      {config.error && (
        <Aviso tipo="error">{mensajeError(config.error)} <button type="button" className="enlace-boton" onClick={() => void config.refetch()}>Reintentar</button></Aviso>
      )}
      {config.isLoading && <p className="tenue" role="status">Cargando…</p>}
      {c && (
        <>
          <Estado config={c} />
          <AvisoSinRespuesta />
          <FacturasAutomaticas config={c} />
          <section className="tarjeta">
            <h2>Textos de los correos</h2>
            <p className="tenue">Es lo que se propone al enviar cada documento, y ahí se puede cambiar. Lo que va entre llaves se completa solo. Los avisos de cobranza tienen sus textos en <Link to="/cobranza/avisos?ver=niveles">Cobranza › Avisos de cobranza</Link>.</p>
            <div>{c.plantillas.map((p) => <TextoPlantilla key={p.tipo} plantilla={p} />)}</div>
          </section>
        </>
      )}
      {puede('auditoria.ver') && <Enviados />}
    </div>
  );
}

function Estado({ config: c }: { config: Configuracion }) {
  return (
    <section className="tarjeta">
      <h2>Estado {c.disponible ? <span className="insignia exito">Funcionando</span> : <span className="insignia neutra">Sin activar</span>}</h2>
      {c.disponible ? (
        <p>Los correos salen{c.remitente && <> desde <strong className="correo-largo">{c.remitente}</strong></>} con el nombre de tu empresa. Las respuestas llegan al correo que escribas en <Link to="/configuracion/empresa#marca">Configuración › Empresa</Link>.</p>
      ) : (
        <>
          <p>Esta instalación todavía no envía correos, así que la app no muestra los botones para enviar.</p>
          <p className="tenue">Para activarlo, quien administra el servidor debe definir la cuenta de correo desde la que salen: <code>SMTP_URL</code>, <code>CORREO_REMITENTE</code> y <code>WEB_URL</code>. Sirve la de cualquier proveedor que permita enviar por SMTP.</p>
        </>
      )}
    </section>
  );
}

function FacturasAutomaticas({ config: c }: { config: Configuracion }) {
  const qc = useQueryClient();
  const [activo, setActivo] = useState(c.facturasAutomaticas);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const bloqueado = !c.disponible && !c.facturasAutomaticas;
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    setOcupado(true);
    try {
      await api.put('/correos/configuracion', { facturasAutomaticas: activo });
      await qc.invalidateQueries({ queryKey: CLAVE });
      setMensaje({ tipo: 'exito', texto: activo ? 'Desde ahora, cada factura sale por correo al emitirse.' : 'Las facturas ya no salen solas.' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  return (
    <form className="tarjeta" onSubmit={guardar}>
      <h2>Envío automático de facturas</h2>
      <label className={`casilla${bloqueado ? ' deshabilitada' : ''}`}>
        <input type="checkbox" checked={activo} disabled={bloqueado} onChange={(e) => setActivo(e.target.checked)} />
        <span>Enviar cada factura al cliente apenas se emite<small className="tenue"> (también las notas de crédito y de débito, si el cliente tiene correo)</small></span>
      </label>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button className="boton primario" disabled={ocupado || activo === c.facturasAutomaticas}>{ocupado ? 'Guardando…' : activo === c.facturasAutomaticas ? 'Sin cambios' : 'Guardar'}</button></div>
    </form>
  );
}

function TextoPlantilla({ plantilla: p }: { plantilla: Plantilla }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (cambio: object, texto: string) => {
    setMensaje(null);
    setOcupado(true);
    try {
      await api.put('/correos/configuracion', { plantillas: [{ tipo: p.tipo, ...cambio }] });
      await qc.invalidateQueries({ queryKey: CLAVE });
      setMensaje({ tipo: 'exito', texto });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  const restaurar = async () => {
    if (await confirmar({ titulo: `¿Volver al texto inicial de «${p.nombre}»?`, detalle: 'Se pierde el texto que escribieron.', accion: 'Volver al texto inicial', peligro: true })) await enviar({ restaurar: true }, 'Volvió el texto inicial.');
  };

  return (
    <details className="seccion-plegable">
      <summary>{p.nombre} {!p.esInicial && <span className="insignia neutra">Texto propio</span>}</summary>
      {/* Al guardar o volver al inicial llega otro texto: el editor parte de nuevo con él. */}
      <Edicion key={`${p.asunto}\n${p.mensaje}`} plantilla={p} ocupado={ocupado} alGuardar={(t) => enviar(t, 'Texto guardado.')} alRestaurar={p.esInicial ? undefined : restaurar} />
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
    </details>
  );
}

function Edicion({ plantilla: p, ocupado, alGuardar, alRestaurar }: { plantilla: Plantilla; ocupado: boolean; alGuardar(t: { asunto: string; mensaje: string }): Promise<void>; alRestaurar?(): Promise<void> }) {
  const [f, setF] = useState({ asunto: p.asunto, mensaje: p.mensaje });
  const igual = f.asunto === p.asunto && f.mensaje === p.mensaje;
  const mala = variablesDesconocidas(`${f.asunto}\n${f.mensaje}`, p.variables).length > 0;
  return (
    <form className="formulario" onSubmit={(e) => { e.preventDefault(); void alGuardar({ asunto: f.asunto.trim(), mensaje: f.mensaje.trim() }); }}>
      <EditorPlantilla valor={f} variables={p.variables} alCambiar={setF} />
      <div className="acciones">
        {alRestaurar && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void alRestaurar()}>Volver al texto inicial</button>}
        <button className="boton primario" disabled={ocupado || igual || mala}>{ocupado ? 'Guardando…' : 'Guardar texto'}</button>
      </div>
    </form>
  );
}

const POR_PAGINA = 20;

/** Todo lo que ha salido de la empresa, para encontrar lo que no llegó. */
function Enviados() {
  const [estado, setEstado] = useState('');
  const [desde, setDesde] = useState(0);
  const lista = useQuery({
    queryKey: ['correos', 'lista', 'todos', estado, desde],
    queryFn: async () => (await api.get<ListaCorreos>('/correos', { params: { estado: estado || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => cadaCuanto(q.state.data?.datos),
  });
  const l = lista.data;
  return (
    <>
      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla correos-filtro">
          <h2>Correos enviados</h2>
          <select aria-label="Estado de los correos" value={estado} onChange={(e) => { setEstado(e.target.value); setDesde(0); }}>
            <option value="">Todos</option>
            <option value="pendiente">En camino</option>
            <option value="enviado">Enviados</option>
            <option value="fallido">No salieron</option>
          </select>
        </div>
        {lista.error && <div className="saldo-favor-aviso"><Aviso tipo="error">{mensajeError(lista.error)} <button type="button" className="enlace-boton" onClick={() => void lista.refetch()}>Reintentar</button></Aviso></div>}
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {l && !l.datos.length && <p className="vacio tenue">{estado ? 'No hay correos en ese estado.' : 'Todavía no se envía ningún correo. Aquí verás cada uno y si llegó a salir.'}</p>}
        {!!l?.datos.length && (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla">
              <thead><tr><th scope="col">Correo</th><th scope="col">Para</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {l.datos.map((c) => (
                  <tr key={c.id}>
                    <td><strong>{c.asunto}</strong><div className="tenue chico">{NOMBRES[c.tipo] ?? c.tipo} · {fechaHora(c.enviadoEn ?? c.creadoEn)} · {quien(c)}</div></td>
                    <td className="correo-largo">{[...c.para, ...c.cc].join(', ')}</td>
                    <td><EstadoCorreo correo={c} /><DetalleEstado correo={c} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <Paginacion desde={desde} porPagina={POR_PAGINA} total={l?.total ?? 0} alCambiar={setDesde} />
    </>
  );
}
