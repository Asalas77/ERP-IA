import { type FormEvent, type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaDia } from '../formato';
import { hoy } from '../paginas/compras/tipos';
import { aEntero, SelectorCuentaTesoreria } from '../paginas/tesoreria/comun';
import { Aviso, Campo } from './Campos';
import Modal from './Modal';

/** Piezas del saldo a favor que comparten los clientes y los proveedores: usarlo en documentos, devolver el dinero y su historial. */

export type MedioDevolucion = 'transferencia' | 'efectivo';

/** Lo común a un uso del saldo a favor de un cliente o de un proveedor. */
export interface UsoAnticipo {
  id: string;
  numero: number;
  tipo: 'aplicacion' | 'devolucion';
  fecha: string;
  monto: number;
  estado: 'vigente' | 'anulado';
  medio: MedioDevolucion | null;
  cuentaTesoreria: { id: string; nombre: string } | null;
  nota: string | null;
  asientoId: string | null;
  creadoEn: string;
}

export interface DocumentoPendiente {
  id: string;
  texto: string;
  /** AAAA-MM-DD, o vacío si no tiene. */
  vence: string;
  saldo: number;
}

/** Un uso puede salir de varios cobros o pagos: viene en cada uno y se muestra una sola vez, el más nuevo primero. */
export function usosDe<T extends UsoAnticipo>(origenes: { usosAnticipo?: T[] }[]): T[] {
  const unicos = new Map(origenes.flatMap((o) => o.usosAnticipo ?? []).map((u) => [u.id, u]));
  return [...unicos.values()].sort((a, b) => b.numero - a.numero);
}

/** Las partes de un uso que van al mismo documento, sumadas: una factura puede pagarse con varios cobros. */
export function porDocumento<L extends { monto: number }>(lineas: L[], documento: (l: L) => string | null): L[] {
  const sumadas = new Map<string, L>();
  for (const l of lineas) {
    const id = documento(l);
    if (id) sumadas.set(id, { ...l, monto: l.monto + (sumadas.get(id)?.monto ?? 0) });
  }
  return [...sumadas.values()];
}

/** Reparte lo disponible entre los documentos, primero lo que vence antes. */
function repartir(documentos: DocumentoPendiente[], disponible: number): Record<string, string> {
  const montos: Record<string, string> = {};
  let resto = disponible;
  for (const d of documentos) {
    if (resto <= 0) break;
    const parte = Math.min(resto, d.saldo);
    montos[d.id] = String(parte);
    resto -= parte;
  }
  return montos;
}

interface PropsDialogo {
  titulo: string;
  disponible: number;
  alCerrar(): void;
  alListo(): Promise<void>;
}

/** Paga documentos pendientes con el saldo a favor. Propone los que vencen antes; los montos se cambian a mano. */
export function UsarSaldo({ titulo, disponible, documentos, error: errorCarga, vacio, enviar, alCerrar, alListo }: PropsDialogo & {
  /** undefined mientras cargan. */
  documentos: DocumentoPendiente[] | undefined;
  error?: unknown;
  vacio: string;
  enviar(d: { fecha: string; aplicaciones: { id: string; monto: number }[] }): Promise<unknown>;
}) {
  if (documentos?.length) return <FormUsarSaldo {...{ titulo, disponible, documentos, enviar, alCerrar, alListo }} />;
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      {errorCarga ? <Aviso tipo="error">{mensajeError(errorCarga)}</Aviso> : <p className="tenue">{documentos ? vacio : 'Cargando…'}</p>}
      <div className="acciones"><button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button></div>
    </Modal>
  );
}

