import { Fragment, type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { useAuth } from '../auth';
import { fechaDia } from '../formato';
import { Campo } from './Campos';

/** Qué se escribe en lugar de cada variable. */
const SIGNIFICADO: Record<string, string> = {
  cliente: 'el nombre de quien recibe el correo', empresa: 'el nombre de tu empresa', numero: 'el número del documento', total: 'el total del documento', vence: 'cuándo vence',
  saldo: 'todo lo que debe', vencido: 'lo que ya venció', dias: 'los días de atraso de la factura más antigua', facturas: 'la tabla con sus facturas',
};

const HOY = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
/** Datos inventados para la vista previa. */
const EJEMPLO: Record<string, ReactNode> = {
  cliente: 'Constructora Los Robles SpA', numero: '1234', total: '$357.000', vence: fechaDia(HOY), saldo: '$476.000', vencido: '$357.000', dias: '5',
  facturas: (
    <table className="tabla compacta">
      <thead><tr><th scope="col">Factura</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th></tr></thead>
      <tbody>
        <tr><td>N° 1234</td><td>{fechaDia(HOY)}</td><td className="numero">$357.000</td></tr>
        <tr><td>N° 1240</td><td>{fechaDia(HOY)}</td><td className="numero">$119.000</td></tr>
      </tbody>
    </table>
  ),
};

const sinLlaves = (variables: string[]) => variables.map((v) => v.replace(/[{}]/g, ''));

/** Lo que está entre llaves y no es una variable: la API no lo deja guardar. */
export const variablesDesconocidas = (texto: string, variables: string[]) =>
  [...new Set([...texto.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((v) => !sinLlaves(variables).includes(v)))];

export interface TextoCorreo {
  asunto: string;
  mensaje: string;
}

/** Asunto y mensaje con sus variables, y cómo se verá el correo. */
export default function EditorPlantilla({ valor, variables, alCambiar }: { valor: TextoCorreo; variables: string[]; alCambiar(t: TextoCorreo): void }) {
  const { yo } = useAuth();
  const id = useId();
  const asunto = useRef<HTMLDivElement>(null);
  const mensaje = useRef<HTMLTextAreaElement>(null);
  const ultimo = useRef<keyof TextoCorreo | null>(null);
  const cursor = useRef<number | null>(null);
  const nombres = sinLlaves(variables);
  const campo = () => (ultimo.current === 'asunto' ? asunto.current?.querySelector('input') : mensaje.current) ?? null;
  const falla = (texto: string) => {
    const malas = variablesDesconocidas(texto, variables);
    return malas.length ? `No existe ${malas.map((m) => `{${m}}`).join(', ')}. Usa solo las variables de abajo.` : undefined;
  };

  // La variable entra donde estaba el cursor, que después sigue detrás de ella. Si no se ha escrito nada, al final del mensaje.
  const agregar = (nombre: string) => {
    const texto = valor[ultimo.current ?? 'mensaje'];
    const el = ultimo.current && campo();
    const [inicio, fin] = [el?.selectionStart ?? texto.length, el?.selectionEnd ?? texto.length];
    cursor.current = inicio + nombre.length + 2;
    alCambiar({ ...valor, [ultimo.current ?? 'mensaje']: `${texto.slice(0, inicio)}{${nombre}}${texto.slice(fin)}` });
  };
  useLayoutEffect(() => {
    if (cursor.current === null) return;
    const el = campo();
    el?.focus();
    el?.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  }, [valor]);

  const completar = (texto: string, enAsunto = false) =>
    texto.split(/(\{[^{}]*\})/g).map((t, i) => {
      const nombre = /^\{(.*)\}$/.exec(t)?.[1];
      if (nombre === undefined || !nombres.includes(nombre)) return t;
      // Una tabla no cabe en el asunto.
      if (enAsunto && nombre === 'facturas') return '2 facturas';
      return <Fragment key={i}>{nombre === 'empresa' ? yo?.empresa.nombreFantasia || yo?.empresa.razonSocial : EJEMPLO[nombre] ?? t}</Fragment>;
    });
  const errorMensaje = falla(valor.mensaje);

  return (
    <div className="plantilla-correo">
      <div className="formulario">
        <div ref={asunto} onFocus={() => { ultimo.current = 'asunto'; }}>
          <Campo etiqueta="Asunto" required maxLength={200} valor={valor.asunto} alCambiar={(a) => alCambiar({ ...valor, asunto: a })} error={falla(valor.asunto)} />
        </div>
        <div className="campo">
          <label htmlFor={id}>Mensaje</label>
          <textarea ref={mensaje} id={id} rows={9} required maxLength={5000} value={valor.mensaje} onFocus={() => { ultimo.current = 'mensaje'; }} onChange={(e) => alCambiar({ ...valor, mensaje: e.target.value })}
            aria-invalid={errorMensaje ? true : undefined} aria-describedby={errorMensaje ? `${id}-error` : undefined} />
          {errorMensaje && <small id={`${id}-error`} className="campo-error">{errorMensaje}</small>}
        </div>
        <div className="plantilla-variables" role="group" aria-label="Agregar una variable">
          <span className="tenue chico">Agregar:</span>
          {nombres.map((v) => <button key={v} type="button" className="boton secundario chico" title={SIGNIFICADO[v] && `Escribe ${SIGNIFICADO[v]}`} onClick={() => agregar(v)}>{`{${v}}`}</button>)}
        </div>
      </div>
      <div className="plantilla-vista" role="group" aria-label="Vista previa del correo">
        <span className="tenue chico">Así se verá, con datos de ejemplo</span>
        <strong>{completar(valor.asunto, true)}</strong>
        <div className="con-saltos">{completar(valor.mensaje)}</div>
      </div>
    </div>
  );
}
