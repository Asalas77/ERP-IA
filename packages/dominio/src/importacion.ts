/**
 * Lee un CSV (separado por coma, punto y coma o tabulación, detectado solo) con comillas al estilo RFC 4180.
 * Devuelve filas de texto sin las líneas vacías, salvo que se pidan para conservar el número de cada fila.
 */
export function parsearCsv(texto: string, conVacias = false): string[][] {
  const limpio = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  const separador = detectarSeparador(limpio);
  const filas: string[][] = [];
  let fila: string[] = [];
  let campo = '';
  let enComillas = false;
  for (let i = 0; i < limpio.length; i++) {
    const c = limpio[i];
    if (enComillas) {
      if (c === '"' && limpio[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') {
        enComillas = false;
      } else {
        campo += c;
      }
    } else if (c === '"' && campo === '') {
      // Solo una comilla al inicio del campo abre texto citado; en medio del texto es un carácter más.
      enComillas = true;
    } else if (c === separador) {
      fila.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && limpio[i + 1] === '\n') i++;
      fila.push(campo);
      filas.push(fila);
      fila = [];
      campo = '';
    } else {
      campo += c;
    }
  }
  if (campo !== '' || fila.length) {
    fila.push(campo);
    filas.push(fila);
  }
  return conVacias ? filas : filas.filter((f) => f.some((v) => v.trim() !== ''));
}

function detectarSeparador(texto: string): string {
  // En cuántas de las primeras líneas aparece: la primera puede ser un título. En un empate, la coma suele ser un decimal.
  const lineas = texto.split(/\r?\n/, 30);
  const contar = (s: string) => lineas.filter((l) => l.includes(s)).length;
  return [';', '\t', ','].reduce((mejor, s) => (contar(s) > contar(mejor) ? s : mejor), ';');
}

export const CAMPOS_IMPORTACION = [
  { campo: 'nombre', etiqueta: 'Nombre', obligatorio: true },
  { campo: 'sku', etiqueta: 'Código interno (SKU)', obligatorio: false },
  { campo: 'codigoBarras', etiqueta: 'Código de barras', obligatorio: false },
  { campo: 'precio', etiqueta: 'Precio de venta (con IVA)', obligatorio: true },
  { campo: 'costo', etiqueta: 'Costo unitario (sin IVA)', obligatorio: false },
  { campo: 'categoria', etiqueta: 'Categoría', obligatorio: false },
  { campo: 'unidad', etiqueta: 'Unidad (UN, KG, MT, LT)', obligatorio: false },
  { campo: 'stock', etiqueta: 'Stock inicial', obligatorio: false },
  { campo: 'stockMinimo', etiqueta: 'Stock mínimo', obligatorio: false },
  { campo: 'ubicacion', etiqueta: 'Ubicación en bodega', obligatorio: false },
] as const;
export type CampoImportacion = (typeof CAMPOS_IMPORTACION)[number]['campo'];

// El orden importa: "código de barras" debe revisarse antes que "código".
const SINONIMOS: [CampoImportacion, string[]][] = [
  ['codigoBarras', ['codigo de barras', 'codigo de barra', 'codigo barras', 'codigo barra', 'cod barra', 'cod barras', 'ean', 'ean13', 'barcode', 'upc']],
  ['stockMinimo', ['stock minimo', 'minimo', 'stock min']],
  ['costo', ['costo', 'costo unitario', 'precio costo', 'precio compra', 'compra', 'precio neto compra']],
  ['precio', ['precio', 'precio venta', 'precio de venta', 'pvp', 'precio con iva', 'valor', 'venta', 'precio publico', 'precio final', 'precio bruto', 'precio lista', 'precio unitario']],
  ['sku', ['sku', 'codigo interno', 'codigo', 'cod', 'referencia', 'ref', 'id']],
  ['nombre', ['nombre', 'producto', 'descripcion', 'detalle', 'articulo', 'item', 'glosa']],
  ['categoria', ['categoria', 'familia', 'seccion', 'linea', 'grupo', 'rubro']],
  ['unidad', ['unidad', 'um', 'unidad de medida', 'unidad medida', 'u m']],
  ['stock', ['stock', 'existencia', 'existencias', 'cantidad', 'inventario', 'saldo', 'stock actual']],
  ['ubicacion', ['ubicacion', 'pasillo', 'estante', 'bodega']],
];

export const normalizar = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Propone a qué campo corresponde cada columna según su encabezado. Primero busca coincidencias exactas y después
 * encabezados que contienen un sinónimo. Cada campo se asigna a una sola columna.
 */
export function detectarColumnas(encabezados: string[]): Partial<Record<CampoImportacion, number>> {
  const resultado: Partial<Record<CampoImportacion, number>> = {};
  const usadas = new Set<number>();
  const normalizados = encabezados.map(normalizar);
  for (const exacto of [true, false]) {
    for (const [campo, sinonimos] of SINONIMOS) {
      if (resultado[campo] !== undefined) continue;
      const indice = normalizados.findIndex(
        (h, i) => !usadas.has(i) && h !== '' && sinonimos.some((s) => (exacto ? h === s : ` ${h} `.includes(` ${s} `))),
      );
      if (indice >= 0) {
        resultado[campo] = indice;
        usadas.add(indice);
      }
    }
  }
  return resultado;
}
