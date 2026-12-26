import { formatearPesos } from '@erpia/dominio';

/** "$1.234.567" para los mensajes. Acepta lo que venga de la base: un mensaje nunca debe hacer fallar la operación. */
export const pesos = (n: number) => formatearPesos(Math.round(Number(n)) || 0);
