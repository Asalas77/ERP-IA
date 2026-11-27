import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { mensajeError } from '../api';
import { useAuth } from '../auth';
import { Aviso, Campo } from '../componentes/Campos';
import PanelMarca from './PanelMarca';

export default function Login() {
  const { iniciarSesion } = useAuth();
  const navegar = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setOcupado(true);
    setError('');
    try {
      await iniciarSesion(email, password);
      navegar('/');
    } catch (err) {
      setError(mensajeError(err, 'No pudimos iniciar tu sesión'));
    } finally {
      setOcupado(false);
    }
  };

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
            ¿Primera vez? <Link to="/registro">Crea tu empresa</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
