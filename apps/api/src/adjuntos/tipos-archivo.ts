/** Tamaño máximo de un archivo. En base64 crece un tercio y debe caber en los 15 MB que aceptan las rutas de importación. */
export const MAX_BYTES = 10 * 1024 * 1024;

const empieza = (b: Buffer, ...firma: number[]) => firma.every((x, i) => b[i] === x);
const esZip = (b: Buffer) => empieza(b, 0x50, 0x4b, 0x03, 0x04);
const esTexto = (b: Buffer) => !b.includes(0);

/**
 * Lo que se puede adjuntar. El tipo sale de la extensión y se confirma con los primeros bytes, nunca de lo que diga el
 * navegador. Quedan fuera HTML, SVG y ejecutables: podrían correr código al abrirlos.
 */
const TIPOS: Record<string, { tipo: string; es(b: Buffer): boolean }> = {
  pdf: { tipo: 'application/pdf', es: (b) => b.subarray(0, 1024).includes('%PDF-') },
  jpg: { tipo: 'image/jpeg', es: (b) => empieza(b, 0xff, 0xd8, 0xff) },
  jpeg: { tipo: 'image/jpeg', es: (b) => empieza(b, 0xff, 0xd8, 0xff) },
  png: { tipo: 'image/png', es: (b) => empieza(b, 0x89, 0x50, 0x4e, 0x47) },
  webp: { tipo: 'image/webp', es: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  xlsx: { tipo: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', es: esZip },
  docx: { tipo: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', es: esZip },
  xml: { tipo: 'application/xml', es: esTexto },
  csv: { tipo: 'text/csv', es: esTexto },
  txt: { tipo: 'text/plain', es: esTexto },
};

export function tipoDeArchivo(nombre: string, contenido: Buffer): string | null {
  const t = Object.hasOwn(TIPOS, extension(nombre)) ? TIPOS[extension(nombre)] : undefined;
  return t?.es(contenido) ? t.tipo : null;
}

const extension = (nombre: string) => /\.([a-z0-9]+)$/i.exec(nombre)?.[1].toLowerCase() ?? '';

/** Solo el nombre, sin carpetas ni caracteres de control o que inviertan el texto; si es largo, conserva la extensión. */
export function limpiarNombre(nombre: string): string {
  const limpio = (nombre.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}"<>|?*:]/gu, '').trim();
  const ext = extension(limpio);
  return limpio.length <= 160 ? limpio : `${Array.from(limpio).slice(0, 70).join('')}….${ext}`;
}
