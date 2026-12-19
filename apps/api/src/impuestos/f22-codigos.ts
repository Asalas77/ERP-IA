import type { Determinacion } from '../renta/calculo';

/**
 * Códigos del formulario 22 (declaración anual de renta) que usa la propuesta de ERP-IA (hito C9.1). Como en
 * f29-codigos.ts, es la única tabla de códigos. TODOS los códigos son sugeridos y están por validar con el contador:
 * ERP-IA no presenta el F22, propone montos para comparar con el del contador, que lo presenta en sii.cl.
 *
 * Criterio de los datos contables (libro tributario del año comercial, sin asientos de cierre ni de apertura anual),
 * por el código de la cuenta en el plan y la determinación de cuentas:
 * - Ingresos brutos (628): saldo acreedor de las cuentas de ingreso (4.x), sin la corrección monetaria.
 * - Costo directo (630): saldo deudor de las cuentas de costo (5.x).
 * - Remuneraciones (631): cuentas de gasto bajo 6.1.05 (beneficios a los empleados) o cuyo nombre dice remuneración o sueldo.
 * - Depreciación (632): las cuentas de la clave `depreciacion`.
 * - Intereses pagados (633): las cuentas de la clave `intereses_pagados`.
 * - Otros gastos (635): el resto de las cuentas de gasto, sin el impuesto a la renta ni el impuesto diferido.
 * Los montos de la RLI, el impuesto y los PPM salen de la determinación de la renta del año.
 */
export type ValidacionF22 = 'confirmado' | 'por_validar';
export type SeccionF22 = 'datos_contables' | 'rli' | 'impuesto' | 'resultado';

export interface CodigoF22 {
  codigo: number;
  glosa: string;
  seccion: SeccionF22;
  validacion: ValidacionF22;
}

export interface LineaF22 {
  codigo: number | null;
  glosa: string;
  monto: number;
  seccion: SeccionF22;
  validacion: ValidacionF22;
}

export const CODIGOS_F22 = {
  /* ------------------------------------------------------------------ datos contables (recuadro de balance) */
  ingresosBrutos: { codigo: 628, glosa: 'Ingresos brutos', seccion: 'datos_contables', validacion: 'por_validar' },
  costoDirecto: { codigo: 630, glosa: 'Costo directo de los bienes y servicios', seccion: 'datos_contables', validacion: 'por_validar' },
  remuneraciones: { codigo: 631, glosa: 'Remuneraciones', seccion: 'datos_contables', validacion: 'por_validar' },
  depreciacion: { codigo: 632, glosa: 'Depreciación del ejercicio', seccion: 'datos_contables', validacion: 'por_validar' },
  intereses: { codigo: 633, glosa: 'Intereses pagados', seccion: 'datos_contables', validacion: 'por_validar' },
  perdidasAnteriores: { codigo: 634, glosa: 'Pérdidas de años anteriores imputadas', seccion: 'datos_contables', validacion: 'por_validar' },
  otrosGastos: { codigo: 635, glosa: 'Otros gastos deducidos de los ingresos brutos', seccion: 'datos_contables', validacion: 'por_validar' },

  /* ------------------------------------------------------------------ RLI e impuesto */
  rli: { codigo: 18, glosa: 'Renta líquida imponible y base del impuesto de primera categoría', seccion: 'rli', validacion: 'por_validar' },
  impuestoPrimera: { codigo: 20, glosa: 'Impuesto de primera categoría', seccion: 'impuesto', validacion: 'por_validar' },
  ppm: { codigo: 36, glosa: 'PPM reajustados', seccion: 'impuesto', validacion: 'por_validar' },

  /* ------------------------------------------------------------------ resultado */
  resultado: { codigo: 305, glosa: 'Resultado de la liquidación anual (positivo: a pagar; negativo: a devolver)', seccion: 'resultado', validacion: 'por_validar' },
} as const satisfies Record<string, CodigoF22>;

/** Montos del libro tributario del año para el recuadro de datos contables. */
export interface DatosContablesF22 {
  ingresosBrutos: number;
  costoDirecto: number;
  remuneraciones: number;
  depreciacion: number;
  intereses: number;
  otrosGastos: number;
}

const linea = (c: CodigoF22, monto: number): LineaF22 => ({ codigo: c.codigo, glosa: c.glosa, monto: Math.round(monto) || 0, seccion: c.seccion, validacion: c.validacion });

/** Líneas de la propuesta de F22. Es puro. */
export function lineasF22(datos: DatosContablesF22, d: Determinacion): LineaF22[] {
  const C = CODIGOS_F22;
  return [
    linea(C.ingresosBrutos, datos.ingresosBrutos),
    linea(C.costoDirecto, datos.costoDirecto),
    linea(C.remuneraciones, datos.remuneraciones),
    linea(C.depreciacion, datos.depreciacion),
    linea(C.intereses, datos.intereses),
    linea(C.perdidasAnteriores, d.perdidaImputada),
    linea(C.otrosGastos, datos.otrosGastos),
    linea(C.rli, d.rli),
    linea(C.impuestoPrimera, d.impuesto),
    linea(C.ppm, d.ppm.reajustado),
    linea(C.resultado, d.resultado),
  ];
}
