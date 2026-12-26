import { FormEvent, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaHora, plural } from '../../formato';
import { SelectorCuenta, useCentrosCosto } from '../contabilidad/comun';
import { MESES, type Cuenta } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import {
  claveFila,
  CONTROLES,
  ESTADOS_PRESUPUESTO,
  leerCelda,
  MESES_CORTOS,
  nombreControl,
  repartirEn12,
  TEXTO_TIPO,
  TIPOS_PRESUPUESTABLES,
  type CentroPresupuesto,
  type ControlPresupuesto,
  type CuentaPresupuesto,
  type FilaPresupuesto,
  type Presupuesto as TipoPresupuesto,
  type PresupuestoDetalle,
  type ResultadoImportacionPresupuesto,
  type TipoCuentaPresupuesto,
} from './tipos';

/** Fila de la grilla mientras se edita: los meses como texto, tal como se escriben. */
interface FilaEdicion {
  clave: string;
  cuenta: CuentaPresupuesto;
  centroCosto: CentroPresupuesto | null;
  meses: string[];
}

const texto = (n: number) => (n ? n.toLocaleString('es-CL') : '');
const aEdicion = (f: FilaPresupuesto): FilaEdicion => ({
  clave: claveFila(f.cuenta.id, f.centroCosto?.id),
  cuenta: f.cuenta,
  centroCosto: f.centroCosto,
  meses: f.meses.map(texto),
});
const valores = (f: FilaEdicion) => f.meses.map((m) => leerCelda(m));
const suma = (ns: number[]) => ns.reduce((t, n) => t + (Number.isFinite(n) ? n : 0), 0);
const ordenar = (filas: FilaEdicion[]) =>
  [...filas].sort((a, b) => a.cuenta.codigo.localeCompare(b.cuenta.codigo, 'es', { numeric: true }) || (a.centroCosto?.codigo ?? '').localeCompare(b.centroCosto?.codigo ?? ''));

/** Solo cuentas de resultados o de activo se presupuestan (pasivo y patrimonio no). */
const presupuestable = (c: Cuenta) => (TIPOS_PRESUPUESTABLES as string[]).includes(c.tipo);

/**
 * Editor de una versión: grilla de cuentas y centros de costo por mes. En borrador se edita (Tab avanza por la fila,
 * Enter baja a la fila siguiente), se reparte un total en 12, se pega desde Excel y se aprueba como vigente.
 */
