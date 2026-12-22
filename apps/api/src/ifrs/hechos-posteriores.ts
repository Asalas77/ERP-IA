/**
 * Lista de verificación de hechos posteriores al cierre (NIC 10; sección 32 de la NIIF para las pymes). Cada pregunta
 * indica lo habitual si el hecho ocurrió: si ajusta los estados (aporta evidencia de condiciones que ya existían al
 * cierre) o si solo se revela (condiciones surgidas después). Es una guía: el contador decide en cada caso.
 */
export const PREGUNTAS_HECHOS = [
  { clave: 'juicios', texto: '¿Se resolvió un juicio o una demanda que ya existía al cierre?', sueleSer: 'ajusta' },
  { clave: 'juicios_nuevos', texto: '¿Se inició un juicio o una demanda importante por hechos posteriores al cierre?', sueleSer: 'no_ajusta' },
  { clave: 'insolvencia_deudor', texto: '¿Un deudor importante cayó en quiebra o insolvencia (que revela que su deuda ya estaba deteriorada al cierre)?', sueleSer: 'ajusta' },
  { clave: 'ventas_bajo_costo', texto: '¿Se vendió inventario bajo su costo, lo que indica su valor neto realizable al cierre?', sueleSer: 'ajusta' },
  { clave: 'deterioro_activos', texto: '¿Se conoció después del cierre un deterioro de activos que ya existía al cierre?', sueleSer: 'ajusta' },
  { clave: 'siniestros', texto: '¿Hubo siniestros después del cierre (incendio, robo, inundación u otros)?', sueleSer: 'no_ajusta' },
  { clave: 'compra_venta_negocios', texto: '¿Se compró o vendió un negocio o activos importantes?', sueleSer: 'no_ajusta' },
  { clave: 'reestructuracion', texto: '¿Se anunció una reestructuración o el cierre de una sucursal o línea de negocio?', sueleSer: 'no_ajusta' },
  { clave: 'dividendos', texto: '¿Se acordaron dividendos o retiros de los socios después del cierre?', sueleSer: 'no_ajusta' },
  { clave: 'tipos_cambio', texto: '¿Hubo cambios importantes en los tipos de cambio, la UF o las tasas de interés?', sueleSer: 'no_ajusta' },
  { clave: 'prestamos_garantias', texto: '¿Se obtuvieron préstamos nuevos o se otorgaron garantías importantes?', sueleSer: 'no_ajusta' },
  { clave: 'errores_fraudes', texto: '¿Se descubrieron errores o fraudes que muestran que los estados no eran correctos?', sueleSer: 'ajusta' },
  { clave: 'cambios_tributarios', texto: '¿Se aprobaron cambios tributarios (tasas, regímenes) con efecto en el impuesto diferido?', sueleSer: 'no_ajusta' },
] as const satisfies readonly { clave: string; texto: string; sueleSer: 'ajusta' | 'no_ajusta' }[];

export type ClavePregunta = (typeof PREGUNTAS_HECHOS)[number]['clave'];
export const CLAVES_PREGUNTA = PREGUNTAS_HECHOS.map((p) => p.clave) as ClavePregunta[];
