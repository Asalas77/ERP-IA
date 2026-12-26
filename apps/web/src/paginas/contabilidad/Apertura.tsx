import { ChangeEvent, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { esRutValido, formatearPesos, parsearCsv } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { rutVisible } from '../../formato';
import { normalizar, useCuentas } from './comun';
import { hoy, leerMonto, type Asiento, type Cuenta } from './tipos';

type Celda = string | number | boolean | null;
type Columna = 'cuenta' | 'debe' | 'haber' | 'rut' | 'auxiliar';
const COLUMNAS: { campo: Columna; etiqueta: string; obligatorio: boolean; nombres: RegExp }[] = [
  { campo: 'cuenta', etiqueta: 'Código de la cuenta', obligatorio: true, nombres: /^(cuenta|c[oó]digo|cod|codigo cuenta|c[oó]digo de (la )?cuenta|n[°º]? ?cuenta)$/i },
  { campo: 'debe', etiqueta: 'Debe', obligatorio: true, nombres: /^(debe|d[eé]bito|deudor|cargo)s?$/i },
  { campo: 'haber', etiqueta: 'Haber', obligatorio: true, nombres: /^(haber|cr[eé]dito|acreedor|abono)s?$/i },
  { campo: 'rut', etiqueta: 'RUT del auxiliar', obligatorio: false, nombres: /rut/i },
  { campo: 'auxiliar', etiqueta: 'Tipo de auxiliar', obligatorio: false, nombres: /^(auxiliar|tipo auxiliar|tipo)$/i },
];
const MAXIMO = 5000;

/** Lee la primera hoja de un Excel o un CSV, igual que la importación de productos. */
async function leerArchivo(archivo: File): Promise<Celda[][]> {
  if (/\.csv$|\.txt$/i.test(archivo.name)) return parsearCsv(await archivo.text());
  const { readSheet } = await import('read-excel-file/browser');
  const filas = (await readSheet(archivo)) as unknown[][];
  return filas.map((fila) => fila.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : (c as Celda) ?? null)));
}

function detectar(encabezados: string[]): Partial<Record<Columna, number>> {
  const r: Partial<Record<Columna, number>> = {};
  for (const c of COLUMNAS) {
    const i = encabezados.findIndex((h) => c.nombres.test(h.trim()));
    if (i >= 0 && !Object.values(r).includes(i)) r[c.campo] = i;
  }
  // Sin encabezados reconocibles, el orden por defecto es cuenta, debe, haber, RUT.
  if (r.cuenta === undefined && r.debe === undefined && r.haber === undefined && encabezados.length >= 3) return { cuenta: 0, debe: 1, haber: 2, ...(encabezados.length > 3 ? { rut: 3 } : {}) };
  return r;
}

interface FilaApertura {
  fila: number;
  codigo: string;
  cuenta: Cuenta | undefined;
  debe: number;
  haber: number;
  rut: string;
  auxiliarTipo: 'cliente' | 'proveedor' | undefined;
  errores: string[];
  avisos: string[];
}

/**
 * Saldos iniciales al empezar a llevar la contabilidad en ERP-IA: se pega o se sube el balance de cierre del sistema
 * anterior (cuenta, debe, haber y, si corresponde, el RUT del cliente o proveedor) y se registra como asiento de apertura.
 */
