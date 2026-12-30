import { type FormEvent, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import { useSucursales } from '../../sucursales';
import type { Miembro, Rol } from '../../tipos';
import { consultaFlujos, refrescarAprobaciones } from '../aprobaciones/consultas';
import { CLAVES_TIPO, type Flujo, type TipoAprobacion, TIPOS_APROBACION } from '../aprobaciones/tipos';

const MAXIMO_ETAPAS = 5;
type Etapa = Flujo['etapas'][number];

/** Las personas y los roles que pueden aprobar. Solo los ve quien administra usuarios. */
function useEquipo() {
  const { puede } = useAuth();
  const enabled = puede('usuarios.gestionar');
  const personas = useQuery({ queryKey: ['usuarios'], queryFn: async () => (await api.get<Miembro[]>('/usuarios')).data, enabled });
  const roles = useQuery({ queryKey: ['roles'], queryFn: async () => (await api.get<Rol[]>('/roles')).data, enabled });
  return { puedeElegir: enabled, personas: personas.data ?? [], roles: roles.data ?? [], listo: !!personas.data && !!roles.data, error: personas.error ?? roles.error };
}
type Equipo = ReturnType<typeof useEquipo>;

/** Quiénes pueden aprobar hoy una etapa: activas, por su rol o elegidas una a una. */
const aprobadoresDe = (e: Pick<Etapa, 'roles' | 'usuarios'>, equipo: Equipo) => equipo.personas.filter((p) => p.activa && (e.roles.includes(p.rol.id) || e.usuarios.includes(p.id)));

const enumerar = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} o ${xs[xs.length - 1]}`);

/** «Desde $500.000 · solo en Centro». */
function condicionesEnTexto(f: Flujo, nombreSucursal: (id: string) => string): string {
  const { montoDesde, sucursalIds, descuentoDesde } = f.condiciones;
  return [
    montoDesde ? `desde ${formatearPesos(montoDesde)}` : 'cualquier monto',
    f.tipo === 'pedido' && descuentoDesde ? `con descuento desde ${descuentoDesde.toLocaleString('es-CL')} %` : '',
    sucursalIds?.length ? `solo en ${sucursalIds.map(nombreSucursal).join(', ')}` : '',
  ].filter(Boolean).join(' · ').replace(/^./, (c) => c.toUpperCase());
}

/** /configuracion/aprobaciones: qué operaciones necesitan el visto bueno de otras personas, de quiénes y en qué orden. */
export default function ConfigAprobaciones() {
  const flujos = useQuery(consultaFlujos);
  const equipo = useEquipo();
  const sucursales = useSucursales();
  const [editando, setEditando] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState('');
  const botonNueva = useRef<HTMLButtonElement>(null);
  const cerrar = (texto = '') => {
    setEditando(null);
    setMensaje(texto);
    setTimeout(() => botonNueva.current?.focus());
  };
  const nombreSucursal = (id: string) => sucursales.data?.find((s) => s.id === id)?.nombre ?? 'otra sucursal';

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Reglas de aprobación</h1>
          <p className="tenue">Decide qué compras, pedidos, pagos y movimientos de stock necesitan el visto bueno de otras personas antes de hacerse. Lo que no calza con ninguna regla sigue como siempre.</p>
        </div>
        {editando === null && equipo.puedeElegir && <button ref={botonNueva} type="button" className="boton primario" onClick={() => { setMensaje(''); setEditando('nueva'); }}><IconoMas tam={16} /> Nueva regla</button>}
      </header>
      {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}
      {!equipo.puedeElegir && <Aviso tipo="practica">Para crear o cambiar reglas hay que elegir quién aprueba, y eso necesita también el permiso «Administrar usuarios y roles». Pídeselo al dueño de la empresa.</Aviso>}
      {equipo.error && <Aviso tipo="error">No pudimos cargar a tu equipo. {mensajeError(equipo.error)}</Aviso>}
      {editando === 'nueva' && <FormFlujo equipo={equipo} alGuardar={() => cerrar('Regla creada. Vale desde ahora.')} alCancelar={() => cerrar()} />}
      {flujos.error ? (
        <Aviso tipo="error">{mensajeError(flujos.error)} <button type="button" className="enlace-boton" onClick={() => void flujos.refetch()}>Reintentar</button></Aviso>
      ) : !flujos.data ? <p className="tenue" role="status">Cargando…</p> : flujos.data.length === 0 && editando === null ? (
        <section className="tarjeta"><p className="vacio tenue">Todavía no hay reglas. Crea una, por ejemplo, para que los pagos de más de un millón los apruebe el dueño.</p></section>
      ) : flujos.data.map((f) => (editando === f.id
        ? <FormFlujo key={f.id} flujo={f} equipo={equipo} alGuardar={() => cerrar('Cambios guardados. Valen para las solicitudes nuevas: las que ya están en curso siguen con sus etapas.')} alCancelar={() => cerrar()} />
        : <TarjetaFlujo key={f.id} flujo={f} equipo={equipo} nombreSucursal={nombreSucursal} alEditar={() => { setMensaje(''); setEditando(f.id); }} />))}
      {(flujos.data?.length ?? 0) > 1 && <p className="tenue chico">Si una operación calza con varias reglas, vale la de monto más alto.</p>}
    </div>
  );
}

const cuerpoDe = ({ id: _id, ...f }: Flujo) => f;

function TarjetaFlujo({ flujo: f, equipo, nombreSucursal, alEditar }: { flujo: Flujo; equipo: Equipo; nombreSucursal(id: string): string; alEditar(): void }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const hacer = async (accion: () => Promise<unknown>) => {
    setError('');
    setOcupado(true);
    try {
      await accion();
      await refrescarAprobaciones(qc);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };
  const eliminar = async () => {
    if (await confirmar({ titulo: `¿Eliminar la regla «${f.nombre}»?`, detalle: 'Las solicitudes que ya están en curso siguen hasta terminar.', accion: 'Eliminar regla', peligro: true })) await hacer(() => api.delete(`/aprobaciones/flujos/${f.id}`));
  };
  const quienes = (e: Etapa) => {
    if (!equipo.listo) return '';
    return enumerar([...e.roles.map((id) => `quien tenga el rol ${equipo.roles.find((r) => r.id === id)?.nombre ?? 'eliminado'}`), ...e.usuarios.map((id) => equipo.personas.find((p) => p.id === id)?.nombre ?? 'alguien que ya no está')]);
  };
  // Alguien dejó la empresa o cambió de rol después de crear la regla: lo que calce quedaría sin poder aprobarse.
  const cortas = equipo.listo && f.activo ? f.etapas.filter((e) => aprobadoresDe(e, equipo).length < e.minimo) : [];

  return (
    <section className={`tarjeta${f.activo ? '' : ' inactiva'}`} aria-label={`Regla ${f.nombre}`}>
      <div className="tarjeta-encabezado">
        <div>
          <h2>{f.nombre} {!f.activo && <span className="insignia neutra">Pausada</span>}</h2>
          <p className="tenue">{TIPOS_APROBACION[f.tipo].nombre} · {condicionesEnTexto(f, nombreSucursal)}</p>
        </div>
      </div>
      <ol className="regla-etapas">
        {f.etapas.map((e, i) => <li key={i}><strong>{e.nombre}</strong><span className="tenue">{quienes(e) && ` · ${quienes(e)}`}{e.minimo > 1 && ` · ${e.minimo} aprobaciones`}</span></li>)}
      </ol>
      {f.duenoSeAprueba && <p className="tenue chico">El dueño puede aprobar lo que él mismo pide.</p>}
      {cortas.length > 0 && <Aviso tipo="error">En {cortas.map((e) => `«${e.nombre}»`).join(' y ')} ya no hay suficientes personas activas para aprobar. Edita la regla, o lo que calce con ella quedará detenido.</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones-tarjeta">
        {equipo.puedeElegir && <button type="button" className="boton secundario chico" disabled={ocupado || !equipo.listo} onClick={alEditar}>Editar</button>}
        <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => void hacer(() => api.put(`/aprobaciones/flujos/${f.id}`, { ...cuerpoDe(f), activo: !f.activo }))}>{f.activo ? 'Pausar' : 'Reanudar'}</button>
        <button type="button" className="boton fantasma chico peligro" disabled={ocupado} onClick={() => void eliminar()}>Eliminar</button>
      </div>
    </section>
  );
}

const etapaNueva = (n: number): Etapa => ({ nombre: n ? `Etapa ${n + 1}` : 'Aprobación', roles: [], usuarios: [], minimo: 1 });
const conClave = (e: Etapa) => ({ ...e, clave: crypto.randomUUID() });
/** «1.500.000» → 1500000; vacío → undefined. */
const leerMonto = (t: string) => Number(t.replace(/\D/g, '')) || undefined;
const escribirMonto = (n: number | undefined) => (n ? n.toLocaleString('es-CL') : '');
const leerPorcentaje = (t: string) => (t.trim() ? Number(t.trim().replace(',', '.')) : undefined);

function FormFlujo({ flujo, equipo, alGuardar, alCancelar }: { flujo?: Flujo; equipo: Equipo; alGuardar(): void; alCancelar(): void }) {
  const qc = useQueryClient();
  const id = useId();
  const sucursales = useSucursales();
  const [nombre, setNombre] = useState(flujo?.nombre ?? '');
  const [tipo, setTipo] = useState<TipoAprobacion>(flujo?.tipo ?? 'orden_compra');
  const [monto, setMonto] = useState(escribirMonto(flujo?.condiciones.montoDesde));
  const [descuento, setDescuento] = useState(flujo?.condiciones.descuentoDesde?.toLocaleString('es-CL') ?? '');
  const [sucursalIds, setSucursalIds] = useState<string[]>(flujo?.condiciones.sucursalIds ?? []);
  const [etapas, setEtapas] = useState(() => (flujo?.etapas ?? [etapaNueva(0)]).map(conClave));
  const [duenoSeAprueba, setDuenoSeAprueba] = useState(flujo?.duenoSeAprueba ?? false);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const locales = sucursales.data?.filter((s) => s.activa || sucursalIds.includes(s.id)) ?? [];
  const cambiar = (i: number, cambios: Partial<Etapa>) => setEtapas((xs) => xs.map((e, j) => (j === i ? { ...e, ...cambios } : e)));
  const mover = (i: number, hacia: number) => setEtapas((xs) => {
    const copia = [...xs];
    [copia[i], copia[hacia]] = [copia[hacia], copia[i]];
    return copia;
  });

  const guardar = async (ev: FormEvent) => {
    ev.preventDefault();
    const descuentoDesde = tipo === 'pedido' ? leerPorcentaje(descuento) : undefined;
    const locales: Record<string, string> = {};
    if (descuentoDesde !== undefined && !(descuentoDesde > 0 && descuentoDesde <= 100)) locales.descuento = 'Escribe un porcentaje entre 0 y 100';
    etapas.forEach((e, i) => {
      const n = aprobadoresDe(e, equipo).length;
      if (!e.roles.length && !e.usuarios.length) locales[`etapa.${i}`] = 'Marca al menos un rol o una persona';
      else if (n < e.minimo) locales[`etapa.${i}`] = n ? `Pide ${plural(e.minimo, 'aprobación', 'aprobaciones')} y hoy solo ${n === 1 ? 'puede aprobar 1 persona' : `pueden aprobar ${n} personas`}` : 'Hoy ninguna persona activa puede aprobar aquí';
    });
    setErrores(locales);
    if (Object.keys(locales).length) return setError('Revisa lo que está marcado');
    setError('');
    setOcupado(true);
    const cuerpo: Omit<Flujo, 'id'> = {
      nombre: nombre.trim(), tipo, activo: flujo?.activo ?? true, duenoSeAprueba,
      condiciones: { ...(leerMonto(monto) ? { montoDesde: leerMonto(monto) } : {}), ...(sucursalIds.length ? { sucursalIds } : {}), ...(descuentoDesde ? { descuentoDesde } : {}) },
      etapas: etapas.map((e) => ({ nombre: e.nombre.trim(), roles: e.roles, usuarios: e.usuarios, minimo: e.minimo })),
    };
    try {
      if (flujo) await api.put(`/aprobaciones/flujos/${flujo.id}`, cuerpo);
      else await api.post('/aprobaciones/flujos', cuerpo);
      await refrescarAprobaciones(qc);
      alGuardar();
    } catch (err) {
      setErrores(Object.fromEntries(Object.entries(erroresDeCampos(err)).map(([k, v]) => [k.replace(/^etapas\.(\d+).*$/, 'etapa.$1').replace(/^condiciones\.descuentoDesde$/, 'descuento').replace(/^condiciones\.montoDesde$/, 'monto'), v])));
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta form-regla" onSubmit={guardar}>
      <h2>{flujo ? `Editar ${flujo.nombre}` : 'Nueva regla de aprobación'}</h2>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" autoFocus required minLength={2} maxLength={80} valor={nombre} alCambiar={setNombre} error={errores.nombre} placeholder="Pagos grandes" />
        <div className="campo">
          <label htmlFor={`${id}-tipo`}>Qué se aprueba</label>
          <select id={`${id}-tipo`} value={tipo} onChange={(e) => setTipo(e.target.value as TipoAprobacion)} aria-describedby={`${id}-cuando`}>
            {CLAVES_TIPO.map((k) => <option key={k} value={k}>{TIPOS_APROBACION[k].nombre}</option>)}
          </select>
          <small id={`${id}-cuando`} className="campo-ayuda">{TIPOS_APROBACION[tipo].cuando}.</small>
        </div>
        <Campo
          etiqueta={`${TIPOS_APROBACION[tipo].monto} desde`} inputMode="numeric" valor={monto} alCambiar={(v) => setMonto(escribirMonto(leerMonto(v)))} error={errores.monto} placeholder="Cualquier monto"
          ayuda={tipo === 'movimiento_stock' ? 'En pesos, según el costo promedio. Vacío: cualquier monto.' : 'En pesos. Vacío: cualquier monto.'}
        />
        {tipo === 'pedido' && <Campo etiqueta="Descuento desde (%)" inputMode="decimal" maxLength={6} valor={descuento} alCambiar={setDescuento} error={errores.descuento} ayuda="Pedidos con este descuento o más. Vacío: con cualquier descuento o sin él." />}
      </div>
      {(locales.length > 1 || sucursalIds.length > 0) && (
        <fieldset className="sin-borde">
          <legend className="etiqueta">Sucursales</legend>
          <div className="precios-casillas">
            {locales.map((s) => (
              <label key={s.id} className="casilla">
                <input type="checkbox" checked={sucursalIds.includes(s.id)} onChange={(e) => setSucursalIds(e.target.checked ? [...sucursalIds, s.id] : sucursalIds.filter((x) => x !== s.id))} />
                <span>{s.nombre}</span>
              </label>
            ))}
          </div>
          <small className="campo-ayuda">Sin marcar: en todas.</small>
        </fieldset>
      )}
      {monto && tipo === 'pedido' && descuento && <p className="tenue chico">Se pide aprobación solo si se cumplen el monto y el descuento a la vez. Para pedirla con cualquiera de los dos, crea dos reglas.</p>}

      <h3>Quién aprueba</h3>
      <p className="tenue">Las etapas van en orden: la segunda se avisa cuando la primera está completa. Nadie aprueba lo que él mismo pide.</p>
      {etapas.map((e, i) => (
        <EditorEtapa
          key={e.clave} etapa={e} numero={i + 1} total={etapas.length} equipo={equipo} error={errores[`etapa.${i}`]} alCambiar={(c) => cambiar(i, c)}
          alMover={(paso) => mover(i, i + paso)} alQuitar={() => setEtapas((xs) => xs.filter((_, j) => j !== i))}
        />
      ))}
      {etapas.length < MAXIMO_ETAPAS && <div><button type="button" className="boton secundario chico" onClick={() => setEtapas([...etapas, conClave(etapaNueva(etapas.length))])}><IconoMas tam={14} /> Agregar etapa</button></div>}
      <label className="casilla">
        <input type="checkbox" checked={duenoSeAprueba} onChange={(e) => setDuenoSeAprueba(e.target.checked)} />
        <span>El dueño puede aprobar lo que él mismo pide<small className="campo-ayuda linea-dialogo">Sirve si es la única persona que aprueba. Queda registrado.</small></span>
      </label>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado || !equipo.listo}>{ocupado ? 'Guardando…' : flujo ? 'Guardar cambios' : 'Crear regla'}</button>
      </div>
    </form>
  );
}

function EditorEtapa({ etapa: e, numero, total, equipo, error, alCambiar, alMover, alQuitar }: {
  etapa: Etapa;
  numero: number;
  total: number;
  equipo: Equipo;
  error?: string;
  alCambiar(cambios: Partial<Etapa>): void;
  alMover(paso: 1 | -1): void;
  alQuitar(): void;
}) {
  const id = useId();
  const pueden = aprobadoresDe(e, equipo);
  const alternar = (clave: 'roles' | 'usuarios', valor: string) => alCambiar({ [clave]: e[clave].includes(valor) ? e[clave].filter((x) => x !== valor) : [...e[clave], valor] });
  const personas = equipo.personas.filter((p) => p.activa || e.usuarios.includes(p.id));
  return (
    <fieldset className="grupo-permisos editor-etapa" aria-describedby={`${id}-cuantos`}>
      <legend>Etapa {numero}</legend>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre de la etapa" required maxLength={60} valor={e.nombre} alCambiar={(nombre) => alCambiar({ nombre })} />
        <Campo etiqueta="Cuántas aprobaciones necesita" type="number" min={1} max={20} step={1} required valor={String(e.minimo || '')} alCambiar={(v) => alCambiar({ minimo: Math.max(0, Math.floor(Number(v) || 0)) })} />
      </div>
      <div className="editor-etapa-quienes">
        <div role="group" aria-labelledby={`${id}-roles`}>
          <span className="etiqueta" id={`${id}-roles`}>Quien tenga el rol</span>
          {equipo.roles.map((r) => <label key={r.id} className="casilla"><input type="checkbox" checked={e.roles.includes(r.id)} onChange={() => alternar('roles', r.id)} /> <span>{r.nombre} <span className="tenue chico">({plural(equipo.personas.filter((p) => p.activa && p.rol.id === r.id).length, 'persona')})</span></span></label>)}
        </div>
        <div role="group" aria-labelledby={`${id}-personas`}>
          <span className="etiqueta" id={`${id}-personas`}>O estas personas</span>
          {personas.map((p) => <label key={p.id} className="casilla"><input type="checkbox" checked={e.usuarios.includes(p.id)} onChange={() => alternar('usuarios', p.id)} /> <span>{p.nombre} <span className="tenue chico">({p.activa ? p.rol.nombre : 'sin acceso'})</span></span></label>)}
        </div>
      </div>
      <small id={`${id}-cuantos`} className={error ? 'campo-error' : 'campo-ayuda'} role={error ? 'alert' : undefined}>
        {error ?? (pueden.length ? `Hoy ${pueden.length === 1 ? 'puede' : 'pueden'} aprobar: ${pueden.map((p) => p.nombre).join(', ')}.${pueden.length !== e.minimo ? '' : pueden.length === 1 ? ' Si es ella quien pide, nadie podrá aprobarlo: conviene sumar a alguien más.' : ' Si una de ellas es quien pide, no alcanzarán: conviene sumar a alguien más.'}` : 'Marca al menos un rol o una persona.')}
      </small>
      {total > 1 && (
        <div className="acciones-tarjeta">
          <button type="button" className="boton fantasma chico" disabled={numero === 1} aria-label={`Subir la etapa ${numero}`} onClick={() => alMover(-1)}>Subir</button>
          <button type="button" className="boton fantasma chico" disabled={numero === total} aria-label={`Bajar la etapa ${numero}`} onClick={() => alMover(1)}>Bajar</button>
          <button type="button" className="boton fantasma chico peligro" aria-label={`Quitar la etapa ${numero}`} onClick={alQuitar}>Quitar</button>
        </div>
      )}
    </fieldset>
  );
}
