import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import type { PermisoCatalogo, Rol } from '../../tipos';

export default function ConfigRoles() {
  const roles = useQuery({ queryKey: ['roles'], queryFn: async () => (await api.get<Rol[]>('/roles')).data });
  const catalogo = useQuery({ queryKey: ['permisos'], queryFn: async () => (await api.get<PermisoCatalogo[]>('/permisos')).data, staleTime: Infinity });
  const [creando, setCreando] = useState(false);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Roles y permisos</h1>
          <p className="tenue">Cada rol es un conjunto de permisos. Solo puedes dar permisos que tú tienes.</p>
        </div>
        {!creando && (
          <button className="boton primario" onClick={() => setCreando(true)}>
            <IconoMas tam={16} /> Nuevo rol
          </button>
        )}
      </header>
      {creando && catalogo.data && <EditorRol catalogo={catalogo.data} alTerminar={() => setCreando(false)} />}
      {roles.data?.map((r) => <TarjetaRol key={r.id} rol={r} catalogo={catalogo.data ?? []} />)}
    </div>
  );
}

function TarjetaRol({ rol, catalogo }: { rol: Rol; catalogo: PermisoCatalogo[] }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState(false);
  const [error, setError] = useState('');

  const eliminar = async () => {
    if (!(await confirmar({ titulo: `¿Eliminar el rol ${rol.nombre}?`, detalle: 'No se puede deshacer.', accion: 'Eliminar rol', peligro: true }))) return;
    try {
      await api.delete(`/roles/${rol.id}`);
      await qc.invalidateQueries({ queryKey: ['roles'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  if (editando) return <EditorRol rol={rol} catalogo={catalogo} alTerminar={() => setEditando(false)} />;
  const descripciones = catalogo.filter((p) => rol.permisos.includes(p.clave)).map((p) => p.descripcion);

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>
            {rol.nombre} {rol.esDueno && <span className="insignia exito">Todos los permisos</span>}
          </h2>
          <p className="tenue chico">{plural(rol.usuarios, 'persona')} con este rol</p>
        </div>
        {rol.editable && (
          <div className="acciones-linea">
            <button className="boton fantasma chico" onClick={() => setEditando(true)}>Editar</button>
            {rol.usuarios === 0 && <button className="boton fantasma chico peligro" onClick={eliminar}>Eliminar</button>}
          </div>
        )}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {!rol.esDueno && (
        <ul className="etiquetas">
          {descripciones.length ? descripciones.map((d) => <li key={d}>{d}</li>) : <li className="tenue">Sin permisos</li>}
        </ul>
      )}
    </section>
  );
}

function EditorRol({ rol, catalogo, alTerminar }: { rol?: Rol; catalogo: PermisoCatalogo[]; alTerminar(): void }) {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const [nombre, setNombre] = useState(rol?.nombre ?? '');
  const [elegidos, setElegidos] = useState<Set<string>>(new Set(rol?.permisos ?? []));
  const [error, setError] = useState('');
  const propios = new Set(yo?.rol.permisos ?? []);
  const grupos = [...new Set(catalogo.map((p) => p.grupo))];

  const alternar = (clave: string) => {
    const siguiente = new Set(elegidos);
    if (siguiente.has(clave)) siguiente.delete(clave);
    else siguiente.add(clave);
    setElegidos(siguiente);
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const cuerpo = { nombre, permisos: [...elegidos] };
    try {
      if (rol) await api.patch(`/roles/${rol.id}`, cuerpo);
      else await api.post('/roles', cuerpo);
      await qc.invalidateQueries({ queryKey: ['roles'] });
      alTerminar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <form className="tarjeta" onSubmit={guardar}>
      <h2>{rol ? `Editar ${rol.nombre}` : 'Nuevo rol'}</h2>
      <Campo etiqueta="Nombre del rol" required minLength={2} maxLength={60} valor={nombre} alCambiar={setNombre} placeholder="Administrativo" />
      <div className="grupos-permisos">
        {grupos.map((g) => (
          <fieldset key={g} className="grupo-permisos">
            <legend>{g}</legend>
            {catalogo
              .filter((p) => p.grupo === g)
              .map((p) => (
                <label key={p.clave} className={`casilla${propios.has(p.clave) ? '' : ' deshabilitada'}`} title={propios.has(p.clave) ? undefined : 'No tienes este permiso, así que no puedes darlo'}>
                  <input type="checkbox" checked={elegidos.has(p.clave)} disabled={!propios.has(p.clave)} onChange={() => alternar(p.clave)} />
                  {p.descripcion}
                </label>
              ))}
          </fieldset>
        ))}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario">Guardar rol</button>
      </div>
    </form>
  );
}
