/**
 * Códigos del formulario 29 del SII que usa la propuesta de ERP-IA. Es la única tabla de códigos: no se agregan
 * códigos que no estén en el contrato del hito C4. Cada código dice si está confirmado o si debe validarlo un contador
 * antes de usar la propuesta con empresas reales.
 *
 * `codigoCantidad` es el código del F29 donde va la cantidad de documentos de esa línea (por ejemplo, 503 para la
 * cantidad de facturas cuyo débito va en 502).
 */
export type Validacion = 'confirmado' | 'validar_contador';

export interface CodigoF29 {
  codigo: number;
  glosa: string;
  seccion: 'debitos' | 'creditos' | 'determinacion' | 'ila' | 'ppm' | 'retenciones' | 'total';
  codigoCantidad?: number;
  validacion: Validacion;
}

export const CODIGOS_F29 = {
  /* ------------------------------------------------------------------ débitos */
  // Confirmado: 503 cantidad y 502 débito de facturas emitidas.
  facturasEmitidas: { codigo: 502, codigoCantidad: 503, glosa: 'Débito de facturas emitidas', seccion: 'debitos', validacion: 'confirmado' },
  // Confirmado: 110 cantidad y 111 débito de boletas.
  boletas: { codigo: 111, codigoCantidad: 110, glosa: 'Débito de boletas', seccion: 'debitos', validacion: 'confirmado' },
  // Confirmado: 512 cantidad y 513 débito de notas de débito emitidas.
  notasDebitoEmitidas: { codigo: 513, codigoCantidad: 512, glosa: 'Débito de notas de débito emitidas', seccion: 'debitos', validacion: 'confirmado' },
  // Confirmado: 510 cantidad y 509 débito de notas de crédito emitidas (restan).
  notasCreditoEmitidas: { codigo: 509, codigoCantidad: 510, glosa: 'Débito de notas de crédito emitidas (resta)', seccion: 'debitos', validacion: 'confirmado' },
  // Hito C7.2: exportaciones (facturas de exportación 110, exentas): 585 cantidad y 20 monto. Debe validarlo un contador.
  exportaciones: { codigo: 20, codigoCantidad: 585, glosa: 'Exportaciones (monto, sin débito)', seccion: 'debitos', validacion: 'validar_contador' },
  // Confirmado: 538 total de débitos.
  totalDebitos: { codigo: 538, glosa: 'Total débitos', seccion: 'debitos', validacion: 'confirmado' },

  /* ------------------------------------------------------------------ créditos */
  // Confirmado para las facturas del giro (33). La inclusión de las facturas de compra (46) en esta línea viene del
  // contrato: debe validarla un contador.
  facturasRecibidas: {
    codigo: 520, codigoCantidad: 519, glosa: 'Crédito de facturas recibidas del giro (incluye facturas de compra)', seccion: 'creditos', validacion: 'validar_contador',
  },
  // Confirmado: 524 cantidad y 525 crédito de facturas de activo fijo.
  activoFijo: { codigo: 525, codigoCantidad: 524, glosa: 'Crédito de facturas de activo fijo', seccion: 'creditos', validacion: 'confirmado' },
  // Confirmado: 527 cantidad y 528 crédito de notas de crédito recibidas (restan).
  notasCreditoRecibidas: { codigo: 528, codigoCantidad: 527, glosa: 'Notas de crédito recibidas (resta)', seccion: 'creditos', validacion: 'confirmado' },
  // Confirmado: 531 cantidad y 532 crédito de notas de débito recibidas.
  notasDebitoRecibidas: { codigo: 532, codigoCantidad: 531, glosa: 'Notas de débito recibidas', seccion: 'creditos', validacion: 'confirmado' },
  // Hito C7.2: IVA pagado en las importaciones del giro (DIN): 534 cantidad y 535 crédito. Debe validarlo un contador.
  ivaImportaciones: { codigo: 535, codigoCantidad: 534, glosa: 'IVA de importaciones del giro (DIN)', seccion: 'creditos', validacion: 'validar_contador' },
  // Confirmado: 504 remanente de crédito fiscal del período anterior (reajustado).
  remanenteAnterior: { codigo: 504, glosa: 'Remanente de crédito del período anterior', seccion: 'creditos', validacion: 'confirmado' },
  // Confirmado: 537 total de créditos.
  totalCreditos: { codigo: 537, glosa: 'Total créditos', seccion: 'creditos', validacion: 'confirmado' },

  /* ------------------------------------------------------------------ determinación del IVA */
  // Confirmado: 89 IVA determinado (débitos mayores que créditos).
  ivaDeterminado: { codigo: 89, glosa: 'IVA determinado', seccion: 'determinacion', validacion: 'confirmado' },
  // Confirmado: 77 remanente de crédito para el período siguiente.
  remanenteSiguiente: { codigo: 77, glosa: 'Remanente de crédito para el período siguiente', seccion: 'determinacion', validacion: 'confirmado' },

  /* ------------------------------------------------------------------ anticipo de cambio de sujeto */
  // Códigos y reglas del formulario 29 vigente y de su suplemento de instrucciones (SII, recuadro «Anticipo de cambio de
  // sujeto»): 543 = 556 + 557 − 558; 598 = el menor entre 543 y 89; 573 = lo que sobra. Debe validarlo un contador.
  anticipoPeriodo: { codigo: 556, glosa: 'IVA anticipado del período (harina, carne, faenamiento)', seccion: 'determinacion', validacion: 'validar_contador' },
  anticipoRemanenteAnterior: { codigo: 557, glosa: 'Remanente de anticipo del mes anterior', seccion: 'determinacion', validacion: 'validar_contador' },
  anticipoDevolucion: { codigo: 558, glosa: 'Devolución de anticipo solicitada (resta)', seccion: 'determinacion', validacion: 'validar_contador' },
  anticipoTotal: { codigo: 543, glosa: 'Total de anticipo', seccion: 'determinacion', validacion: 'validar_contador' },
  anticipoImputado: { codigo: 598, glosa: 'Anticipo que se descuenta del IVA (resta)', seccion: 'determinacion', validacion: 'validar_contador' },
  anticipoRemanente: { codigo: 573, glosa: 'Remanente de anticipo para el período siguiente', seccion: 'determinacion', validacion: 'validar_contador' },

  /* ------------------------------------------------------------------ impuesto adicional a las bebidas (ILA) */
  // Formulario 29 vigente y sus instrucciones (SII). Los códigos de cada impuesto (débito, recargado en facturas y crédito)
  // están en impuestos_adicionales y se cambian en Impuestos › Configuración. Debe validarlos un contador.
  ilaNotasCredito: { codigo: 546, glosa: 'ILA de notas de crédito emitidas por facturas (resta)', seccion: 'ila', validacion: 'validar_contador' },
  ilaTotalDebitos: { codigo: 602, glosa: 'Total débitos de ILA', seccion: 'ila', validacion: 'validar_contador' },
  ilaNotasDebitoRecibidas: { codigo: 551, glosa: 'Crédito de ILA por notas de débito recibidas', seccion: 'ila', validacion: 'validar_contador' },
  ilaNotasCreditoRecibidas: { codigo: 559, glosa: 'ILA de notas de crédito recibidas (resta)', seccion: 'ila', validacion: 'validar_contador' },
  ilaRemanenteAnterior: { codigo: 508, glosa: 'Remanente de ILA del mes anterior', seccion: 'ila', validacion: 'validar_contador' },
  ilaTotalCreditos: { codigo: 603, glosa: 'Total créditos de ILA', seccion: 'ila', validacion: 'validar_contador' },
  ilaDeterminado: { codigo: 506, glosa: 'ILA determinado', seccion: 'ila', validacion: 'validar_contador' },
  ilaRemanenteSiguiente: { codigo: 507, glosa: 'Remanente de ILA para el período siguiente', seccion: 'ila', validacion: 'validar_contador' },

  /* ------------------------------------------------------------------ PPM */
  // Confirmado: 563 base imponible (ingresos brutos del giro).
  basePpm: { codigo: 563, glosa: 'Base imponible: ingresos brutos del giro', seccion: 'ppm', validacion: 'confirmado' },
  // Confirmado: 115 tasa de PPM.
  tasaPpm: { codigo: 115, glosa: 'Tasa de PPM (%)', seccion: 'ppm', validacion: 'confirmado' },
  // Confirmado: 62 PPM neto determinado.
  ppm: { codigo: 62, glosa: 'PPM', seccion: 'ppm', validacion: 'confirmado' },

  /* ------------------------------------------------------------------ retenciones */
  // Confirmado: 151 retención de honorarios (tasa del año: 15,25 % en 2026).
  retencionHonorarios: { codigo: 151, glosa: 'Retención de honorarios', seccion: 'retenciones', validacion: 'confirmado' },
  // Debe validarlo un contador (así lo pide el contrato): retención de IVA por facturas de compra (cambio de sujeto).
  retencionIvaCompras: { codigo: 39, glosa: 'Retención de IVA por facturas de compra (cambio de sujeto)', seccion: 'retenciones', validacion: 'validar_contador' },
  // Confirmado: 48 impuesto único de los trabajadores (llega desde RRHH en el hito C6).
  impuestoUnico: { codigo: 48, glosa: 'Impuesto único de los trabajadores', seccion: 'retenciones', validacion: 'confirmado' },

  /* ------------------------------------------------------------------ total */
  // Confirmado: 91 total a pagar dentro del plazo legal.
  totalAPagar: { codigo: 91, glosa: 'Total a pagar dentro del plazo', seccion: 'total', validacion: 'confirmado' },
} as const satisfies Record<string, CodigoF29>;

export type ClaveF29 = keyof typeof CODIGOS_F29;

/** Línea informativa sin código del F29: el IVA de compras que no da crédito. */
export const GLOSA_IVA_NO_RECUPERABLE = 'IVA no recuperable (no da crédito)';

/** Códigos que deben validarse con un contador antes de presentar con datos reales. */
export const CODIGOS_POR_VALIDAR: number[] = Object.values(CODIGOS_F29 as Record<string, CodigoF29>)
  .filter((c) => c.validacion === 'validar_contador')
  .map((c) => c.codigo);
