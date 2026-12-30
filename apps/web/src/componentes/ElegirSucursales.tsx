import { useId } from 'react';
import type { PermisoCatalogo, Rol, Sucursal } from '../tipos';

/** Los permisos del rol que se pierden al limitar a alguien: los que muestran o cambian datos de toda la empresa. */
export const permisosDeEmpresa = (catalogo: PermisoCatalogo[], rol: Pick<Rol, 'permisos'> | undefined) => catalogo.filter((p) => p.alcance === 'empresa' && rol?.permisos.includes(p.clave));

/** A qué sucursales tiene acceso una persona: todas (null) o las elegidas, y qué deja de poder hacer con el límite. */
export default function ElegirSucursales({ sucursales, valor, alCambiar, rol, catalogo, error }: {
  sucursales: Pick<Sucursal, 'id' | 'nombre'>[];
  valor: string[] | null;
  alCambiar(ids: string[] | null): void;
  rol: Rol | undefined;
  catalogo: PermisoCatalogo[];
  error?: string;
}) {
  const id = useId();
  const pierde = permisosDeEmpresa(catalogo, rol);
  // Sin el alcance de cada permiso no se puede decir cuáles son: se explica en general.
  const seSabe = !!rol && catalogo.some((p) => p.alcance);
  return (
    <fieldset className="grupo-permisos elegir-sucursales" aria-describedby={error ? `${id}-error` : undefined}>
      <legend>Sucursales a las que tiene acceso</legend>
      <label className="casilla"><input type="radio" name={id} checked={valor === null} onChange={() => alCambiar(null)} /> Todas, también las que se creen después</label>
      <label className="casilla"><input type="radio" name={id} checked={valor !== null} onChange={() => alCambiar(valor ?? [])} /> Solo algunas</label>
      {valor !== null && (
        <>
          <div className="elegir-sucursales-lista" role="group" aria-label="Sucursales">
            {sucursales.map((s) => (
              <label key={s.id} className="casilla">
                <input type="checkbox" checked={valor.includes(s.id)} onChange={(e) => alCambiar(e.target.checked ? [...valor, s.id] : valor.filter((x) => x !== s.id))} /> {s.nombre}
              </label>
            ))}
          </div>
          {error && <small id={`${id}-error`} className="campo-error" role="alert">{error}</small>}
          <div className="chico" role="status">
            {seSabe && !pierde.length ? <p>Verá y registrará solo lo de esas sucursales. Conserva todos los permisos de su rol.</p> : (
              <>
                <p>
                  Verá y registrará solo lo de esas sucursales. {seSabe
                    ? `Deja de tener ${pierde.length === 1 ? 'este permiso' : `estos ${pierde.length} permisos`} de su rol, porque ${pierde.length === 1 ? 'vale' : 'valen'} para toda la empresa:`
                    : 'Deja de tener los permisos de su rol que valen para toda la empresa, como contabilidad, impuestos, bancos, pagos y configuración.'}
                </p>
                {seSabe && <ul className="etiquetas">{pierde.map((p) => <li key={p.clave}>{p.descripcion}</li>)}</ul>}
              </>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}
