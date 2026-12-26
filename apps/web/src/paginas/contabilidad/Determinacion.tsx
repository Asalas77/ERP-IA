import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { normalizar, SelectorCuenta, textoCuenta } from './comun';
import type { Cuenta, CuentaCorta, FilaDeterminacion } from './tipos';

const claveFila = (f: FilaDeterminacion) => `${f.clave}|${f.referencia?.id ?? ''}`;

/**
 * Qué cuenta usa cada asiento automático. Cada clave tiene una cuenta por defecto; las ventas, el costo, el inventario
 * y los gastos pueden ir a otra cuenta según la categoría del producto o del gasto.
 */
export default function Determinacion() {
  const qc = useQueryClient();
  const [texto, setTexto] = useState('');
  const [error, setError] = useState('');
  const [guardado, setGuardado] = useState('');
  const filas = useQuery({ queryKey: ['contabilidad', 'determinacion'], queryFn: async () => (await api.get<FilaDeterminacion[]>('/contabilidad/determinacion')).data });

  const guardar = async (f: FilaDeterminacion, cuenta: Cuenta | null) => {
    setError('');
    setGuardado('');
    try {
      await api.put('/contabilidad/determinacion', { clave: f.clave, referenciaId: f.referencia?.id ?? null, cuentaId: cuenta?.id ?? null });
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'determinacion'] });
      setGuardado(`${f.descripcion}${f.referencia ? ` (${f.referencia.nombre})` : ''}: ${cuenta ? textoCuenta(cuenta) : 'usa la cuenta por defecto'}.`);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const q = normalizar(texto.trim());
  const visibles = (filas.data ?? []).filter((f) => !q || normalizar(`${f.clave} ${f.descripcion} ${f.referencia?.nombre ?? ''} ${f.cuenta?.codigo ?? ''} ${f.cuenta?.nombre ?? ''}`).includes(q));
  const grupos: { grupo: string; filas: FilaDeterminacion[] }[] = [];
  for (const f of visibles) {
    const g = grupos.find((x) => x.grupo === f.grupo);
    if (g) g.filas.push(f);
    else grupos.push({ grupo: f.grupo, filas: [f] });
  }
  const porDefecto = (clave: string) => filas.data?.find((f) => f.clave === clave && !f.referencia)?.cuenta ?? null;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
        <h1>Determinación de cuentas</h1>
        <p className="tenue">
          Qué cuenta usan los asientos automáticos. Un cambio rige para lo que se contabilice desde ahora; para aplicarlo a lo
          anterior, recontabiliza el período.
        </p>
      </header>
      {(error || filas.error) && <Aviso tipo="error">{error || mensajeError(filas.error)}</Aviso>}
      {guardado && <Aviso tipo="exito">Guardado. {guardado}</Aviso>}

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por concepto, categoría o cuenta…" aria-label="Buscar en la determinación" value={texto} onChange={(e) => setTexto(e.target.value)} />
      </section>

      {filas.data && grupos.length === 0 && <section className="tarjeta"><p className="vacio tenue">Nada coincide con la búsqueda.</p></section>}
      {grupos.map((g) => (
        <section key={g.grupo} className="tarjeta sin-relleno">
          <div className="tarjeta-encabezado"><h2>{g.grupo}</h2></div>
          <table className="tabla compacta tabla-determinacion">
            <thead><tr><th scope="col">Concepto</th><th scope="col">Cuenta</th></tr></thead>
            <tbody>
              {g.filas.map((f) => (
                <Fila key={claveFila(f)} fila={f} defecto={f.referencia ? porDefecto(f.clave) : null} alGuardar={(c) => guardar(f, c)} />
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

function Fila({ fila, defecto, alGuardar }: { fila: FilaDeterminacion; defecto: CuentaCorta | null; alGuardar(c: Cuenta | null): Promise<void> }) {
  const [cambiando, setCambiando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const etiqueta = `Cuenta para ${fila.descripcion}${fila.referencia ? ` (${fila.referencia.nombre})` : ''}`;
  const elegir = async (c: Cuenta | null) => {
    if (!c) return setCambiando(true);
    setOcupado(true);
    await alGuardar(c);
    setOcupado(false);
    setCambiando(false);
  };
  const quitar = async () => {
    setOcupado(true);
    await alGuardar(null);
    setOcupado(false);
  };
  return (
    <tr className={fila.referencia ? 'fila-referencia' : undefined}>
      <td>
        {fila.referencia ? (
          <>
            <span className="tenue">↳ </span>{fila.referencia.nombre}
            <div className="tenue chico">{fila.referencia.tipo === 'categoria' ? 'Categoría de productos' : 'Categoría de gasto'}</div>
          </>
        ) : (
          <>
            <strong>{fila.descripcion}</strong>
            <div className="tenue chico"><code>{fila.clave}</code></div>
          </>
        )}
      </td>
      <td className="celda-cuenta">
        <SelectorCuenta etiqueta={etiqueta} ocultarEtiqueta valor={cambiando ? null : fila.cuenta} alCambiar={elegir} deshabilitado={ocupado} />
        <div className="acciones-fila">
          {cambiando && fila.cuenta && <button type="button" className="boton fantasma chico" onClick={() => setCambiando(false)}>Cancelar</button>}
          {!cambiando && fila.referencia && fila.cuenta && (
            <button type="button" className="boton fantasma chico" onClick={quitar} disabled={ocupado}>Usar la cuenta por defecto</button>
          )}
        </div>
        {fila.referencia && !fila.cuenta && (
          <small className="tenue chico">Sin elegir: usa {defecto ? textoCuenta(defecto) : 'la cuenta por defecto'}.</small>
        )}
        {!fila.referencia && !fila.cuenta && !cambiando && <small className="texto-peligro chico">Sin cuenta: los asientos de este concepto fallarán.</small>}
      </td>
    </tr>
  );
}
