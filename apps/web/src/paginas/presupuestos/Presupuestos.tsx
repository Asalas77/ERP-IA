import { FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaHora } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { CONTROLES, ESTADOS_PRESUPUESTO, nombreControl, type ControlPresupuesto, type OrigenPresupuesto, type Presupuesto, type PresupuestoDetalle } from './tipos';

const anioActual = () => Number(hoy().slice(0, 4));

/** Presupuestos: las versiones de cada año, con su estado y control. Una por año queda vigente. */
export default function Presupuestos() {
  const { puede } = useAuth();
  const editable = puede('presupuestos.editar');
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const anioParam = Number(parametros.get('anio'));
  const anio = Number.isInteger(anioParam) && anioParam > 2000 ? anioParam : anioActual();
  const [nueva, setNueva] = useState(parametros.get('nueva') === '1');

  const lista = useQuery({
    queryKey: ['presupuestos', anio],
    queryFn: async () => (await api.get<Presupuesto[]>('/presupuestos', { params: { anio } })).data,
    placeholderData: keepPreviousData,
  });
  const anios = Array.from({ length: 5 }, (_, i) => anioActual() + 1 - i);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Presupuestos</h1>
          <p className="tenue">
            Lo que se espera vender y gastar cada mes, por cuenta y centro de costo. La versión vigente se compara con el real en{' '}
            <Link to={`/presupuestos/control?anio=${anio}`}>Real contra presupuesto</Link> y controla las órdenes de compra.
          </p>
        </div>
        {editable && !nueva && <button className="boton primario" onClick={() => setNueva(true)}><IconoMas tam={16} /> Nueva versión</button>}
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Año</span>
          <select value={anio} onChange={(e) => setParametros({ anio: e.target.value }, { replace: true })}>
            {!anios.includes(anio) && <option value={anio}>{anio}</option>}
            {anios.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {lista.data && lista.data.length === 0 && (
          <div className="vacio">
            <p className="tenue">No hay presupuestos para {anio}.</p>
            {editable && <button className="boton secundario" onClick={() => setNueva(true)}>Crear el presupuesto de {anio}</button>}
          </div>
        )}
        {lista.data && lista.data.length > 0 && (
          <table className="tabla">
            <thead><tr><th scope="col">Versión</th><th scope="col">Estado</th><th scope="col">Control</th><th scope="col" className="numero">Total anual</th><th scope="col" className="solo-escritorio">Aprobación</th></tr></thead>
            <tbody>
              {lista.data.map((p) => {
                const e = ESTADOS_PRESUPUESTO[p.estado] ?? { texto: p.estado, tono: 'neutra' as const };
                return (
                  <tr key={p.id} className="fila-enlace" onClick={() => navegar(`/presupuestos/${p.id}`)}>
                    <td>
                      <Link to={`/presupuestos/${p.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{p.nombre}</strong></Link>
                      <div className="tenue chico">Versión {p.version} · creada {fechaHora(p.creadoEn)}{p.creadoPor ? ` por ${p.creadoPor}` : ''}</div>
                    </td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    <td>{nombreControl(p.control)}{p.control !== 'ninguno' && p.toleranciaPct > 0 ? <span className="tenue chico"> · tolerancia {p.toleranciaPct} %</span> : null}</td>
                    <td className="numero">{formatearPesos(p.total)}</td>
                    <td className="solo-escritorio tenue chico">{p.aprobadoEn ? `${fechaHora(p.aprobadoEn)}${p.aprobadoPor ? ` · ${p.aprobadoPor}` : ''}` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {nueva && (
        <DialogoNueva
          anio={anio}
          versiones={lista.data ?? []}
          alCerrar={() => setNueva(false)}
          alCrear={(p) => navegar(`/presupuestos/${p.id}`)}
        />
      )}
    </div>
  );
}

/** Nueva versión: vacía, copia de otra versión o desde el real del año anterior con un ajuste en %. */
function DialogoNueva({ anio: anioInicial, versiones, alCerrar, alCrear }: { anio: number; versiones: Presupuesto[]; alCerrar(): void; alCrear(p: Presupuesto): void }) {
  const qc = useQueryClient();
  const [anio, setAnio] = useState(String(anioInicial));
  const [nombre, setNombre] = useState(versiones.length ? `Versión ${versiones.length + 1}` : 'Original');
  const [origen, setOrigen] = useState<OrigenPresupuesto>('real_anterior');
  const [desdeId, setDesdeId] = useState('');
  const [ajuste, setAjuste] = useState('0');
  const [control, setControl] = useState<ControlPresupuesto>('ninguno');
  const [tolerancia, setTolerancia] = useState('0');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  // Las versiones del año elegido, para copiar (si cambia el año, se piden las de ese año).
  const anioNum = Number(anio);
  const anioValido = Number.isInteger(anioNum) && anioNum >= 2000 && anioNum <= 2100;
  const otras = useQuery({
    queryKey: ['presupuestos', anioNum],
    queryFn: async () => (await api.get<Presupuesto[]>('/presupuestos', { params: { anio: anioNum } })).data,
    enabled: anioValido && origen === 'copia',
    initialData: anioNum === anioInicial ? versiones : undefined,
  });
  const copiables = otras.data ?? [];
  const desde = desdeId || copiables[0]?.id || '';

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!anioValido) return setError('Indica un año válido');
    if (!nombre.trim()) return setError('Ponle un nombre a la versión');
    if (origen === 'copia' && !desde) return setError('Elige la versión que se copia');
    const ajustePct = Number(ajuste.replace(',', '.'));
    const toleranciaPct = Number(tolerancia.replace(',', '.'));
    if (origen !== 'vacio' && (!Number.isFinite(ajustePct) || ajustePct < -100)) return setError('El ajuste debe ser un número mayor o igual a -100');
    if (!Number.isFinite(toleranciaPct) || toleranciaPct < 0) return setError('La tolerancia debe ser un número mayor o igual a cero');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<PresupuestoDetalle>('/presupuestos', {
        anio: anioNum,
        nombre: nombre.trim(),
        origen,
        desdePresupuestoId: origen === 'copia' ? desde : undefined,
        ajustePct: origen !== 'vacio' ? ajustePct : undefined,
        control,
        toleranciaPct,
      });
      await qc.invalidateQueries({ queryKey: ['presupuestos'] });
      alCrear(data);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva versión del presupuesto" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={crear}>
        <div className="rejilla-2">
          <Campo etiqueta="Año" type="number" min={2000} max={2100} valor={anio} alCambiar={setAnio} required />
          <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} maxLength={80} placeholder="Original, Reforecast junio…" required />
        </div>
        <fieldset className="grupo-opciones">
          <legend>Partir desde</legend>
          <label className="casilla">
            <input type="radio" name="origen" checked={origen === 'real_anterior'} onChange={() => setOrigen('real_anterior')} />
            <span>El real de {anioValido ? anioNum - 1 : 'el año anterior'}, con un ajuste</span>
          </label>
          <label className="casilla">
            <input type="radio" name="origen" checked={origen === 'copia'} onChange={() => setOrigen('copia')} />
            <span>Una copia de otra versión</span>
          </label>
          <label className="casilla">
            <input type="radio" name="origen" checked={origen === 'vacio'} onChange={() => setOrigen('vacio')} />
            <span>Vacío</span>
          </label>
        </fieldset>
        {origen !== 'vacio' && (
          <Campo
            etiqueta={origen === 'copia' ? 'Ajuste sobre la versión copiada (%)' : 'Ajuste sobre el real (%)'}
            inputMode="decimal"
            valor={ajuste}
            alCambiar={setAjuste}
            ayuda={`Por ejemplo, 5 sube todo un 5 % y −3 lo baja un 3 %.${origen === 'real_anterior' ? ' Solo se toman las cuentas de resultados del libro tributario, redondeadas al peso.' : ''}`}
          />
        )}
        {origen === 'copia' && (
          <label className="campo">
            <span className="etiqueta">Versión que se copia</span>
            {otras.isLoading ? (
              <span className="tenue chico">Cargando las versiones…</span>
            ) : copiables.length === 0 ? (
              <span className="tenue chico">No hay versiones de {anio} para copiar.</span>
            ) : (
              <select value={desde} onChange={(e) => setDesdeId(e.target.value)}>
                {copiables.map((p) => <option key={p.id} value={p.id}>{p.nombre} (versión {p.version}, {ESTADOS_PRESUPUESTO[p.estado]?.texto.toLowerCase() ?? p.estado})</option>)}
              </select>
            )}
          </label>
        )}
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Control de las órdenes de compra</span>
            <select value={control} onChange={(e) => setControl(e.target.value as ControlPresupuesto)}>
              {CONTROLES.map((c) => <option key={c.valor} value={c.valor}>{c.texto}</option>)}
            </select>
            <small className="campo-ayuda">{CONTROLES.find((c) => c.valor === control)?.ayuda}</small>
          </label>
          <Campo
            etiqueta="Tolerancia (%)"
            inputMode="decimal"
            valor={tolerancia}
            alCambiar={setTolerancia}
            disabled={control === 'ninguno'}
            ayuda="Cuánto puede pasarse una cuenta sobre su presupuesto antes de advertir o bloquear."
          />
        </div>
        <p className="tenue chico">La versión queda en borrador: se edita y después se aprueba como vigente.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Creando…' : 'Crear versión'}</button>
        </div>
      </form>
    </Modal>
  );
}
