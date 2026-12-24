import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { alPedirAutorizacion, api, mensajeError, type PedidoAutorizacion } from '../api';
import Modal from '../paginas/pos/Modal';
import { Aviso } from './Campos';
import { useParametros } from '../parametros';

/** Los permisos que se pueden prestar para una operación (igual que en la API). */
export const PERMISOS_AUTORIZABLES = ['descuentos.sobre_tope', 'devoluciones.crear', 'caja.retirar', 'credito.autorizar'];

interface Actual {
  pedido: PedidoAutorizacion;
  resolver(id: string | null): void;
}

/** Aparece cuando la API responde que la operación necesita que otra persona la autorice. */
export function DialogoAutorizacion() {
  const [actual, setActual] = useState<Actual | null>(null);
  useEffect(() => {
    alPedirAutorizacion((pedido) => new Promise((resolver) => setActual({ pedido, resolver })));
    return () => alPedirAutorizacion(null);
  }, []);
  if (!actual) return null;
  return (
    <Autorizar
      pedido={actual.pedido}
      alTerminar={(id) => {
        setActual(null);
        actual.resolver(id);
      }}
    />
  );
}

function Autorizar({ pedido, alTerminar }: { pedido: PedidoAutorizacion; alTerminar(id: string | null): void }) {
  const { permiso, valor, referencia } = pedido;
  const encargados = useQuery({
    queryKey: ['autorizaciones', 'encargados', permiso],
    queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/autorizaciones/encargados', { params: { permiso } })).data,
    staleTime: 0,
  });
  const [elegido, setElegido] = useState('');
  const [pin, setPin] = useState('');
  const [solicitud, setSolicitud] = useState<string | null>(null);
  const encargadoId = elegido || encargados.data?.[0]?.id || '';

  const pedir = useMutation({
    mutationFn: async (conPin: boolean) =>
      (await api.post<{ id: string; estado: 'aprobada' | 'pendiente' }>('/autorizaciones', { permiso, valor, referencia, ...(conPin ? { encargadoId, pin } : {}) })).data,
    onSuccess: (r) => (r.estado === 'aprobada' ? alTerminar(r.id) : setSolicitud(r.id)),
    onError: () => setPin(''),
  });
  const espera = useQuery({
    queryKey: ['autorizaciones', 'solicitud', solicitud],
    queryFn: async () => (await api.get<{ estado: string; decididaPor: string | null }>(`/autorizaciones/${solicitud}`)).data,
    enabled: solicitud !== null,
    refetchInterval: (q) => (!q.state.data || q.state.data.estado === 'pendiente' ? 3000 : false),
    refetchIntervalInBackground: true,
  });
  const estado = espera.data?.estado;
  useEffect(() => {
    if (solicitud && estado === 'aprobada') alTerminar(solicitud);
  }, [solicitud, estado]);

  const { autorizacionMinutosRespuesta: minutos } = useParametros();
  const desistir = () => {
    if (solicitud && (!estado || estado === 'pendiente')) void api.post(`/autorizaciones/${solicitud}/cancelar`).catch(() => undefined);
    alTerminar(null);
  };
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (!pedir.isPending) pedir.mutate(true);
  };

  if (solicitud) {
    const cerrada = estado === 'rechazada' || estado === 'vencida' || estado === 'cancelada';
    return (
      <Modal titulo="Esperando autorización" alCerrar={desistir}>
        <div className="formulario">
          <p><strong>{pedido.detalle}</strong></p>
          <div role="status">
            {estado === 'rechazada' ? (
              <Aviso tipo="error">{espera.data?.decididaPor ?? 'El encargado'} no lo autorizó.</Aviso>
            ) : cerrada ? (
              <Aviso tipo="error">Nadie respondió a tiempo.</Aviso>
            ) : (
              <p className="tenue">Avisamos a los encargados. Esto sigue solo cuando uno lo apruebe; tienen {minutos} minutos.</p>
            )}
          </div>
          {!cerrada && espera.error && <Aviso tipo="error">{mensajeError(espera.error)}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={desistir}>{cerrada ? 'Volver' : 'Cancelar solicitud'}</button>
          </div>
        </div>
      </Modal>
    );
  }

  const conPin = encargados.data ?? [];
  return (
    <Modal titulo="Necesita autorización" alCerrar={desistir}>
      {encargados.isLoading ? (
        <p className="tenue">Cargando…</p>
      ) : (
        <form className="formulario" onSubmit={enviar} autoComplete="off">
          <p><strong>{pedido.detalle}</strong><br /><span className="tenue chico">{pedido.mensaje}</span></p>
          {conPin.length > 0 ? (
            <>
              <label className="campo">
                <span>Quién autoriza</span>
                <select value={encargadoId} onChange={(e) => setElegido(e.target.value)}>
                  {conPin.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                </select>
              </label>
              <label className="campo">
                <span>PIN</span>
                <input autoFocus required type="password" inputMode="numeric" autoComplete="one-time-code" pattern="\d{4,8}" title="De 4 a 8 números" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
              </label>
            </>
          ) : (
            <p className="tenue">Ningún encargado tiene PIN todavía (se crea en «Mi cuenta»). Puedes pedirle que lo apruebe desde su sesión.</p>
          )}
          {(pedir.error || encargados.error) && <Aviso tipo="error">{mensajeError(pedir.error ?? encargados.error)}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={desistir}>Cancelar</button>
            <button type="button" className={`boton ${conPin.length ? 'secundario' : 'primario'}`} disabled={pedir.isPending} onClick={() => pedir.mutate(false)}>Pedir por la app</button>
            {conPin.length > 0 && <button className="boton primario" disabled={pedir.isPending}>{pedir.isPending ? 'Revisando…' : 'Autorizar'}</button>}
          </div>
        </form>
      )}
    </Modal>
  );
}
