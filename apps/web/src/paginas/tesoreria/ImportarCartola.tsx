import { ChangeEvent, useState } from 'react';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import Modal from '../../componentes/Modal';
import { leerPlanilla } from '../../planillas';
import type { ResultadoCartola } from './tipos';

const MAXIMO = 20_000;
const VISTA = 8;

/** Importar una cartola bancaria: se lee en el navegador, se muestra una vista previa y se envía a la API. */
export default function ImportarCartola({ cuentaId, alCerrar, alImportar }: { cuentaId: string; alCerrar(): void; alImportar(): Promise<void> }) {
  const [archivo, setArchivo] = useState('');
  const [filas, setFilas] = useState<string[][]>([]);
  const [resultado, setResultado] = useState<ResultadoCartola | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    setResultado(null);
    try {
      const leidas = await leerPlanilla(f);
      if (leidas.length < 2) throw new Error('El archivo no tiene movimientos');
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
      const { data } = await api.post<ResultadoCartola>(`/tesoreria/cuentas/${cuentaId}/cartolas`, { nombreArchivo: archivo, filas });
      setResultado(data);
      await alImportar();
    } catch (err) {
      setError(mensajeError(err, 'No pudimos importar la cartola'));
    } finally {
      setEnviando(false);
    }
  };

  const columnas = Math.max(0, ...filas.slice(0, VISTA).map((f) => f.length));

  return (
    <Modal titulo="Importar cartola" alCerrar={alCerrar} ancho>
      <div className="formulario">
        {!resultado && (
          <>
            <p className="tenue">Descarga la cartola desde el sitio de tu banco en Excel o CSV y súbela tal cual. Reconocemos los formatos de BancoEstado, Banco de Chile, Santander, BCI, Scotiabank e Itaú, y cualquier archivo con fecha, descripción y monto (o cargo y abono). Si importas dos veces la misma cartola, los movimientos no se duplican.</p>
            <label className="zona-archivo">
              <input type="file" accept=".xlsx,.csv,.txt" onChange={elegir} />
              <strong>{archivo || 'Elegir archivo'}</strong>
              <span className="tenue chico">{archivo ? plural(filas.length, 'fila', 'filas') : 'Excel (.xlsx) o CSV'}</span>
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
            <p className="tenue chico">Las filas de título del banco se saltan solas: buscamos la fila de encabezados con la fecha y el monto.</p>
          </>
        )}
        {resultado && (
          <>
            <Aviso tipo="exito">
              Cartola importada. Formato reconocido: <strong>{resultado.formato}</strong>.
            </Aviso>
            <div className="cifras cifras-4">
              <div><span className="tenue chico">Filas leídas</span><strong>{resultado.filas}</strong></div>
              <div><span className="tenue chico">Movimientos nuevos</span><strong>{resultado.nuevas}</strong></div>
              <div><span className="tenue chico">Ya estaban</span><strong>{resultado.repetidas}</strong></div>
              <div><span className="tenue chico">Propuestas de conciliación</span><strong>{resultado.propuestas}</strong></div>
            </div>
            {resultado.ignoradas.length > 0 && (
              <details>
                <summary>{plural(resultado.ignoradas.length, 'fila ignorada', 'filas ignoradas')}</summary>
                <ul className="lista-errores">
                  {resultado.ignoradas.map((x, i) => <li key={i}>Fila {x.fila}: {x.motivo}</li>)}
                </ul>
              </details>
            )}
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          {resultado ? (
            <button className="boton primario" onClick={alCerrar}>Listo</button>
          ) : (
            <>
              <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
              <button className="boton primario" onClick={importar} disabled={enviando || !filas.length}>{enviando ? 'Importando…' : 'Importar movimientos'}</button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
