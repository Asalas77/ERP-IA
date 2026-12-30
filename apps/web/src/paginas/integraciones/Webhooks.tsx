import { type FormEvent, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { fechaHora, plural } from '../../formato';
import { useParametros } from '../../parametros';
import type { Sucursal } from '../../tipos';
import { SecretoUnaVez } from './comun';
import EntregasWebhook from './Entregas';
import FormWebhook from './FormWebhook';
import { estaPausada, type EventoCatalogo, type Mensaje, nombreEvento, type Suscripcion } from './tipos';

const CLAVE = ['integraciones', 'suscripciones'];
export const consultaSuscripciones = { queryKey: CLAVE, queryFn: async () => (await api.get<Suscripcion[]>('/integraciones/suscripciones')).data };
const MAXIMO = 20;
type Secreto = { titulo: string; valor: string };

/** Avisos a cualquier dirección cuando pasa algo en la empresa. */
export default function Webhooks() {
  const qc = useQueryClient();
  const catalogo = useQuery({ queryKey: ['integraciones', 'eventos'], queryFn: async () => (await api.get<EventoCatalogo[]>('/integraciones/eventos')).data, staleTime: Infinity });
  const lista = useQuery({
    ...consultaSuscripciones,
    refetchInterval: (q) => (q.state.data?.some((s) => s.pendientes > 0 && !estaPausada(s)) ? 15_000 : false),
  });
  const [creando, setCreando] = useState(false);
  const [secreto, setSecreto] = useState<Secreto | null>(null);
  const botonCrear = useRef<HTMLButtonElement>(null);
  const falla = lista.error ?? catalogo.error;
  const suscripciones = lista.data ?? [];
  const [eliminado, setEliminado] = useState('');
  const alBoton = () => setTimeout(() => botonCrear.current?.focus());
  const cerrar = () => {
    setCreando(false);
    alBoton();
  };

  return (
    <>
      <div className="integraciones-intro">
        <p className="tenue">
          Un webhook le avisa a otro sistema apenas pasa algo aquí: una venta, un pedido, un cambio de stock. Pídele a quien programa ese sistema la dirección donde recibe los avisos.
        </p>
        {!creando && lista.data && catalogo.data && (
          <button ref={botonCrear} type="button" className="boton primario" disabled={suscripciones.length >= MAXIMO} onClick={() => { setEliminado(''); setCreando(true); }}>Crear webhook</button>
        )}
      </div>
      {suscripciones.length >= MAXIMO && !creando && <p className="tenue chico">Ya tienes {MAXIMO} webhooks, el máximo por empresa. Elimina uno para crear otro.</p>}
      {falla && <Aviso tipo="error">{mensajeError(falla)} <button type="button" className="enlace-boton" onClick={() => { void lista.refetch(); void catalogo.refetch(); }}>Reintentar</button></Aviso>}
      {!falla && (!lista.data || !catalogo.data) && <p className="tenue" role="status">Cargando…</p>}
      {secreto && <SecretoUnaVez titulo={secreto.titulo} valor={secreto.valor} alCerrar={() => { setSecreto(null); alBoton(); }} />}
      {eliminado && <Aviso tipo="exito">Se eliminó el webhook «{eliminado}».</Aviso>}
      {creando && catalogo.data && (
        <section className="tarjeta">
          <h2>Nuevo webhook</h2>
          <FormWebhook
            catalogo={catalogo.data}
            alGuardar={async (s) => {
              if (s.secreto) setSecreto({ titulo: `Secreto de firma de «${s.nombre}». Cópialo en el sistema que recibe los avisos: con él comprueba que vienen de ERP-IA.`, valor: s.secreto });
              setCreando(false);
              await qc.invalidateQueries({ queryKey: CLAVE });
            }}
            alCancelar={cerrar}
          />
        </section>
      )}
      {lista.data && catalogo.data && suscripciones.length === 0 && !creando && (
        <section className="tarjeta"><p className="vacio tenue">Todavía no hay webhooks. Crea el primero para que otro sistema se entere al instante de lo que pasa aquí.</p></section>
      )}
      {catalogo.data && suscripciones.map((s) => (
        <TarjetaWebhook
          key={s.id} suscripcion={s} catalogo={catalogo.data}
          alEliminar={() => {
            setEliminado(s.nombre);
            alBoton();
          }}
        />
      ))}
    </>
  );
}

function estadoDe(s: Suscripcion): { texto: string; clase: string } {
  if (estaPausada(s)) return { texto: 'Pausado', clase: 'practica' };
  if (s.fallidos > 0) return { texto: 'Con errores', clase: 'peligro' };
  return { texto: 'Activo', clase: 'exito' };
}

function TarjetaWebhook({ suscripcion: s, catalogo, alEliminar }: { suscripcion: Suscripcion; catalogo: EventoCatalogo[]; alEliminar(): void }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const { webhookDiasReenvio: dias } = useParametros();
  const [editando, setEditando] = useState(false);
  const [reanudando, setReanudando] = useState(false);
  const [secreto, setSecreto] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const botonEditar = useRef<HTMLButtonElement>(null);
  const pausada = estaPausada(s);
  const estado = estadoDe(s);
  const base = `/integraciones/suscripciones/${s.id}`;
  // También el resumen de la página, que cuenta lo que quedó sin entregar.
  const refrescar = () => Promise.all([qc.invalidateQueries({ queryKey: CLAVE }), qc.invalidateQueries({ queryKey: ['integraciones'], exact: true })]);
  const cerrarEdicion = () => {
    setEditando(false);
    setTimeout(() => botonEditar.current?.focus());
  };

  const accion = async (hacer: () => Promise<string>) => {
    setOcupado(true);
    setMensaje(null);
    try {
      setMensaje({ tipo: 'exito', texto: await hacer() });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      await refrescar();
      setOcupado(false);
    }
  };
  const reenviar = async () => {
    const { reenviados } = (await api.post<{ reenviados: number }>(`${base}/reenviar-pendientes`)).data;
    return reenviados ? `${plural(reenviados, 'aviso')} en camino. Mira en el historial si llegan.` : `No hay avisos sin entregar en los últimos ${plural(dias, 'día')}.`;
  };
  const rotar = async () => {
    const seguir = await confirmar({
      titulo: `¿Crear un secreto nuevo para «${s.nombre}»?`,
      detalle: 'Durante 24 horas cada aviso va firmado con los dos secretos, para que alcances a cambiarlo en el otro sistema. Después, solo con el nuevo.',
      accion: 'Crear secreto',
    });
    if (seguir) {
      await accion(async () => {
        setSecreto((await api.post<{ secreto: string }>(`${base}/rotar-secreto`)).data.secreto);
        return 'Secreto nuevo creado.';
      });
    }
  };
  const pausar = async () => {
    const seguir = await confirmar({ titulo: `¿Pausar «${s.nombre}»?`, detalle: 'Deja de recibir avisos hasta que lo reanudes. Lo que pase mientras tanto no se guarda para después.', accion: 'Pausar webhook' });
    if (seguir) await accion(async () => { await api.patch(base, { activa: false }); return 'Webhook pausado.'; });
  };
  const eliminar = async () => {
    const seguir = await confirmar({ titulo: `¿Eliminar «${s.nombre}»?`, detalle: 'Esa dirección deja de recibir avisos y se pierde su historial. No se puede deshacer.', accion: 'Eliminar webhook', peligro: true });
    if (!seguir) return;
    setOcupado(true);
    setMensaje(null);
    try {
      await api.delete(base);
      alEliminar();
      await refrescar();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
      setOcupado(false);
    }
  };

  if (editando) {
    return (
      <section className="tarjeta">
        <h2>Editar {s.nombre}</h2>
        <FormWebhook
          suscripcion={s} catalogo={catalogo}
          alGuardar={async () => {
            await refrescar();
            setMensaje({ tipo: 'exito', texto: 'Cambios guardados.' });
            cerrarEdicion();
          }}
          alCancelar={cerrarEdicion}
        />
      </section>
    );
  }
  return (
    <section className="tarjeta" aria-label={s.nombre}>
      <div className="tarjeta-encabezado">
        <div className="integraciones-nombre">
          <h2>{s.nombre}</h2>
          <p className="tenue chico">{s.url}</p>
        </div>
        <span className={`insignia ${estado.clase}`}>{estado.texto}</span>
      </div>
      {secreto && <SecretoUnaVez titulo={`Secreto nuevo de «${s.nombre}». Cópialo en el sistema que recibe los avisos.`} valor={secreto} alCerrar={() => { setSecreto(null); setTimeout(() => botonEditar.current?.focus()); }} />}
      {pausada && (
        <Aviso tipo="practica">
          {s.pausadaEn ? `Pausado desde el ${fechaHora(s.pausadaEn)}` : 'Está pausado'}{s.motivoPausa && ` (${s.motivoPausa.replace(/\.$/, '')})`}: no recibe avisos hasta que lo reanudes.
        </Aviso>
      )}
      <dl className="datos-integracion">
        <dt>Avisa de</dt>
        <dd><Eventos eventos={s.eventos} /></dd>
        <Filtros suscripcion={s} />
        <dt>Última entrega</dt>
        <dd>{s.ultimaEntrega ? fechaHora(s.ultimaEntrega) : 'Ninguna todavía'}</dd>
        <dt>Por enviar</dt>
        <dd>{s.pendientes}{s.fallidos > 0 && <span className="texto-peligro"> · {s.fallidos} sin entregar</span>}</dd>
      </dl>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones-tarjeta">
        {pausada
          ? <button type="button" className="boton primario chico" disabled={ocupado} onClick={() => setReanudando(true)}>Reanudar</button>
          : <button type="button" className="boton secundario chico" disabled={ocupado} onClick={() => void accion(async () => { await api.post(`${base}/probar`); return 'Enviamos un aviso de prueba. Mira en el historial si llegó.'; })}>Probar</button>}
        {!pausada && s.fallidos > 0 && <button type="button" className="boton secundario chico" disabled={ocupado} onClick={() => void accion(reenviar)}>Reenviar lo no entregado</button>}
        <button ref={botonEditar} type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => setEditando(true)}>Editar</button>
        <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => void rotar()}>Cambiar secreto</button>
        {!pausada && <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => void pausar()}>Pausar</button>}
        <button type="button" className="boton fantasma chico peligro" disabled={ocupado} onClick={() => void eliminar()}>Eliminar</button>
      </div>
      <EntregasWebhook suscripcionId={s.id} pausada={pausada} />
      {reanudando && (
        <Reanudar
          suscripcion={s} dias={dias} alCerrar={() => setReanudando(false)}
          alReanudar={(conReenvio) => {
            setReanudando(false);
            void accion(async () => {
              await api.patch(base, { activa: true });
              return conReenvio ? `Webhook reanudado. ${await reenviar()}` : 'Webhook reanudado: desde ahora recibe los avisos.';
            });
          }}
        />
      )}
    </section>
  );
}

