import { useAuth } from '../../auth';
import PanelMarca from '../PanelMarca';
import FormCambiarClave from './FormCambiarClave';

/**
 * Pantalla de entrada con una contraseña temporal (la entregó quien te invitó o la restableció). Aparece antes que
 * cualquier otra: hasta cambiarla, la API no atiende nada más.
 */
export default function CambioObligatorio() {
  const { yo, cerrarSesion } = useAuth();
  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <div className="tarjeta acceso-tarjeta">
          <h1>Crea tu contraseña</h1>
          <p className="tenue">
            Hola{yo ? `, ${yo.usuario.nombre}` : ''}. Entraste con una contraseña temporal. Antes de seguir, elige una
            contraseña que solo tú conozcas.
          </p>
          <FormCambiarClave etiquetaActual="Contraseña temporal" textoBoton="Guardar y entrar" />
          <p className="tenue centrado">
            <button type="button" className="enlace-boton" onClick={cerrarSesion}>Salir</button>
          </p>
        </div>
      </div>
    </div>
  );
}
