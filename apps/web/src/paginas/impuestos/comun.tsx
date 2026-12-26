import { ChangeEvent, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { abrirPdf, api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { nombreDocumento, plural } from '../../formato';
import { leerPlanilla } from '../../planillas';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { esPeriodo, mesAnterior, mesSiguiente, nombreMes } from './tipos';

/** El mes que se declara por defecto: el anterior al mes en curso. */
export const periodoPorDefecto = () => mesAnterior(hoy().slice(0, 7));

/** Período elegido, guardado en la dirección (?periodo=AAAA-MM) para que se conserve al ir y volver. */
export function usePeriodo(clave = 'periodo') {
  const [parametros, setParametros] = useSearchParams();
  const leido = parametros.get(clave);
  const periodo = esPeriodo(leido) ? leido : periodoPorDefecto();
  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  return { periodo, parametros, cambiar };
}

/** Selector de mes con flechas para ir al anterior o al siguiente. */
export function SelectorPeriodo({ periodo, alCambiar }: { periodo: string; alCambiar(p: string): void }) {
  const actual = hoy().slice(0, 7);
  const siguiente = mesSiguiente(periodo);
  return (
    <div className="acciones-linea selector-periodo">
      <button type="button" className="boton fantasma chico" onClick={() => alCambiar(mesAnterior(periodo))} aria-label="Mes anterior">←</button>
      <label className="filtro-fecha">
        <span className="visualmente-oculto">Período</span>
        <input type="month" value={periodo} max={actual} onChange={(e) => esPeriodo(e.target.value) && alCambiar(e.target.value)} required />
      </label>
      <button type="button" className="boton fantasma chico" onClick={() => alCambiar(siguiente)} disabled={siguiente > actual} aria-label="Mes siguiente">→</button>
    </div>
  );
}

/** Enlace a lo que respalda una línea: la compra, el documento (su PDF) o la ruta que indicó la API. */
export function EnlaceDocumento({ tipo, id, enlace, tipoDte, folio, texto }: { tipo?: string; id?: string | null; enlace?: string | null; tipoDte: number | null; folio: number | null; texto?: string }) {
  const nombre = texto ?? (tipoDte ? nombreDocumento(tipoDte, folio) : folio ? `N° ${folio}` : 'Sin documento');
  // Un documento emitido con folio se abre en su PDF: la lista de Documentos no busca uno en particular.
  const pdf = tipo === 'documento' && id && folio;
  if (!pdf && enlace && enlace.startsWith('/')) return <Link to={enlace}>{nombre}</Link>;
  if (!id) return <>{nombre}</>;
  if (tipo === 'compra') return <Link to={`/compras/${id}`}>{nombre}</Link>;
  if (pdf) {
    return (
      <button type="button" className="enlace-boton" onClick={() => abrirPdf(id).catch(() => undefined)} title="Ver el PDF">
        {nombre}
      </button>
    );
  }
  return <>{nombre}</>;
}

/** Empresa y período: solo aparece en el papel. */
export function EncabezadoImpresion({ titulo, periodo, razonSocial, rut }: { titulo: string; periodo: string; razonSocial: string; rut: string }) {
  return (
    <div className="solo-impresion encabezado-impresion">
      <strong>{razonSocial}</strong> · RUT {rut}
      <div>{titulo} · {nombreMes(periodo)}</div>
    </div>
  );
}

const MAXIMO = 50_000;
const VISTA = 6;

/**
 * Importar una planilla del SII (CSV o Excel): se lee en el navegador, se muestra una vista previa y se envía a la API
 * con todas las celdas como texto. `enviar` devuelve lo que se muestra como resultado.
 */
export function DialogoImportar({
  titulo,
  ayuda,
  boton,
  alCerrar,
  enviar,
}: {
  titulo: string;
  ayuda: ReactNode;
  boton: string;
  alCerrar(): void;
  enviar(filas: string[][], nombreArchivo: string): Promise<ReactNode>;
}) {
  const [archivo, setArchivo] = useState('');
  const [filas, setFilas] = useState<string[][]>([]);
  const [resultado, setResultado] = useState<ReactNode>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    try {
      if (/\.xls$/i.test(f.name)) throw new Error('Los archivos .xls antiguos no se pueden leer: ábrelo en Excel y guárdalo como .xlsx o CSV.');
      const leidas = await leerPlanilla(f);
      if (leidas.length < 2) throw new Error('El archivo no tiene filas con datos');
      if (leidas.length > MAXIMO) throw new Error(`El archivo tiene ${leidas.length.toLocaleString('es-CL')} filas: el máximo es ${MAXIMO.toLocaleString('es-CL')}`);
      setArchivo(f.name);
      setFilas(leidas);
    } catch (err) {
      setArchivo('');
      setFilas([]);
      setError(err instanceof Error ? err.message : 'No pudimos leer el archivo');
    }
  };

  const importar = async () => {
    setError('');
    setEnviando(true);
    try {
      setResultado(await enviar(filas, archivo));
    } catch (err) {
      setError(mensajeError(err, 'No pudimos importar el archivo'));
    } finally {
      setEnviando(false);
    }
  };

  const columnas = Math.max(0, ...filas.slice(0, VISTA).map((f) => f.length));

  return (
    <Modal titulo={titulo} alCerrar={alCerrar} ancho>
      <div className="formulario">
        {!resultado && (
          <>
            <div className="tenue">{ayuda}</div>
            <label className="zona-archivo">
              <input type="file" accept=".xlsx,.csv,.txt" onChange={elegir} />
              <strong>{archivo || 'Elegir archivo'}</strong>
              <span className="tenue chico">{archivo ? plural(filas.length, 'fila', 'filas') : 'CSV o Excel (.xlsx)'}</span>
            </label>
          </>
        )}
        {filas.length > 0 && !resultado && (
          <>
            <h3 className="subtitulo">Vista previa: primeras {Math.min(VISTA, filas.length)} filas</h3>
            <div className="tabla-desplazable vista-cartola">
              <table className="tabla compacta">
                <tbody>
                  {filas.slice(0, VISTA).map((f, i) => (
                    <tr key={i}>
                      <td className="tenue chico">{i + 1}</td>
                      {Array.from({ length: columnas }, (_, j) => <td key={j}>{f[j] ?? ''}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {resultado}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          {resultado ? (
            <button className="boton primario" onClick={alCerrar}>Listo</button>
          ) : (
            <>
              <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
              <button className="boton primario" onClick={importar} disabled={enviando || !filas.length}>{enviando ? 'Importando…' : boton}</button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Descarga un archivo que entrega la API (por ejemplo, el libro en CSV) con el token de la sesión. */
export async function descargarDesdeApi(ruta: string, params: Record<string, string>, nombre: string) {
  const res = await api.get(ruta, { params, responseType: 'blob' });
  const url = URL.createObjectURL(res.data as Blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
