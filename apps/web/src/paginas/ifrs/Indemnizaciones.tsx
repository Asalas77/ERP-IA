import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { esRutValido } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo, CampoRut } from '../../componentes/Campos';
import { fechaDia, rutVisible } from '../../formato';
import { hoy, leerMonto } from '../contabilidad/tipos';
import { ConfirmarEnLinea } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, leerDecimal, monto, nombreTipoIndemnizacion, porcentaje, textoDecimal, TIPOS_INDEMNIZACION } from './comun';
import type { Indemnizaciones as TipoIndemnizaciones, SupuestosIndemnizacion, TrabajadorIndemnizacion } from './tipos';

const fechaValida = (f: string | null) => !!f && /^\d{4}-\d{2}-\d{2}$/.test(f);
const anios = (n: number) => n.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Indemnización por años de servicio (NIC 19; sección 28): supuestos actuariales con historial y trabajadores con
 * indemnización, ingresados a mano hasta que RRHH se integre. La provisión se registra en el ajuste IFRS del mes.
 */
export default function Indemnizaciones() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [parametros, setParametros] = useSearchParams();
  const hastaParam = parametros.get('hasta');
  const hasta = fechaValida(hastaParam) ? hastaParam! : hoy();
  const [dialogo, setDialogo] = useState<{ tipo: 'supuestos' } | { tipo: 'trabajador'; actual?: TrabajadorIndemnizacion } | { tipo: 'retiro'; actual: TrabajadorIndemnizacion } | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [borrando, setBorrando] = useState('');
  const consulta = useQuery({
    queryKey: ['ifrs', 'indemnizaciones', hasta],
    queryFn: async () => (await api.get<TipoIndemnizaciones>('/beneficios/indemnizaciones', { params: { hasta } })).data,
  });
  const d = consulta.data;
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['ifrs', 'indemnizaciones'] });
    await qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes'] });
  };
  const borrar = async (t: TrabajadorIndemnizacion) => {
    setError('');
    setExito('');
    setBorrando(t.id);
    try {
      await api.delete(`/beneficios/indemnizaciones/trabajadores/${t.id}`);
      setExito(`${t.nombre} quedó eliminado.`);
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setBorrando('');
    }
  };

  const vigentes = (d?.trabajadores ?? []).filter((t) => !t.fechaRetiro || t.fechaRetiro > hasta);
  const retirados = (d?.trabajadores ?? []).filter((t) => t.fechaRetiro && t.fechaRetiro <= hasta);
  const diferencia = d ? d.total - d.saldoContable : 0;

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/ajustes">Ajustes IFRS</Link></p>
          <h1>Indemnización por años de servicio</h1>
          <p className="tenue">
            Obligación por la indemnización pactada a todo evento o la legal ponderada por su probabilidad. La provisión se registra cada mes en{' '}
            <Link to="/contabilidad/ajustes">Ajustes IFRS</Link>, solo en el libro IFRS.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton secundario" onClick={() => { setExito(''); setDialogo({ tipo: 'supuestos' }); }} disabled={!d}>Cambiar supuestos</button>
            <button className="boton primario" onClick={() => { setExito(''); setDialogo({ tipo: 'trabajador' }); }}>Agregar trabajador</button>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Cálculo al</span>
          <input type="date" value={hasta} onChange={(e) => fechaValida(e.target.value) && setParametros({ hasta: e.target.value }, { replace: true })} required />
        </label>
        {d && <span className="tenue chico">Norma: {d.norma === 'niif_completas' ? 'NIIF completas (ganancias y pérdidas actuariales a otros resultados integrales)' : 'NIIF para las pymes (ganancias y pérdidas actuariales a resultado)'}</span>}
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {!d && !consulta.error && <p className="tenue">Calculando…</p>}

      {d && (
        <>
          <AdvertenciasIfrs
            advertencias={d.advertencias}
            nota="El cálculo es una unidad de crédito proyectada simplificada (rotación, crecimiento salarial, tasa de descuento y topes): valídalo con tu contador o con un actuario."
          />

          <section className="tarjeta">
            <div className="cifras">
              <div><span className="tenue chico">Obligación al {fechaDia(d.hasta)}</span><strong>{monto(d.total)}</strong></div>
              <div><span className="tenue chico">Saldo IFRS de la provisión</span><strong>{monto(d.saldoContable)}</strong></div>
              <div><span className="tenue chico">Diferencia por registrar</span><strong>{monto(diferencia)}</strong></div>
            </div>
          </section>

          <section className="tarjeta">
            <div className="tarjeta-encabezado">
              <div>
                <h2>Supuestos {d.supuestos.porDefecto ? <span className="insignia practica">Por defecto</span> : <span className="tenue chico">vigentes desde {d.supuestos.vigenteDesde ? fechaDia(d.supuestos.vigenteDesde) : '—'}</span>}</h2>
                <p className="tenue chico">Un cambio de supuestos agrega uno nuevo al historial; su efecto en el mes es la ganancia o pérdida actuarial.</p>
              </div>
            </div>
            <div className="cifras">
              <div><span className="tenue chico">Tasa de descuento anual</span><strong>{porcentaje(d.supuestos.tasaDescuento)}</strong></div>
              <div><span className="tenue chico">Rotación anual</span><strong>{porcentaje(d.supuestos.rotacion)}</strong></div>
              <div><span className="tenue chico">Crecimiento salarial anual</span><strong>{porcentaje(d.supuestos.crecimientoSalarial)}</strong></div>
              <div><span className="tenue chico">Edad de retiro</span><strong>{d.supuestos.edadRetiro} años</strong></div>
            </div>
            {d.historialSupuestos.length > 0 && (
              <details>
                <summary>Historial de supuestos ({d.historialSupuestos.length})</summary>
                <div className="tabla-desplazable">
                  <table className="tabla compacta">
                    <thead><tr><th scope="col">Vigente desde</th><th scope="col" className="numero">Tasa de descuento</th><th scope="col" className="numero">Rotación</th><th scope="col" className="numero">Crecimiento salarial</th><th scope="col" className="numero">Edad de retiro</th></tr></thead>
                    <tbody>
                      {d.historialSupuestos.map((s, i) => (
                        <tr key={`${s.vigenteDesde ?? 'defecto'}-${i}`}>
                          <td>{s.vigenteDesde ? fechaDia(s.vigenteDesde) : 'Por defecto'}</td>
                          <td className="numero">{porcentaje(s.tasaDescuento)}</td>
                          <td className="numero">{porcentaje(s.rotacion)}</td>
                          <td className="numero">{porcentaje(s.crecimientoSalarial)}</td>
                          <td className="numero">{s.edadRetiro}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </section>

          <section className="tarjeta sin-relleno">
            <div className="tarjeta-encabezado">
              <div>
                <h2>Trabajadores</h2>
                <p className="tenue chico">
                  Obligación = remuneración topada (en UF) proyectada a los años hasta el pago × años de servicio (con su tope) × probabilidad, descontada a la tasa.
                </p>
              </div>
            </div>
            {vigentes.length === 0 ? (
              <p className="vacio tenue">{d.trabajadores.length ? 'No hay trabajadores vigentes a la fecha.' : 'Aún no hay trabajadores con indemnización.'}</p>
            ) : (
              <TablaTrabajadores
                trabajadores={vigentes}
                editable={editable}
                borrando={borrando}
                alEditar={(t) => { setExito(''); setDialogo({ tipo: 'trabajador', actual: t }); }}
                alRetirar={(t) => { setExito(''); setDialogo({ tipo: 'retiro', actual: t }); }}
                alBorrar={borrar}
              />
            )}
            {retirados.length > 0 && (
              <details>
                <summary>Retirados ({retirados.length})</summary>
                <TablaTrabajadores trabajadores={retirados} editable={editable} borrando={borrando} alEditar={(t) => setDialogo({ tipo: 'trabajador', actual: t })} alBorrar={borrar} />
              </details>
            )}
          </section>
        </>
      )}

      {dialogo?.tipo === 'supuestos' && d && (
        <DialogoSupuestos
          actuales={d.supuestos}
          alCerrar={() => setDialogo(null)}
          alListo={async () => { setExito('Supuestos guardados: se agregaron al historial.'); await refrescar(); }}
        />
      )}
      {dialogo?.tipo === 'trabajador' && (
        <DialogoTrabajador
          actual={dialogo.actual}
          alCerrar={() => setDialogo(null)}
          alListo={async (nombre) => { setExito(dialogo.actual ? `${nombre}: cambios guardados.` : `${nombre} quedó agregado.`); await refrescar(); }}
        />
      )}
      {dialogo?.tipo === 'retiro' && (
        <DialogoRetiro
          trabajador={dialogo.actual}
          alCerrar={() => setDialogo(null)}
          alListo={async () => { setExito(`${dialogo.actual.nombre}: retiro registrado. Su provisión se libera en el ajuste del mes.`); await refrescar(); }}
        />
      )}
    </div>
  );
}

function TablaTrabajadores({
  trabajadores,
  editable,
  borrando,
  alEditar,
  alRetirar,
  alBorrar,
}: {
  trabajadores: TrabajadorIndemnizacion[];
  editable: boolean;
  borrando: string;
  alEditar(t: TrabajadorIndemnizacion): void;
  alRetirar?(t: TrabajadorIndemnizacion): void;
  alBorrar(t: TrabajadorIndemnizacion): void;
}) {
  const total = trabajadores.reduce((s, t) => s + (t.calculo?.obligacion ?? 0), 0);
  return (
    <div className="tabla-desplazable sin-marco">
      <table className="tabla compacta">
        <thead>
          <tr>
            <th scope="col">Trabajador</th><th scope="col">Tipo</th><th scope="col">Ingreso</th><th scope="col" className="numero">Años de servicio</th><th scope="col" className="numero">Años hasta el pago</th>
            <th scope="col" className="numero">Remuneración</th><th scope="col" className="numero">Topada</th><th scope="col" className="numero">Beneficio atribuido</th><th scope="col" className="numero">Obligación</th><th />
          </tr>
        </thead>
        <tbody>
          {trabajadores.map((t) => (
            <tr key={t.id}>
              <td>
                {t.nombre}
                {t.rut && <div className="tenue chico">{rutVisible(t.rut)}</div>}
                {t.fechaRetiro && <div className="tenue chico">Retiro: {fechaDia(t.fechaRetiro)}</div>}
              </td>
              <td>
                {nombreTipoIndemnizacion(t.tipo)}
                <div className="tenue chico">
                  {t.tipo === 'legal' ? `${porcentaje(t.probabilidad)} · ` : ''}tope {t.topeAnios === null ? 'sin tope de años' : `${t.topeAnios} años`}{t.topeUf !== null ? ` · ${t.topeUf} UF` : ''}
                </div>
              </td>
              <td>{fechaDia(t.fechaIngreso)}</td>
              <td className="numero">{t.calculo ? anios(t.calculo.aniosServicio) : '—'}</td>
              <td className="numero">{t.calculo ? anios(t.calculo.aniosHastaPago) : '—'}</td>
              <td className="numero">{monto(t.remuneracion)}</td>
              <td className="numero">{t.calculo ? monto(t.calculo.remuneracionTopada) : '—'}</td>
              <td className="numero">{t.calculo ? monto(t.calculo.beneficioAtribuido) : '—'}</td>
              <td className="numero">{t.calculo ? monto(t.calculo.obligacion) : <span className="tenue">Retirado</span>}</td>
              <td className="acciones-linea">
                {editable && (
                  <>
                    <button type="button" className="boton fantasma chico" onClick={() => alEditar(t)} aria-label={`Editar a ${t.nombre}`}>Editar</button>
                    {alRetirar && !t.fechaRetiro && <button type="button" className="boton fantasma chico" onClick={() => alRetirar(t)}>Marcar retiro</button>}
                    {t.enAjusteRegistrado ? (
                      <span className="tenue chico" title="Ya entró en un ajuste registrado: marca su fecha de retiro en vez de borrarlo">En ajustes</span>
                    ) : (
                      <ConfirmarEnLinea texto="Borrar" pregunta={`¿Borrar a ${t.nombre}?`} ocupado={borrando === t.id} alConfirmar={() => alBorrar(t)} />
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th scope="row" colSpan={8}>Total</th><th role="cell" className="numero">{monto(total)}</th><th /></tr></tfoot>
      </table>
    </div>
  );
}

function DialogoSupuestos({ actuales, alCerrar, alListo }: { actuales: SupuestosIndemnizacion; alCerrar(): void; alListo(): Promise<void> }) {
  const [vigenteDesde, setVigenteDesde] = useState(hoy());
  const [tasa, setTasa] = useState(textoDecimal(actuales.tasaDescuento));
  const [rotacion, setRotacion] = useState(textoDecimal(actuales.rotacion));
  const [crecimiento, setCrecimiento] = useState(textoDecimal(actuales.crecimientoSalarial));
  const [edad, setEdad] = useState(String(actuales.edadRetiro));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const tasaDescuento = leerDecimal(tasa);
    const nRotacion = leerDecimal(rotacion);
    const crecimientoSalarial = leerDecimal(crecimiento);
    const edadRetiro = Number(edad);
    if (!Number.isFinite(tasaDescuento) || tasaDescuento < 0 || tasaDescuento >= 100) return setError('La tasa de descuento debe estar entre 0 y 100 %');
    if (!Number.isFinite(nRotacion) || nRotacion <= 0 || nRotacion > 100) return setError('La rotación debe ser mayor que 0 y hasta 100 %');
    if (!Number.isFinite(crecimientoSalarial) || crecimientoSalarial < 0 || crecimientoSalarial >= 100) return setError('El crecimiento salarial debe estar entre 0 y 100 %');
    if (!Number.isInteger(edadRetiro) || edadRetiro < 40 || edadRetiro > 90) return setError('La edad de retiro debe ser un número entero entre 40 y 90');
    setError('');
    setEnviando(true);
    try {
      await api.put('/beneficios/indemnizaciones/supuestos', { vigenteDesde, tasaDescuento, rotacion: nRotacion, crecimientoSalarial, edadRetiro });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Cambiar supuestos actuariales" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue chico">
          Se agrega un registro al historial desde la fecha indicada. La diferencia de la obligación por el cambio es la ganancia o pérdida actuarial del mes: a otros resultados
          integrales con NIIF completas, a resultado con NIIF para las pymes.
        </p>
        <div className="rejilla-2">
          <Campo etiqueta="Vigente desde" type="date" valor={vigenteDesde} alCambiar={setVigenteDesde} required />
          <Campo etiqueta="Tasa de descuento anual (%)" valor={tasa} alCambiar={setTasa} inputMode="decimal" required ayuda="Por ejemplo, la tasa de los bonos del Banco Central en UF a plazo similar." />
          <Campo etiqueta="Rotación anual (%)" valor={rotacion} alCambiar={setRotacion} inputMode="decimal" required ayuda="Porcentaje de trabajadores que se van cada año: define los años esperados hasta el pago." />
          <Campo etiqueta="Crecimiento salarial anual (%)" valor={crecimiento} alCambiar={setCrecimiento} inputMode="decimal" required />
          <Campo etiqueta="Edad de retiro" type="number" min={40} max={90} step={1} valor={edad} alCambiar={setEdad} required />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar supuestos'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Cuerpo de POST / PUT de un trabajador a partir del actual (para marcar el retiro sin perder nada). */
const cuerpoTrabajador = (t: TrabajadorIndemnizacion) => ({
  nombre: t.nombre,
  rut: t.rut,
  fechaIngreso: t.fechaIngreso,
  fechaNacimiento: t.fechaNacimiento,
  remuneracion: t.remuneracion,
  tipo: t.tipo,
  probabilidad: t.probabilidad,
  topeAnios: t.topeAnios,
  topeUf: t.topeUf,
  fechaRetiro: t.fechaRetiro,
});

function DialogoTrabajador({ actual, alCerrar, alListo }: { actual?: TrabajadorIndemnizacion; alCerrar(): void; alListo(nombre: string): Promise<void> }) {
  const [nombre, setNombre] = useState(actual?.nombre ?? '');
  const [rut, setRut] = useState(actual?.rut ? rutVisible(actual.rut) : '');
  const [fechaIngreso, setFechaIngreso] = useState(actual?.fechaIngreso ?? '');
  const [fechaNacimiento, setFechaNacimiento] = useState(actual?.fechaNacimiento ?? '');
  const [remuneracion, setRemuneracion] = useState(actual ? String(actual.remuneracion) : '');
  const [tipo, setTipo] = useState<TrabajadorIndemnizacion['tipo']>(actual?.tipo ?? 'legal');
  const [probabilidad, setProbabilidad] = useState(actual ? textoDecimal(actual.probabilidad) : '50');
  const [topeAnios, setTopeAnios] = useState(actual ? (actual.topeAnios === null ? '' : String(actual.topeAnios)) : '11');
  const [topeUf, setTopeUf] = useState(actual ? (actual.topeUf === null ? '' : textoDecimal(actual.topeUf)) : '90');
  const [fechaRetiro, setFechaRetiro] = useState(actual?.fechaRetiro ?? '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const cambiarTipo = (t: TrabajadorIndemnizacion['tipo']) => {
    setTipo(t);
    // La legal tiene tope de 11 años; la pactada, por defecto sin tope.
    if (!actual) setTopeAnios(t === 'legal' ? '11' : '');
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const nRemuneracion = leerMonto(remuneracion);
    const nProbabilidad = tipo === 'todo_evento' ? 100 : leerDecimal(probabilidad);
    const nTopeAnios = topeAnios.trim() ? Number(topeAnios) : null;
    const nTopeUf = topeUf.trim() ? leerDecimal(topeUf) : null;
    if (nombre.trim().length < 2) return setError('Escribe el nombre (al menos 2 caracteres)');
    if (rut.trim() && !esRutValido(rut)) return setError('Revisa el RUT');
    if (!fechaIngreso) return setError('Indica la fecha de ingreso');
    if (!Number.isFinite(nRemuneracion) || nRemuneracion <= 0) return setError('La remuneración mensual debe ser mayor que 0');
    if (!Number.isFinite(nProbabilidad) || nProbabilidad < 0 || nProbabilidad > 100) return setError('La probabilidad debe estar entre 0 y 100 %');
    if (nTopeAnios !== null && (!Number.isInteger(nTopeAnios) || nTopeAnios < 1)) return setError('El tope de años debe ser un número entero mayor que 0, o vacío');
    if (nTopeUf !== null && (!Number.isFinite(nTopeUf) || nTopeUf <= 0)) return setError('El tope en UF debe ser mayor que 0, o vacío');
    if (fechaRetiro && fechaRetiro < fechaIngreso) return setError('La fecha de retiro no puede ser anterior al ingreso');
    const cuerpo = {
      nombre: nombre.trim(),
      rut: rut.trim() || null,
      fechaIngreso,
      fechaNacimiento: fechaNacimiento || null,
      remuneracion: nRemuneracion,
      tipo,
      probabilidad: nProbabilidad,
      topeAnios: nTopeAnios,
      topeUf: nTopeUf,
      fechaRetiro: fechaRetiro || null,
    };
    setError('');
    setEnviando(true);
    try {
      if (actual) await api.put(`/beneficios/indemnizaciones/trabajadores/${actual.id}`, cuerpo);
      else await api.post('/beneficios/indemnizaciones/trabajadores', cuerpo);
      await alListo(cuerpo.nombre);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={actual ? `Editar a ${actual.nombre}` : 'Agregar trabajador'} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={100} />
          <CampoRut etiqueta="RUT (opcional)" valor={rut} alCambiar={setRut} />
          <Campo etiqueta="Fecha de ingreso" type="date" valor={fechaIngreso} alCambiar={setFechaIngreso} required max={hoy()} />
          <Campo etiqueta="Fecha de nacimiento (opcional)" type="date" valor={fechaNacimiento} alCambiar={setFechaNacimiento} ayuda="Con ella, los años hasta el pago no pasan de la edad de retiro." />
          <Campo etiqueta="Remuneración mensual ($)" valor={remuneracion} alCambiar={setRemuneracion} inputMode="numeric" required />
          <div className="campo">
            <label htmlFor="indemnizacion-tipo">Tipo de indemnización</label>
            <select id="indemnizacion-tipo" value={tipo} onChange={(e) => cambiarTipo(e.target.value as TrabajadorIndemnizacion['tipo'])}>
              {TIPOS_INDEMNIZACION.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
            </select>
            <small className="campo-ayuda">{TIPOS_INDEMNIZACION.find((t) => t.valor === tipo)?.ayuda}</small>
          </div>
          {tipo === 'legal' && (
            <Campo etiqueta="Probabilidad de desvinculación (%)" valor={probabilidad} alCambiar={setProbabilidad} inputMode="decimal" required />
          )}
          <Campo etiqueta="Tope de años" type="number" min={1} step={1} valor={topeAnios} alCambiar={setTopeAnios} ayuda={tipo === 'legal' ? 'La legal tiene tope de 11 años.' : 'Vacío: sin tope.'} />
          <Campo etiqueta="Tope de la remuneración (UF)" valor={topeUf} alCambiar={setTopeUf} inputMode="decimal" ayuda="90 UF por defecto. Vacío: sin tope." />
          {actual && <Campo etiqueta="Fecha de retiro" type="date" valor={fechaRetiro} alCambiar={setFechaRetiro} min={fechaIngreso || undefined} ayuda="Desde ese mes sale del cálculo." />}
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : actual ? 'Guardar' : 'Agregar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoRetiro({ trabajador, alCerrar, alListo }: { trabajador: TrabajadorIndemnizacion; alCerrar(): void; alListo(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (fecha < trabajador.fechaIngreso) return setError('La fecha de retiro no puede ser anterior al ingreso');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/beneficios/indemnizaciones/trabajadores/${trabajador.id}`, { ...cuerpoTrabajador(trabajador), fechaRetiro: fecha });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Retiro de ${trabajador.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue chico">
          Desde ese mes sale del cálculo: el ajuste IFRS libera su provisión y compensa en el libro IFRS el gasto del finiquito, que se registra en los dos libros como siempre.
        </p>
        <Campo etiqueta="Fecha de retiro" type="date" valor={fecha} alCambiar={setFecha} required min={trabajador.fechaIngreso} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Registrar retiro'}</button>
        </div>
      </form>
    </Modal>
  );
}
