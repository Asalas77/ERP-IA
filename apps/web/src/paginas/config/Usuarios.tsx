import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import ElegirSucursales from '../../componentes/ElegirSucursales';
import { fecha } from '../../formato';
import { useSucursales } from '../../sucursales';
import type { Miembro, PermisoCatalogo, Rol } from '../../tipos';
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
  const [limitando, setLimitando] = useState<Miembro | null>(null);
  const [mensaje, setMensaje] = useState('');
  const { confirmar } = useConfirmar();
  const sucursales = useSucursales().data?.filter((s) => s.activa) ?? [];
  if (!yo) return null;

  // Un dueño asigna cualquier rol; los demás, solo roles con permisos que ellos mismos tienen.
  const asignables = (roles.data ?? []).filter((r) => yo.rol.esDueno || r.editable);
  const puedeModificar = (m: Miembro) =>
    !m.esUstedMismo && (yo.rol.esDueno || (!m.rol.esDueno && asignables.some((r) => r.id === m.rol.id)));

  const actualizar = async (m: Miembro, cambios: { rolId?: string; activa?: boolean }) => {
    setError('');
    setMensaje('');
    if (m.llavesACargo?.length && cambios.activa !== true) {
      const rol = roles.data?.find((r) => r.id === cambios.rolId)?.nombre;
      const seguir = await confirmar({
        titulo: rol ? `¿Cambiar el rol de ${m.nombre} a ${rol}?` : `¿Quitar el acceso a ${m.nombre}?`, detalle: <LlavesACargo miembro={m} />, accion: rol ? 'Cambiar rol' : 'Quitar acceso', peligro: true,
      });
      if (!seguir) return;
    }
    try {
      await api.patch(`/usuarios/${m.id}`, cambios);
      await Promise.all([qc.invalidateQueries({ queryKey: ['usuarios'] }), qc.invalidateQueries({ queryKey: ['roles'] })]);
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  const quitarSegundoFactor = async (m: Miembro) => {
    setError('');
    setMensaje('');
    const seguir = await confirmar({
      titulo: `¿Quitar el segundo factor de ${m.nombre}?`, accion: 'Quitar segundo factor', peligro: true,
      detalle: 'Hazlo solo si perdió su celular y sus códigos de respaldo, y confirma antes que es esa persona quien te lo pide. Hasta que lo active de nuevo, entrará solo con su contraseña, en todas sus empresas.',
    });
    if (!seguir) return;
    try {
      await api.post(`/usuarios/${m.id}/quitar-segundo-factor`);
      await qc.invalidateQueries({ queryKey: ['usuarios'] });
      setMensaje(`${m.nombre} ya puede entrar solo con su contraseña. Pídele que active el segundo factor otra vez en «Mi cuenta».`);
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
      {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}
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
                    <strong>{m.nombre}</strong> {m.esUstedMismo && <span className="insignia neutra">Tú</span>}{' '}
                    {m.segundoFactor && <span className="insignia exito" title="Al entrar escribe un código de su celular, además de su contraseña">Segundo factor</span>}
                    <div className="tenue chico">{m.email}</div>
                    {m.sucursales && <div className="chico">Solo en {m.sucursales.map((s) => s.nombre).join(', ')}</div>}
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
                        {!m.rol.esDueno && (sucursales.length > 1 || m.sucursales) && <button className="boton fantasma chico" aria-label={`Sucursales de ${m.nombre}`} onClick={() => { setError(''); setMensaje(''); setLimitando(m); }}>Sucursales</button>}
                        <button className="boton fantasma chico" onClick={() => setRestablecer(m)}>Restablecer contraseña</button>
                        {m.segundoFactor && <button className="boton fantasma chico" onClick={() => void quitarSegundoFactor(m)}>Quitar segundo factor</button>}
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
      {limitando && <DialogoSucursales miembro={limitando} rol={roles.data?.find((r) => r.id === limitando.rol.id)} sucursales={sucursales} alCerrar={() => setLimitando(null)} />}
    </div>
  );
}

/** Qué conexiones pueden dejar de funcionar, o quedar limitadas, si esta persona pierde permisos o sucursales. */
function LlavesACargo({ miembro: m }: { miembro: Miembro }) {
  const { puede } = useAuth();
  const llaves = m.llavesACargo ?? [];
  const ruta = 'Configuración › Integraciones › Llaves';
  return (
    <>
      {m.nombre} responde por {llaves.length === 1 ? 'la llave de integración' : 'las llaves de integración'} {llaves.map((l) => `«${l}»`).join(', ')}. Con este cambio, {llaves.length === 1 ? 'esa conexión puede' : 'esas conexiones pueden'} dejar de funcionar o quedar limitadas.
      Conviene elegir antes a otra persona responsable en {puede('integraciones.gestionar') ? <Link to="/configuracion/integraciones?ver=llaves" target="_blank">{ruta}<span className="visualmente-oculto"> (se abre en otra pestaña)</span></Link> : ruta}.
    </>
  );
}

const useCatalogoPermisos = () => useQuery({ queryKey: ['permisos'], queryFn: async () => (await api.get<PermisoCatalogo[]>('/permisos')).data, staleTime: Infinity }).data ?? [];

/** Limita a una persona a algunas sucursales, o le devuelve todas. */
function DialogoSucursales({ miembro: m, rol, sucursales, alCerrar }: { miembro: Miembro; rol: Rol | undefined; sucursales: { id: string; nombre: string }[]; alCerrar(): void }) {
  const qc = useQueryClient();
  const catalogo = useCatalogoPermisos();
  const [elegidas, setElegidas] = useState<string[] | null>(m.sucursales?.map((s) => s.id) ?? null);
  const [falta, setFalta] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  // Una sucursal desactivada que ya tenía asignada también se muestra: si no, no se podría quitar.
  const visibles = [...sucursales, ...(m.sucursales ?? []).filter((s) => !sucursales.some((x) => x.id === s.id))];
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (elegidas && !elegidas.length) return setFalta('Marca al menos una sucursal');
    setFalta('');
    setError('');
    setOcupado(true);
    try {
      await api.patch(`/usuarios/${m.id}`, { sucursalIds: elegidas });
      await qc.invalidateQueries({ queryKey: ['usuarios'] });
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={`Sucursales de ${m.nombre}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={guardar}>
        <ElegirSucursales sucursales={visibles} valor={elegidas} alCambiar={(ids) => { setElegidas(ids); setFalta(''); }} rol={rol} catalogo={catalogo} error={falta} />
        {elegidas !== null && !!m.llavesACargo?.length && <Aviso tipo="practica"><LlavesACargo miembro={m} /></Aviso>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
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
  const [elegidas, setElegidas] = useState<string[] | null>(null);
  const catalogo = useCatalogoPermisos();
  const sucursales = useSucursales().data?.filter((s) => s.activa) ?? [];
  const rol = roles.find((r) => r.id === f.rolId);
  // El dueño siempre ve todas; con una sola sucursal no hay nada que elegir.
  const conSucursales = sucursales.length > 1 && !rol?.esDueno;
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);

  const invitar = async (e: FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    if (conSucursales && elegidas && !elegidas.length) return setErrores({ sucursalIds: 'Marca al menos una sucursal' });
    setErrores({});
    try {
      await api.post('/usuarios', { ...f, ...(conSucursales ? { sucursalIds: elegidas } : {}) });
      setF(vacio);
      setElegidas(null);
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
      {conSucursales && <ElegirSucursales sucursales={sucursales} valor={elegidas} alCambiar={(ids) => { setElegidas(ids); setErrores({}); }} rol={rol} catalogo={catalogo} error={errores.sucursalIds} />}
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones">
        <button className="boton primario">Invitar</button>
      </div>
    </form>
  );
}
