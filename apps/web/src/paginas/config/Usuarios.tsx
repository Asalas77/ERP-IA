import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fecha } from '../../formato';
import type { Miembro, Rol } from '../../tipos';
import Modal from '../../componentes/Modal';

interface InvitacionPendiente {
  id: string;
  nombre: string;
  email: string;
  rol: string;
  invitadoPor: string | null;
  creadoEn: string;
}

export default function ConfigUsuarios() {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const miembros = useQuery({ queryKey: ['usuarios'], queryFn: async () => (await api.get<Miembro[]>('/usuarios')).data });
  const roles = useQuery({ queryKey: ['roles'], queryFn: async () => (await api.get<Rol[]>('/roles')).data });
  const [error, setError] = useState('');
  const [restablecer, setRestablecer] = useState<Miembro | null>(null);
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
              <th scope="col">Persona</th>
              <th scope="col">Rol</th>
              <th scope="col">Acceso</th>
              <th scope="col" className="solo-escritorio">Desde</th>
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
                      <div className="acciones">
                        <button className="boton fantasma chico" onClick={() => actualizar(m, { activa: !m.activa })}>
                          {m.activa ? 'Quitar acceso' : 'Devolver acceso'}
                        </button>
                        <button className="boton fantasma chico" onClick={() => setRestablecer(m)}>Restablecer contraseña</button>
                      </div>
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

      <InvitacionesPendientes />
      <FormInvitar roles={asignables} />
      {restablecer && <DialogoRestablecer miembro={restablecer} alCerrar={() => setRestablecer(null)} />}
    </div>
  );
}

/**
 * Restablece la contraseña de una persona (no hay envío de correos): la API genera una contraseña temporal que se
 * muestra una sola vez, para entregarla en persona. La persona debe cambiarla al entrar.
 */
function DialogoRestablecer({ miembro, alCerrar }: { miembro: Miembro; alCerrar(): void }) {
  const [clave, setClave] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const confirmar = async () => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<{ claveTemporal: string }>(`/usuarios/${miembro.id}/restablecer-clave`);
      setClave(data.claveTemporal);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos restablecer la contraseña'));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Restablecer la contraseña de ${miembro.nombre}`} alCerrar={alCerrar}>
      <h2>Restablecer la contraseña</h2>
      {clave ? (
        <>
          <p>Entrégale esta contraseña temporal a <strong>{miembro.nombre}</strong> en persona. Al entrar, tendrá que crear una propia.</p>
          <p className="clave-temporal" aria-label="Contraseña temporal">{clave}</p>
          <Aviso tipo="practica">Anótala ahora: no se vuelve a mostrar. Si se pierde, restablécela de nuevo.</Aviso>
          <div className="acciones">
            <button className="boton primario" onClick={alCerrar}>Ya la anoté</button>
          </div>
        </>
      ) : (
        <>
          <p>
            Se creará una contraseña temporal para <strong>{miembro.nombre}</strong> ({miembro.email}). Su contraseña actual dejará de
            servir y se cerrarán sus sesiones abiertas.
          </p>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button className="boton fantasma" onClick={alCerrar}>Cancelar</button>
            <button className="boton primario" disabled={enviando} onClick={confirmar}>{enviando ? 'Generando…' : 'Generar contraseña temporal'}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Invitaciones que todavía no se aceptan. No dan acceso hasta que la persona las acepta al entrar. */
function InvitacionesPendientes() {
  const qc = useQueryClient();
  const lista = useQuery({
    queryKey: ['usuarios', 'invitaciones'],
    queryFn: async () => (await api.get<InvitacionPendiente[]>('/usuarios/invitaciones')).data,
  });
  const [error, setError] = useState('');
  if (!lista.data?.length) return null;

  const cancelar = async (inv: InvitacionPendiente) => {
    setError('');
    try {
      await api.delete(`/usuarios/invitaciones/${inv.id}`);
    } catch (err) {
      setError(mensajeError(err));
    }
    await qc.invalidateQueries({ queryKey: ['usuarios', 'invitaciones'] });
  };

  return (
    <section className="tarjeta">
      <h2>Invitaciones pendientes</h2>
      <p className="tenue">Cada persona aparecerá en la lista de usuarios cuando entre a ERP-IA y acepte la invitación.</p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <table className="tabla">
        <thead>
          <tr>
            <th scope="col">Persona</th>
            <th scope="col">Rol</th>
            <th scope="col" className="solo-escritorio">Invitada</th>
            <th scope="col"><span className="visualmente-oculto">Acciones</span></th>
          </tr>
        </thead>
        <tbody>
          {lista.data.map((inv) => (
            <tr key={inv.id}>
              <td>
                <strong>{inv.nombre}</strong>
                <div className="tenue chico">{inv.email}</div>
              </td>
              <td>{inv.rol}</td>
              <td className="solo-escritorio tenue">{fecha(inv.creadoEn)}{inv.invitadoPor ? ` · ${inv.invitadoPor}` : ''}</td>
              <td>
                <button className="boton fantasma chico" onClick={() => cancelar(inv)}>Cancelar invitación</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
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
      await api.post('/usuarios', f);
      setF(vacio);
      setMensaje({
        tipo: 'exito',
        texto:
          'Invitación creada. Entrégale a la persona la contraseña temporal: al entrar con su correo quedará en la empresa. ' +
          'Si ya usaba ERP-IA, entra con su contraseña de siempre y acepta la invitación.',
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['usuarios'] }), qc.invalidateQueries({ queryKey: ['roles'] })]);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos invitar a esa persona') });
    }
  };

  return (
    <form className="tarjeta" onSubmit={invitar}>
      <h2>Invitar a una persona</h2>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" required minLength={2} valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} />
        <Campo etiqueta="Correo" type="email" required valor={f.email} alCambiar={(email) => setF({ ...f, email })} error={errores.email} />
        <Campo
          etiqueta="Contraseña temporal"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          valor={f.password}
          alCambiar={(password) => setF({ ...f, password })}
          error={errores.password}
          ayuda="Al menos 10 caracteres. Entrégala en persona: tendrá que cambiarla al entrar. Si ya usa ERP-IA, no se usa."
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
        <button className="boton primario">Invitar</button>
      </div>
    </form>
  );
}
