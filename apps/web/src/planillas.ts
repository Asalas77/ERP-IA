/**
 * Lectura de planillas en el navegador (CSV o Excel), con todas las celdas como texto. La usan las importaciones de
 * cartolas, del RCV y de boletas de honorarios: la API recibe `filas: string[][]` y reconoce las columnas.
 */

/** Separa un CSV en filas y celdas. Detecta si el separador es ";" o "," y respeta las comillas ("a;b" es una celda). */
export function leerCsv(texto: string): string[][] {
  const limpio = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  const separador = detectarSeparador(limpio);
  const filas: string[][] = [];
  let fila: string[] = [];
  let celda = '';
  let entreComillas = false;
  for (let i = 0; i < limpio.length; i++) {
    const c = limpio[i];
    if (entreComillas) {
      if (c === '"') {
        if (limpio[i + 1] === '"') {
          celda += '"';
          i++;
        } else entreComillas = false;
      } else celda += c;
    } else if (c === '"') entreComillas = true;
    else if (c === separador) {
      fila.push(celda);
      celda = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && limpio[i + 1] === '\n') i++;
      fila.push(celda);
      filas.push(fila);
      fila = [];
      celda = '';
    } else celda += c;
  }
  if (celda || fila.length) {
    fila.push(celda);
    filas.push(fila);
  }
  return filas.map((f) => f.map((x) => x.trim())).filter((f) => f.some((x) => x !== ''));
}

/** Cuenta ";" y "," fuera de comillas en las primeras líneas: gana el que más aparece (los montos chilenos usan coma decimal rara vez). */
function detectarSeparador(texto: string): ';' | ',' {
  let pc = 0;
  let coma = 0;
  let entreComillas = false;
  let lineas = 0;
  for (let i = 0; i < texto.length && lineas < 30; i++) {
    const c = texto[i];
    if (c === '"') entreComillas = !entreComillas;
    else if (!entreComillas) {
      if (c === ';') pc++;
      else if (c === ',') coma++;
      else if (c === '\n') lineas++;
    }
  }
  return pc >= coma && pc > 0 ? ';' : ',';
}

/** Fecha de Excel como texto dd/mm/aaaa, sin correrla por la zona horaria. */
const fechaExcel = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;

/** Lee la primera hoja de un Excel o un CSV, con todas las celdas como texto. */
export async function leerPlanilla(archivo: File): Promise<string[][]> {
  if (/\.(csv|txt)$/i.test(archivo.name)) {
    const bytes = await archivo.arrayBuffer();
    // Muchos bancos exportan en Latin-1: si el texto no es UTF-8 válido, se relee así.
    let texto: string;
    try {
      texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      texto = new TextDecoder('windows-1252').decode(bytes);
    }
    return leerCsv(texto);
  }
  const { readSheet } = await import('read-excel-file/browser');
  const filas = (await readSheet(archivo)) as unknown[][];
  return filas
    .map((fila) => fila.map((c) => (c === null || c === undefined ? '' : c instanceof Date ? fechaExcel(c) : String(c).trim())))
    .filter((f) => f.some((x) => x !== ''));
}
