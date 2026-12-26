import { FormEvent, useEffect, useState } from 'react';
import { LARGO_MINIMO_CLAVE } from '@erpia/dominio';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import { Aviso, Campo } from '../componentes/Campos';
import PanelMarca from './PanelMarca';

/** Llega desde el enlace del correo: /restablecer#<valor>. */
export default function Restablecer() {
  const { yo, cerrarSesion } = useAuth();
  const [token] = useState(() => window.location.hash.slice(1));
  // El valor no queda en la barra ni en el historial del navegador.
  useEffect(() => window.history.replaceState(window.history.state, '', window.location.pathname), []);
  const [f, setF] = useState({ nueva: '', repetir: '' });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [cuenta, setCuenta] = useState('');

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const locales: Record<string, string> = {};
    if (f.nueva.length < LARGO_MINIMO_CLAVE) locales.nueva = `Usa al menos ${LARGO_MINIMO_CLAVE} caracteres`;
    if (f.repetir !== f.nueva) locales.repetir = 'No coincide con la contraseña nueva';
    setErrores(locales);
    if (Object.keys(locales).length) return;
    setOcupado(true);
    try {
      setCuenta((await api.post<{ email: string }>('/auth/restablecer', { token, nueva: f.nueva })).data.email);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos cambiar tu contraseña'));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <form className="tarjeta acceso-tarjeta" onSubmit={enviar} noValidate>
          <h1>Elige otra contraseña</h1>
          {cuenta ? (
            <>
              <Aviso tipo="exito">Listo: cambiaste la contraseña de {cuenta} y se cerraron todas sus sesiones.</Aviso>
              {/* Si en este navegador había una sesión, se limpia: puede ser la que se acaba de cerrar. */}
              {yo ? <button type="button" className="boton primario ancho" onClick={cerrarSesion}>Iniciar sesión</button> : <Link className="boton primario ancho" to="/login">Iniciar sesión</Link>}
            </>
          ) : !token ? (
            <Aviso tipo="error">Este enlace está incompleto. Ábrelo desde el correo, o <Link to="/recuperar">pide uno nuevo</Link>.</Aviso>
          ) : (
            <>
              <Campo etiqueta="Contraseña nueva" type="password" autoComplete="new-password" required valor={f.nueva} alCambiar={(nueva) => setF({ ...f, nueva })} error={errores.nueva} ayuda={`Al menos ${LARGO_MINIMO_CLAVE} caracteres. Que no sea tu correo.`} />
              <Campo etiqueta="Repite la contraseña nueva" type="password" autoComplete="new-password" required valor={f.repetir} alCambiar={(repetir) => setF({ ...f, repetir })} error={errores.repetir} />
              {error && <Aviso tipo="error">{error} <Link to="/recuperar">Pedir otro enlace</Link></Aviso>}
              <button className="boton primario ancho" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Cambiar contraseña'}</button>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
