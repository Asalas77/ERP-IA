import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, FichaRecargada, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import { useParametros } from '../../parametros';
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
      {catalogo.data?.some((p) => p.alcance) && (
        <p className="tenue chico">Los permisos marcados con <InsigniaEmpresa /> valen para toda la empresa: no los tiene quien está limitado a algunas sucursales, aunque su rol los incluya.</p>
      )}
      {roles.data?.map((r) => <TarjetaRol key={r.id} rol={r} catalogo={catalogo.data ?? []} />)}
    </div>
  );
}

const InsigniaEmpresa = () => <span className="insignia neutra insignia-empresa">Empresa</span>;

/** El rol Dueño no se edita, pero un dueño sí puede exigirse el segundo factor. */
function ExigirAlDueno({ rol }: { rol: Rol }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const { segundoFactorGraciaDias: dias } = useParametros();
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const exige = !!rol.exigeSegundoFactor;
  const cambiar = async () => {
    if (!exige && !(await confirmar({ titulo: '¿Exigir segundo factor a los dueños?', detalle: `Tú también tendrás que activarlo: ${textoPlazo(dias)}`, accion: 'Exigir segundo factor' }))) return;
    setError('');
    setOcupado(true);
    try {
      await api.patch(`/roles/${rol.id}`, { exigeSegundoFactor: !exige }, { headers: rol.version ? { 'If-Match': rol.version } : {} });
      await Promise.all([qc.invalidateQueries({ queryKey: ['roles'] }), qc.invalidateQueries({ queryKey: ['segundo-factor'] })]);
    } catch (err) {
      setError(mensajeError(err));
      void qc.invalidateQueries({ queryKey: ['roles'] });
    } finally {
      setOcupado(false);
    }
  };
  return (
    <>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones"><button type="button" className="boton secundario chico" disabled={ocupado} onClick={() => void cambiar()}>{exige ? 'Dejar de exigir segundo factor' : 'Exigir segundo factor'}</button></div>
    </>
  );
}

const textoPlazo = (dias: number) => (dias > 0 ? `quien no lo tenga activo tiene ${plural(dias, 'día')} para hacerlo; después no podrá usar la app hasta activarlo.` : 'quien no lo tenga activo no podrá usar la app hasta activarlo.');

function TarjetaRol({ rol, catalogo }: { rol: Rol; catalogo: PermisoCatalogo[] }) {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const [error, setError] = useState('');
  const descartar = async (por: AvisoFicha) => {
    await qc.invalidateQueries({ queryKey: ['roles'] });
    rehacer(por);
  };

  const eliminar = async () => {
    if (!(await confirmar({ titulo: `¿Eliminar el rol ${rol.nombre}?`, detalle: 'No se puede deshacer.', accion: 'Eliminar rol', peligro: true }))) return;
    try {
      await api.delete(`/roles/${rol.id}`);
      await qc.invalidateQueries({ queryKey: ['roles'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  if (editando) return <EditorRol key={vuelta} rol={rol} catalogo={catalogo} aviso={aviso} alDescartar={descartar} alTerminar={() => { setEditando(false); rehacer(null); }} />;
  const suyos = catalogo.filter((p) => rol.permisos.includes(p.clave));

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>
            {rol.nombre} {rol.esDueno && <span className="insignia exito">Todos los permisos</span>} {rol.exigeSegundoFactor && <span className="insignia neutra">Exige segundo factor</span>}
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
          {suyos.length ? suyos.map((p) => <li key={p.clave}>{p.descripcion}{p.alcance === 'empresa' && <> <InsigniaEmpresa /></>}</li>) : <li className="tenue">Sin permisos</li>}
        </ul>
      )}
      {rol.esDueno && yo?.rol.esDueno && <ExigirAlDueno rol={rol} />}
    </section>
  );
}

function EditorRol({ rol, catalogo, aviso, alDescartar, alTerminar }: { rol?: Rol; catalogo: PermisoCatalogo[]; aviso?: AvisoFicha | null; alDescartar?(por: AvisoFicha): Promise<void>; alTerminar(): void }) {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const guardarFicha = useGuardarFicha();
  // El rol con que se llenó el editor; la lista puede actualizarse mientras tanto.
  const [abierto] = useState(rol);
  const [ocupado, setOcupado] = useState(false);
  const [nombre, setNombre] = useState(rol?.nombre ?? '');
  const [elegidos, setElegidos] = useState<Set<string>>(new Set(rol?.permisos ?? []));
  const [exigeSegundoFactor, setExige] = useState(!!rol?.exigeSegundoFactor);
  const { segundoFactorGraciaDias } = useParametros();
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
    const cuerpo = { nombre, permisos: [...elegidos], exigeSegundoFactor };
    setOcupado(true);
    try {
      if (rol) {
        const r = await guardarFicha<Rol>({
          que: 'este rol', metodo: 'patch', ruta: `/roles/${rol.id}`, cuerpo, abierta: abierto!,
          campos: [
            { dato: 'Nombre', en: (x) => x.nombre, mio: nombre, claves: ['nombre'] },
            { dato: 'Exigir segundo factor', en: (x) => !!x.exigeSegundoFactor, mio: exigeSegundoFactor, claves: ['exigeSegundoFactor'] },
            { dato: 'Permisos', en: (x) => x.permisos, mio: cuerpo.permisos, claves: ['permisos'], conjunto: { nombre: (c) => catalogo.find((p) => p.clave === c)?.descripcion ?? String(c) } },
          ],
        });
        if (r.fin === 'pendiente') return;
        if (r.fin === 'descartada') return await alDescartar?.(r.aviso);
      } else await api.post('/roles', cuerpo);
      await qc.invalidateQueries({ queryKey: ['roles'] });
      void qc.invalidateQueries({ queryKey: ['segundo-factor'] });
      alTerminar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta" onSubmit={guardar}>
      <h2>{rol ? `Editar ${rol.nombre}` : 'Nuevo rol'}</h2>
      {aviso && <FichaRecargada aviso={aviso} />}
      <Campo etiqueta="Nombre del rol" required minLength={2} maxLength={60} valor={nombre} alCambiar={setNombre} placeholder="Administrativo" />
      <label className="casilla">
        <input type="checkbox" checked={exigeSegundoFactor} onChange={(e) => setExige(e.target.checked)} />
        <span>Exigir segundo factor<small className="campo-ayuda linea-dialogo">Al entrar escriben un código de su celular, además de su contraseña. Al exigirlo, {textoPlazo(segundoFactorGraciaDias)}</small></span>
      </label>
      <div className="grupos-permisos">
        {grupos.map((g) => (
          <fieldset key={g} className="grupo-permisos">
            <legend>{g}</legend>
            {catalogo
              .filter((p) => p.grupo === g)
              .map((p) => (
                <label key={p.clave} className={`casilla${propios.has(p.clave) ? '' : ' deshabilitada'}`} title={propios.has(p.clave) ? undefined : 'No tienes este permiso, así que no puedes darlo'}>
                  <input type="checkbox" checked={elegidos.has(p.clave)} disabled={!propios.has(p.clave)} onChange={() => alternar(p.clave)} />
                  <span>{p.descripcion}{p.alcance === 'empresa' && <> <InsigniaEmpresa /></>}</span>
                </label>
              ))}
          </fieldset>
        ))}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar rol'}</button>
      </div>
    </form>
  );
}