export default function Presupuesto() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const consulta = useQuery({ queryKey: ['presupuesto', id], queryFn: async () => (await api.get<PresupuestoDetalle>(`/presupuestos/${id}`)).data });
  const p = consulta.data;
  const editable = !!p && p.estado === 'borrador' && puede('presupuestos.editar');

  const [filas, setFilas] = useState<FilaEdicion[]>([]);
  const [sucio, setSucio] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [agregando, setAgregando] = useState(false);
  const [repartiendo, setRepartiendo] = useState<FilaEdicion | null>(null);
  const [dialogo, setDialogo] = useState<'' | 'pegar' | 'aprobar' | 'eliminar'>('');

  // Al cargar (o recargar después de guardar) se copia la grilla del servidor, salvo que haya cambios sin guardar.
  useEffect(() => {
    if (p && !sucio) setFilas(ordenar(p.filas.map(aEdicion)));
  }, [p]); // eslint no revisa dependencias de hooks aquí: solo debe correr cuando llegan datos nuevos.

  const visibles = filas;
  // Los totales se calculan con lo que está escrito, para verlos cambiar mientras se edita.
  const totales = useMemo(() => {
    const porTipo = Object.fromEntries(TIPOS_PRESUPUESTABLES.map((t) => [t, Array<number>(12).fill(0)])) as Record<TipoCuentaPresupuesto, number[]>;
    const mes = Array<number>(12).fill(0);
    for (const f of visibles) {
      valores(f).forEach((v, i) => {
        if (!Number.isFinite(v)) return;
        mes[i] += v;
        if (porTipo[f.cuenta.tipo]) porTipo[f.cuenta.tipo][i] += v;
      });
    }
    const resultado = mes.map((_, i) => porTipo.ingreso[i] - porTipo.costo[i] - porTipo.gasto[i]);
    return { porTipo, mes, resultado };
  }, [visibles]);

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!p) return <div className="pagina tenue">Cargando…</div>;
  const estado = ESTADOS_PRESUPUESTO[p.estado] ?? { texto: p.estado, tono: 'neutra' as const };
  const invalidas = visibles.filter((f) => valores(f).some((v) => !Number.isFinite(v) || v < 0));

  const cambiarCelda = (clave: string, mes: number, valor: string) => {
    setFilas((fs) => fs.map((f) => (f.clave === clave ? { ...f, meses: f.meses.map((m, i) => (i === mes ? valor : m)) } : f)));
    setSucio(true);
    setExito('');
  };
  const quitar = (clave: string) => {
    setFilas((fs) => fs.filter((f) => f.clave !== clave));
    setSucio(true);
  };
  const agregar = (cuenta: CuentaPresupuesto, centro: CentroPresupuesto | null) => {
    const clave = claveFila(cuenta.id, centro?.id);
    if (filas.some((f) => f.clave === clave)) return 'Esa cuenta ya tiene una fila con ese centro de costo';
    setFilas((fs) => ordenar([...fs, { clave, cuenta, centroCosto: centro, meses: Array<string>(12).fill('') }]));
    setSucio(true);
    setAgregando(false);
    return '';
  };

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['presupuesto', id] });
    await qc.invalidateQueries({ queryKey: ['presupuestos'] });
  };

  const guardar = async () => {
    if (invalidas.length) return setError(`Revisa los montos de ${invalidas[0].cuenta.codigo} ${invalidas[0].cuenta.nombre}: deben ser números enteros mayores o iguales a cero`);
    setError('');
    setExito('');
    setGuardando(true);
    try {
      // La grilla completa: el presupuesto queda exactamente con estas filas (las quitadas se borran).
      await api.put(`/presupuestos/${p.id}/lineas`, {
        filas: filas.map((f) => ({ cuentaId: f.cuenta.id, centroCostoId: f.centroCosto?.id ?? null, meses: valores(f) })),
        reemplazarTodo: true,
      });
      setSucio(false);
      await refrescar();
      setExito('Cambios guardados.');
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setGuardando(false);
    }
  };

  /** Enter baja a la misma columna de la fila siguiente (Mayús+Enter sube); Tab sigue el orden natural. */
  const tecla = (e: KeyboardEvent<HTMLInputElement>, fila: number, mes: number) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const destino = e.shiftKey ? fila - 1 : fila + 1;
    document.querySelector<HTMLInputElement>(`[data-celda="${destino}-${mes}"]`)?.focus();
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to={`/presupuestos?anio=${p.anio}`} className="tenue chico">← Presupuestos {p.anio}</Link>
          <h1>{p.nombre} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue chico">
            Año {p.anio} · versión {p.version} · creada {fechaHora(p.creadoEn)}{p.creadoPor ? ` por ${p.creadoPor}` : ''}
            {p.aprobadoEn ? ` · aprobada ${fechaHora(p.aprobadoEn)}${p.aprobadoPor ? ` por ${p.aprobadoPor}` : ''}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {p.estado === 'vigente' && <Link to={`/presupuestos/control?anio=${p.anio}`} className="boton secundario">Real contra presupuesto</Link>}
          {editable && (
            <>
              <button className="boton fantasma" onClick={() => setDialogo('eliminar')}>Eliminar</button>
              <button className="boton secundario" onClick={() => setDialogo('pegar')} disabled={sucio} title={sucio ? 'Guarda los cambios antes de pegar' : undefined}>Pegar desde Excel</button>
              <button className="boton secundario" onClick={guardar} disabled={!sucio || guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
              <button className="boton primario" onClick={() => setDialogo('aprobar')} disabled={sucio || !visibles.length} title={sucio ? 'Guarda los cambios antes de aprobar' : undefined}>Aprobar como vigente</button>
            </>
          )}
        </div>
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {sucio && <Aviso tipo="practica">Hay cambios sin guardar.</Aviso>}
      {p.estado === 'reemplazado' && <Aviso tipo="info">Esta versión fue reemplazada por otra aprobada después. Se conserva como historial.</Aviso>}

      <DatosVersion presupuesto={p} alGuardar={refrescar} />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <h2>Montos por mes</h2>
          <span className="tenue chico">{plural(visibles.length, 'fila', 'filas')} · en pesos, sin IVA</span>
        </div>
        {visibles.length === 0 && !agregando && (
          <div className="vacio">
            <p className="tenue">La versión no tiene filas todavía.</p>
            {editable && <p className="tenue chico">Agrega una cuenta o pega las filas desde Excel.</p>}
          </div>
        )}
        {visibles.length > 0 && (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta grilla-presupuesto">
              <thead>
                <tr>
                  <th scope="col" className="col-cuenta-presupuesto">Cuenta y centro de costo</th>
                  {MESES_CORTOS.map((m, i) => <th scope="col" key={m} className="numero" title={MESES[i]}>{m}</th>)}
                  <th scope="col" className="numero">Total</th>
                  {editable && <th scope="col"><span className="visualmente-oculto">Acciones</span></th>}
                </tr>
              </thead>
              <tbody>
                {visibles.map((f, i) => {
                  const vs = valores(f);
                  const nombreFila = `${f.cuenta.codigo} ${f.cuenta.nombre}${f.centroCosto ? `, ${f.centroCosto.nombre}` : ''}`;
                  return (
                    <tr key={f.clave}>
                      <td className="col-cuenta-presupuesto">
                        <span className="codigo-cuenta">{f.cuenta.codigo}</span> {f.cuenta.nombre}
                        <div className="tenue chico">{f.centroCosto ? `${f.centroCosto.codigo} · ${f.centroCosto.nombre}` : 'Toda la empresa'} · {TEXTO_TIPO[f.cuenta.tipo] ?? f.cuenta.tipo}</div>
                      </td>
                      {f.meses.map((m, j) => (
                        <td key={j} className="numero celda-presupuesto">
                          {editable ? (
                            <input
                              inputMode="numeric"
                              value={m}
                              data-celda={`${i}-${j}`}
                              aria-label={`${nombreFila}, ${MESES[j]}`}
                              aria-invalid={!Number.isFinite(vs[j]) || vs[j] < 0 ? true : undefined}
                              onChange={(e) => cambiarCelda(f.clave, j, e.target.value)}
                              onKeyDown={(e) => tecla(e, i, j)}
                              onFocus={(e) => e.target.select()}
                            />
                          ) : (
                            vs[j] ? formatearPesos(vs[j]) : <span className="tenue">—</span>
                          )}
                        </td>
                      ))}
                      <td className="numero"><strong>{formatearPesos(suma(vs))}</strong></td>
                      {editable && (
                        <td className="sin-salto">
                          <button type="button" className="boton fantasma chico" onClick={() => setRepartiendo(f)} aria-label={`Repartir el total en 12: ${nombreFila}`}>Repartir</button>
                          <button type="button" className="boton fantasma chico" onClick={() => quitar(f.clave)} aria-label={`Quitar la fila ${nombreFila}`}>Quitar</button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                {TIPOS_PRESUPUESTABLES.filter((t) => visibles.some((f) => f.cuenta.tipo === t)).map((t) => (
                  <FilaTotalMeses key={t} texto={`Total ${TEXTO_TIPO[t].toLowerCase()}`} meses={totales.porTipo[t]} editable={editable} />
                ))}
                <FilaTotalMeses texto="Resultado presupuestado" meses={totales.resultado} editable={editable} fuerte />
              </tfoot>
            </table>
          </div>
        )}
        {editable && (
          <div className="pie-grilla">
            {agregando ? (
              <FormAgregarFila alAgregar={agregar} alCancelar={() => setAgregando(false)} />
            ) : (
              <button type="button" className="boton secundario chico" onClick={() => setAgregando(true)}><IconoMas tam={14} /> Agregar fila</button>
            )}
            <p className="tenue chico">Tab avanza al mes siguiente y Enter baja a la fila de abajo. El resultado presupuestado es ingresos menos costos y gastos; las compras de activos no lo afectan.</p>
          </div>
        )}
      </section>

      {repartiendo && (
        <DialogoRepartir
          fila={repartiendo}
          alCerrar={() => setRepartiendo(null)}
          alRepartir={(total) => {
            const meses = repartirEn12(total).map(texto);
            setFilas((fs) => fs.map((f) => (f.clave === repartiendo.clave ? { ...f, meses } : f)));
            setSucio(true);
            setRepartiendo(null);
          }}
        />
      )}
      {dialogo === 'pegar' && (
        <DialogoPegar
          presupuesto={p}
          alCerrar={() => setDialogo('')}
          alListo={async (mensaje) => {
            setDialogo('');
            setError('');
            await refrescar();
            setExito(mensaje);
          }}
        />
      )}
      {dialogo === 'aprobar' && <DialogoAprobar presupuesto={p} alCerrar={() => setDialogo('')} alListo={async () => { setDialogo(''); await refrescar(); setExito('La versión quedó vigente.'); }} />}
      {dialogo === 'eliminar' && (
        <DialogoEliminar
          presupuesto={p}
          alCerrar={() => setDialogo('')}
          alListo={async () => {
            await qc.invalidateQueries({ queryKey: ['presupuestos'] });
            navegar(`/presupuestos?anio=${p.anio}`);
          }}
        />
      )}
    </div>
  );
}

function FilaTotalMeses({ texto: rotulo, meses, editable, fuerte }: { texto: string; meses: number[]; editable: boolean; fuerte?: boolean }) {
  return (
    <tr className={fuerte ? 'fila-total-estado fuerte' : 'fila-total-estado'}>
      <th scope="row" className="col-cuenta-presupuesto">{rotulo}</th>
      {meses.map((m, i) => <td key={i} className={`numero${m < 0 ? ' texto-peligro' : ''}`}>{m ? formatearPesos(m) : '—'}</td>)}
      <th role="cell" className={`numero${suma(meses) < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(suma(meses))}</th>
      {editable && <td />}
    </tr>
  );
}

