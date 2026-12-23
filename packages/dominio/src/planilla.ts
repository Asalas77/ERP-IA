import { CampoImportacion, CAMPOS_IMPORTACION, detectarColumnas, normalizar } from './importacion';
import { parsearNumero, sinComasDeMiles } from './numeros';
import { digitoEan13 } from './balanza';
import { TASA_IVA } from './ventas';

/**
 * Cómo leer una planilla de productos que nadie preparó para esta app: listas de proveedores, exportaciones de otro sistema,
 * con títulos arriba, categorías como subtítulos o precios sin IVA. `proponerPlan` lo deduce, la persona (o la IA) lo corrige
 * y `aplicarPlan` arma las filas que recibe la importación.
 */

export type CeldaPlanilla = string | number | boolean | null;
export type UnidadPlanilla = 'UN' | 'KG' | 'MT' | 'LT';

export interface PlanPlanilla {
  /** Posición de la fila con los nombres de las columnas, desde 0; null si no trae. */
  encabezado: number | null;
  columnas: Partial<Record<CampoImportacion, number>>;
  /** Los precios de venta vienen sin IVA: se les suma al leer. */
  preciosNetos: boolean;
  /** Una fila con un solo texto es la categoría de las que siguen. */
  categoriaEnTitulos: boolean;
  /** Qué significa cada unidad que el sistema no conoce, por su texto normalizado con `claveUnidad`. */
  unidades: Record<string, UnidadPlanilla>;
}

export const UNIDADES_CONOCIDAS: Record<string, UnidadPlanilla> = {
  UN: 'UN', U: 'UN', UND: 'UN', UNID: 'UN', UNIDAD: 'UN', UNIDADES: 'UN', 'C/U': 'UN', CU: 'UN',
  KG: 'KG', KGS: 'KG', KILO: 'KG', KILOS: 'KG', K: 'KG',
  MT: 'MT', MTS: 'MT', M: 'MT', METRO: 'MT', METROS: 'MT',
  LT: 'LT', LTS: 'LT', L: 'LT', LITRO: 'LT', LITROS: 'LT',
};
export const claveUnidad = (v: unknown) => texto(v).toUpperCase().replace(/\.$/, '');
const unidadDe = (clave: string, plan?: Pick<PlanPlanilla, 'unidades'>): UnidadPlanilla | undefined =>
  Object.hasOwn(UNIDADES_CONOCIDAS, clave) ? UNIDADES_CONOCIDAS[clave] : plan && Object.hasOwn(plan.unidades, clave) ? plan.unidades[clave] : undefined;

const texto = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const llenas = (fila: CeldaPlanilla[]) => fila.filter((c) => texto(c) !== '').length;
const esNumero = (c: CeldaPlanilla) => texto(c) !== '' && parsearNumero(c) !== null;
const conLetras = (c: CeldaPlanilla) => /\p{L}{2}/u.test(texto(c));

/** El nombre de una columna como en Excel: 0 → A, 26 → AA. */
export function letraColumna(i: number): string {
  let letra = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) letra = String.fromCharCode(65 + ((n - 1) % 26)) + letra;
  return letra;
}

/** Los títulos ocupan a lo más las primeras filas. */
const MAX_TITULOS = 30;
const MUESTRA = 200;

/** La fila que mejor calza con nombres de columnas conocidos o, si ninguna calza, la primera de puros textos sobre filas con números. */
function buscarEncabezado(filas: CeldaPlanilla[][]): number | null {
  let mejor: { i: number; campos: number } | null = null;
  const primeras = filas.slice(0, MAX_TITULOS);
  primeras.forEach((fila, i) => {
    if (fila.some(esNumero)) return;
    const campos = Object.keys(detectarColumnas(fila.map(texto))).length;
    if (campos >= 2 && campos > (mejor?.campos ?? 0)) mejor = { i, campos };
  });
  if (mejor) return (mejor as { i: number }).i;
  const i = primeras.findIndex((fila) => llenas(fila) >= 2);
  if (i < 0 || primeras[i].some(esNumero)) return null;
  return filas.slice(i + 1, i + 6).some((f) => f.some(esNumero)) ? i : null;
}

const esEan = (c: CeldaPlanilla) => {
  const t = texto(c);
  if (!/^(\d{8}|\d{12,13})$/.test(t)) return false;
  // Un UPC de 12 o un EAN-8 llevan el mismo dígito verificador que un EAN-13 rellenado con ceros.
  const trece = t.padStart(13, '0');
  return digitoEan13(trece.slice(0, 12)) === Number(trece[12]);
};

/** Cuánto de lo escrito en una columna cumple algo, de 0 a 1. */
function parte(datos: CeldaPlanilla[][], i: number, cumple: (c: CeldaPlanilla) => boolean): number {
  const valores = datos.map((f) => f[i] ?? null).filter((c) => texto(c) !== '');
  return valores.length ? valores.filter(cumple).length / valores.length : 0;
}