function FormUsarSaldo({ titulo, disponible, documentos, enviar, alCerrar, alListo }: PropsDialogo & {
  documentos: DocumentoPendiente[];
  enviar(d: { fecha: string; aplicaciones: { id: string; monto: number }[] }): Promise<unknown>;
}) {
  const orden = [...documentos].sort((a, b) => a.vence.localeCompare(b.vence));
  const [montos, setMontos] = useState(() => repartir(orden, disponible));
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const total = orden.reduce((t, d) => t + aEntero(montos[d.id] ?? ''), 0);

  const usar = async (e: FormEvent) => {
    e.preventDefault();
    const pasado = orden.find((d) => aEntero(montos[d.id] ?? '') > d.saldo);
    if (pasado) return setError(`A ${pasado.texto} se le aplica más que su saldo (${formatearPesos(pasado.saldo)})`);
    if (orden.some((d) => aEntero(montos[d.id] ?? '') < 0)) return setError('Los montos no pueden ser negativos');
    if (total > disponible) return setError(`Hay ${formatearPesos(disponible)} a favor y estás usando ${formatearPesos(total)}`);
    setError('');
    setEnviando(true);
    try {
      await enviar({ fecha, aplicaciones: orden.map((d) => ({ id: d.id, monto: aEntero(montos[d.id] ?? '') })).filter((a) => a.monto > 0) });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={titulo} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={usar}>
        <p className="tenue">Hay {formatearPesos(disponible)} a favor. Proponemos pagar primero lo que vence antes.</p>
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th><th scope="col" className="numero">Usar</th></tr></thead>
            <tbody>
              {orden.map((d) => (
                <tr key={d.id}>
                  <td>{d.texto}</td>
                  <td className={`sin-salto${d.vence && d.vence < hoy() ? ' texto-peligro' : ''}`}>{d.vence ? fechaDia(d.vence) : '—'}</td>
                  <td className="numero">{formatearPesos(d.saldo)}</td>
                  <td className="numero"><input className="corto" inputMode="numeric" aria-label={`Monto para ${d.texto}`} value={montos[d.id] ?? ''} onChange={(e) => setMontos({ ...montos, [d.id]: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="totales">
          <dt>Se usa</dt><dd className={total > disponible ? 'texto-peligro' : undefined}>{formatearPesos(total)}</dd>
          <dt>Queda a favor</dt><dd>{formatearPesos(Math.max(0, disponible - total))}</dd>
        </dl>
        <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || total <= 0}>{enviando ? 'Guardando…' : `Usar ${formatearPesos(total)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

export interface DatosDevolucionDinero {
  fecha: string;
  monto: number;
  medio: MedioDevolucion;
  cuentaTesoreriaId?: string;
  nota?: string;
}

/** El saldo a favor se devuelve en dinero: a un cliente se le paga; un proveedor lo devuelve. */
export function DevolverDinero({ titulo, explicacion, disponible, etiquetaCuenta, accion, enviar, alCerrar, alListo }: PropsDialogo & {
  explicacion: string;
  etiquetaCuenta: string;
  /** Verbo del botón: «Devolver» o «Registrar». */
  accion: string;
  enviar(d: DatosDevolucionDinero): Promise<unknown>;
}) {
  const [monto, setMonto] = useState(String(disponible));
  const [medio, setMedio] = useState<MedioDevolucion>('transferencia');
  const [cuentaId, setCuentaId] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valor = aEntero(monto);

  const devolver = async (e: FormEvent) => {
    e.preventDefault();
    if (valor > disponible) return setError(`Solo hay ${formatearPesos(disponible)} a favor`);
    setError('');
    setEnviando(true);
    try {
      await enviar({ fecha, monto: valor, medio, cuentaTesoreriaId: medio === 'transferencia' ? cuentaId : undefined, nota: nota.trim() || undefined });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={devolver}>
        <p className="tenue">{explicacion}</p>
        <Campo etiqueta="Monto" inputMode="numeric" valor={monto} alCambiar={setMonto} required ayuda={`Hay ${formatearPesos(disponible)} a favor`} />
        <label className="campo">
          <span className="etiqueta">Medio</span>
          <select value={medio} onChange={(e) => setMedio(e.target.value as MedioDevolucion)}>
            <option value="transferencia">Transferencia</option>
            <option value="efectivo">Efectivo</option>
          </select>
        </label>
        {medio === 'transferencia' && <SelectorCuentaTesoreria etiqueta={etiquetaCuenta} valor={cuentaId} alCambiar={setCuentaId} />}
        <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={300} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || valor <= 0}>{enviando ? 'Guardando…' : `${accion} ${formatearPesos(valor)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

/** En qué se usó el saldo a favor. `detalle` dice a qué documentos fue y de qué cobro o pago salió. */
export function HistorialUsos<T extends UsoAnticipo>({ usos, devolucion, detalle, alAnular, ocupado }: {
  usos: T[];
  /** Cómo se llama devolver el dinero: «Dinero devuelto» o «El proveedor devolvió el dinero». */
  devolucion: string;
  detalle(u: T): ReactNode;
  /** Sin él, no se puede anular. */
  alAnular?(u: T): void;
  ocupado?: boolean;
}) {
  const { puede } = useAuth();
  return (
    <div className="tabla-ancha">
      <table className="tabla compacta">
        <thead><tr><th scope="col">Uso</th><th scope="col">Detalle</th><th scope="col" className="numero">Monto</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
        <tbody>
          {usos.map((u) => (
            <tr key={u.id} className={u.estado === 'anulado' ? 'inactiva' : undefined}>
              <td>
                <strong>N° {u.numero}</strong> {u.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}
                <div className="tenue chico">{fechaDia(u.fecha)}</div>
              </td>
              <td className="chico">
                {u.tipo === 'devolucion' && <div>{devolucion}{u.medio === 'efectivo' ? ' en efectivo' : u.cuentaTesoreria ? ` por transferencia, ${u.cuentaTesoreria.nombre}` : ' por transferencia'}</div>}
                {detalle(u)}
                {u.nota && <div className="tenue">{u.nota}</div>}
              </td>
              <td className="numero">{formatearPesos(u.monto)}</td>
              <td className="numero">
                <div className="acciones-fila">
                  {u.asientoId && puede('contabilidad.ver') && <Link to={`/contabilidad/asientos/${u.asientoId}`} className="boton fantasma chico">Asiento</Link>}
                  {u.estado === 'vigente' && alAnular && <button type="button" className="boton fantasma chico" disabled={ocupado} aria-label={`Anular el uso N° ${u.numero}`} onClick={() => alAnular(u)}>Anular</button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
