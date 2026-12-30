import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { olvidarEquipo } from '../../equipos';
import { fecha, plural } from '../../formato';
import { type EstadoSegundoFactor, soloCodigo, useRefrescarSegundoFactor, useSegundoFactor } from '../../segundoFactor';
import ActivarSegundoFactor from './ActivarSegundoFactor';
import CodigosRespaldo from './CodigosRespaldo';

/** Con tan pocos códigos de respaldo conviene generar otros. */
const POCOS = 2;

/** Mi cuenta › Seguridad: activar el segundo factor, sus códigos de respaldo y los equipos de confianza. */
export default function SegundoFactor() {
  const { hash } = useLocation();
  const estado = useSegundoFactor();
  const refrescar = useRefrescarSegundoFactor();
  const seccion = useRef<HTMLElement>(null);
  const [activando, setActivando] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const e = estado.data;
  // El aviso de otras páginas lleva hasta aquí, que está más abajo del comienzo.
  const llego = hash === '#seguridad' && !estado.isLoading;
  useEffect(() => {
    if (llego) seccion.current?.focus();
  }, [llego]);

  const terminar = async (texto: string) => {
    await refrescar();
    setActivando(false);
    setMensaje(texto);
    seccion.current?.focus();
  };

  return (
    <section className="tarjeta" id="seguridad" ref={seccion} tabIndex={-1} aria-labelledby="titulo-seguridad">
      <div className="tarjeta-encabezado">
        <h2 id="titulo-seguridad">Seguridad: segundo factor</h2>
        {e?.activo && !activando && <span className="insignia exito">Activo</span>}
      </div>
      <p className="tenue">
        Además de tu contraseña, al entrar escribes un código que cambia cada 30 segundos en tu celular. Así, quien descubra tu contraseña no puede entrar. Vale en todas tus empresas.
      </p>
      {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}
      {estado.isLoading ? (
        <p className="tenue" role="status">Cargando…</p>
      ) : !e ? (
        <Aviso tipo="error">{mensajeError(estado.error)} <button type="button" className="enlace-boton" onClick={() => void estado.refetch()}>Reintentar</button></Aviso>
      ) : activando ? (
        <ActivarSegundoFactor alTerminar={() => void terminar('Listo: la próxima vez que entres te pediremos el código.')} alCancelar={() => setActivando(false)} />
      ) : e.activo ? (
        <Activo estado={e} alCambiar={terminar} alEmpezar={() => setMensaje('')} />
      ) : (
        <>
          {e.exigido && (
            <Aviso tipo="practica">
              Tu rol en esta empresa lo exige.{e.venceGracia && <> Tienes hasta el <strong>{fecha(e.venceGracia)}</strong>; después no podrás usar la app hasta activarlo.</>}
            </Aviso>
          )}
          <div className="acciones"><button type="button" className="boton primario" onClick={() => { setMensaje(''); setActivando(true); }}>Activar segundo factor</button></div>
        </>
      )}
    </section>
  );
}

