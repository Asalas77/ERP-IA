import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import FormCambiarClave from './FormCambiarClave';
import PinEncargado from './PinEncargado';
import SegundoFactor from './SegundoFactor';

/** Datos de la cuenta de la persona y cambio de contraseña. La contraseña es la misma para todas sus empresas. */
export default function MiCuenta() {
  const { yo, cerrarTodasLasSesiones } = useAuth();
  const [listo, setListo] = useState(false);
  if (!yo) return null;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Mi cuenta</h1>
        <p className="tenue">{yo.usuario.nombre} · {yo.usuario.email}</p>
      </header>

      {yo.invitacionesPendientes > 0 && (
        <Aviso>
          Tienes {yo.invitacionesPendientes === 1 ? 'una invitación pendiente' : `${yo.invitacionesPendientes} invitaciones pendientes`} para
          sumarte a otra empresa. <Link to="/invitaciones">Revisar invitaciones</Link>
        </Aviso>
      )}

      <section className="tarjeta">
        <h2>Cambiar contraseña</h2>
        <p className="tenue">
          Es la misma contraseña para todas tus empresas. Al cambiarla, se cierra tu sesión en los demás dispositivos.
        </p>
        {listo && <Aviso tipo="exito">Listo: tu contraseña cambió. Si tenías la sesión abierta en otro equipo, tendrás que volver a entrar ahí.</Aviso>}
        <FormCambiarClave alListo={() => setListo(true)} />
      </section>

      <SegundoFactor />

      <PinEncargado />

      <section className="tarjeta">
        <h2>Sesiones</h2>
        <p className="tenue">Si usaste el sistema en un equipo ajeno o crees que alguien más conoce tu contraseña, cierra todas tus sesiones.</p>
        <div className="acciones">
          <button className="boton secundario" onClick={() => cerrarTodasLasSesiones()}>Cerrar sesión en todos los dispositivos</button>
        </div>
      </section>
    </div>
  );
}
