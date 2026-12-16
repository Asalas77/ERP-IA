import {
  CLAUSULAS_ADUANA, FilaAduana, FORMAS_PAGO_ADUANA, MODALIDADES_ADUANA, MONEDAS_EXPORTACION, PAISES_ADUANA, PUERTOS_ADUANA, TIPOS_BULTO_ADUANA, UNIDADES_ADUANA,
  VIAS_ADUANA,
} from './tablas-aduana';

/** Tablas de Aduana para los selectores, como { codigo, nombre }, y búsquedas por código. */

export type TablaAduana = 'paises' | 'puertos' | 'vias' | 'clausulas' | 'modalidades' | 'formasPago' | 'tiposBulto' | 'unidades';

/**
 * Las tablas de Aduana repiten algunos códigos con otra glosa (alias, como en tipos de bulto). Se deja la primera
 * glosa de cada código: así el selector no muestra dos opciones con el mismo valor y la búsqueda por código es estable.
 */
const sinRepetidos = (filas: readonly FilaAduana[]): readonly FilaAduana[] => {
  const vistos = new Set<number>();
  return filas.filter(([codigo]) => !vistos.has(codigo) && Boolean(vistos.add(codigo)));
};

const FILAS_ORIGINALES: Record<TablaAduana, readonly FilaAduana[]> = {
  paises: PAISES_ADUANA,
  puertos: PUERTOS_ADUANA,
  vias: VIAS_ADUANA,
  clausulas: CLAUSULAS_ADUANA,
  modalidades: MODALIDADES_ADUANA,
  formasPago: FORMAS_PAGO_ADUANA,
  tiposBulto: TIPOS_BULTO_ADUANA,
  unidades: UNIDADES_ADUANA,
};

const FILAS = Object.fromEntries(Object.entries(FILAS_ORIGINALES).map(([k, filas]) => [k, sinRepetidos(filas)])) as Record<TablaAduana, readonly FilaAduana[]>;

/** Las que se ordenan por nombre en los selectores (las cortas van por código). */
const POR_NOMBRE: TablaAduana[] = ['paises', 'puertos', 'tiposBulto', 'unidades'];

const MAPAS = Object.fromEntries(Object.entries(FILAS).map(([k, filas]) => [k, new Map(filas.map(([c, n]) => [c, n]))])) as Record<TablaAduana, Map<number, string>>;

export const GLOSA_PAIS = MAPAS.paises;

/** Nombre de un código en su tabla (null si no existe). */
export const nombreAduana = (tabla: TablaAduana, codigo: number | null | undefined): string | null =>
  codigo === null || codigo === undefined ? null : (MAPAS[tabla].get(codigo) ?? null);

export const existeEnAduana = (tabla: TablaAduana, codigo: number) => MAPAS[tabla].has(codigo);

/** Unidad por defecto de los pesos: kilogramo (KN, código 6). */
export const UNIDAD_KILOGRAMO = 6;

/** Respuesta de GET /api/exportacion/tablas. */
export function tablasAduana() {
  const lista = (t: TablaAduana) => {
    const filas = FILAS[t].map(([codigo, nombre]) => ({ codigo, nombre }));
    return POR_NOMBRE.includes(t) ? filas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) : filas.sort((a, b) => a.codigo - b.codigo);
  };
  return {
    paises: lista('paises'),
    puertos: lista('puertos'),
    vias: lista('vias'),
    clausulas: lista('clausulas'),
    modalidades: lista('modalidades'),
    formasPago: lista('formasPago'),
    tiposBulto: lista('tiposBulto'),
    unidades: lista('unidades'),
    monedas: (Object.keys(MONEDAS_EXPORTACION) as ('USD' | 'EUR')[]).map((codigo) => ({ codigo, nombre: MONEDAS_EXPORTACION[codigo].glosa })),
    porDefecto: { clausula: 5, modalidad: 1, via: 1, formaPago: 1, unidadPeso: UNIDAD_KILOGRAMO },
  };
}
