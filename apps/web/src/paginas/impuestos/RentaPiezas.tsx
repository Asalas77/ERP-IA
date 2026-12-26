import { FormEvent, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { leerMonto, numeroAsiento } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { ConfirmarEnLinea, montoConSigno } from './comun-renta';
import { textoPorcentaje, type AjusteRenta, type Determinacion } from './tipos-renta';

/** El ajuste manual (tipo reemplazo) de una clave, si existe. */
export const reemplazoDe = (d: Determinacion, clave: string) => d.ajustes.find((a) => a.tipo === 'reemplazo' && a.clave === clave);

export type Ejecutar = (accion: () => Promise<unknown>, mensaje?: string) => Promise<boolean>;

export function EnlaceAsiento({ texto, asiento, ver }: { texto: string; asiento: { id: string; numero: number; anio: number }; ver: boolean }) {
  return (
    <div>
      <span className="tenue chico">{texto}</span>
      {ver ? <Link to={`/contabilidad/asientos/${asiento.id}`}>Asiento {numeroAsiento(asiento)}</Link> : <strong>Asiento {numeroAsiento(asiento)}</strong>}
    </div>
  );
}

/** Confirmación de una acción del flujo (aprobar, contabilizar), en un diálogo. */
export function DialogoAccion({ titulo, boton, children, alCerrar, alConfirmar }: { titulo: string; boton: string; children: ReactNode; alCerrar(): void; alConfirmar(): Promise<boolean> }) {
  const [enviando, setEnviando] = useState(false);
  const confirmar = async (e: FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    await alConfirmar();
    alCerrar();
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={confirmar}>
        {children}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Procesando…' : boton}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Las cifras principales: RLI, impuesto, PPM y resultado. */
export function ResumenCifras({ d }: { d: Determinacion }) {
  const transparente = d.regimen === 'pro_pyme_transparente';
  return (
    <div className="cifras cifras-4">
      <div><span className="tenue chico">Renta líquida imponible</span><strong>{formatearPesos(d.rli)}</strong></div>
      <div><span className="tenue chico">Impuesto ({textoPorcentaje(d.tasa)})</span><strong>{formatearPesos(d.impuesto)}</strong></div>
      <div><span className="tenue chico">PPM reajustados</span><strong>{formatearPesos(d.ppm.reajustado)}</strong></div>
      <div className={d.resultado > 0 ? 'con-aviso' : undefined}>
        <span className="tenue chico">{transparente ? 'Resultado' : d.resultado > 0 ? 'A pagar' : d.resultado < 0 ? 'A devolver' : 'Resultado'}</span>
        <strong>{formatearPesos(Math.abs(d.resultado))}</strong>
      </div>
    </div>
  );
}

/** Reemplaza el monto automático de una clave (una línea, las existencias de la CM o el movimiento del DDAN). */
export function DialogoReemplazo({ anio, clave, titulo, actual, ayuda, alCerrar, ejecutar }: { anio: number; clave: string; titulo: string; actual: number; ayuda: string; alCerrar(): void; ejecutar: Ejecutar }) {
  const [monto, setMonto] = useState(actual ? actual.toLocaleString('es-CL') : '');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = leerMonto(monto);
    if (!Number.isFinite(valor)) return setError('Escribe un monto en pesos (puede ser negativo)');
    if (motivo.trim().length < 5) return setError('El motivo debe tener al menos 5 caracteres');
    setError('');
    setEnviando(true);
    const ok = await ejecutar(() => api.post(`/renta/${anio}/ajustes`, { tipo: 'reemplazo', clave, monto: valor, motivo: motivo.trim() }), 'Monto ajustado.');
    if (ok) alCerrar();
    else setEnviando(false);
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Monto actual: <strong>{montoConSigno(actual)}</strong>. El cálculo automático se sigue mostrando al lado, y el ajuste se mantiene al recalcular.</p>
        <Campo etiqueta="Monto nuevo" valor={monto} alCambiar={setMonto} required inputMode="numeric" ayuda={ayuda} />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Por qué cambia. Queda en la auditoría." />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Un monto que se ingresa con un ajuste de reemplazo (existencias, DDAN): muestra el ajuste y permite cambiarlo o quitarlo. */
export function MontoManual({ d, clave, titulo, monto, ayuda, editable, ejecutar, ocupado }: { d: Determinacion; clave: string; titulo: string; monto: number; ayuda: string; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const ajuste: AjusteRenta | undefined = reemplazoDe(d, clave);
  return (
    <>
      {ajuste && <div className="chico"><span className="tenue">Motivo:</span> {ajuste.motivo}{ajuste.usuario && <span className="tenue"> · {ajuste.usuario}</span>}</div>}
      {editable && (
        <div className="acciones-fila no-imprimir">
          <button type="button" className="boton fantasma chico" onClick={() => setAbierto(true)} disabled={ocupado}>{ajuste ? 'Cambiar' : 'Ingresar'}</button>
          {ajuste && <ConfirmarEnLinea texto="Quitar" pregunta="¿Quitar el ajuste?" ocupado={ocupado} alConfirmar={() => ejecutar(() => api.delete(`/renta/${d.anio}/ajustes/${ajuste.id}`), 'Ajuste quitado.')} />}
        </div>
      )}
      {abierto && <DialogoReemplazo anio={d.anio} clave={clave} titulo={titulo} actual={monto} ayuda={ayuda} alCerrar={() => setAbierto(false)} ejecutar={ejecutar} />}
    </>
  );
}
