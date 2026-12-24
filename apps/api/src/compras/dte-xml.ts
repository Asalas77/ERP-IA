/**
 * Lectura de lo que ERP-IA necesita de un DTE recibido: sus líneas de detalle, la fecha de vencimiento y las
 * referencias (una nota de crédito apunta a la factura que corrige). API_SII entrega los totales en JSON, pero el
 * detalle solo viene en el XML firmado del documento.
 *
 * El XML del SII tiene una estructura fija y sin espacios de nombres en los elementos del documento, así que basta un
 * lector acotado a esos elementos. No interpreta DTD ni entidades externas: solo las cinco entidades predefinidas y
 * las numéricas, así un XML malicioso no puede leer archivos ni expandirse.
 */
export interface LineaDte {
  descripcion: string;
  codigo: string | null;
  cantidad: number;
  /** Precio unitario tal como viene en el documento (neto en facturas afectas). */
  precio: number;
  /** Monto de la línea, ya con sus descuentos y recargos. */
  monto: number;
  exento: boolean;
  /** Código del impuesto adicional de la línea (CodImpAdic), por ejemplo el de los licores. */
  codigoImpuesto: number | null;
  unidad: string | null;
}

export interface ReferenciaDte {
  tipoDte: number;
  folio: number;
}

export interface DetalleDte {
  lineas: LineaDte[];
  vencimiento: string | null;
  referencias: ReferenciaDte[];
}

const MAX_LINEAS = 1000;

function decodificar(texto: string): string {
  return texto
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** Contenido de la primera etiqueta `nombre` dentro de `xml`, o null. */
function campo(xml: string, nombre: string): string | null {
  const m = new RegExp(`<${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</${nombre}>`).exec(xml);
  return m ? decodificar(m[1]) : null;
}

function bloques(xml: string, nombre: string, max: number): string[] {
  const re = new RegExp(`<${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</${nombre}>`, 'g');
  const salida: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && salida.length < max) salida.push(m[1]);
  return salida;
}

const numero = (v: string | null) => {
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function leerDetalleDte(xml: string): DetalleDte {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('El XML del documento trae una DTD: no se procesa');
  // El sobre puede traer más de un documento; el detalle es del primero (el DTE recibido es uno).
  const documento = bloques(xml, 'Documento', 1)[0] ?? xml;
  const detalles = bloques(documento, 'Detalle', MAX_LINEAS).filter((d) => campo(d, 'IndExe') !== '2');
  const lineas = detalles.map((d): LineaDte => {
    const codigo = bloques(d, 'CdgItem', 3).map((c) => campo(c, 'VlrCodigo')).find((v) => v) ?? null;
    const cantidad = numero(campo(d, 'QtyItem'));
    const monto = numero(campo(d, 'MontoItem'));
    const precio = campo(d, 'PrcItem') === null && cantidad > 0 ? monto / cantidad : numero(campo(d, 'PrcItem'));
    return {
      descripcion: (campo(d, 'NmbItem') ?? 'Sin descripción').slice(0, 200),
      codigo: codigo ? codigo.slice(0, 60) : null,
      cantidad: cantidad > 0 ? cantidad : 1,
      precio,
      monto,
      // IndExe 1: exento. Las líneas con IndExe 2 (no facturables) no suman al total y se descartan arriba.
      exento: campo(d, 'IndExe') === '1',
      codigoImpuesto: numero(campo(d, 'CodImpAdic')) || null,
      unidad: campo(d, 'UnmdItem'),
    };
  });
  const encabezado = bloques(documento, 'Encabezado', 1)[0] ?? '';
  const referencias = bloques(documento, 'Referencia', 40)
    .map((r) => ({ tipoDte: numero(campo(r, 'TpoDocRef')), folio: numero(campo(r, 'FolioRef')) }))
    .filter((r) => r.tipoDte > 0 && r.folio > 0);
  return { lineas, vencimiento: campo(encabezado, 'FchVenc'), referencias };
}
