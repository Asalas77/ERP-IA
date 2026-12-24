import { type ParametrosTributarios, tasaEn } from '@erpia/dominio';
import { useAuth } from './auth';

/** Tasas de impuestos de la empresa: llegan con la sesión, así que la caja las tiene también sin conexión. */
export function useImpuestos(): ParametrosTributarios {
  return useAuth().yo!.impuestos;
}

/** Tasa de IVA (%) vigente a una fecha AAAA-MM-DD (por defecto, hoy en Chile). */
export const useTasaIva = (fecha: string = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' })) => tasaEn(useImpuestos().iva, fecha);

export const textoTasa = (tasa: number) => `${tasa.toLocaleString('es-CL', { maximumFractionDigits: 3 })} %`;
