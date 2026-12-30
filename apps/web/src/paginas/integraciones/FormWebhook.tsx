import { type FormEvent, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos, parsearMonto } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import type { Sucursal } from '../../tipos';
import { type EventoCatalogo, nombreEvento, type Suscripcion } from './tipos';

/** Crea un webhook o cambia uno: a dónde avisa, de qué y con qué filtros. */
export default function FormWebhook({ suscripcion: s, catalogo, alGuardar, alCancelar }: {
  suscripcion?: Suscripcion;
  catalogo: EventoCatalogo[];
  alGuardar(s: Suscripcion & { secreto?: string }): Promise<void>;
  alCancelar(): void;
}) {
  const [f, setF] = useState({ nombre: s?.nombre ?? '', url: s?.url ?? '', monto: s?.filtros.montoMinimo ? String(s.filtros.montoMinimo) : '' });
  const [eventos, setEventos] = useState<string[]>(s?.eventos ?? []);
  const [sucursalIds, setSucursalIds] = useState<string[]>(s?.filtros.sucursalIds ?? []);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const locales = (sucursales.data ?? []).filter((x) => x.activa || sucursalIds.includes(x.id));
  const grupos = [...new Set(catalogo.map((e) => e.grupo))];
  const elegidos = catalogo.filter((e) => eventos.includes(e.evento));
  const admite = (filtro: 'sucursal' | 'monto') => elegidos.some((e) => e.filtros.includes(filtro));
  // Con una sola sucursal no hay nada que elegir.
  const porSucursal = admite('sucursal') && (locales.length > 1 || sucursalIds.length > 0);
  const porMonto = admite('monto');
  const monto = f.monto.trim() ? parsearMonto(f.monto) : null;
  const marcar = (claves: string[], si: boolean) => setEventos(si ? [...new Set([...eventos, ...claves])] : eventos.filter((e) => !claves.includes(e)));

  const guardar = async (ev: FormEvent) => {
    ev.preventDefault();
    const fallas: Record<string, string> = {};
    if (!eventos.length) fallas.eventos = 'Elige al menos un aviso';
    if (porMonto && f.monto.trim() && !((monto ?? 0) > 0)) fallas['filtros.montoMinimo'] = 'Escribe el monto en pesos, por ejemplo 50.000, o déjalo vacío';
    setErrores(fallas);
    setError('');
    if (Object.keys(fallas).length) return;
    setOcupado(true);
    const cuerpo = {
      nombre: f.nombre.trim(), url: f.url.trim(), eventos,
      filtros: { ...(porSucursal && sucursalIds.length ? { sucursalIds } : {}), ...(porMonto && monto ? { montoMinimo: monto } : {}) },
    };
    try {
      const { data } = s
        ? await api.patch<Suscripcion>(`/integraciones/suscripciones/${s.id}`, cuerpo)
        : await api.post<Suscripcion & { secreto: string }>('/integraciones/suscripciones', cuerpo);
      await alGuardar(data);
    } catch (e) {
      setErrores(erroresDeCampos(e));
      setError(mensajeError(e));
      setOcupado(false);
    }
  };
  const errorDe = (campo: string) => Object.entries(errores).find(([k]) => k === campo || k.startsWith(`${campo}.`))?.[1];

  return (
    <form className="formulario" onSubmit={guardar}>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" autoFocus required maxLength={80} placeholder="Tienda en línea" valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} />
        <Campo etiqueta="Dirección que recibe los avisos" type="url" required maxLength={1000} autoCapitalize="none" spellCheck={false} placeholder="https://mitienda.cl/avisos" valor={f.url} alCambiar={(url) => setF({ ...f, url })} error={errores.url} ayuda="Debe empezar con https://" />
      </div>
      <div className="campo">
        <span className="etiqueta" id="titulo-eventos">De qué avisa</span>
        <div className="grupos-permisos" role="group" aria-labelledby="titulo-eventos">
          {grupos.map((g) => {
            const delGrupo = catalogo.filter((e) => e.grupo === g);
            const claves = delGrupo.map((e) => e.evento);
            const todos = claves.every((c) => eventos.includes(c));
            return (
              <fieldset key={g} className="grupo-permisos">
                <legend>{g}</legend>
                {delGrupo.map((e) => (
                  <label key={e.evento} className="casilla">
                    <input type="checkbox" checked={eventos.includes(e.evento)} onChange={(x) => marcar([e.evento], x.target.checked)} />
                    <span>{nombreEvento(e.evento)}<small className="tenue integraciones-clave">{e.descripcion} <code>{e.evento}</code></small></span>
                  </label>
                ))}
                {delGrupo.length > 1 && <button type="button" className="enlace-boton chico" onClick={() => marcar(claves, !todos)}>{todos ? 'Quitar todos' : 'Marcar todos'}<span className="visualmente-oculto"> los de {g}</span></button>}
              </fieldset>
            );
          })}
        </div>
        {errorDe('eventos') && <small className="campo-error" role="alert">{errorDe('eventos')}</small>}
      </div>
      {(porSucursal || porMonto) && (
        <fieldset className="grupo-permisos">
          <legend>Filtros (opcional)</legend>
          <p className="tenue chico">Valen solo para los avisos que llevan {[porSucursal && 'sucursal', porMonto && 'monto'].filter(Boolean).join(' o ')}. Los demás llegan siempre.</p>
          <div className="rejilla-2">
            {porSucursal && (
              <div className="campo" role="group" aria-labelledby="titulo-sucursales">
                <span className="etiqueta" id="titulo-sucursales">Solo de estas sucursales</span>
                {locales.map((x) => (
                  <label key={x.id} className="casilla">
                    <input type="checkbox" checked={sucursalIds.includes(x.id)} onChange={(e) => setSucursalIds(e.target.checked ? [...sucursalIds, x.id] : sucursalIds.filter((id) => id !== x.id))} />
                    <span>{x.nombre}</span>
                  </label>
                ))}
                {errorDe('filtros.sucursalIds') ? <small className="campo-error">{errorDe('filtros.sucursalIds')}</small> : <small className="campo-ayuda">Sin marcar: de todas.</small>}
              </div>
            )}
            {porMonto && (
              <Campo etiqueta="Solo desde este monto ($)" inputMode="numeric" placeholder="50.000" valor={f.monto} alCambiar={(v) => setF({ ...f, monto: v })} error={errorDe('filtros.montoMinimo')}
                ayuda={monto ? `Desde ${formatearPesos(monto)}` : 'Vacío: de cualquier monto.'} />
            )}
          </div>
        </fieldset>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : s ? 'Guardar cambios' : 'Crear webhook'}</button>
      </div>
    </form>
  );
}