function Activo({ estado: e, alCambiar, alEmpezar }: { estado: EstadoSegundoFactor; alCambiar(texto: string): Promise<void>; alEmpezar(): void }) {
  const { yo } = useAuth();
  const { confirmar } = useConfirmar();
  const [pidiendo, setPidiendo] = useState<'respaldos' | 'desactivar' | null>(null);
  const [nuevos, setNuevos] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const olvidar = async () => {
    alEmpezar();
    if (!(await confirmar({ titulo: '¿Olvidar los equipos de confianza?', detalle: 'La próxima vez que entres te pediremos el código en todos, también en este.', accion: 'Olvidar equipos' }))) return;
    setError('');
    setOcupado(true);
    try {
      await api.post('/auth/segundo-factor/olvidar-equipos');
      if (yo) olvidarEquipo(yo.usuario.email);
      await alCambiar('Listo: ya no hay equipos de confianza.');
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  if (nuevos) return <CodigosRespaldo codigos={nuevos} alTerminar={() => { setNuevos(null); void alCambiar('Los códigos de respaldo anteriores ya no sirven.'); }} />;
  return (
    <>
      <dl className="datos-integracion">
        <dt>Activo desde</dt>
        <dd>{e.activadoEn ? `el ${fecha(e.activadoEn)}` : '—'}</dd>
        <dt>Códigos de respaldo</dt>
        <dd>{e.respaldosRestantes ? `Te quedan ${e.respaldosRestantes}` : 'No te queda ninguno'}</dd>
        <dt>Equipos de confianza</dt>
        <dd>{e.equipos ? `${plural(e.equipos, 'equipo')} donde no te pedimos el código` : 'Ninguno'}</dd>
      </dl>
      {e.respaldosRestantes <= POCOS && <Aviso tipo="practica">{e.respaldosRestantes ? 'Te quedan pocos códigos de respaldo.' : 'Si pierdes tu celular, no podrás entrar.'} Genera otros y guárdalos.</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {e.equipos > 0 && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void olvidar()}>Olvidar equipos de confianza</button>}
        <button type="button" className="boton secundario" disabled={ocupado} onClick={() => { alEmpezar(); setPidiendo('respaldos'); }}>Generar códigos nuevos</button>
        {!e.exigido && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => { alEmpezar(); setPidiendo('desactivar'); }}>Desactivar</button>}
      </div>
      {e.exigido && <p className="tenue chico">Tu rol en esta empresa lo exige, así que no puedes desactivarlo.</p>}
      {pidiendo === 'respaldos' && (
        <ConfirmarIdentidad
          titulo="Generar códigos de respaldo" detalle="Los códigos anteriores dejan de servir." accion="Generar códigos" alCerrar={() => setPidiendo(null)}
          enviar={async (datos) => {
            setNuevos((await api.post<{ respaldos: string[] }>('/auth/segundo-factor/respaldos', datos)).data.respaldos);
            setPidiendo(null);
          }}
        />
      )}
      {pidiendo === 'desactivar' && (
        <ConfirmarIdentidad
          titulo="Desactivar el segundo factor" detalle="Para entrar bastará tu contraseña, en todas tus empresas. Los códigos de respaldo dejan de servir." accion="Desactivar" peligro alCerrar={() => setPidiendo(null)}
          enviar={async (datos) => {
            await api.post('/auth/segundo-factor/desactivar', datos);
            if (yo) olvidarEquipo(yo.usuario.email);
            setPidiendo(null);
            await alCambiar('Desactivaste el segundo factor.');
          }}
        />
      )}
    </>
  );
}

/** Pide la contraseña y un código antes de un cambio delicado. */
function ConfirmarIdentidad({ titulo, detalle, accion, peligro, enviar, alCerrar }: {
  titulo: string;
  detalle: string;
  accion: string;
  peligro?: boolean;
  enviar(datos: { password: string; codigo: string }): Promise<void>;
  alCerrar(): void;
}) {
  const [password, setPassword] = useState('');
  const [codigo, setCodigo] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const confirmar = async (ev: FormEvent) => {
    ev.preventDefault();
    if (codigo.length < 6) return setErrores({ codigo: 'El código tiene 6 números' });
    setErrores({});
    setError('');
    setOcupado(true);
    try {
      await enviar({ password, codigo });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      // Cada código sirve una sola vez: hay que esperar el siguiente.
      setCodigo('');
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={confirmar}>
        <p className="tenue">{detalle}</p>
        <Campo etiqueta="Tu contraseña" type="password" autoComplete="current-password" required valor={password} alCambiar={setPassword} error={errores.password} />
        <Campo etiqueta="Código de la app" type="text" inputMode="numeric" autoComplete="one-time-code" required valor={codigo} alCambiar={(v) => setCodigo(soloCodigo(v))} error={errores.codigo} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className={`boton ${peligro ? 'peligro-solido' : 'primario'}`} disabled={ocupado}>{ocupado ? 'Revisando…' : accion}</button>
        </div>
      </form>
    </Modal>
  );
}
