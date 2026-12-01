import { ChangeEvent, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CAMPOS_IMPORTACION, CampoImportacion, detectarColumnas, parsearCsv } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import type { Sucursal } from '../../tipos';

interface Resultado {
  soloValidar: boolean;
  creados: number;
  actualizados: number;
  omitidos: number;
  errores: { indice: number; mensaje: string }[];
  avisos: { indice: number; mensaje: string }[];
}

type Celda = string | number | boolean | null;
const MAXIMO = 5000;

/** Lee la primera hoja de un Excel o un CSV y devuelve sus filas, con la primera como encabezados. */
async function leerArchivo(archivo: File): Promise<Celda[][]> {
  if (/\.csv$|\.txt$/i.test(archivo.name)) return parsearCsv(await archivo.text());
  const { readSheet } = await import('read-excel-file/browser');
  const filas = (await readSheet(archivo)) as unknown[][];
  return filas.map((fila) =>
    fila.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : (c as Celda) ?? null)),
  );
}

export default function Importar() {
  const qc = useQueryClient();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const [archivo, setArchivo] = useState<string>('');
  const [encabezados, setEncabezados] = useState<string[]>([]);
  const [datos, setDatos] = useState<Celda[][]>([]);
  const [columnas, setColumnas] = useState<Partial<Record<CampoImportacion, number>>>({});
  const [sucursalId, setSucursalId] = useState('');
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    setResultado(null);
    try {
      const filas = await leerArchivo(f);
      if (filas.length < 2) throw new Error('El archivo no tiene filas de productos debajo de los encabezados');
      if (filas.length - 1 > MAXIMO) throw new Error(`El archivo tiene ${filas.length - 1} filas: el máximo por importación es ${MAXIMO.toLocaleString('es-CL')}`);
      const cabeza = filas[0].map((c) => String(c ?? '').trim());
      setArchivo(f.name);
      setEncabezados(cabeza);
      setDatos(filas.slice(1));
      setColumnas(detectarColumnas(cabeza));
    } catch (err) {
      setArchivo('');
      setDatos([]);
      setError(err instanceof Error ? err.message : 'No pudimos leer el archivo');
    }
  };

  const filas = useMemo(
    () =>
      datos.map((fila) => {
        const objeto: Record<string, Celda> = {};
        for (const { campo } of CAMPOS_IMPORTACION) {
          const i = columnas[campo];
          if (i !== undefined) objeto[campo] = fila[i] ?? null;
        }
        return objeto;
      }),
    [datos, columnas],
  );
  const faltan = CAMPOS_IMPORTACION.filter((c) => c.obligatorio && columnas[c.campo] === undefined && !(c.campo === 'precio' && columnas.sku !== undefined));

  const enviar = async (soloValidar: boolean) => {
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.post<Resultado>('/productos/importar', { filas, soloValidar, ...(sucursalId ? { sucursalId } : {}) });
      setResultado(data);
      if (!soloValidar) await Promise.all([qc.invalidateQueries({ queryKey: ['productos'] }), qc.invalidateQueries({ queryKey: ['categorias'] })]);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos procesar la planilla'));
    } finally {
      setOcupado(false);
    }
  };

  // En la planilla, la fila 1 son los encabezados: el producto de índice 0 está en la fila 2.
  const filaDelArchivo = (indice: number) => indice + 2;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/productos">Productos</Link></p>
        <h1>Importar productos</h1>
        <p className="tenue">Sube un Excel (.xlsx) o un CSV con una fila de encabezados. Cada producto se busca por su código interno o, si no trae, por su código de barras: si ya existe se actualiza y si no, se crea.</p>
      </header>

      <section className="tarjeta">
        <h2>1. Elige el archivo</h2>
        <label className="zona-archivo">
          <input type="file" accept=".xlsx,.csv,.txt" onChange={elegir} />
          <strong>{archivo || 'Elegir archivo'}</strong>
          <span className="tenue chico">{archivo ? `${datos.length.toLocaleString('es-CL')} filas de productos` : `Excel o CSV, hasta ${MAXIMO.toLocaleString('es-CL')} productos`}</span>
        </label>
        {error && <Aviso tipo="error">{error}</Aviso>}
      </section>

      {datos.length > 0 && (
        <section className="tarjeta">
          <h2>2. Revisa las columnas</h2>
          <p className="tenue chico">Las detectamos por el nombre de los encabezados. Corrige las que no correspondan.</p>
          <div className="rejilla-2">
            {CAMPOS_IMPORTACION.map((c) => (
              <div className="campo" key={c.campo}>
                <label htmlFor={`col-${c.campo}`}>{c.etiqueta}{c.obligatorio ? ' *' : ''}</label>
                <select
                  id={`col-${c.campo}`}
                  value={columnas[c.campo] ?? ''}
                  onChange={(e) => { setColumnas({ ...columnas, [c.campo]: e.target.value === '' ? undefined : Number(e.target.value) }); setResultado(null); }}
                >
                  <option value="">No importar</option>
                  {encabezados.map((h, i) => <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>)}
                </select>
              </div>
            ))}
            {columnas.stock !== undefined && (sucursales.data?.filter((s) => s.activa).length ?? 0) > 1 && (
              <div className="campo">
                <label htmlFor="suc-imp">Sucursal del stock inicial</label>
                <select id="suc-imp" value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
                  <option value="">{sucursales.data?.find((s) => s.activa)?.nombre} (principal)</option>
                  {sucursales.data?.filter((s) => s.activa).slice(1).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </div>
            )}
          </div>
          {faltan.length > 0 && <Aviso tipo="error">Falta elegir la columna de: {faltan.map((c) => c.etiqueta).join(', ')}</Aviso>}

          <div className="tabla-desplazable">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th>Fila</th>
                  {CAMPOS_IMPORTACION.filter((c) => columnas[c.campo] !== undefined).map((c) => <th key={c.campo}>{c.etiqueta}</th>)}
                </tr>
              </thead>
              <tbody>
                {filas.slice(0, 5).map((f, i) => (
                  <tr key={i}>
                    <td className="tenue">{filaDelArchivo(i)}</td>
                    {CAMPOS_IMPORTACION.filter((c) => columnas[c.campo] !== undefined).map((c) => <td key={c.campo}>{String(f[c.campo] ?? '')}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="tenue chico">Vista previa de las primeras 5 filas.</p>
          <div className="acciones">
            <button className="boton secundario" disabled={ocupado || faltan.length > 0} onClick={() => enviar(true)}>{ocupado ? 'Revisando…' : 'Revisar sin guardar'}</button>
            <button className="boton primario" disabled={ocupado || faltan.length > 0 || !resultado?.soloValidar} onClick={() => enviar(false)} title={resultado?.soloValidar ? undefined : 'Primero revisa la planilla'}>
              Importar
            </button>
          </div>
        </section>
      )}

      {resultado && (
        <section className="tarjeta">
          <h2>{resultado.soloValidar ? '3. Resultado de la revisión' : 'Importación terminada'}</h2>
          <div className="cifras">
            <div><strong>{resultado.creados.toLocaleString('es-CL')}</strong><span>{resultado.soloValidar ? 'se crearán' : 'creados'}</span></div>
            <div><strong>{resultado.actualizados.toLocaleString('es-CL')}</strong><span>{resultado.soloValidar ? 'se actualizarán' : 'actualizados'}</span></div>
            <div className={resultado.omitidos ? 'con-error' : ''}><strong>{resultado.omitidos.toLocaleString('es-CL')}</strong><span>con errores{resultado.soloValidar ? ' (se omitirán)' : ' (omitidos)'}</span></div>
          </div>
          {resultado.soloValidar && <p className="tenue chico">Todavía no se guardó nada. Si está bien, presiona Importar.</p>}
          {!resultado.soloValidar && <Aviso tipo="exito">Listo. <Link to="/productos">Ver los productos</Link></Aviso>}
          {resultado.errores.length > 0 && (
            <details open={resultado.errores.length <= 20}>
              <summary>Filas con errores ({resultado.omitidos})</summary>
              <ul className="lista-errores">
                {resultado.errores.map((e) => <li key={e.indice}><strong>Fila {filaDelArchivo(e.indice)}:</strong> {e.mensaje}</li>)}
              </ul>
            </details>
          )}
          {resultado.avisos.length > 0 && (
            <details>
              <summary>Avisos ({resultado.avisos.length})</summary>
              <ul className="lista-errores">
                {resultado.avisos.map((a) => <li key={a.indice}><strong>Fila {filaDelArchivo(a.indice)}:</strong> {a.mensaje}</li>)}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