/** Deduce cómo leer la planilla con sus encabezados y, si no bastan, con lo que trae cada columna. Los precios nunca se adivinan por su contenido. */
export function proponerPlan(filas: CeldaPlanilla[][], encabezado: number | null = buscarEncabezado(filas)): PlanPlanilla {
  const cabeza = encabezado === null ? [] : filas[encabezado].map(texto);
  const columnas = detectarColumnas(cabeza);
  const cuerpo = filas.slice(encabezado === null ? 0 : encabezado + 1);
  const datos = cuerpo.filter((f) => llenas(f) >= 2).slice(0, MUESTRA);
  const ancho = Math.max(0, ...datos.map((f) => f.length));
  const libres = () => Array.from({ length: ancho }, (_, i) => i).filter((i) => !Object.values(columnas).includes(i));

  // Una columna «Código» llena de códigos de barras es eso, no el código interno.
  if (columnas.codigoBarras === undefined && columnas.sku !== undefined && parte(datos, columnas.sku, esEan) >= 0.8) {
    columnas.codigoBarras = columnas.sku;
    delete columnas.sku;
  }
  if (columnas.codigoBarras === undefined) columnas.codigoBarras = libres().find((i) => parte(datos, i, esEan) >= 0.8);
  if (columnas.unidad === undefined) columnas.unidad = libres().find((i) => parte(datos, i, (c) => unidadDe(claveUnidad(c)) !== undefined) >= 0.9);
  if (columnas.nombre === undefined) {
    // El nombre es el texto más largo de cada fila.
    const largo = (i: number) => datos.reduce((n, f) => n + texto(f[i]).length, 0);
    columnas.nombre = libres().filter((i) => parte(datos, i, conLetras) >= 0.6 && datos.filter((f) => texto(f[i])).length >= datos.length * 0.8).sort((a, b) => largo(b) - largo(a))[0];
  }
  for (const campo of Object.keys(columnas) as CampoImportacion[]) if (columnas[campo] === undefined) delete columnas[campo];

  const precio = columnas.precio === undefined ? '' : ` ${normalizar(cabeza[columnas.precio] ?? '')} `;
  const titulos = cuerpo.filter((f, i) => esTitulo(f) && llenas(cuerpo[i + 1] ?? []) >= 2).length;
  return {
    encabezado, columnas, unidades: {},
    preciosNetos: / (neto|netos|sin iva|mas iva|s iva) /.test(precio) || /\+\s*iva/i.test(cabeza[columnas.precio ?? -1] ?? ''),
    categoriaEnTitulos: columnas.categoria === undefined && titulos >= 2,
  };
}

/** Una fila con un solo texto: el título de un grupo de productos. */
const esTitulo = (fila: CeldaPlanilla[]) => llenas(fila) === 1 && conLetras(fila.find((c) => texto(c) !== '')!);

export interface FilaPlanilla {
  /** Posición en la planilla, desde 0. */
  origen: number;
  datos: Partial<Record<CampoImportacion, CeldaPlanilla>>;
}

/**
 * Las filas de productos según el plan. Se saltan las vacías, los títulos de categoría, los encabezados repetidos en cada
 * página y los totales; lo demás se entrega aunque venga malo, para que la importación diga qué le falta.
 */
export function aplicarPlan(filas: CeldaPlanilla[][], plan: PlanPlanilla): { filas: FilaPlanilla[]; saltadas: number; unidadesDesconocidas: string[] } {
  const salida: FilaPlanilla[] = [];
  const desconocidas = new Set<string>();
  let saltadas = 0;
  let categoria: string | null = null;
  const huella = (f: CeldaPlanilla[]) => f.map((c) => normalizar(texto(c))).join('|');
  const cabeza = plan.encabezado === null ? null : huella(filas[plan.encabezado]);
  const usadas = CAMPOS_IMPORTACION.filter((c) => plan.columnas[c.campo] !== undefined);
  const desde = plan.encabezado === null ? 0 : plan.encabezado + 1;

  for (let i = desde; i < filas.length; i++) {
    const fila = filas[i];
    if (!llenas(fila)) continue;
    if (plan.categoriaEnTitulos && esTitulo(fila)) {
      categoria = texto(fila.find((c) => texto(c) !== '')).replace(/[:\s]+$/, '');
      saltadas++;
      continue;
    }
    const primera = normalizar(texto(fila.find((c) => texto(c) !== '')));
    if (huella(fila) === cabeza || /^(sub ?)?total(es)?( general)?$/.test(primera)) {
      saltadas++;
      continue;
    }
    const datos: FilaPlanilla['datos'] = {};
    for (const { campo } of usadas) datos[campo] = fila[plan.columnas[campo]!] ?? null;
    if (plan.categoriaEnTitulos && categoria && !texto(datos.categoria)) datos.categoria = categoria;
    if (plan.preciosNetos && texto(datos.precio) !== '') {
      const neto = parsearNumero(sinComasDeMiles(datos.precio));
      if (neto !== null) datos.precio = Math.round((neto * (100 + TASA_IVA)) / 100);
    }
    const unidad = claveUnidad(datos.unidad);
    if (unidad) {
      const conocida = unidadDe(unidad, plan);
      if (conocida) datos.unidad = conocida;
      else desconocidas.add(unidad);
    }
    salida.push({ origen: i, datos });
  }
  return { filas: salida, saltadas, unidadesDesconocidas: [...desconocidas] };
}
