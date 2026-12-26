import { leerDecimalMoneda } from '../../formato';

/** Número con decimales para mostrar en un campo ("1234.5" -> "1234,5"); vacío si es 0 o no hay. */
export const aTexto = (n: number | null | undefined) => (n ? String(n).replace('.', ',') : '');

/** Monto de origen desde el campo: 0 si está vacío. */
export const leerOrigen = (t: string) => (t.trim() ? leerDecimalMoneda(t) : 0);

export const claveLinea = (l: { compraId: string; linea: number }) => `${l.compraId}:${l.linea}`;
