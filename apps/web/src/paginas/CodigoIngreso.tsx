import { FormEvent, useRef, useState } from 'react';
import type { AxiosError } from 'axios';
import { mensajeError } from '../api';
import { type AccesoSinEmpresa, type PasoSegundoFactor, useAuth } from '../auth';
import { Aviso } from '../componentes/Campos';
import { plural } from '../formato';
import { soloCodigo } from '../segundoFactor';

/** Cuánto dura el pase, según él mismo: con el reloj del equipo adelantado, su hora de término no serviría. */
function duracionPase(pase: string): number {
  try {
    const { iat, exp } = JSON.parse(atob(pase.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return exp > iat ? (exp - iat) * 1000 : Infinity;
  } catch {
    return Infinity;
  }
}

/** Segundo paso del ingreso: el código de la app del celular, o uno de respaldo. */
export default function CodigoIngreso({ email, paso, alEntrar, alVolver }: {
  email: string;
  paso: PasoSegundoFactor;
  alEntrar(limitado: AccesoSinEmpresa | null): void;
  /** Vuelve a pedir la contraseña; con un texto, dice por qué. */
  alVolver(motivo?: string): void;
}) {
  const { confirmarIngreso } = useAuth();
  const [vence] = useState(() => Date.now() + duracionPase(paso.pase));
  const [conRespaldo, setConRespaldo] = useState(false);
  const [texto, setTexto] = useState('');
  const [confiar, setConfiar] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const campo = useRef<HTMLInputElement>(null);
  const dias = paso.diasConfianza ?? 30;
  const enfocar = () => setTimeout(() => campo.current?.focus());

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (ocupado) return;
    const valor = texto.trim();
    if (!conRespaldo && valor.length < 6) {
      setError('El código tiene 6 números');
      return enfocar();
    }
    setOcupado(true);
    setError('');
    try {
      alEntrar(await confirmarIngreso(email, { pase: paso.pase, ...(conRespaldo ? { respaldo: valor } : { codigo: valor }), confiar: dias > 0 && confiar }));
    } catch (err) {
      // El pase vencido no se arregla con otro código. Sin respuesta del servidor, en cambio, se puede volver a intentar.
      if ((err as AxiosError).response && Date.now() >= vence) return alVolver('Pasó demasiado tiempo desde que escribiste tu contraseña. Vuelve a entrar.');
      setError(mensajeError(err, 'No pudimos revisar el código'));
      setTexto('');
      enfocar();
    } finally {
      setOcupado(false);
    }
  };
  const cambiarModo = () => {
    setConRespaldo(!conRespaldo);
    setTexto('');
    setError('');
    enfocar();
  };

  return (
    <form className="tarjeta acceso-tarjeta" onSubmit={enviar} noValidate>
      <h1>{conRespaldo ? 'Usa un código de respaldo' : 'Escribe tu código'}</h1>
      <p className="tenue" id="ayuda-codigo">
        {conRespaldo
          ? 'Es uno de los códigos que guardaste al activar el segundo factor. Cada uno sirve una sola vez.'
          : 'Abre la app de códigos de tu celular y escribe los 6 números que muestra para ERP-IA.'}
      </p>
      {conRespaldo ? (
        <div className="campo">
          <label htmlFor="codigo-ingreso">Código de respaldo</label>
          <input
            key="respaldo" id="codigo-ingreso" ref={campo} className="grande" value={texto} onChange={(e) => setTexto(e.target.value)} required maxLength={40}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="ayuda-codigo" aria-invalid={error ? true : undefined}
          />
        </div>
      ) : (
        <div className="campo">
          <label htmlFor="codigo-ingreso">Código de 6 números</label>
          <input
            key="codigo" id="codigo-ingreso" ref={campo} className="grande codigo-acceso" autoFocus value={texto} onChange={(e) => setTexto(soloCodigo(e.target.value))} required
            type="text" inputMode="numeric" autoComplete="one-time-code" aria-describedby="ayuda-codigo" aria-invalid={error ? true : undefined}
          />
        </div>
      )}
      {dias > 0 && (
        <label className="casilla">
          <input type="checkbox" checked={confiar} onChange={(e) => setConfiar(e.target.checked)} />
          <span>Confiar en este equipo por {plural(dias, 'día')}<small className="campo-ayuda linea-dialogo">No te pediremos el código aquí. Márcalo solo en un equipo tuyo.</small></span>
        </label>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <button className="boton primario ancho" disabled={ocupado || !texto.trim()}>{ocupado ? 'Revisando…' : 'Entrar'}</button>
      <button type="button" className="boton secundario ancho" disabled={ocupado} onClick={cambiarModo}>{conRespaldo ? 'Usar el código de la app' : 'Usar un código de respaldo'}</button>
      <p className="tenue chico">¿Perdiste el celular y los códigos de respaldo? Pide a quien administra los usuarios de tu empresa que te quite el segundo factor.</p>
      <p className="tenue centrado"><button type="button" className="enlace-boton" disabled={ocupado} onClick={() => alVolver()}>Entrar con otra cuenta</button></p>
    </form>
  );
}
