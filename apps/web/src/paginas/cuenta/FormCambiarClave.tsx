import { FormEvent, useState } from 'react';
import { erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';

/** Largo mínimo de una contraseña, igual que en la API. */
export const LARGO_MINIMO_CLAVE = 10;

/**
 * Formulario para cambiar la contraseña con la actual. Al cambiarla, las sesiones abiertas en otros dispositivos se
 * cierran; esta sigue abierta.
 */
export default function FormCambiarClave({ etiquetaActual = 'Contraseña actual', textoBoton = 'Cambiar contraseña', alListo }: {
  etiquetaActual?: string;
  textoBoton?: string;
  alListo?(): void;
}) {
  const { cambiarClave } = useAuth();
  const vacio = { actual: '', nueva: '', repetir: '' };
  const [f, setF] = useState(vacio);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const locales: Record<string, string> = {};
    if (f.nueva.length < LARGO_MINIMO_CLAVE) locales.nueva = `Usa al menos ${LARGO_MINIMO_CLAVE} caracteres`;
    else if (f.nueva === f.actual) locales.nueva = 'La contraseña nueva debe ser distinta de la actual';
    if (f.repetir !== f.nueva) locales.repetir = 'No coincide con la contraseña nueva';
    setErrores(locales);
    if (Object.keys(locales).length) return;
    setEnviando(true);
    try {
      await cambiarClave(f.actual, f.nueva);
      setF(vacio);
      alListo?.();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos cambiar tu contraseña'));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form className="formulario" onSubmit={enviar} noValidate>
      <Campo etiqueta={etiquetaActual} type="password" autoComplete="current-password" required valor={f.actual} alCambiar={(actual) => setF({ ...f, actual })} error={errores.actual} />
      <Campo
        etiqueta="Contraseña nueva"
        type="password"
        autoComplete="new-password"
        required
        valor={f.nueva}
        alCambiar={(nueva) => setF({ ...f, nueva })}
        error={errores.nueva}
        ayuda={`Al menos ${LARGO_MINIMO_CLAVE} caracteres. Que no sea tu correo. Una frase corta es fácil de recordar.`}
      />
      <Campo etiqueta="Repite la contraseña nueva" type="password" autoComplete="new-password" required valor={f.repetir} alCambiar={(repetir) => setF({ ...f, repetir })} error={errores.repetir} />
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : textoBoton}</button>
      </div>
    </form>
  );
}
