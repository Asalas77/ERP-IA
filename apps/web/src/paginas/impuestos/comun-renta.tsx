import { FormEvent, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';

/** Año en curso en Chile. */
export const anioActual = () => Number(hoy().slice(0, 4));

/** Monto con signo: los negativos con un signo menos visible. */
export const montoConSigno = (n: number) => (n < 0 ? `− ${formatearPesos(-n)}` : formatearPesos(n));

/** Año comercial elegido, guardado en la dirección (?anio=AAAA). Por defecto, el año anterior (el que se declara). */
export function useAnio() {
  const [parametros, setParametros] = useSearchParams();
  const leido = Number(parametros.get('anio'));
  const maximo = anioActual();
  const anio = Number.isInteger(leido) && leido >= 2000 && leido <= maximo ? leido : maximo - 1;
  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  return { anio, parametros, cambiar };
}

/** Selector de año comercial con flechas. */
export function SelectorAnio({ anio, alCambiar }: { anio: number; alCambiar(a: number): void }) {
  const maximo = anioActual();
  return (
    <div className="acciones-linea selector-anio">
      <button type="button" className="boton fantasma chico" onClick={() => alCambiar(anio - 1)} disabled={anio <= 2000} aria-label="Año anterior">←</button>
      <strong aria-live="polite">Año comercial {anio}</strong>
      <button type="button" className="boton fantasma chico" onClick={() => alCambiar(anio + 1)} disabled={anio >= maximo} aria-label="Año siguiente">→</button>
    </div>
  );
}

/** Advertencias del cálculo, destacadas, y la marca de que las reglas están por validar con el contador. */
export function AdvertenciasRenta({ advertencias: todas, nota }: { advertencias: string[]; nota?: ReactNode }) {
  // El aviso fijo de arriba ya dice que todo está por validar: no se repite en la lista.
  const advertencias = todas.filter((a) => !a.startsWith('Todas las reglas de la renta anual'));
  return (
    <>
      <Aviso tipo="practica">
        <strong>Por validar con el contador.</strong>{' '}
        {nota ?? 'Las reglas de este cálculo son una propuesta: revísalas con tu contador antes de presentar en sii.cl.'}
      </Aviso>
      {advertencias.length > 0 && (
        <Aviso tipo="practica">
          <strong>{advertencias.length === 1 ? 'Advertencia' : `${advertencias.length} advertencias`}</strong>
          <ul className="lista-advertencias">
            {advertencias.map((a, i) => <li key={i}>{a}</li>)}
          </ul>
        </Aviso>
      )}
    </>
  );
}

/** Insignia de una línea o regla que el contador aún no confirma. */
export const PorValidar = () => <span className="insignia practica" title="Regla por validar con el contador">Por validar</span>;

/** Confirmación en línea para una acción chica (quitar un ajuste): el botón se reemplaza por «¿Seguro? Sí / No». */
export function ConfirmarEnLinea({ texto, pregunta = '¿Seguro?', ocupado, alConfirmar }: { texto: string; pregunta?: string; ocupado?: boolean; alConfirmar(): void }) {
  const [preguntando, setPreguntando] = useState(false);
  if (!preguntando) {
    return <button type="button" className="boton fantasma chico" onClick={() => setPreguntando(true)} disabled={ocupado}>{texto}</button>;
  }
  return (
    <span className="confirmar-en-linea">
      <span className="chico">{pregunta}</span>
      <button type="button" className="boton peligro chico" onClick={() => { setPreguntando(false); alConfirmar(); }} disabled={ocupado}>Sí</button>
      <button type="button" className="boton secundario chico" onClick={() => setPreguntando(false)}>No</button>
    </span>
  );
}

/** Anotar el folio y la fecha de una declaración anual presentada en sii.cl (F22 o DJ 1879). */
export function DialogoPresentarAnual({ titulo, ruta, nota, alCerrar, alListo }: { titulo: string; ruta: string; nota?: string; alCerrar(): void; alListo(): Promise<void> }) {
  const [folio, setFolio] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(ruta, { folio: folio.trim(), fecha });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <Aviso tipo="info">Preséntala en sii.cl con tu clave. ERP-IA no guarda tu clave tributaria.</Aviso>
        {nota && <p className="tenue">{nota}</p>}
        <div className="rejilla-2">
          <Campo etiqueta="Folio del SII" valor={folio} alCambiar={(v) => setFolio(v.replace(/\D/g, ''))} inputMode="numeric" required maxLength={20} ayuda="Aparece en el comprobante de la declaración" />
          <Campo etiqueta="Fecha de presentación" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !folio}>{enviando ? 'Guardando…' : 'Marcar como presentada'}</button>
        </div>
      </form>
    </Modal>
  );
}
