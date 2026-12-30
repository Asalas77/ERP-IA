const ENTIDADES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Todo lo que viene de datos o de una persona pasa por aquí antes de entrar al HTML de un correo. */
export const escaparHtml = (texto: string) => texto.replace(/[&<>"']/g, (c) => ENTIDADES[c]);

export const textoAHtml = (texto: string) => escaparHtml(texto).replace(/\r\n|\r|\n/g, '<br>');

const CELDA = 'padding:6px 10px;border-bottom:1px solid #e4e4e7;';

/** Tabla simple. `derecha`: las columnas de montos. Los textos llegan sin escapar. */
export function tablaHtml(encabezado: string[], filas: string[][], derecha: number[]): string {
  const alineacion = (i: number) => (derecha.includes(i) ? 'text-align:right;white-space:nowrap;' : 'text-align:left;');
  return `<table style="border-collapse:collapse;width:100%;font-size:14px;"><thead><tr>${encabezado.map((t, i) => `<th style="${CELDA}${alineacion(i)}">${escaparHtml(t)}</th>`).join('')}</tr></thead><tbody>${filas
    .map((f) => `<tr>${f.map((t, i) => `<td style="${CELDA}${alineacion(i)}">${escaparHtml(t)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

/** Página del correo. `cuerpo` ya es HTML; el nombre y el contacto llegan sin escapar. Sin imágenes ni nada que se pida a internet. */
export function paginaHtml(cuerpo: string, empresa: string, contacto: string[]): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:24px 12px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;"><div style="max-width:600px;margin:0 auto;background:#ffffff;padding:24px;border-radius:8px;font-size:15px;line-height:1.5;">${cuerpo}</div><p style="max-width:600px;margin:12px auto 0;font-size:12px;color:#71717a;text-align:center;">${[empresa, ...contacto].map(escaparHtml).join(' · ')}</p></body></html>`;
}