/** Nombre, nota, control y tolerancia. En vigente solo el control y la tolerancia; en reemplazado, nada. */
function DatosVersion({ presupuesto: p, alGuardar }: { presupuesto: TipoPresupuesto; alGuardar(): Promise<void> }) {
  const { puede } = useAuth();
  const puedeEditar = puede('presupuestos.editar') && p.estado !== 'reemplazado';
  const soloControl = p.estado === 'vigente';
  const [editando, setEditando] = useState(false);
  const [nombre, setNombre] = useState(p.nombre);
  const [nota, setNota] = useState(p.nota ?? '');
  const [control, setControl] = useState<ControlPresupuesto>(p.control);
  const [tolerancia, setTolerancia] = useState(String(p.toleranciaPct));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const abrir = () => {
    setNombre(p.nombre);
    setNota(p.nota ?? '');
    setControl(p.control);
    setTolerancia(String(p.toleranciaPct));
    setError('');
    setEditando(true);
  };
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const toleranciaPct = Number(tolerancia.replace(',', '.'));
    if (!Number.isFinite(toleranciaPct) || toleranciaPct < 0) return setError('La tolerancia debe ser un número mayor o igual a cero');
    if (!soloControl && !nombre.trim()) return setError('Ponle un nombre a la versión');
    setError('');
    setEnviando(true);
    try {
      await api.patch(`/presupuestos/${p.id}`, soloControl ? { control, toleranciaPct } : { nombre: nombre.trim(), nota: nota.trim() || null, control, toleranciaPct });
      await alGuardar();
      setEditando(false);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  if (!editando) {
    return (
      <section className="tarjeta datos-version">
        <dl className="datos-version-lista">
          <div><dt>Control de las órdenes de compra</dt><dd>{nombreControl(p.control)}</dd></div>
          <div><dt>Tolerancia</dt><dd>{p.toleranciaPct} %</dd></div>
          <div><dt>Total anual</dt><dd>{formatearPesos(p.total)}</dd></div>
          {p.nota && <div className="datos-version-nota"><dt>Nota</dt><dd>{p.nota}</dd></div>}
        </dl>
        {puedeEditar && <button className="boton fantasma chico" onClick={abrir}>{soloControl ? 'Cambiar el control' : 'Editar los datos'}</button>}
      </section>
    );
  }
  return (
    <section className="tarjeta">
      <h2>{soloControl ? 'Control de la versión vigente' : 'Datos de la versión'}</h2>
      <form className="formulario" onSubmit={guardar}>
        {!soloControl && (
          <div className="rejilla-2">
            <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} maxLength={80} required />
            <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
          </div>
        )}
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Control de las órdenes de compra</span>
            <select value={control} onChange={(e) => setControl(e.target.value as ControlPresupuesto)}>
              {CONTROLES.map((c) => <option key={c.valor} value={c.valor}>{c.texto}</option>)}
            </select>
            <small className="campo-ayuda">{CONTROLES.find((c) => c.valor === control)?.ayuda}</small>
          </label>
          <Campo etiqueta="Tolerancia (%)" inputMode="decimal" valor={tolerancia} alCambiar={setTolerancia} disabled={control === 'ninguno'} ayuda="Lo que se permite sobre el presupuesto antes de advertir o bloquear." />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={() => setEditando(false)}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </section>
  );
}

