import { type FormEvent, useState } from 'react';
import { PERMISOS_INTEGRACION } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import SelectorResponsable, { useResponsables } from './SelectorResponsable';
import { type Llave, nombreSistema, SISTEMAS } from './tipos';

const GRUPOS = [...new Set(PERMISOS_INTEGRACION.map((p) => p.grupo))];
const mismos = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Crea una llave o cambia una: qué puede hacer, quién responde por lo que escriba y desde dónde se usa. */
export default function FormLlave({ llave, alGuardar, alCancelar }: { llave?: Llave; alGuardar(l: Llave & { llave?: string }): void; alCancelar(): void }) {
  const { yo } = useAuth();
  const responsables = useResponsables();
  const [f, setF] = useState({ nombre: llave?.nombre ?? '', sistema: llave?.sistema ?? 'otro', ips: llave?.ipsPermitidas.join(', ') ?? '', limite: String(llave?.limitePorMinuto ?? 120) });
  const [permisos, setPermisos] = useState<string[]>(llave?.permisos ?? []);
  const [responsableId, setResponsableId] = useState(llave ? (llave.responsable?.id ?? '') : (yo?.usuario.id ?? ''));
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  // Nadie da con una llave lo que su propio rol no puede hacer.
  const mios = responsables.data?.find((p) => p.id === yo?.usuario.id)?.permisos ?? [];
  const alternar = (clave: string) => setPermisos(permisos.includes(clave) ? permisos.filter((p) => p !== clave) : [...permisos, clave]);

  const guardar = async (ev: FormEvent) => {
    ev.preventDefault();
    setErrores({});
    setError('');
    setOcupado(true);
    const datos = { nombre: f.nombre, ipsPermitidas: f.ips.split(/[\s,;]+/).filter(Boolean), limitePorMinuto: Number(f.limite) || 120 };
    try {
      const { data } = llave
        // Los permisos y el responsable van solo si cambiaron: así se puede renombrar una llave que hace más que uno.
        ? await api.patch<Llave>(`/integraciones/llaves/${llave.id}`, { ...datos, ...(mismos(permisos, llave.permisos) ? {} : { permisos }), ...(responsableId === llave.responsable?.id ? {} : { responsableId }) })
        : await api.post<Llave & { llave: string }>('/integraciones/llaves', { ...datos, sistema: f.sistema, permisos, responsableId });
      alGuardar(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      setOcupado(false);
    }
  };
  const errorDe = (campo: string) => Object.entries(errores).find(([k]) => k === campo || k.startsWith(`${campo}.`))?.[1];

  return (
    <form className="formulario" onSubmit={guardar}>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" autoFocus required minLength={2} maxLength={60} placeholder="Tienda en línea" valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} />
        {llave ? (
          <div className="campo"><span className="etiqueta">Sistema que la usa</span><strong className="valor-fijo">{nombreSistema(llave.sistema)}</strong></div>
        ) : (
          <div className="campo">
            <label htmlFor="sistema-llave">Sistema que la usará</label>
            <select id="sistema-llave" value={f.sistema} onChange={(e) => setF({ ...f, sistema: e.target.value as Llave['sistema'] })}>
              {SISTEMAS.map((s) => <option key={s.valor} value={s.valor}>{s.nombre}</option>)}
              <option value="otro">Otro</option>
            </select>
          </div>
        )}
      </div>
      <div className="campo">
        <span className="etiqueta" id="titulo-permisos">Qué puede hacer</span>
        <small className="campo-ayuda">Marca solo lo que ese sistema necesita. No puedes dar algo que tu rol no puede hacer.</small>
        <div className="grupos-permisos" role="group" aria-labelledby="titulo-permisos">
          {GRUPOS.map((g) => (
            <fieldset key={g} className="grupo-permisos">
              <legend>{g}</legend>
              {PERMISOS_INTEGRACION.filter((p) => p.grupo === g).map((p) => {
                const marcado = permisos.includes(p.clave);
                const puedeDarlo = mios.includes(p.clave);
                return (
                  <label key={p.clave} className={`casilla${puedeDarlo || marcado ? '' : ' deshabilitada'}`}>
                    <input type="checkbox" checked={marcado} disabled={!puedeDarlo && !marcado} onChange={() => alternar(p.clave)} />
                    <span>
                      {p.descripcion}{p.escribe && <> <span className="insignia practica">Cambia datos</span></>}
                      <small className="tenue integraciones-clave">{p.clave}{responsables.data && !puedeDarlo && ' · Tu rol no puede darlo'}</small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
        {errorDe('permisos') && <small className="campo-error" role="alert">{errorDe('permisos')}</small>}
      </div>
      <SelectorResponsable permisos={permisos} valor={responsableId} alCambiar={setResponsableId} error={errorDe('responsableId')} />
      {llave && <p className="tenue chico">Lo que la llave ya escribió sigue a nombre de quien respondía por ella entonces.</p>}
      <details className="seccion-plegable" open={!!errorDe('ipsPermitidas') || !!errorDe('limitePorMinuto') || undefined}>
        <summary>Límites de uso (opcional)</summary>
        <div className="rejilla-2">
          <Campo etiqueta="IP de origen permitidas" valor={f.ips} alCambiar={(ips) => setF({ ...f, ips })} error={errorDe('ipsPermitidas')} placeholder="200.1.2.3, 200.1.2.0/24" ayuda="Si la dejas vacía, se acepta desde cualquier IP." />
          <Campo etiqueta="Máximo de peticiones por minuto" inputMode="numeric" maxLength={5} valor={f.limite} alCambiar={(v) => setF({ ...f, limite: v.replace(/\D/g, '') })} error={errorDe('limitePorMinuto')} />
        </div>
      </details>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado || !permisos.length}>{ocupado ? 'Guardando…' : llave ? 'Guardar cambios' : 'Crear llave'}</button>
      </div>
    </form>
  );
}
