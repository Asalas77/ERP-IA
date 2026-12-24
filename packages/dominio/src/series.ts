/** Un número de serie: sin espacios ni separadores, para poder pegar o escanear varios seguidos. */
export const NUMERO_SERIE = /^[^\s,;]{1,60}$/;

/** Los números escritos, pegados o escaneados en un texto, en mayúsculas y sin repetir, en su orden. */
export const leerSeries = (texto: string): string[] => [...new Set(texto.toUpperCase().split(/[\s,;]+/).filter(Boolean))];

/** Cuántos números de serie pide una línea: uno por unidad, y un pack, uno por cada unidad que trae. */
export const seriesPorLinea = (cantidad: number, packCantidad: number | null | undefined): number => Math.round(cantidad * (packCantidad ?? 1));