/** Agregar una fila: cuenta imputable de resultados o de activo y centro de costo opcional (sin centro: toda la empresa). */
function FormAgregarFila({ alAgregar, alCancelar }: { alAgregar(c: CuentaPresupuesto, centro: CentroPresupuesto | null): string; alCancelar(): void }) {
  const centros = useCentrosCosto();
  const [cuenta, setCuenta] = useState<Cuenta | null>(null);
  const [centroId, setCentroId] = useState('');
  const [error, setError] = useState('');

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (!cuenta) return setError('Elige la cuenta');
    const centro = centros.data?.find((c) => c.id === centroId) ?? null;
    const mensaje = alAgregar(
      { id: cuenta.id, codigo: cuenta.codigo, nombre: cuenta.nombre, tipo: cuenta.tipo as TipoCuentaPresupuesto },
      centro ? { id: centro.id, codigo: centro.codigo, nombre: centro.nombre } : null,
    );
    setError(mensaje);
  };

  return (
    <form className="form-agregar-fila" onSubmit={enviar}>
      <SelectorCuenta etiqueta="Cuenta (de resultados o de activo)" valor={cuenta} alCambiar={setCuenta} admite={presupuestable} />
      <label className="campo">
        <span className="etiqueta">Centro de costo</span>
        <select value={centroId} onChange={(e) => setCentroId(e.target.value)}>
          <option value="">Toda la empresa</option>
          {centros.data?.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}</option>)}
        </select>
      </label>
      <div className="acciones-linea">
        <button type="button" className="boton secundario chico" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario chico">Agregar</button>
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
    </form>
  );
}

