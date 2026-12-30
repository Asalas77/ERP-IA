import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { mensajeError } from '../api';
import { type AccesoSinEmpresa, type PasoSegundoFactor, useAuth } from '../auth';
import { Aviso, Campo } from '../componentes/Campos';
import { DEMO_CAJERO, DEMO_DUENA, DEMO_HABILITADA } from '../demo';
import { useRegistroAbierto } from '../opciones';
import CodigoIngreso from './CodigoIngreso';
import PanelMarca from './PanelMarca';
import SinEmpresa from './SinEmpresa';

export default function Login() {
  const { iniciarSesion } = useAuth();
  const registroAbierto = useRegistroAbierto();
  const navegar = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [sinEmpresa, setSinEmpresa] = useState<AccesoSinEmpresa | null>(null);
  const [paso, setPaso] = useState<PasoSegundoFactor | null>(null);
  // Al volver del paso del código, el foco va a lo que hay que escribir de nuevo.
  const [foco, setFoco] = useState<'correo' | 'clave' | null>(null);

  const alEntrar = (limitado: AccesoSinEmpresa | null) => {
    setPaso(null);
    if (limitado) setSinEmpresa(limitado);
    else navegar('/');
  };
  const entrar = async (correo: string, clave: string) => {
    setOcupado(true);
    setError('');
    try {
      const falta = await iniciarSesion(correo, clave);
      setPassword('');
      if (falta && 'requiereSegundoFactor' in falta) setPaso(falta);
      else alEntrar(falta);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos iniciar tu sesión'));
    } finally {
      setOcupado(false);
    }
  };
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    entrar(email, password);
  };
  const demo = (cuenta: { email: string; password: string }) => {
    setEmail(cuenta.email);
    setPassword(cuenta.password);
    entrar(cuenta.email, cuenta.password);
  };

  if (sinEmpresa) {
    return (
      <div className="pagina-acceso">
        <PanelMarca />
        <div className="acceso-formulario">
          <SinEmpresa acceso={sinEmpresa} alSalir={() => setSinEmpresa(null)} />
        </div>
      </div>
    );
  }

  if (paso) {
    return (
      <div className="pagina-acceso">
        <PanelMarca />
        <div className="acceso-formulario">
          <CodigoIngreso
            email={email} paso={paso} alEntrar={alEntrar}
            alVolver={(motivo) => {
              setPaso(null);
              setError(motivo ?? '');
              setFoco(motivo ? 'clave' : 'correo');
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <form className="tarjeta acceso-tarjeta" onSubmit={enviar}>
          <h1>Inicia sesión</h1>
          <Campo etiqueta="Correo" type="email" autoComplete="email" autoFocus={foco === 'correo'} required valor={email} alCambiar={setEmail} />
          <Campo etiqueta="Contraseña" type="password" autoComplete="current-password" autoFocus={foco === 'clave'} required valor={password} alCambiar={setPassword} />
          {error && <Aviso tipo="error">{error}</Aviso>}
          <button className="boton primario ancho" disabled={ocupado}>
            {ocupado ? 'Entrando…' : 'Entrar'}
          </button>
          <p className="tenue centrado">
            <Link to="/recuperar" state={{ email }}>¿Olvidaste tu contraseña?</Link>
          </p>
          {DEMO_HABILITADA && (
            <>
              <button type="button" className="boton secundario ancho" disabled={ocupado} onClick={() => demo(DEMO_DUENA)}>
                Cuenta demo
              </button>
              <p className="tenue centrado">
                <button type="button" className="enlace-boton" disabled={ocupado} onClick={() => demo(DEMO_CAJERO)}>
                  Cuenta demo de cajero
                </button>
              </p>
              <p className="tenue chico centrado">La demo es compartida: no escribas datos reales.</p>
            </>
          )}
          {registroAbierto && (
            <p className="tenue centrado">
              ¿Primera vez? <Link to="/registro">Crea tu empresa</Link>
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
