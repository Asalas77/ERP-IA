import { FormEvent, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { api, mensajeError } from '../api';
import { Aviso, Campo } from '../componentes/Campos';
import PanelMarca from './PanelMarca';

/** Pide el enlace para elegir otra contraseña. */
export default function Recuperar() {
  const estado = useQuery({ queryKey: ['recuperacion'], queryFn: async () => (await api.get<{ disponible: boolean; minutos: number }>('/auth/recuperacion')).data });
  const [email, setEmail] = useState((useLocation().state as { email?: string } | null)?.email ?? '');
  const [enviado, setEnviado] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setOcupado(true);
    try {
      await api.post('/auth/recuperar', { email });
      setEnviado(true);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <form className="tarjeta acceso-tarjeta" onSubmit={enviar}>
          <h1>Recupera tu contraseña</h1>
          {estado.isLoading ? (
            <p className="tenue" role="status">Cargando…</p>
          ) : !estado.data ? (
            <Aviso tipo="error">{mensajeError(estado.error)} <button type="button" className="enlace-boton" onClick={() => void estado.refetch()}>Reintentar</button></Aviso>
          ) : !estado.data.disponible ? (
            <p>Pide a un administrador de tu empresa que restablezca tu contraseña en Configuración › Usuarios. Te entregará una temporal para entrar.</p>
          ) : enviado ? (
            <Aviso tipo="exito">
              Si {email} tiene una cuenta, te enviamos un enlace para elegir otra contraseña. Sirve durante {estado.data.minutos} minutos. Si no llega, revisa el correo no deseado.
            </Aviso>
          ) : (
            <>
              <p className="tenue">Te enviaremos un enlace para elegir otra.</p>
              <Campo etiqueta="Correo" type="email" autoComplete="email" required valor={email} alCambiar={setEmail} />
              {error && <Aviso tipo="error">{error}</Aviso>}
              <button className="boton primario ancho" disabled={ocupado}>{ocupado ? 'Enviando…' : 'Enviar enlace'}</button>
            </>
          )}
          <p className="tenue centrado"><Link to="/login">Volver a iniciar sesión</Link></p>
        </form>
      </div>
    </div>
  );
}
