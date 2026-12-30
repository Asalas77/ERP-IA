/**
 * «Confiar en este equipo»: el valor que entrega el servidor para no volver a pedir el código, uno por persona. Se guarda con
 * una huella de su correo y no con el correo: en un computador compartido no queda escrito quién entra.
 */
const CLAVE = 'erpia.equipos';

function huella(correo: string): string {
  let h = 5381;
  for (const c of correo.trim().toLowerCase()) h = ((h * 33) ^ c.codePointAt(0)!) >>> 0;
  return h.toString(36);
}

function leer(): Record<string, string> {
  try {
    const guardado: unknown = JSON.parse(localStorage.getItem(CLAVE) ?? '{}');
    return guardado && typeof guardado === 'object' && !Array.isArray(guardado) ? (guardado as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function escribir(equipos: Record<string, string>) {
  try {
    if (Object.keys(equipos).length) localStorage.setItem(CLAVE, JSON.stringify(equipos));
    else localStorage.removeItem(CLAVE);
  } catch {
    // Modo privado o sin espacio: la próxima vez se pide el código.
  }
}

export const equipoDe = (correo: string): string | undefined => leer()[huella(correo)];

export const confiarEquipo = (correo: string, valor: string) => escribir({ ...leer(), [huella(correo)]: valor });

export function olvidarEquipo(correo: string) {
  const { [huella(correo)]: _olvidado, ...resto } = leer();
  escribir(resto);
}
