import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { esRutValido, formatearRutParcial, normalizarRut, parsearRut } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { rutVisible } from '../../formato';
import { MESES } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { anioActual, PorValidar } from './comun-renta';
import { comoLista, textoPorcentaje, TRATAMIENTOS, type MesIpc, type Socio, type TratamientoCuenta } from './tipos-renta';

/** "103,45", "1.034,5" o "103.45" -> número; vacío o inválido -> NaN. */
function leerIndice(texto: string): number {
  const t = texto.trim().replace(/\s/g, '');
  if (!t) return NaN;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN;
}

const textoIndice = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 4 });

/** Número de mes (1-12) desde "2026-03", "03/2026", "3", "marzo" o "mar". null si no se reconoce. */
function leerMes(texto: string): number | null {
  const t = texto.trim().toLowerCase();
  let m = /^\d{4}-(\d{1,2})$/.exec(t) ?? /^(\d{1,2})[/-]\d{4}$/.exec(t) ?? /^(\d{1,2})$/.exec(t);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= 12 ? n : null;
  }
  m = /^([a-záéíóú]+)/.exec(t);
  if (!m) return null;
  const i = MESES.findIndex((nombre) => nombre.toLowerCase().startsWith(m![1].slice(0, 3)));
  return i >= 0 ? i + 1 : null;
}

/**
 * Texto pegado desde Excel -> índices por mes. Cada línea es «mes;índice» (o separado por tabulación), o solo el índice:
 * en ese caso se asignan en orden desde enero.
 */
function leerPegado(texto: string): { valores: Record<number, number>; errores: string[] } {
  const valores: Record<number, number> = {};
  const errores: string[] = [];
  let siguiente = 1;
  texto.split(/\r?\n/).forEach((linea, i) => {
    if (!linea.trim()) return;
    const partes = linea.split(/\t|;/).map((p) => p.trim()).filter(Boolean);
    let mes: number | null;
    let valor: number;
    if (partes.length === 1) {
      mes = siguiente <= 12 ? siguiente : null;
      valor = leerIndice(partes[0]);
    } else {
      mes = leerMes(partes[0]);
      valor = leerIndice(partes[partes.length - 1]);
    }
    if (mes === null) errores.push(`Línea ${i + 1}: no se reconoce el mes`);
    else if (!(valor > 0)) errores.push(`Línea ${i + 1}: el índice no es un número mayor que 0`);
    else {
      valores[mes] = valor;
      siguiente = mes + 1;
    }
  });
  return { valores, errores };
}

/* ------------------------------------------------------------------ IPC */

