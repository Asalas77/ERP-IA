import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import perdida from '../ilustraciones/perdida.svg';
import sinAcceso from '../ilustraciones/sin-acceso.svg';
import { useAuth } from '../auth';
import { useAccesoSucursales } from '../sucursales';
import type { PermisoCatalogo } from '../tipos';

/** La página existe, pero el rol no la incluye: se dice qué falta y a quién pedirlo. */
export function SinPermiso({ permisos }: { permisos: string[] }) {
  const { yo } = useAuth();
  const { data } = useQuery({ queryKey: ['permisos'], queryFn: async () => (await api.get<PermisoCatalogo[]>('/permisos')).data, staleTime: Infinity });
  const nombres = permisos.map((p) => data?.find((x) => x.clave === p)?.descripcion ?? p);
  const { limitado } = useAccesoSucursales();
  // Su rol puede incluirlo: lo que no lo permite es que solo tiene acceso a algunas sucursales.
  const porLimite = limitado && permisos.every((p) => data?.find((x) => x.clave === p)?.alcance === 'empresa');
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>No tienes acceso a esta página</h1>
      </header>
      <section className="tarjeta pagina-borde">
        <img src={sinAcceso} alt="" width={160} height={120} />
        {porLimite ? (
          <>
            <p>Esta página muestra datos de toda la empresa, y tú tienes acceso solo a algunas sucursales.</p>
            <p className="tenue">Si la necesitas, habla con el dueño de la empresa o con quien administra los usuarios: se cambia en Configuración → Usuarios.</p>
          </>
        ) : (
          <>
            <p>
              Tu rol en {yo?.empresa.nombreFantasia || yo?.empresa.razonSocial} es <strong>{yo?.rol.nombre}</strong> y no incluye{' '}
              {nombres.length === 1 ? 'este permiso' : 'ninguno de estos permisos'}:
            </p>
            <ul>{nombres.map((n) => <li key={n}>{n}</li>)}</ul>
            <p className="tenue">Pídeselo al dueño de la empresa o a quien administra los usuarios: se cambia en Configuración → Roles y permisos.</p>
          </>
        )}
        <Link to="/" className="boton secundario">Ir al inicio</Link>
      </section>
    </div>
  );
}

export function NoEncontrada() {
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Esta página no existe</h1>
      </header>
      <section className="tarjeta pagina-borde">
        <img src={perdida} alt="" width={160} height={120} />
        <p>Puede que el enlace esté incompleto o que la página haya cambiado de lugar. Con <kbd>Ctrl</kbd> + <kbd>K</kbd> buscas cualquier página, producto, cliente o documento.</p>
        <Link to="/" className="boton secundario">Ir al inicio</Link>
      </section>
    </div>
  );
}
