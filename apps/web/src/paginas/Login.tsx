import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { mensajeError } from '../api';
import { type AccesoSinEmpresa, useAuth } from '../auth';
import { Aviso, Campo } from '../componentes/Campos';
import { DEMO_CAJERO, DEMO_DUENA, DEMO_HABILITADA } from '../demo';
import PanelMarca from './PanelMarca';
import SinEmpresa from './SinEmpresa';

export default function Login() {
  const { iniciarSesion } = useAuth();
  const navegar = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [sinEmpresa, setSinEmpresa] = useState<AccesoSinEmpresa | null>(null);

  const entrar = async (correo: string, clave: string) => {
    setOcupado(true);
    setError('');
    try {
      const limitado = await iniciarSesion(correo, clave);
      setPassword('');
      if (limitado) setSinEmpresa(limitado);
      else navegar('/');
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

  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <form className="tarjeta acceso-tarjeta" onSubmit={enviar}>
          <h1>Inicia sesión</h1>
          <Campo etiqueta="Correo" type="email" autoComplete="email" required valor={email} alCambiar={setEmail} />
          <Campo etiqueta="Contraseña" type="password" autoComplete="current-password" required valor={password} alCambiar={setPassword} />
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
                Entrar a la demo
              </button>
              <p className="tenue centrado">
                <button type="button" className="enlace-boton" disabled={ocupado} onClick={() => demo(DEMO_CAJERO)}>
                  Entrar como cajero de la demo
                </button>
              </p>
            </>
          )}
          <p className="tenue centrado">
            ¿Primera vez? <Link to="/registro">Crea tu empresa</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