/** Índice de precios al consumidor por mes: se usa para los factores de la corrección monetaria y el reajuste del PPM. */
export function TablaIpc({ gestionar }: { gestionar: boolean }) {
  const qc = useQueryClient();
  const [anio, setAnio] = useState(anioActual() - 1);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [pegando, setPegando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const ipc = useQuery({
    queryKey: ['impuestos', 'ipc', anio],
    queryFn: async () => comoLista((await api.get<MesIpc[] | { datos: MesIpc[] }>('/impuestos/ipc', { params: { anio } })).data),
  });
  const guardados: Record<string, number | null> = Object.fromEntries((ipc.data ?? []).map((m) => [m.periodo, m.indice]));
  const periodo = (mes: number) => `${anio}-${String(mes).padStart(2, '0')}`;

  useEffect(() => {
    setValores({});
    setError('');
    setExito('');
  }, [anio]);

  const cambiados = MESES.map((_, i) => periodo(i + 1)).filter((p) => valores[p] !== undefined && valores[p].trim() !== '' && leerIndice(valores[p]) !== guardados[p]);

  const guardar = async () => {
    const filas = cambiados.map((p) => ({ periodo: p, indice: leerIndice(valores[p]) }));
    const malo = filas.find((f) => !(f.indice > 0));
    if (malo) return setError(`Revisa el IPC de ${MESES[Number(malo.periodo.slice(5)) - 1]}: debe ser un número mayor que 0`);
    setError('');
    setExito('');
    setGuardando(true);
    try {
      await api.put('/impuestos/ipc', filas);
      await qc.invalidateQueries({ queryKey: ['impuestos'] });
      setValores({});
      setExito(filas.length === 1 ? 'IPC guardado.' : `${filas.length} meses guardados.`);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla">
        <div>
          <h2>Índice de precios al consumidor (IPC)</h2>
          <p className="tenue chico">
            Lo publica el INE cada mes. Se usa para la corrección monetaria y el reajuste de los PPM de la renta anual: para el año {anio} se necesitan
            de noviembre de {anio - 1} a noviembre de {anio}.
          </p>
        </div>
        <div className="acciones-linea">
          <div className="acciones-linea selector-anio">
            <button className="boton fantasma chico" onClick={() => setAnio(anio - 1)} aria-label="Año anterior">←</button>
            <strong aria-live="polite">{anio}</strong>
            <button className="boton fantasma chico" onClick={() => setAnio(anio + 1)} disabled={anio >= anioActual()} aria-label="Año siguiente">→</button>
          </div>
          {gestionar && <button className="boton secundario chico" onClick={() => setPegando(true)}>Pegar desde Excel</button>}
        </div>
      </div>
      {(error || ipc.error) && <div className="encabezado-tabla"><Aviso tipo="error">{error || mensajeError(ipc.error)}</Aviso></div>}
      {exito && <div className="encabezado-tabla"><Aviso tipo="exito">{exito}</Aviso></div>}
      <table className="tabla compacta">
        <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Índice</th></tr></thead>
        <tbody>
          {MESES.map((nombre, i) => {
            const p = periodo(i + 1);
            const guardado = guardados[p];
            const editado = valores[p];
            return (
              <tr key={p}>
                <td>{nombre} {anio}{editado !== undefined && cambiados.includes(p) && <span className="insignia practica">Sin guardar</span>}</td>
                <td className="numero">
                  {gestionar ? (
                    <input
                      className="monto corto"
                      inputMode="decimal"
                      aria-label={`IPC de ${nombre} ${anio}`}
                      placeholder="Sin valor"
                      value={editado ?? (guardado !== null && guardado !== undefined ? textoIndice(guardado) : '')}
                      onChange={(e) => setValores({ ...valores, [p]: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && cambiados.length > 0 && guardar()}
                    />
                  ) : guardado !== null && guardado !== undefined ? (
                    textoIndice(guardado)
                  ) : (
                    <span className="tenue">Sin valor</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {gestionar && (
        <div className="encabezado-tabla acciones-linea">
          <button className="boton primario chico" onClick={guardar} disabled={guardando || cambiados.length === 0}>
            {guardando ? 'Guardando…' : cambiados.length > 1 ? `Guardar ${cambiados.length} meses` : 'Guardar'}
          </button>
          {cambiados.length > 0 && <button className="boton fantasma chico" onClick={() => setValores({})} disabled={guardando}>Descartar cambios</button>}
        </div>
      )}
      {pegando && (
        <DialogoPegarIpc
          anio={anio}
          alCerrar={() => setPegando(false)}
          alAplicar={(v) => {
            setValores((actual) => ({ ...actual, ...Object.fromEntries(Object.entries(v).map(([mes, n]) => [periodo(Number(mes)), textoIndice(n)])) }));
            setExito('');
          }}
        />
      )}
    </section>
  );
}

function DialogoPegarIpc({ anio, alCerrar, alAplicar }: { anio: number; alCerrar(): void; alAplicar(v: Record<number, number>): void }) {
  const [texto, setTexto] = useState('');
  const { valores, errores } = leerPegado(texto);
  const cantidad = Object.keys(valores).length;
  const aplicar = (e: FormEvent) => {
    e.preventDefault();
    alAplicar(valores);
    alCerrar();
  };
  return (
    <Modal titulo={`Pegar el IPC de ${anio}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={aplicar}>
        <label className="campo">
          <span className="etiqueta">Mes e índice, una línea por mes</span>
          <textarea rows={10} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={'Enero;104,12\nFebrero;104,50\n…'} spellCheck={false} required />
          <small className="campo-ayuda">Copia las dos columnas desde Excel, o solo la columna del índice (se asigna desde enero). Acepta coma decimal. Revisa los valores antes de guardar.</small>
        </label>
        {texto.trim() && (
          <p className="chico">
            <strong>{cantidad === 1 ? '1 mes reconocido' : `${cantidad} meses reconocidos`}</strong>
            {errores.length > 0 && <span className="texto-peligro"> · {errores.join(' · ')}</span>}
          </p>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={!cantidad}>Llevar a la tabla</button>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ Socios */

interface FilaSocio {
  clave: number;
  rut: string;
  nombre: string;
  porcentaje: string;
}

let correlativo = 0;
const filaSocio = (s?: Socio): FilaSocio => ({
  clave: ++correlativo,
  rut: s ? rutVisible(s.rut) : '',
  nombre: s?.nombre ?? '',
  porcentaje: s ? s.porcentaje.toLocaleString('es-CL', { maximumFractionDigits: 4, useGrouping: false }) : '',
});

/** Socios o accionistas con su participación: se usan para la atribución de la renta en el régimen transparente. */
export function FormSocios({ gestionar }: { gestionar: boolean }) {
  const qc = useQueryClient();
  const socios = useQuery({
    queryKey: ['impuestos', 'socios'],
    queryFn: async () => comoLista((await api.get<Socio[] | { datos: Socio[] }>('/renta/socios')).data),
  });
  const [filas, setFilas] = useState<FilaSocio[]>([]);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    if (socios.data) setFilas(socios.data.map(filaSocio));
  }, [socios.data]);

  const suma = filas.reduce((t, f) => t + (leerIndice(f.porcentaje) || 0), 0);
  const cambiar = (clave: number, campo: keyof Omit<FilaSocio, 'clave'>, valor: string) => {
    setExito('');
    setFilas(filas.map((f) => (f.clave === clave ? { ...f, [campo]: campo === 'rut' ? formatearRutParcial(valor) : valor } : f)));
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const cuerpo = [];
    for (const [i, f] of filas.entries()) {
      const rut = parsearRut(f.rut);
      const porcentaje = leerIndice(f.porcentaje);
      if (!rut || !esRutValido(f.rut)) return setError(`Socio ${i + 1}: revisa el RUT`);
      if (f.nombre.trim().length < 2) return setError(`Socio ${i + 1}: escribe el nombre`);
      if (!(porcentaje > 0 && porcentaje <= 100)) return setError(`Socio ${i + 1}: la participación debe ser mayor que 0 y hasta 100 %`);
      cuerpo.push({ rut: normalizarRut(rut), nombre: f.nombre.trim(), porcentaje });
    }
    if (new Set(cuerpo.map((s) => s.rut)).size !== cuerpo.length) return setError('Hay un RUT repetido');
    if (suma > 100.00001) return setError('Las participaciones suman más de 100 %');
    setError('');
    setExito('');
    setEnviando(true);
    try {
      await api.put('/renta/socios', cuerpo);
      await qc.invalidateQueries({ queryKey: ['impuestos'] });
      setExito('Socios guardados.');
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Socios</h2>
        <p className="tenue chico">Dueños de la empresa y su participación. En el régimen transparente la renta se les atribuye según estos porcentajes.</p>
      </div>
      {socios.error && <div className="encabezado-tabla"><Aviso tipo="error">{mensajeError(socios.error)}</Aviso></div>}
      <form onSubmit={guardar}>
        <table className="tabla compacta">
          <thead><tr><th scope="col">RUT</th><th scope="col">Nombre</th><th scope="col" className="numero">Participación (%)</th>{gestionar && <th />}</tr></thead>
          <tbody>
            {filas.length === 0 && <tr><td colSpan={gestionar ? 4 : 3} className="tenue centrado">{socios.isLoading ? 'Cargando…' : 'No hay socios registrados.'}</td></tr>}
            {filas.map((f, i) =>
              gestionar ? (
                <tr key={f.clave}>
                  <td><input value={f.rut} onChange={(e) => cambiar(f.clave, 'rut', e.target.value)} aria-label={`RUT del socio ${i + 1}`} placeholder="12.345.678-5" maxLength={12} autoComplete="off" required /></td>
                  <td><input value={f.nombre} onChange={(e) => cambiar(f.clave, 'nombre', e.target.value)} aria-label={`Nombre del socio ${i + 1}`} maxLength={100} required /></td>
                  <td className="numero"><input className="monto corto" value={f.porcentaje} onChange={(e) => cambiar(f.clave, 'porcentaje', e.target.value)} inputMode="decimal" aria-label={`Participación del socio ${i + 1}`} placeholder="50" required /></td>
                  <td className="numero"><button type="button" className="boton fantasma chico" onClick={() => setFilas(filas.filter((x) => x.clave !== f.clave))} aria-label={`Quitar al socio ${i + 1}`}>Quitar</button></td>
                </tr>
              ) : (
                <tr key={f.clave}><td>{f.rut}</td><td>{f.nombre}</td><td className="numero">{textoPorcentaje(leerIndice(f.porcentaje), 4)}</td></tr>
              ),
            )}
          </tbody>
          {filas.length > 0 && (
            <tfoot>
              <tr><th scope="row" colSpan={2}>Total</th><th role="cell" className="numero">{textoPorcentaje(suma, 4)}</th>{gestionar && <th />}</tr>
            </tfoot>
          )}
        </table>
        <div className="encabezado-tabla">
          {filas.length > 0 && Math.abs(suma - 100) > 0.00001 && <Aviso tipo="practica">Las participaciones suman {textoPorcentaje(suma, 4)}: deberían sumar 100 %.</Aviso>}
          {error && <Aviso tipo="error">{error}</Aviso>}
          {exito && <Aviso tipo="exito">{exito}</Aviso>}
          {gestionar && (
            <div className="acciones-linea">
              <button type="button" className="boton secundario chico" onClick={() => { setExito(''); setFilas([...filas, filaSocio()]); }}>Agregar socio</button>
              <button className="boton primario chico" disabled={enviando || !socios.data}>{enviando ? 'Guardando…' : 'Guardar socios'}</button>
            </div>
          )}
        </div>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ Tratamiento tributario de cuentas */

const NOMBRES_TIPO: Record<TratamientoCuenta['tipo'], string> = { ingreso: 'Ingresos', costo: 'Costos', gasto: 'Gastos' };

/** Cuentas de resultado y cómo entran a la renta: normal, agregado (gasto rechazado) o deducción (ingreso no renta). */
export function TablaTratamientos({ gestionar }: { gestionar: boolean }) {
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState('');
  const [soloMarcadas, setSoloMarcadas] = useState(false);
  const [guardando, setGuardando] = useState('');
  const [error, setError] = useState('');
  const consulta = useQuery({
    queryKey: ['impuestos', 'tratamientos'],
    queryFn: async () => comoLista((await api.get<TratamientoCuenta[] | { datos: TratamientoCuenta[] }>('/renta/tratamientos')).data),
  });
  const texto = filtro.trim().toLowerCase();
  const cuentas = (consulta.data ?? []).filter(
    (c) => (!soloMarcadas || c.tratamiento !== 'normal') && (!texto || c.codigo.toLowerCase().includes(texto) || c.nombre.toLowerCase().includes(texto)),
  );
  const marcadas = (consulta.data ?? []).filter((c) => c.tratamiento !== 'normal').length;

  const cambiar = async (cuentaId: string, tratamiento: TratamientoCuenta['tratamiento']) => {
    setError('');
    setGuardando(cuentaId);
    try {
      await api.put(`/renta/tratamientos/${cuentaId}`, { tratamiento });
      qc.setQueryData<TratamientoCuenta[]>(['impuestos', 'tratamientos'], (lista) => lista?.map((c) => (c.cuentaId === cuentaId ? { ...c, tratamiento } : c)));
      await qc.invalidateQueries({ queryKey: ['impuestos', 'renta'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setGuardando('');
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla">
        <div>
          <h2>Tratamiento tributario de cuentas <PorValidar /></h2>
          <p className="tenue chico">
            Cómo entra cada cuenta de resultado a la renta líquida imponible. <strong>Agregado</strong>: gasto rechazado o no deducible (se suma su saldo deudor del año).{' '}
            <strong>Deducción</strong>: ingreso no renta o exento (se resta su saldo acreedor). Confírmalo con tu contador.
          </p>
        </div>
      </div>
      <div className="encabezado-tabla filtros-tratamiento">
        <input type="search" value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Buscar por código o nombre" aria-label="Buscar cuenta" />
        <label className="casilla">
          <input type="checkbox" checked={soloMarcadas} onChange={(e) => setSoloMarcadas(e.target.checked)} />
          Solo con tratamiento especial ({marcadas})
        </label>
      </div>
      {(error || consulta.error) && <div className="encabezado-tabla"><Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso></div>}
      <div className="tabla-desplazable tabla-tratamientos">
        <table className="tabla compacta">
          <thead><tr><th scope="col">Cuenta</th><th scope="col">Tipo</th><th scope="col">Tratamiento</th></tr></thead>
          <tbody>
            {consulta.isLoading && <tr><td colSpan={3} className="tenue centrado">Cargando…</td></tr>}
            {consulta.data && cuentas.length === 0 && <tr><td colSpan={3} className="tenue centrado">No hay cuentas que coincidan.</td></tr>}
            {cuentas.map((c) => (
              <tr key={c.cuentaId}>
                <td><span className="codigo-cuenta">{c.codigo}</span> {c.nombre}</td>
                <td className="tenue chico">{NOMBRES_TIPO[c.tipo] ?? c.tipo}</td>
                <td>
                  {gestionar ? (
                    <select value={c.tratamiento} onChange={(e) => cambiar(c.cuentaId, e.target.value as TratamientoCuenta['tratamiento'])} disabled={guardando === c.cuentaId} aria-label={`Tratamiento de ${c.codigo} ${c.nombre}`}>
                      {TRATAMIENTOS.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
                    </select>
                  ) : c.tratamiento === 'normal' ? (
                    <span className="tenue">Normal</span>
                  ) : (
                    <span className="insignia practica">{TRATAMIENTOS.find((t) => t.valor === c.tratamiento)?.texto}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
