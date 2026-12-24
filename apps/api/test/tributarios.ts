import { ParametrosTributarios, tasaEn } from '@erpia/dominio';

const desde = (dia: string, tasa: number) => ({ desde: dia, tasa });

/** Tasas de prueba: las mismas con que parte una empresa (migración 039), para las funciones puras. */
export const TRIBUTARIOS: ParametrosTributarios = {
  iva: [desde('2003-10-01', 19)],
  retencionHonorarios: [desde('2024-01-01', 13.75), desde('2025-01-01', 14.5), desde('2026-01-01', 15.25), desde('2027-01-01', 16), desde('2028-01-01', 17)],
  derechosAduana: [desde('2003-01-01', 6)],
  adicionales: [
    { codigo: 24, nombre: 'Licores', tratamiento: 'costo', activo: true, tasas: [desde('2014-10-01', 31.5)] },
    { codigo: 19, nombre: 'IVA anticipado de harina', tratamiento: 'anticipo', activo: true, tasas: [desde('2000-08-01', 12)] },
  ],
};

export const tasaRetencion = (fecha: string) => tasaEn(TRIBUTARIOS.retencionHonorarios, fecha);