/** Los primeros avisos por su nombre, y el resto al abrir. */
function Eventos({ eventos }: { eventos: string[] }) {
  const nombres = eventos.map(nombreEvento);
  if (nombres.length <= 3) return <ul className="integraciones-eventos">{nombres.map((n) => <li key={n}>{n}</li>)}</ul>;
  return (
    <details>
      <summary>{plural(nombres.length, 'evento')}</summary>
      <ul className="integraciones-eventos">{nombres.map((n) => <li key={n}>{n}</li>)}</ul>
    </details>
  );
}

function Filtros({ suscripcion: { filtros } }: { suscripcion: Suscripcion }) {
  const ids = filtros.sucursalIds ?? [];
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data, enabled: ids.length > 0 });
  const partes = [
    ids.length > 0 && `Sucursal ${ids.map((id) => sucursales.data?.find((x) => x.id === id)?.nombre ?? '…').join(', ')}`,
    !!filtros.montoMinimo && `Desde ${formatearPesos(filtros.montoMinimo)}`,
  ].filter(Boolean);
  return partes.length ? <><dt>Solo si</dt><dd>{partes.join(' · ')}</dd></> : null;
}

function Reanudar({ suscripcion: s, dias, alReanudar, alCerrar }: { suscripcion: Suscripcion; dias: number; alReanudar(conReenvio: boolean): void; alCerrar(): void }) {
  const sinEntregar = s.pendientes + s.fallidos;
  const [reenviar, setReenviar] = useState(sinEntregar > 0);
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    alReanudar(reenviar);
  };
  return (
    <Modal titulo={`¿Reanudar «${s.nombre}»?`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Vuelve a recibir avisos desde ahora. Lo que pasó mientras estuvo pausado no se envía.</p>
        {sinEntregar > 0 && (
          <label className="casilla">
            <input type="checkbox" checked={reenviar} onChange={(e) => setReenviar(e.target.checked)} />
            <span>Enviar también lo que quedó sin entregar antes de la pausa<small className="tenue"> (de los últimos {plural(dias, 'día')})</small></span>
          </label>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario">Reanudar webhook</button>
        </div>
      </form>
    </Modal>
  );
}
