import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import Qr from '../../componentes/Qr';
import { soloCodigo } from '../../segundoFactor';
import { BotonCopiar } from '../integraciones/comun';
import CodigosRespaldo from './CodigosRespaldo';

/** «ABCD EFGH IJKL»: así se copia a mano sin perderse. */
const enGrupos = (clave: string) => clave.replace(/\s/g, '').match(/.{1,4}/g)?.join(' ') ?? clave;

/**
 * Activa el segundo factor: la contraseña, el QR, un código para comprobar que la app quedó bien, y los códigos de respaldo.
 * La clave y los códigos viven solo en el estado de este componente: ni en la caché de lecturas ni en el equipo.
 */
export default function ActivarSegundoFactor({ alActivar, alTerminar, alCancelar }: {
  /** Ya quedó activo; todavía se están mostrando los códigos de respaldo. */
  alActivar?(): void;
  alTerminar(): void;
  alCancelar?(): void;
}) {
  const [password, setPassword] = useState('');
  const [clave, setClave] = useState<{ secreto: string; uri: string } | null>(null);
  const [codigo, setCodigo] = useState('');
  const [respaldos, setRespaldos] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const titulo = useRef<HTMLHeadingElement>(null);
  const campoCodigo = useRef<HTMLInputElement>(null);
  // Al pasar al QR, el botón que se presionó ya no existe: el foco va al título del paso.
  useEffect(() => {
    if (clave) titulo.current?.focus();
  }, [clave]);

  const intentar = async (accion: () => Promise<void>, porDefecto: string, alFallar: () => void) => {
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      await accion();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, porDefecto));
      alFallar();
    } finally {
      setOcupado(false);
    }
  };
  const preparar = (e: FormEvent) => {
    e.preventDefault();
    void intentar(async () => {
      setClave((await api.post<{ secreto: string; uri: string }>('/auth/segundo-factor/preparar', { password })).data);
      setPassword('');
    }, 'No pudimos empezar la activación', () => undefined);
  };
  const activar = (e: FormEvent) => {
    e.preventDefault();
    if (codigo.length < 6) {
      setError('El código tiene 6 números');
      return campoCodigo.current?.focus();
    }
    void intentar(async () => {
      const { data } = await api.post<{ respaldos: string[] }>('/auth/segundo-factor/activar', { codigo });
      setClave(null);
      setRespaldos(data.respaldos);
      alActivar?.();
    }, 'No pudimos activar el segundo factor', () => {
      setCodigo('');
      setTimeout(() => campoCodigo.current?.focus());
    });
  };

  if (respaldos) return <CodigosRespaldo codigos={respaldos} alTerminar={alTerminar} />;

  if (!clave) {
    return (
      <form className="formulario segundo-factor-paso" onSubmit={preparar}>
        <p className="tenue">Necesitas una app de códigos en tu celular, como Google Authenticator o Microsoft Authenticator. Son gratis. Para empezar, confirma que eres tú.</p>
        <Campo etiqueta="Tu contraseña" type="password" autoComplete="current-password" autoFocus required valor={password} alCambiar={setPassword} error={errores.password} />
        {error && !errores.password && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          {alCancelar && <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>}
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Revisando…' : 'Continuar'}</button>
        </div>
      </form>
    );
  }

  return (
    <form className="formulario segundo-factor-paso" onSubmit={activar} noValidate>
      <h3 ref={titulo} tabIndex={-1}>Conecta tu app de códigos</h3>
      <div className="segundo-factor-clave">
        <div className="segundo-factor-qr"><Qr texto={clave.uri} etiqueta="Código QR para tu app de códigos. Si no puedes escanearlo, usa la clave escrita." /></div>
        <ol>
          <li>Abre la app de códigos en tu celular y elige agregar una cuenta.</li>
          <li>Escanea este código QR.</li>
          <li>Escribe abajo los 6 números que aparecen.</li>
        </ol>
      </div>
      <div className="campo">
        <span className="etiqueta" id="titulo-clave-escrita">¿Estás en el celular, o no puedes escanear? Copia esta clave en la app</span>
        <div className="secreto-unico" role="group" aria-labelledby="titulo-clave-escrita">
          <code>{enGrupos(clave.secreto)}</code>
          <BotonCopiar valor={clave.secreto} texto="Copiar clave" />
        </div>
        <small className="campo-ayuda">No la compartas: con ella cualquiera puede generar tus códigos.</small>
      </div>
      <div className="campo">
        <label htmlFor="codigo-activar">Código de 6 números</label>
        <input
          id="codigo-activar" ref={campoCodigo} className="grande codigo-acceso" value={codigo} onChange={(e) => setCodigo(soloCodigo(e.target.value))} required
          type="text" inputMode="numeric" autoComplete="one-time-code" aria-invalid={error ? true : undefined}
        />
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {alCancelar && <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>}
        <button className="boton primario" disabled={ocupado || !codigo}>{ocupado ? 'Activando…' : 'Activar'}</button>
      </div>
    </form>
  );
}