function DialogoRepartir({ fila, alCerrar, alRepartir }: { fila: FilaEdicion; alCerrar(): void; alRepartir(total: number): void }) {
  const actual = suma(valores(fila));
  const [total, setTotal] = useState(actual ? actual.toLocaleString('es-CL') : '');
  const [error, setError] = useState('');
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    const n = leerCelda(total);
    if (!Number.isFinite(n) || n < 0) return setError('El total debe ser un número entero mayor o igual a cero');
    alRepartir(n);
  };
  const n = leerCelda(total);
  return (
    <Modal titulo="Repartir el total en 12 meses" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue"><span className="codigo-cuenta">{fila.cuenta.codigo}</span> {fila.cuenta.nombre} · {fila.centroCosto?.nombre ?? 'Toda la empresa'}</p>
        <Campo
          etiqueta="Total del año"
          inputMode="numeric"
          valor={total}
          alCambiar={setTotal}
          required
          ayuda={Number.isFinite(n) && n > 0 ? `Queda ${formatearPesos(Math.floor(n / 12))} por mes; el resto del redondeo va a los primeros meses.` : 'Reemplaza los montos de los 12 meses de la fila.'}
        />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario">Repartir</button>
        </div>
      </form>
    </Modal>
  );
}

/** Pegar filas desde Excel: la API revisa el texto (vista previa con errores por fila) y luego guarda las válidas. */
function DialogoPegar({ presupuesto, alCerrar, alListo }: { presupuesto: TipoPresupuesto; alCerrar(): void; alListo(mensaje: string): Promise<void> }) {
  const [textoPegado, setTextoPegado] = useState('');
  const [vista, setVista] = useState<ResultadoImportacionPresupuesto | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (guardar: boolean) => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ResultadoImportacionPresupuesto>(`/presupuestos/${presupuesto.id}/importar`, { texto: textoPegado, guardar });
      if (!guardar) {
        setVista(data);
        setEnviando(false);
        return;
      }
      await alListo(`${plural(data.guardados, 'fila importada', 'filas importadas')}.${data.errores.length ? ` ${plural(data.errores.length, 'fila quedó fuera', 'filas quedaron fuera')}.` : ''}`);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  const filasVista = vista
    ? [
        ...vista.validos.map((v) => ({ linea: v.linea, cuenta: `${v.cuenta.codigo} ${v.cuenta.nombre}`, centro: v.centroCosto ? `${v.centroCosto.codigo} · ${v.centroCosto.nombre}` : 'Toda la empresa', total: v.total as number | null, texto: '', mensaje: '' })),
        ...vista.errores.map((x) => ({ linea: x.linea, cuenta: '', centro: '', total: null, texto: x.texto, mensaje: x.mensaje })),
      ].sort((a, b) => a.linea - b.linea)
    : [];

  return (
    <Modal titulo={`Pegar filas en «${presupuesto.nombre}»`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); void enviar(!!vista); }}>
        <label className="campo">
          <span className="etiqueta">Una fila por cuenta: código, centro de costo (opcional) y los 12 meses</span>
          <textarea
            rows={8}
            value={textoPegado}
            onChange={(e) => { setTextoPegado(e.target.value); setVista(null); }}
            placeholder={'5.1.01;;100000;100000;100000;100000;100000;100000;100000;100000;100000;100000;100000;100000\n5.1.02;CC01;50000;…'}
            spellCheck={false}
            required
          />
          <small className="campo-ayuda">Copia las columnas desde Excel o separa con punto y coma. Sin centro de costo, la fila es de toda la empresa. Una fila que ya existe se reemplaza.</small>
        </label>
        {vista && (
          <>
            <p className="chico">
              <strong>{plural(vista.validos.length, 'fila válida', 'filas válidas')}</strong>
              {vista.errores.length > 0 && <span className="texto-peligro"> · {plural(vista.errores.length, 'fila con error', 'filas con error')}</span>}
            </p>
            <div className="tabla-desplazable">
              <table className="tabla compacta">
                <thead><tr><th scope="col" className="numero">Línea</th><th scope="col">Cuenta</th><th scope="col">Centro de costo</th><th scope="col" className="numero">Total anual</th><th scope="col">Revisión</th></tr></thead>
                <tbody>
                  {filasVista.length === 0 && <tr><td colSpan={5} className="tenue centrado">El texto no tiene filas.</td></tr>}
                  {filasVista.map((f) => (
                    <tr key={`${f.linea}-${f.mensaje}`} className={f.mensaje ? 'fila-con-error' : undefined}>
                      <td className="numero">{f.linea}</td>
                      <td>{f.cuenta || <span className="tenue">{f.texto}</span>}</td>
                      <td>{f.centro}</td>
                      <td className="numero">{f.total !== null ? formatearPesos(f.total) : ''}</td>
                      <td>{f.mensaje ? <span className="texto-peligro chico">{f.mensaje}</span> : <span className="insignia exito">Válida</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          {vista ? (
            <button className="boton primario" disabled={enviando || !vista.validos.length}>{enviando ? 'Importando…' : `Importar ${plural(vista.validos.length, 'fila', 'filas')}`}</button>
          ) : (
            <button className="boton primario" disabled={enviando || !textoPegado.trim()}>{enviando ? 'Revisando…' : 'Revisar'}</button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** Aprobar como vigente: avisa qué versión del mismo año queda reemplazada. */
function DialogoAprobar({ presupuesto: p, alCerrar, alListo }: { presupuesto: PresupuestoDetalle; alCerrar(): void; alListo(): Promise<void> }) {
  const vigente = p.vigenteDelAnio;
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const aprobar = async () => {
    setError('');
    setEnviando(true);
    try {
      await api.post(`/presupuestos/${p.id}/aprobar`);
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Aprobar como vigente" alCerrar={alCerrar}>
      <div className="formulario">
        <p>«{p.nombre}» pasa a ser el presupuesto vigente de {p.anio}: es el que se compara con el real y el que controla las órdenes de compra{p.control !== 'ninguno' ? ` (${nombreControl(p.control).toLowerCase()})` : ''}.</p>
        {vigente ? (
          <Aviso tipo="practica">Reemplaza a «{vigente.nombre}» (versión {vigente.version}), que queda como reemplazada y ya no se puede editar.</Aviso>
        ) : (
          <p className="tenue chico">No hay otra versión vigente en {p.anio}.</p>
        )}
        <p className="tenue chico">Después de aprobarla, sus montos no se pueden cambiar: para corregirlos, crea una versión nueva como copia.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button type="button" className="boton primario" onClick={aprobar} disabled={enviando}>{enviando ? 'Aprobando…' : 'Aprobar como vigente'}</button>
        </div>
      </div>
    </Modal>
  );
}

function DialogoEliminar({ presupuesto: p, alCerrar, alListo }: { presupuesto: TipoPresupuesto; alCerrar(): void; alListo(): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const eliminar = async () => {
    setError('');
    setEnviando(true);
    try {
      await api.delete(`/presupuestos/${p.id}`);
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Eliminar el borrador" alCerrar={alCerrar}>
      <div className="formulario">
        <p>Se elimina «{p.nombre}» con todas sus filas. No se puede deshacer.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button type="button" className="boton peligro" onClick={eliminar} disabled={enviando}>{enviando ? 'Eliminando…' : 'Eliminar'}</button>
        </div>
      </div>
    </Modal>
  );
}
