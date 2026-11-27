import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fecha } from '../../formato';
import type { Miembro, Rol } from '../../tipos';

export default function ConfigUsuarios() {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const miembros = useQuery({ queryKey: ['usuarios'], queryFn: async () => (await api.get<Miembro[]>('/usuarios')).data });
  const roles = useQuery({ queryKey: ['roles'], queryFn: async () => (await api.get<Rol[]>('/roles')).data });
  const [error, setError] = useState('');
  if (!yo) return null;

  // Un dueño asigna cualquier rol; los demás, solo roles con permisos que ellos mismos tienen.
  const asignables = (roles.data ?? []).filter((r) => yo.rol.esDueno || r.editable);
  const puedeModificar = (m: Miembro) =>
    !m.esUstedMismo && (yo.rol.esDueno || (!m.rol.esDueno && asignables.some((r) => r.id === m.rol.id)));

  const actualizar = async (m: Miembro, cambios: { rolId?: string; activa?: boolean }) => {
    setError('');
    try {
      await api.patch(`/usuarios/${m.id}`, cambios);
      await Promise.all([qc.invalidateQueries({ queryKey: ['usuarios'] }), qc.invalidateQueries({ queryKey: ['roles'] })]);
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Usuarios</h1>
        <p className="tenue">Quién tiene acceso a {yo.empresa.nombreFantasia || yo.empresa.razonSocial} y con qué rol. Un cambio aplica de inmediato.</p>
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead>
            <tr>
              <th>Persona</th>
              <th>Rol</th>
              <th>Acceso</th>
              <th className="solo-escritorio">Desde</th>
            </tr>
          </thead>
          <tbody>
            {miembros.data?.map((m) => {
              const modificable = puedeModificar(m);
              return (
                <tr key={m.id} className={m.activa ? '' : 'inactiva'}>
                  <td>
                    <strong>{m.nombre}</strong> {m.esUstedMismo && <span className="insignia neutra">Tú</span>}
                    <div className="tenue chico">{m.email}</div>
                  </td>
                  <td>
                    {modificable ? (
                      <select aria-label={`Rol de ${m.nombre}`} value={m.rol.id} onChange={(e) => actualizar(m, { rolId: e.target.value })}>
                        {asignables.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
                      </select>
                    ) : (
                      m.rol.nombre
                    )}
                  </td>
                  <td>
                    {modificable ? (
                      <button className="boton fantasma chico" onClick={() => actualizar(m, { activa: !m.activa })}>
                        {m.activa ? 'Quitar acceso' : 'Devolver acceso'}
                      </button>
                    ) : (
                      <span className={`insignia ${m.activa ? 'exito' : 'neutra'}`}>{m.activa ? 'Activo' : 'Sin acceso'}</span>
                    )}
                  </td>
                  <td className="solo-escritorio tenue">{fecha(m.desde)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <FormInvitar roles={asignables} />
    </div>
  );
}

function FormInvitar({ roles }: { roles: Rol[] }) {
  const qc = useQueryClient();
  const vacio = { nombre: '', email: '', password: '', rolId: '' };
  const [f, setF] = useState(vacio);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);

  const invitar = async (e: FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    setErrores({});
    try {
      const { data } = await api.post<{ cuentaExistente: boolean }>('/usuarios', f);
      setF(vacio);
      setMensaje({
        tipo: 'exito',
        texto: data.cuentaExistente
          ? 'Esa persona ya tenía cuenta: se sumó a la empresa y entra con su contraseña de siempre.'
          : 'Listo: ya puede entrar con su correo y la contraseña que definiste.',
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['usuarios'] }), qc.invalidateQueries({ queryKey: ['roles'] })]);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos sumar a esa persona') });
    }
  };

  return (
    <form className="tarjeta" onSubmit={invitar}>
      <h2>Sumar a una persona</h2>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" required minLength={2} valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} />
        <Campo etiqueta="Correo" type="email" required valor={f.email} alCambiar={(email) => setF({ ...f, email })} error={errores.email} />
        <Campo
          etiqueta="Contraseña inicial"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          valor={f.password}
          alCambiar={(password) => setF({ ...f, password })}
          error={errores.password}
          ayuda="Al menos 8 caracteres. Entrégala por un canal seguro."
        />
        <div className="campo">
          <label htmlFor="rol-invitado">Rol</label>
          <select id="rol-invitado" required value={f.rolId} onChange={(e) => setF({ ...f, rolId: e.target.value })}>
            <option value="">Elige un rol</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
          </select>
        </div>
      </div>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones">
        <button className="boton primario">Sumar a la empresa</button>
      </div>
    </form>
  );
}