export default function Apertura() {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const cuentas = useCuentas(true);
  const [archivo, setArchivo] = useState('');
  const [pegado, setPegado] = useState('');
  const [encabezados, setEncabezados] = useState<string[]>([]);
  const [datos, setDatos] = useState<Celda[][]>([]);
  const [columnas, setColumnas] = useState<Partial<Record<Columna, number>>>({});
  const [fecha, setFecha] = useState(`${hoy().slice(0, 4)}-01-01`);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const cargar = (filas: Celda[][], nombre: string) => {
    if (filas.length < 2) throw new Error('No hay filas de saldos debajo de los encabezados');
    if (filas.length - 1 > MAXIMO) throw new Error(`Son ${filas.length - 1} filas: el máximo es ${MAXIMO.toLocaleString('es-CL')}`);
    const cabeza = filas[0].map((c) => String(c ?? '').trim());
    setArchivo(nombre);
    setEncabezados(cabeza);
    setDatos(filas.slice(1));
    setColumnas(detectar(cabeza));
  };
  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    try {
      cargar(await leerArchivo(f), f.name);
    } catch (err) {
      setArchivo('');
      setDatos([]);
      setError(err instanceof Error ? err.message : 'No pudimos leer el archivo');
    }
  };
  const usarPegado = () => {
    setError('');
    try {
      cargar(parsearCsv(pegado), 'Datos pegados');
    } catch (err) {
      setDatos([]);
      setError(err instanceof Error ? err.message : 'No pudimos leer los datos');
    }
  };

  const filas = useMemo<FilaApertura[]>(() => {
    const porCodigo = new Map((cuentas.data ?? []).map((c) => [c.codigo, c]));
    const celda = (fila: Celda[], c: Columna) => (columnas[c] === undefined ? null : fila[columnas[c]!] ?? null);
    const resultado: FilaApertura[] = [];
    datos.forEach((fila, i) => {
      const codigo = String(celda(fila, 'cuenta') ?? '').trim();
      const debeCrudo = celda(fila, 'debe');
      const haberCrudo = celda(fila, 'haber');
      if (!codigo && !String(debeCrudo ?? '').trim() && !String(haberCrudo ?? '').trim()) return;
      const cuenta = porCodigo.get(codigo);
      const debe = leerMonto(debeCrudo);
      const haber = leerMonto(haberCrudo);
      const rut = String(celda(fila, 'rut') ?? '').trim();
      const tipoTexto = normalizar(String(celda(fila, 'auxiliar') ?? ''));
      const exige = cuenta?.exigeAuxiliar;
      const auxiliarTipo = tipoTexto.startsWith('cli') ? 'cliente' : tipoTexto.startsWith('prov') ? 'proveedor' : exige === 'cliente' || exige === 'proveedor' ? exige : undefined;
      const errores: string[] = [];
      const avisos: string[] = [];
      if (!codigo) errores.push('Falta el código de la cuenta');
      else if (!cuenta) errores.push(`La cuenta ${codigo} no existe en el plan de cuentas`);
      else if (!cuenta.imputable) errores.push(`${codigo} es un grupo: usa una cuenta de detalle`);
      else if (!cuenta.activa) errores.push(`${codigo} está inactiva`);
      if (Number.isNaN(debe) || Number.isNaN(haber)) errores.push('Monto no válido');
      else if (debe < 0 || haber < 0) errores.push('Los montos no pueden ser negativos');
      else if ((debe > 0) === (haber > 0)) errores.push('Debe tener monto en el debe o en el haber (solo en uno)');
      if (rut && !esRutValido(rut)) errores.push('RUT no válido');
      if (rut && !auxiliarTipo) errores.push('Indica si el RUT es de un cliente o de un proveedor');
      if (!rut && (exige === 'cliente' || exige === 'proveedor')) avisos.push(`La cuenta lleva detalle por ${exige}: sin RUT, el saldo queda sin auxiliar`);
      resultado.push({ fila: i + 2, codigo, cuenta, debe: Number.isNaN(debe) ? 0 : debe, haber: Number.isNaN(haber) ? 0 : haber, rut, auxiliarTipo: rut ? auxiliarTipo : undefined, errores, avisos });
    });
    return resultado;
  }, [datos, columnas, cuentas.data]);

  const faltan = COLUMNAS.filter((c) => c.obligatorio && columnas[c.campo] === undefined);
  const totalDebe = filas.reduce((t, f) => t + f.debe, 0);
  const totalHaber = filas.reduce((t, f) => t + f.haber, 0);
  const diferencia = totalDebe - totalHaber;
  const conErrores = filas.filter((f) => f.errores.length).length;
  const listo = filas.length > 0 && !faltan.length && !conErrores && diferencia === 0 && totalDebe > 0;

  const enviar = async () => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<Asiento>('/contabilidad/apertura', {
        fecha,
        lineas: filas.map((f) => ({
          cuentaCodigo: f.codigo,
          debe: f.debe,
          haber: f.haber,
          ...(f.rut && f.auxiliarTipo ? { auxiliarTipo: f.auxiliarTipo, auxiliarRut: f.rut } : {}),
        })),
      });
      await qc.invalidateQueries({ queryKey: ['contabilidad'] });
      navegar(`/contabilidad/asientos/${data.id}`);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos registrar los saldos'));
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
        <h1>Saldos de apertura</h1>
        <p className="tenue">
          Si vienes de otro sistema, carga el balance con que cerraste: una fila por cuenta con su código, el debe y el haber. Para
          clientes y proveedores puedes detallar el saldo de cada uno con su RUT (una fila por RUT). Se registra como un asiento de apertura.
        </p>
      </header>

      <section className="tarjeta">
        <h2>1. Sube o pega los saldos</h2>
        <label className="zona-archivo">
          <input type="file" accept=".xlsx,.csv,.txt" onChange={elegir} />
          <strong>{archivo || 'Elegir archivo'}</strong>
          <span className="tenue chico">{archivo ? `${filas.length.toLocaleString('es-CL')} filas con saldo` : 'Excel o CSV con columnas cuenta, debe, haber y, opcional, RUT'}</span>
        </label>
        <details>
          <summary>O pega las celdas copiadas desde Excel</summary>
          <div className="formulario pegar-saldos">
            <label className="campo">
              <span className="etiqueta">Celdas, con la fila de encabezados</span>
              <textarea rows={6} value={pegado} onChange={(e) => setPegado(e.target.value)} placeholder={'cuenta\tdebe\thaber\trut\n1.1.01.001\t1500000\t0\n2.1.01.001\t0\t350000\t76.086.428-5'} spellCheck={false} />
            </label>
            <div className="acciones">
              <button type="button" className="boton secundario" onClick={usarPegado} disabled={!pegado.trim()}>Usar estos datos</button>
            </div>
          </div>
        </details>
        {error && !datos.length && <Aviso tipo="error">{error}</Aviso>}
      </section>

      {datos.length > 0 && (
        <section className="tarjeta">
          <h2>2. Revisa las columnas y la fecha</h2>
          <div className="rejilla-2">
            {COLUMNAS.map((c) => (
              <div className="campo" key={c.campo}>
                <label htmlFor={`col-${c.campo}`}>{c.etiqueta}{c.obligatorio ? ' *' : ''}</label>
                <select id={`col-${c.campo}`} value={columnas[c.campo] ?? ''} onChange={(e) => setColumnas({ ...columnas, [c.campo]: e.target.value === '' ? undefined : Number(e.target.value) })}>
                  <option value="">{c.obligatorio ? 'Elige la columna' : 'No viene'}</option>
                  {encabezados.map((h, i) => <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>)}
                </select>
              </div>
            ))}
            <Campo etiqueta="Fecha de apertura" type="date" valor={fecha} alCambiar={setFecha} required ayuda="Normalmente, el primer día del ejercicio. El mes debe estar abierto." />
          </div>
          {faltan.length > 0 && <Aviso tipo="error">Falta elegir la columna de: {faltan.map((c) => c.etiqueta).join(', ')}</Aviso>}
        </section>
      )}

      {datos.length > 0 && !faltan.length && (
        <section className="tarjeta">
          <h2>3. Vista previa</h2>
          <div className="cifras">
            <div><span className="tenue chico">Total debe</span><strong>{formatearPesos(totalDebe)}</strong></div>
            <div><span className="tenue chico">Total haber</span><strong>{formatearPesos(totalHaber)}</strong></div>
            <div className={diferencia ? 'con-error' : undefined}>
              <span className="chico">Diferencia</span>
              <strong>{diferencia ? formatearPesos(Math.abs(diferencia)) : 'Cuadra'}</strong>
              {diferencia !== 0 && <span className="chico">{diferencia > 0 ? 'Falta en el haber' : 'Falta en el debe'}</span>}
            </div>
          </div>
          {diferencia !== 0 && <p className="tenue chico">La diferencia no se ajusta sola: corrige los saldos (por ejemplo, el resultado acumulado) hasta que cuadren.</p>}
          {conErrores > 0 && <Aviso tipo="error">{conErrores === 1 ? 'Una fila tiene errores' : `${conErrores} filas tienen errores`}: corrígelas en la planilla y vuelve a cargarla.</Aviso>}
          <div className="tabla-desplazable vista-apertura">
            <table className="tabla compacta">
              <thead>
                <tr><th scope="col">Fila</th><th scope="col">Cuenta</th><th scope="col" className="numero">Debe</th><th scope="col" className="numero">Haber</th><th scope="col">Auxiliar</th></tr>
              </thead>
              <tbody>
                {filas.map((f) => (
                  <tr key={f.fila} className={f.errores.length ? 'fila-con-error' : undefined}>
                    <td className="tenue">{f.fila}</td>
                    <td>
                      <span className="codigo-cuenta">{f.codigo || '—'}</span> {f.cuenta?.nombre}
                      {f.errores.map((e) => <div key={e} className="texto-peligro chico">{e}</div>)}
                      {f.avisos.map((a) => <div key={a} className="tenue chico">{a}</div>)}
                    </td>
                    <td className="numero">{f.debe ? formatearPesos(f.debe) : ''}</td>
                    <td className="numero">{f.haber ? formatearPesos(f.haber) : ''}</td>
                    <td className="chico">{f.rut ? `${f.auxiliarTipo === 'cliente' ? 'Cliente' : f.auxiliarTipo === 'proveedor' ? 'Proveedor' : ''} ${esRutValido(f.rut) ? rutVisible(f.rut) : f.rut}` : <span className="tenue">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button className="boton primario" onClick={enviar} disabled={!listo || enviando} title={listo ? undefined : 'Los saldos deben cuadrar y no tener errores'}>
              {enviando ? 'Registrando…' : `Registrar asiento de apertura por ${formatearPesos(totalDebe)}`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
