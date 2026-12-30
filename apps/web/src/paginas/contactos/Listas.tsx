import { type FormEvent, type ReactNode, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { type Contacto, type Direccion, MAX_CONTACTOS, MAX_DIRECCIONES, USOS_CONTACTO } from './tipos';

type ConClave<T> = T & { clave: string };

/** Una lista que se edita entera y se guarda de una vez (el PUT la reemplaza conservando los ids). */
function ListaEditable<T extends { id?: string }>({ ruta, campo, nuevo, maximo, que, vacia, soloLectura, limpiar, validar, children }: {
  ruta: string;
  campo: 'contactos' | 'direcciones';
  nuevo: T;
  maximo: number;
  que: string;
  vacia: string;
  soloLectura: boolean;
  limpiar(x: T): T;
  validar(xs: T[]): string;
  children(x: T, cambiar: (c: Partial<T>) => void, todos: (fn: (xs: T[]) => T[]) => void, i: number): ReactNode;
}) {
  const consulta = useQuery({ queryKey: [campo, ruta], queryFn: async () => (await api.get<T[]>(ruta)).data, gcTime: 0 });
  const qc = useQueryClient();
  const [filas, setFilas] = useState<ConClave<T>[] | null>(null);
  const [error, setError] = useState('');
  const [guardado, setGuardado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  if (!consulta.data) return <EstadoConsulta consulta={consulta} />;
  const lista = filas ?? consulta.data.map((x, i) => ({ ...x, clave: x.id ?? String(i) }));
  const editar = (fn: (xs: ConClave<T>[]) => ConClave<T>[]) => {
    setFilas(fn(lista));
    setGuardado(false);
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const datos = lista.map(({ clave: _, ...x }) => limpiar(x as unknown as T));
    const falla = validar(datos);
    setError(falla);
    if (falla) return;
    setOcupado(true);
    try {
      const { data } = await api.put<T[]>(ruta, { [campo]: datos });
      qc.setQueryData([campo, ruta], data);
      setFilas(null);
      setGuardado(true);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      <fieldset className="sin-borde" disabled={soloLectura || ocupado}>
        {lista.length === 0 && <p className="tenue">{vacia}</p>}
        {lista.map((x, i) => (
          <fieldset key={x.clave} className="grupo-permisos">
            <legend>{que} {i + 1}</legend>
            {children(x, (c) => editar((xs) => xs.map((y) => (y.clave === x.clave ? { ...y, ...c } : y))), (fn) => editar((xs) => fn(xs) as ConClave<T>[]), i)}
            {!soloLectura && <button type="button" className="boton fantasma chico" onClick={() => editar((xs) => xs.filter((y) => y.clave !== x.clave))}>Quitar {que.toLowerCase()} {i + 1}</button>}
          </fieldset>
        ))}
      </fieldset>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {guardado && <Aviso tipo="exito">Guardado.</Aviso>}
      {!soloLectura && (
        <div className="acciones">
          <button type="button" className="boton secundario" disabled={lista.length >= maximo || ocupado} onClick={() => editar((xs) => [...xs, { ...nuevo, clave: crypto.randomUUID() }])}>
            Agregar {que.toLowerCase()}
          </button>
          <button className="boton primario" disabled={ocupado || !filas}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
        </div>
      )}
    </form>
  );
}

const vacioNulo = (s: string | null) => s?.trim() || null;

export function ListaContactos({ de, id, soloLectura }: { de: 'clientes' | 'proveedores'; id: string; soloLectura: boolean }) {
  return (
    <ListaEditable<Contacto>
      ruta={`/${de}/${id}/contactos`} campo="contactos" que="Contacto" maximo={MAX_CONTACTOS} soloLectura={soloLectura}
      vacia="Todavía no hay contactos. Agrégalos para que los correos lleguen a quien corresponde."
      nuevo={{ nombre: '', cargo: null, correo: null, telefono: null, usos: [], activo: true }}
      limpiar={(c) => ({ ...c, nombre: c.nombre.trim(), cargo: vacioNulo(c.cargo), correo: vacioNulo(c.correo), telefono: vacioNulo(c.telefono) })}
      validar={(xs) => (xs.some((c) => !c.nombre) ? 'Cada contacto necesita un nombre.' : '')}
    >
      {(c, cambiar) => (
        <>
          <div className="rejilla-2">
            <Campo etiqueta="Nombre" required maxLength={80} valor={c.nombre} alCambiar={(nombre) => cambiar({ nombre })} />
            <Campo etiqueta="Cargo" maxLength={60} valor={c.cargo ?? ''} alCambiar={(cargo) => cambiar({ cargo })} />
            <Campo etiqueta="Correo" type="email" maxLength={80} valor={c.correo ?? ''} alCambiar={(correo) => cambiar({ correo })} />
            <Campo etiqueta="Teléfono" maxLength={40} valor={c.telefono ?? ''} alCambiar={(telefono) => cambiar({ telefono })} />
          </div>
          <div role="group" aria-label="Se usa para" className="acciones-linea">
            {USOS_CONTACTO.map((u) => (
              <label key={u.clave} className="casilla">
                <input type="checkbox" checked={c.usos.includes(u.clave)} onChange={(e) => cambiar({ usos: e.target.checked ? [...c.usos, u.clave] : c.usos.filter((x) => x !== u.clave) })} /> <span>{u.texto}</span>
              </label>
            ))}
            <label className="casilla"><input type="checkbox" checked={c.activo} onChange={(e) => cambiar({ activo: e.target.checked })} /> <span>Activo</span></label>
          </div>
        </>
      )}
    </ListaEditable>
  );
}

export function ListaDirecciones({ clienteId, soloLectura }: { clienteId: string; soloLectura: boolean }) {
  const contactos = useQuery({ queryKey: ['contactos', `/clientes/${clienteId}/contactos`], queryFn: async () => (await api.get<Contacto[]>(`/clientes/${clienteId}/contactos`)).data });
  return (
    <ListaEditable<Direccion>
      ruta={`/clientes/${clienteId}/direcciones`} campo="direcciones" que="Dirección" maximo={MAX_DIRECCIONES} soloLectura={soloLectura}
      vacia="Todavía no hay direcciones de despacho. La dirección de facturación es la de los datos."
      nuevo={{ nombre: '', direccion: '', comuna: null, ciudad: null, contactoId: null, indicaciones: null, principal: false, activa: true }}
      limpiar={(d) => ({ ...d, nombre: d.nombre.trim(), direccion: d.direccion.trim(), comuna: vacioNulo(d.comuna), ciudad: vacioNulo(d.ciudad), indicaciones: vacioNulo(d.indicaciones) })}
      validar={(xs) => (xs.some((d) => !d.nombre || !d.direccion) ? 'Cada dirección necesita un nombre y la dirección.' : '')}
    >
      {(d, cambiar, todos, i) => (
        <>
          <div className="rejilla-2">
            <Campo etiqueta="Nombre" placeholder="Obra Maipú" required maxLength={60} valor={d.nombre} alCambiar={(nombre) => cambiar({ nombre })} />
            <Campo etiqueta="Dirección" required maxLength={70} valor={d.direccion} alCambiar={(direccion) => cambiar({ direccion })} />
            <Campo etiqueta="Comuna" maxLength={20} valor={d.comuna ?? ''} alCambiar={(comuna) => cambiar({ comuna })} />
            <Campo etiqueta="Ciudad" maxLength={20} valor={d.ciudad ?? ''} alCambiar={(ciudad) => cambiar({ ciudad })} />
            <label className="campo">
              <span className="etiqueta">Quién recibe</span>
              <select value={d.contactoId ?? ''} onChange={(e) => cambiar({ contactoId: e.target.value || null })}>
                <option value="">Sin indicar</option>
                {contactos.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
              <small className="campo-ayuda">Sale de la pestaña Contactos.</small>
            </label>
            <Campo etiqueta="Horario o indicaciones" maxLength={300} valor={d.indicaciones ?? ''} alCambiar={(indicaciones) => cambiar({ indicaciones })} />
          </div>
          <div className="acciones-linea">
            {/* Una sola puede ser la principal. */}
            <label className="casilla"><input type="checkbox" checked={d.principal} onChange={(e) => todos((xs) => xs.map((x, j) => ({ ...x, principal: j === i && e.target.checked })))} /> <span>Principal</span></label>
            <label className="casilla"><input type="checkbox" checked={d.activa} onChange={(e) => cambiar({ activa: e.target.checked })} /> <span>Activa</span></label>
          </div>
        </>
      )}
    </ListaEditable>
  );
}
