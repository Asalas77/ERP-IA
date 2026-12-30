import { Q } from '../comun/db.service';
import type { Rubro } from '../empresas/rubros';

export const TIPOS_CUENTA = ['activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto'] as const;
export type TipoCuenta = (typeof TIPOS_CUENTA)[number];
export const AUXILIARES = ['cliente', 'proveedor', 'banco'] as const;
export type TipoAuxiliar = (typeof AUXILIARES)[number];

/** Claves de la determinación de cuentas: qué cuenta usa cada asiento automático. */
export const CLAVES_DETERMINACION = [
  { clave: 'caja', grupo: 'Medios de pago', descripcion: 'Efectivo de las cajas (ventas, devoluciones y pagos en efectivo)' },
  { clave: 'banco', grupo: 'Medios de pago', descripcion: 'Transferencias recibidas y pagos con transferencia, cheque o tarjeta' },
  { clave: 'transbank.debito', grupo: 'Medios de pago', descripcion: 'Ventas con tarjeta de débito por abonar' },
  { clave: 'transbank.credito', grupo: 'Medios de pago', descripcion: 'Ventas con tarjeta de crédito por abonar' },
  { clave: 'efectivo_transito', grupo: 'Medios de pago', descripcion: 'Retiros e ingresos de efectivo de las cajas' },
  { clave: 'clientes', grupo: 'Clientes y proveedores', descripcion: 'Facturas de venta (auxiliar: el cliente)' },
  { clave: 'proveedores', grupo: 'Clientes y proveedores', descripcion: 'Documentos de proveedores por pagar (auxiliar: el proveedor)' },
  { clave: 'anticipos_clientes', grupo: 'Clientes y proveedores', descripcion: 'Saldo a favor de los clientes: cobrado y aún sin aplicar a una factura (auxiliar: el cliente)' },
  { clave: 'anticipos_proveedores', grupo: 'Clientes y proveedores', descripcion: 'Pagado a proveedores por adelantado y aún sin aplicar a un documento (auxiliar: el proveedor)' },
  { clave: 'honorarios_por_pagar', grupo: 'Clientes y proveedores', descripcion: 'Boletas de honorarios por pagar (líquido)' },
  { clave: 'recepciones_por_facturar', grupo: 'Clientes y proveedores', descripcion: 'Mercadería recibida contra una orden de compra y aún sin factura' },
  { clave: 'iva.debito', grupo: 'Impuestos', descripcion: 'IVA de las ventas' },
  { clave: 'iva.credito', grupo: 'Impuestos', descripcion: 'IVA de las compras con derecho a crédito' },
  // Hito C7.2: por defecto, la misma cuenta del IVA crédito fiscal; se puede separar en la determinación.
  { clave: 'iva.credito_importacion', grupo: 'Impuestos', descripcion: 'IVA pagado en la DIN de las importaciones (crédito fiscal, línea 535 del F29)' },
  { clave: 'iva.anticipado', grupo: 'Impuestos', descripcion: 'IVA anticipado en compras de harina, carne y faenamiento (se descuenta en el F29)' },
  { clave: 'iva.retenido', grupo: 'Impuestos', descripcion: 'IVA retenido en facturas de compra (46)' },
  { clave: 'iva.no_recuperable', grupo: 'Impuestos', descripcion: 'IVA de compras sin derecho a crédito (boletas, gastos rechazados)' },
  { clave: 'retencion_honorarios', grupo: 'Impuestos', descripcion: 'Retención de las boletas de honorarios' },
  { clave: 'ppm', grupo: 'Impuestos', descripcion: 'Pagos provisionales mensuales (PPM) por recuperar, pagados con el F29' },
  { clave: 'multas_intereses_fiscales', grupo: 'Impuestos', descripcion: 'Multas, intereses y reajustes pagados al fisco (diferencia del pago del F29)' },
  { clave: 'ila', grupo: 'Impuestos', descripcion: 'Impuesto adicional a las bebidas (ILA) de las ventas a otros comerciantes, menos el crédito de sus compras' },
  // Hito C9.1: renta anual (todas por validar con el contador).
  { clave: 'impuesto_renta', grupo: 'Impuestos', descripcion: 'Gasto por impuesto a la renta (primera categoría) del año' },
  { clave: 'impuesto_renta_por_pagar', grupo: 'Impuestos', descripcion: 'Impuesto a la renta por pagar, neto de PPM (con signo: deudor si se recuperan PPM)' },
  { clave: 'correccion_monetaria', grupo: 'Impuestos', descripcion: 'Corrección monetaria del régimen semi integrado (solo libro tributario, con signo)' },
  { clave: 'propinas', grupo: 'Ventas y costos', descripcion: 'Propinas cobradas, por repartir al personal' },
  { clave: 'remuneraciones', grupo: 'Sueldos', descripcion: 'Gasto en sueldos: el total de haberes más lo que aporta la empresa' },
  { clave: 'remuneraciones_por_pagar', grupo: 'Sueldos', descripcion: 'Sueldos líquidos por pagar al personal' },
  { clave: 'imposiciones_por_pagar', grupo: 'Sueldos', descripcion: 'Imposiciones por pagar: lo descontado al personal y el aporte de la empresa' },
  { clave: 'impuesto_unico', grupo: 'Sueldos', descripcion: 'Impuesto único retenido a los trabajadores, que se paga con el F29 (código 48)' },
  { clave: 'garantias_envases', grupo: 'Ventas y costos', descripcion: 'Garantías de envases cobradas, por devolver a los clientes' },
  { clave: 'envases_clientes', grupo: 'Inventario', descripcion: 'Envases en garantía que tienen los clientes, al costo' },
  { clave: 'venta.afecta', grupo: 'Ventas y costos', descripcion: 'Ventas afectas a IVA (neto)', referencia: 'categoria' },
  { clave: 'venta.exenta', grupo: 'Ventas y costos', descripcion: 'Ventas exentas de IVA' },
  { clave: 'ventas_exportacion', grupo: 'Ventas y costos', descripcion: 'Ventas de exportación (facturas de exportación 110, exentas)' },
  { clave: 'costo_ventas', grupo: 'Ventas y costos', descripcion: 'Costo de lo vendido, al costo promedio del kardex', referencia: 'categoria' },
  { clave: 'inventario', grupo: 'Inventario', descripcion: 'Existencias valorizadas', referencia: 'categoria' },
  { clave: 'diferencia_precio', grupo: 'Inventario', descripcion: 'Diferencia entre el costo recibido y el facturado, y notas de proveedores sobre mercadería' },
  {
    clave: 'mercaderias_transito',
    grupo: 'Inventario',
    descripcion: 'Importaciones abiertas: factura del proveedor extranjero, gastos de internación y derechos, hasta costearlas',
  },
  { clave: 'despachos_por_facturar', grupo: 'Inventario', descripcion: 'Mercadería entregada con guía de despacho y aún sin factura, al costo' },
  { clave: 'devoluciones_proveedor', grupo: 'Inventario', descripcion: 'Mercadería devuelta a proveedores que espera su nota de crédito, al costo' },
  { clave: 'merma', grupo: 'Inventario', descripcion: 'Mermas de stock' },
  { clave: 'ajuste_inventario', grupo: 'Inventario', descripcion: 'Ajustes y conteos de stock' },
  {
    clave: 'ingreso_sin_documento',
    grupo: 'Inventario',
    descripcion: 'Ingresos manuales de stock sin documento (stock inicial o mercadería sin su factura): se regularizan contra el capital o la factura',
  },
  { clave: 'faltante_caja', grupo: 'Diferencias de caja', descripcion: 'Faltantes al cerrar un turno y redondeo del efectivo a favor del cliente' },
  { clave: 'sobrante_caja', grupo: 'Diferencias de caja', descripcion: 'Sobrantes al cerrar un turno y redondeo del efectivo a favor de la empresa' },
  { clave: 'gasto', grupo: 'Gastos', descripcion: 'Gastos de compras por categoría de gasto', referencia: 'categoria_gasto' },
  { clave: 'fondo_fijo', grupo: 'Tesorería', descripcion: 'Fondo fijo de las cajas chicas' },
  { clave: 'cheques_cartera', grupo: 'Tesorería', descripcion: 'Cheques recibidos de clientes, aún sin depositar' },
  { clave: 'inversiones', grupo: 'Tesorería', descripcion: 'Depósitos a plazo y fondos mutuos' },
  { clave: 'fondos_por_rendir', grupo: 'Tesorería', descripcion: 'Dinero entregado a personas para gastos, por rendir' },
  { clave: 'cheques_protestados', grupo: 'Tesorería', descripcion: 'Cheques de clientes protestados, por regularizar (auxiliar: el cliente)' },
  { clave: 'creditos_bancarios', grupo: 'Tesorería', descripcion: 'Capital adeudado de los préstamos bancarios' },
  { clave: 'factoring_por_pagar', grupo: 'Tesorería', descripcion: 'Facturas cedidas con responsabilidad: lo anticipado por el factoring' },
  { clave: 'intereses_ganados', grupo: 'Tesorería', descripcion: 'Intereses de inversiones y por mora de clientes' },
  { clave: 'comisiones_tarjetas', grupo: 'Tesorería', descripcion: 'Comisiones de Transbank y otros adquirentes (neto)' },
  { clave: 'intereses_pagados', grupo: 'Tesorería', descripcion: 'Intereses de los créditos bancarios' },
  { clave: 'gastos_factoring', grupo: 'Tesorería', descripcion: 'Costo de ceder facturas a un factoring' },
  { clave: 'deudores_incobrables', grupo: 'Tesorería', descripcion: 'Castigo de deudas incobrables de clientes' },
  { clave: 'activo_fijo', grupo: 'Activo fijo', descripcion: 'Propiedades, planta y equipo al costo, por clase de activo', referencia: 'clase_activo' },
  { clave: 'depreciacion_acumulada', grupo: 'Activo fijo', descripcion: 'Depreciación acumulada, por clase de activo', referencia: 'clase_activo' },
  { clave: 'depreciacion', grupo: 'Activo fijo', descripcion: 'Gasto por la depreciación del mes' },
  { clave: 'perdida_activos', grupo: 'Activo fijo', descripcion: 'Pérdida por el valor libro de los activos dados de baja' },
  { clave: 'ganancia_activos', grupo: 'Activo fijo', descripcion: 'Ganancia en la venta de activos fijos' },
  { clave: 'estimacion_deudores', grupo: 'Ajustes IFRS', descripcion: 'Estimación de deudores incobrables (pérdida esperada, complementaria de deudores)' },
  { clave: 'perdida_deterioro_deudores', grupo: 'Ajustes IFRS', descripcion: 'Pérdida por deterioro de deudores' },
  { clave: 'estimacion_vnr', grupo: 'Ajustes IFRS', descripcion: 'Estimación de valor neto realizable de inventarios (complementaria de inventarios)' },
  { clave: 'perdida_vnr', grupo: 'Ajustes IFRS', descripcion: 'Ajuste de inventarios a valor neto realizable' },
  { clave: 'provision_vacaciones', grupo: 'Ajustes IFRS', descripcion: 'Provisión de vacaciones del personal' },
  { clave: 'gasto_vacaciones', grupo: 'Ajustes IFRS', descripcion: 'Gasto por vacaciones devengadas' },
  { clave: 'ingresos_diferidos', grupo: 'Ajustes IFRS', descripcion: 'Ingresos diferidos y anticipos de clientes (cobrado y aún no devengado)' },
  { clave: 'activo_impuesto_diferido', grupo: 'Ajustes IFRS', descripcion: 'Activo por impuestos diferidos' },
  { clave: 'pasivo_impuesto_diferido', grupo: 'Ajustes IFRS', descripcion: 'Pasivo por impuestos diferidos' },
  { clave: 'impuesto_diferido', grupo: 'Ajustes IFRS', descripcion: 'Gasto (ingreso) por impuestos diferidos' },
  { clave: 'diferencia_cambio_ganancia', grupo: 'Moneda extranjera', descripcion: 'Diferencias de cambio a favor (ingreso no operacional)' },
  { clave: 'diferencia_cambio_perdida', grupo: 'Moneda extranjera', descripcion: 'Diferencias de cambio en contra (gasto no operacional)' },
  { clave: 'resultado_unidades_reajuste', grupo: 'Moneda extranjera', descripcion: 'Resultado por unidades de reajuste (UF), con signo' },
  { clave: 'resultado_ejercicio', grupo: 'Resultados', descripcion: 'Resultado del ejercicio' },
  { clave: 'resultados_acumulados', grupo: 'Resultados', descripcion: 'Resultados acumulados de ejercicios anteriores' },
  // Hito C9.1: patrimonio para la corrección monetaria y los registros del régimen.
  { clave: 'capital_pagado', grupo: 'Patrimonio', descripcion: 'Capital pagado (aportes de los socios)' },
  { clave: 'revalorizacion_capital_propio', grupo: 'Patrimonio', descripcion: 'Revalorización del capital propio (corrección monetaria)' },
  { clave: 'retiros_socios', grupo: 'Patrimonio', descripcion: 'Retiros de los socios (saldo deudor)' },
  // Hito C9.2: la inversión de la matriz en sus filiales y asociadas (la consolidación la elimina o la ajusta).
  { clave: 'inversiones_relacionadas', grupo: 'Consolidación', descripcion: 'Inversiones en empresas relacionadas (filiales y asociadas)' },
  // Hito C9.3 (parte B): deterioro, revaluación y valor razonable (solo libro IFRS; por validar con el contador).
  { clave: 'deterioro_acumulado_ppe', grupo: 'Activo fijo', descripcion: 'Deterioro acumulado de propiedades, planta y equipo (complementaria del activo)' },
  { clave: 'revaluacion_ppe', grupo: 'Activo fijo', descripcion: 'Revaluación de propiedades, planta y equipo (mayor o menor valor sobre el costo)' },
  { clave: 'perdida_deterioro_activos', grupo: 'Activo fijo', descripcion: 'Pérdida por deterioro de activos y disminuciones de revaluación a resultado' },
  { clave: 'reversion_deterioro_activos', grupo: 'Activo fijo', descripcion: 'Reversión de deterioro de activos y aumentos de revaluación que revierten pérdidas' },
  { clave: 'superavit_revaluacion', grupo: 'Patrimonio', descripcion: 'Superávit de revaluación de propiedades, planta y equipo (otros resultados integrales)' },
  { clave: 'reserva_valor_razonable', grupo: 'Patrimonio', descripcion: 'Reserva de valor razonable de inversiones con cambios en otros resultados integrales' },
  { clave: 'ajuste_valor_razonable_inversiones', grupo: 'Tesorería', descripcion: 'Ajuste a valor razonable de inversiones (sobre su costo)' },
  { clave: 'ganancia_valor_razonable', grupo: 'Tesorería', descripcion: 'Ganancia por cambios en el valor razonable de inversiones' },
  { clave: 'perdida_valor_razonable', grupo: 'Tesorería', descripcion: 'Pérdida por cambios en el valor razonable de inversiones' },
  // Hito C9.3 (parte A): arrendamientos con derecho de uso e indemnización por años de servicio (solo libro IFRS; por
  // validar con el contador).
  { clave: 'activo_derecho_uso', grupo: 'Arrendamientos y beneficios', descripcion: 'Activo por derecho de uso de bienes arrendados' },
  { clave: 'depreciacion_acumulada_derecho_uso', grupo: 'Arrendamientos y beneficios', descripcion: 'Depreciación acumulada del derecho de uso' },
  { clave: 'depreciacion_derecho_uso', grupo: 'Arrendamientos y beneficios', descripcion: 'Gasto por la depreciación del derecho de uso' },
  { clave: 'pasivo_arrendamiento_corriente', grupo: 'Arrendamientos y beneficios', descripcion: 'Pasivo por arrendamiento corriente (capital que vence en 12 meses)' },
  { clave: 'pasivo_arrendamiento_no_corriente', grupo: 'Arrendamientos y beneficios', descripcion: 'Pasivo por arrendamiento no corriente' },
  { clave: 'ganancia_termino_arrendamiento', grupo: 'Arrendamientos y beneficios', descripcion: 'Ganancia por el término anticipado de arrendamientos' },
  { clave: 'perdida_termino_arrendamiento', grupo: 'Arrendamientos y beneficios', descripcion: 'Pérdida por el término anticipado de arrendamientos' },
  { clave: 'provision_indemnizacion', grupo: 'Arrendamientos y beneficios', descripcion: 'Provisión de indemnización por años de servicio (pasivo no corriente)' },
  { clave: 'gasto_indemnizacion', grupo: 'Arrendamientos y beneficios', descripcion: 'Gasto por indemnización por años de servicio' },
  { clave: 'reserva_actuarial', grupo: 'Arrendamientos y beneficios', descripcion: 'Ganancias y pérdidas actuariales (otros resultados integrales)' },
] as const satisfies readonly { clave: string; grupo: string; descripcion: string; referencia?: TipoReferencia }[];

/** Tablas a las que puede apuntar la referencia de una fila de la determinación. */
export type TipoReferencia = 'categoria' | 'categoria_gasto' | 'clase_activo';
export const TABLA_REFERENCIA: Record<TipoReferencia, string> = { categoria: 'categorias', categoria_gasto: 'categorias_gasto', clase_activo: 'clases_activo' };

export type ClaveDeterminacion = (typeof CLAVES_DETERMINACION)[number]['clave'];

interface CuentaPlan {
  codigo: string;
  nombre: string;
  /** Si no se indica, el de la raíz (1 activo, 2 pasivo...). */
  tipo?: TipoCuenta;
  auxiliar?: TipoAuxiliar;
  /** Claves de las que es la cuenta por defecto. */
  claves?: ClaveDeterminacion[];
  /** Solo en estos rubros. */
  rubros?: Rubro[];
}

const TIPO_RAIZ: Record<string, TipoCuenta> = { '1': 'activo', '2': 'pasivo', '3': 'patrimonio', '4': 'ingreso', '5': 'costo', '6': 'gasto' };

/** Código de la cuenta de gasto de cada categoría de gasto inicial (por nombre, en minúsculas). */
const GASTOS_POR_CATEGORIA: [string, string][] = [
  ['6.1.01.001', 'Arriendo'],
  ['6.1.01.002', 'Servicios básicos'],
  ['6.1.01.003', 'Mantención y reparaciones'],
  ['6.1.01.004', 'Transporte y fletes'],
  ['6.1.01.005', 'Publicidad'],
  ['6.1.01.006', 'Honorarios'],
  ['6.1.01.007', 'Materiales de oficina'],
  ['6.1.01.008', 'Comisiones y gastos bancarios'],
  ['6.1.01.009', 'Combustible'],
  ['6.1.01.010', 'Otros gastos'],
];

/**
 * Plan de cuentas chileno para pymes: grupos de 1.º a 3.º nivel (no imputables) y cuentas imputables de 4.º nivel.
 * Los códigos son estables: los usan la carga de saldos de apertura y las pruebas.
 */
const PLAN: CuentaPlan[] = [
  { codigo: '1', nombre: 'Activo' },
  { codigo: '1.1', nombre: 'Activo corriente' },
  { codigo: '1.1.01', nombre: 'Efectivo y equivalentes al efectivo' },
  { codigo: '1.1.01.001', nombre: 'Caja', claves: ['caja'] },
  { codigo: '1.1.01.002', nombre: 'Fondo fijo de caja', claves: ['fondo_fijo'] },
  { codigo: '1.1.01.003', nombre: 'Banco', claves: ['banco'] },
  { codigo: '1.1.01.004', nombre: 'Efectivo en tránsito', claves: ['efectivo_transito'] },
  { codigo: '1.1.01.005', nombre: 'Cheques en cartera', claves: ['cheques_cartera'] },
  { codigo: '1.1.01.006', nombre: 'Depósitos a plazo e inversiones', claves: ['inversiones'] },
  { codigo: '1.1.02', nombre: 'Deudores comerciales' },
  { codigo: '1.1.02.001', nombre: 'Clientes', auxiliar: 'cliente', claves: ['clientes'] },
  { codigo: '1.1.02.002', nombre: 'Transbank por cobrar débito', claves: ['transbank.debito'] },
  { codigo: '1.1.02.003', nombre: 'Transbank por cobrar crédito', claves: ['transbank.credito'] },
  { codigo: '1.1.02.004', nombre: 'Fondos por rendir', claves: ['fondos_por_rendir'] },
  { codigo: '1.1.02.005', nombre: 'Cheques protestados', auxiliar: 'cliente', claves: ['cheques_protestados'] },
  // Complementaria de deudores (saldo acreedor): resta en la situación financiera. Solo libro IFRS.
  { codigo: '1.1.02.006', nombre: 'Estimación de deudores incobrables', claves: ['estimacion_deudores'] },
  { codigo: '1.1.03', nombre: 'Impuestos por recuperar' },
  { codigo: '1.1.03.001', nombre: 'IVA crédito fiscal', claves: ['iva.credito', 'iva.credito_importacion'] },
  { codigo: '1.1.03.002', nombre: 'PPM por recuperar', claves: ['ppm'] },
  { codigo: '1.1.03.003', nombre: 'IVA anticipado por cambio de sujeto', claves: ['iva.anticipado'] },
  { codigo: '1.1.04', nombre: 'Inventarios' },
  { codigo: '1.1.04.001', nombre: 'Inventario de mercaderías', claves: ['inventario'] },
  { codigo: '1.1.04.002', nombre: 'Inventario de insumos', rubros: ['restaurante'] },
  // Complementaria de inventarios (saldo acreedor). Solo libro IFRS.
  { codigo: '1.1.04.003', nombre: 'Estimación de valor neto realizable', claves: ['estimacion_vnr'] },
  // Hito C7.2: importaciones en curso (se saldan al costearlas).
  { codigo: '1.1.04.004', nombre: 'Mercaderías en tránsito', claves: ['mercaderias_transito'] },
  // Hito M3: pasa a costo de ventas al facturar la guía.
  { codigo: '1.1.04.005', nombre: 'Mercaderías despachadas por facturar', claves: ['despachos_por_facturar'] },
  // Se salda con la nota de crédito del proveedor o, si no llega, contra mermas.
  { codigo: '1.1.04.006', nombre: 'Mercadería devuelta por acreditar', claves: ['devoluciones_proveedor'] },
  // Hito C9.3 (parte B, grupo propio: va a sf_otros_activos_corrientes). Solo libro IFRS.
  { codigo: '1.1.05', nombre: 'Otros activos corrientes' },
  { codigo: '1.1.05.001', nombre: 'Ajuste a valor razonable de inversiones', claves: ['ajuste_valor_razonable_inversiones'] },
  { codigo: '1.1.05.002', nombre: 'Envases en poder de clientes', claves: ['envases_clientes'] },
  { codigo: '1.1.05.003', nombre: 'Anticipos a proveedores', auxiliar: 'proveedor', claves: ['anticipos_proveedores'] },
  { codigo: '1.2', nombre: 'Activo no corriente' },
  { codigo: '1.2.01', nombre: 'Propiedades, planta y equipo' },
  { codigo: '1.2.01.001', nombre: 'Muebles, equipos e instalaciones', claves: ['activo_fijo'] },
  { codigo: '1.2.01.002', nombre: 'Depreciación acumulada', claves: ['depreciacion_acumulada'] },
  // Hito C9.3 (parte B): solo libro IFRS (van a sf_ppe).
  { codigo: '1.2.01.010', nombre: 'Revaluación de propiedades, planta y equipo', claves: ['revaluacion_ppe'] },
  { codigo: '1.2.01.011', nombre: 'Deterioro acumulado de propiedades, planta y equipo', claves: ['deterioro_acumulado_ppe'] },
  { codigo: '1.2.02', nombre: 'Otros activos no corrientes' },
  { codigo: '1.2.02.001', nombre: 'Garantías de arriendo entregadas' },
  // Hito C9.2: va a «Otros activos no corrientes» (sf_otros_activos_no_corrientes).
  { codigo: '1.2.02.002', nombre: 'Inversiones en empresas relacionadas', claves: ['inversiones_relacionadas'] },
  { codigo: '1.2.03', nombre: 'Activos por impuestos diferidos' },
  { codigo: '1.2.03.001', nombre: 'Activo por impuestos diferidos', claves: ['activo_impuesto_diferido'] },
  // Hito C9.3 (parte A, grupo propio: va a sf_ppe en eeff-lineas.ts). Solo libro IFRS.
  { codigo: '1.2.04', nombre: 'Activos por derecho de uso' },
  { codigo: '1.2.04.001', nombre: 'Activo por derecho de uso', claves: ['activo_derecho_uso'] },
  { codigo: '1.2.04.002', nombre: 'Depreciación acumulada del derecho de uso', claves: ['depreciacion_acumulada_derecho_uso'] },

  { codigo: '2', nombre: 'Pasivo' },
  { codigo: '2.1', nombre: 'Pasivo corriente' },
  { codigo: '2.1.01', nombre: 'Acreedores comerciales' },
  { codigo: '2.1.01.001', nombre: 'Proveedores', auxiliar: 'proveedor', claves: ['proveedores'] },
  { codigo: '2.1.01.002', nombre: 'Recepciones por facturar', claves: ['recepciones_por_facturar'] },
  { codigo: '2.1.01.003', nombre: 'Honorarios por pagar', auxiliar: 'proveedor', claves: ['honorarios_por_pagar'] },
  { codigo: '2.1.01.004', nombre: 'Mercadería ingresada sin documento', claves: ['ingreso_sin_documento'] },
  { codigo: '2.1.02', nombre: 'Impuestos por pagar' },
  { codigo: '2.1.02.001', nombre: 'IVA débito fiscal', claves: ['iva.debito'] },
  { codigo: '2.1.02.002', nombre: 'IVA retenido por pagar', claves: ['iva.retenido'] },
  { codigo: '2.1.02.003', nombre: 'Retención de honorarios por pagar', claves: ['retencion_honorarios'] },
  { codigo: '2.1.02.004', nombre: 'ILA por pagar', claves: ['ila'] },
  // Hito C9.1: con signo (queda deudor si los PPM superan el impuesto).
  { codigo: '2.1.02.005', nombre: 'Impuesto a la renta por pagar', claves: ['impuesto_renta_por_pagar'] },
  { codigo: '2.1.02.006', nombre: 'Impuesto único de los trabajadores por pagar', claves: ['impuesto_unico'] },
  { codigo: '2.1.03', nombre: 'Otras cuentas por pagar' },
  { codigo: '2.1.03.001', nombre: 'Propinas por pagar', claves: ['propinas'] },
  { codigo: '2.1.03.002', nombre: 'Garantías de envases', claves: ['garantias_envases'] },
  { codigo: '2.1.03.003', nombre: 'Remuneraciones por pagar', claves: ['remuneraciones_por_pagar'] },
  { codigo: '2.1.03.004', nombre: 'Provisión de vacaciones', claves: ['provision_vacaciones'] },
  { codigo: '2.1.03.005', nombre: 'Ingresos diferidos y anticipos de clientes', claves: ['ingresos_diferidos'] },
  { codigo: '2.1.03.006', nombre: 'Anticipos de clientes', auxiliar: 'cliente', claves: ['anticipos_clientes'] },
  { codigo: '2.1.03.007', nombre: 'Imposiciones por pagar', claves: ['imposiciones_por_pagar'] },
  { codigo: '2.1.04', nombre: 'Obligaciones financieras' },
  { codigo: '2.1.04.001', nombre: 'Préstamos bancarios', claves: ['creditos_bancarios'] },
  { codigo: '2.1.04.002', nombre: 'Obligaciones por factoring', claves: ['factoring_por_pagar'] },
  // Hito C9.3 (parte A): solo libro IFRS.
  { codigo: '2.1.04.003', nombre: 'Pasivo por arrendamiento corriente', claves: ['pasivo_arrendamiento_corriente'] },
  { codigo: '2.2', nombre: 'Pasivo no corriente' },
  { codigo: '2.2.01', nombre: 'Pasivos por impuestos diferidos' },
  { codigo: '2.2.01.001', nombre: 'Pasivo por impuestos diferidos', claves: ['pasivo_impuesto_diferido'] },
  // Hito C9.3 (parte A, grupos propios: van a sf_obligaciones_no_corrientes y sf_otras_provisiones_no_corrientes en
  // eeff-lineas.ts). Solo libro IFRS.
  { codigo: '2.2.02', nombre: 'Pasivos por arrendamiento' },
  { codigo: '2.2.02.001', nombre: 'Pasivo por arrendamiento no corriente', claves: ['pasivo_arrendamiento_no_corriente'] },
  { codigo: '2.2.03', nombre: 'Provisiones no corrientes' },
  { codigo: '2.2.03.001', nombre: 'Provisión de indemnización por años de servicio', claves: ['provision_indemnizacion'] },

  { codigo: '3', nombre: 'Patrimonio' },
  { codigo: '3.1', nombre: 'Capital y resultados' },
  { codigo: '3.1.01', nombre: 'Capital' },
  { codigo: '3.1.01.001', nombre: 'Capital pagado', claves: ['capital_pagado'] },
  // Hito C9.1: corrección monetaria del capital propio (solo libro tributario).
  { codigo: '3.1.01.002', nombre: 'Revalorización del capital propio', claves: ['revalorizacion_capital_propio'] },
  { codigo: '3.1.02', nombre: 'Resultados' },
  { codigo: '3.1.02.001', nombre: 'Resultados acumulados', claves: ['resultados_acumulados'] },
  { codigo: '3.1.02.002', nombre: 'Resultado del ejercicio', claves: ['resultado_ejercicio'] },
  // Hito C9.1 (grupo propio: las empresas antiguas lo reciben completo con asegurarPlan).
  { codigo: '3.1.03', nombre: 'Cuentas de socios' },
  { codigo: '3.1.03.001', nombre: 'Retiros de socios', claves: ['retiros_socios'] },
  // Hito C9.3 (parte B, grupo propio: va a sf_otras_reservas). Solo libro IFRS.
  { codigo: '3.1.05', nombre: 'Reservas de revaluación y valor razonable' },
  { codigo: '3.1.05.001', nombre: 'Superávit de revaluación', claves: ['superavit_revaluacion'] },
  { codigo: '3.1.05.002', nombre: 'Reserva de valor razonable', claves: ['reserva_valor_razonable'] },
  // Hito C9.3 (parte A, grupo propio: va a sf_otras_reservas). Solo libro IFRS.
  { codigo: '3.1.06', nombre: 'Reservas de beneficios a los empleados' },
  { codigo: '3.1.06.001', nombre: 'Ganancias y pérdidas actuariales', claves: ['reserva_actuarial'] },

  { codigo: '4', nombre: 'Ingresos' },
  { codigo: '4.1', nombre: 'Ingresos de explotación' },
  { codigo: '4.1.01', nombre: 'Ventas' },
  { codigo: '4.1.01.001', nombre: 'Ventas afectas', claves: ['venta.afecta'] },
  { codigo: '4.1.01.002', nombre: 'Ventas exentas', claves: ['venta.exenta'] },
  { codigo: '4.1.01.003', nombre: 'Ventas de exportación', claves: ['ventas_exportacion'] },
  { codigo: '4.2', nombre: 'Otros ingresos' },
  { codigo: '4.2.01', nombre: 'Otros ingresos' },
  { codigo: '4.2.01.001', nombre: 'Otros ingresos' },
  { codigo: '4.2.01.002', nombre: 'Intereses ganados', claves: ['intereses_ganados'] },
  { codigo: '4.2.01.003', nombre: 'Ganancia en venta de activo fijo', claves: ['ganancia_activos'] },
  // Hito C7.1: diferencias de cambio y reajustes de la UF (con signo: puede quedar con saldo deudor).
  { codigo: '4.2.01.004', nombre: 'Diferencias de cambio (ganancia)', claves: ['diferencia_cambio_ganancia'] },
  { codigo: '4.2.01.005', nombre: 'Resultado por unidades de reajuste', claves: ['resultado_unidades_reajuste'] },
  // Hito C9.1: con signo (solo libro tributario, régimen semi integrado).
  { codigo: '4.2.01.006', nombre: 'Corrección monetaria', claves: ['correccion_monetaria'] },
  // Hito C9.3 (parte B): la reversión va a otros ingresos; la ganancia de valor razonable, a ingresos financieros.
  { codigo: '4.2.01.010', nombre: 'Reversión de deterioro de activos', claves: ['reversion_deterioro_activos'] },
  { codigo: '4.2.01.011', nombre: 'Ganancia por valor razonable de inversiones', claves: ['ganancia_valor_razonable'] },
  // Hito C9.3 (parte A): otros ingresos.
  { codigo: '4.2.01.020', nombre: 'Ganancia por término de arrendamientos', claves: ['ganancia_termino_arrendamiento'] },

  { codigo: '5', nombre: 'Costos' },
  { codigo: '5.1', nombre: 'Costo de explotación' },
  { codigo: '5.1.01', nombre: 'Costo de ventas' },
  { codigo: '5.1.01.001', nombre: 'Costo de ventas', claves: ['costo_ventas'] },
  { codigo: '5.1.01.002', nombre: 'Mermas', claves: ['merma'] },
  { codigo: '5.1.01.003', nombre: 'Ajustes de inventario', claves: ['ajuste_inventario'] },
  { codigo: '5.1.01.004', nombre: 'Diferencias de precio de compra', claves: ['diferencia_precio'] },
  { codigo: '5.1.01.005', nombre: 'Ajuste a valor neto realizable', claves: ['perdida_vnr'] },

  { codigo: '6', nombre: 'Gastos' },
  { codigo: '6.1', nombre: 'Gastos de administración y ventas' },
  { codigo: '6.1.01', nombre: 'Gastos generales' },
  ...GASTOS_POR_CATEGORIA.map(([codigo, nombre]) => ({ codigo, nombre, claves: nombre === 'Otros gastos' ? (['gasto'] as ClaveDeterminacion[]) : undefined })),
  { codigo: '6.1.02', nombre: 'Otros gastos de operación' },
  { codigo: '6.1.02.001', nombre: 'IVA no recuperable', claves: ['iva.no_recuperable'] },
  { codigo: '6.1.02.002', nombre: 'Faltantes y sobrantes de caja', claves: ['faltante_caja', 'sobrante_caja'] },
  { codigo: '6.1.02.003', nombre: 'Deudores incobrables', claves: ['deudores_incobrables'] },
  { codigo: '6.1.02.005', nombre: 'Pérdida por deterioro de deudores', claves: ['perdida_deterioro_deudores'] },
  // Hito C9.3 (parte A): otros gastos.
  { codigo: '6.1.02.020', nombre: 'Pérdida por término de arrendamientos', claves: ['perdida_termino_arrendamiento'] },
  { codigo: '6.1.03', nombre: 'Gastos financieros' },
  { codigo: '6.1.03.001', nombre: 'Comisiones de tarjetas', claves: ['comisiones_tarjetas'] },
  { codigo: '6.1.03.002', nombre: 'Intereses pagados', claves: ['intereses_pagados'] },
  { codigo: '6.1.03.003', nombre: 'Gastos de factoring', claves: ['gastos_factoring'] },
  { codigo: '6.1.03.004', nombre: 'Multas e intereses fiscales', claves: ['multas_intereses_fiscales'] },
  // Hito C9.3 (parte B): va a costos financieros.
  { codigo: '6.1.03.010', nombre: 'Pérdida por valor razonable de inversiones', claves: ['perdida_valor_razonable'] },
  { codigo: '6.1.04', nombre: 'Depreciación y bajas' },
  { codigo: '6.1.04.001', nombre: 'Depreciación del ejercicio', claves: ['depreciacion'] },
  { codigo: '6.1.04.002', nombre: 'Pérdida en bajas de activo fijo', claves: ['perdida_activos'] },
  // Hito C9.3 (parte A): solo libro IFRS.
  { codigo: '6.1.04.003', nombre: 'Depreciación del derecho de uso', claves: ['depreciacion_derecho_uso'] },
  // Hito C9.3 (parte B): en el grupo de depreciación (el flujo de efectivo la suma como partida sin efectivo), pero va
  // a «Otros gastos» (eeff-lineas.ts).
  { codigo: '6.1.04.010', nombre: 'Pérdida por deterioro de activos', claves: ['perdida_deterioro_activos'] },
  { codigo: '6.1.05', nombre: 'Beneficios a los empleados' },
  { codigo: '6.1.05.001', nombre: 'Gasto por vacaciones', claves: ['gasto_vacaciones'] },
  // Hito C9.3 (parte A): solo libro IFRS.
  { codigo: '6.1.05.002', nombre: 'Gasto por indemnización por años de servicio', claves: ['gasto_indemnizacion'] },
  { codigo: '6.1.05.003', nombre: 'Remuneraciones', claves: ['remuneraciones'] },
  // Hito C7.1 (grupo propio: las empresas antiguas lo reciben completo con asegurarPlan).
  { codigo: '6.1.06', nombre: 'Diferencias de cambio' },
  { codigo: '6.1.06.001', nombre: 'Diferencias de cambio (pérdida)', claves: ['diferencia_cambio_perdida'] },
  { codigo: '6.2', nombre: 'Impuesto a las ganancias' },
  { codigo: '6.2.01', nombre: 'Impuesto a las ganancias' },
  { codigo: '6.2.01.001', nombre: 'Gasto (ingreso) por impuestos diferidos', claves: ['impuesto_diferido'] },
  // Hito C9.1: impuesto de primera categoría del año (provisión de la renta anual).
  { codigo: '6.2.01.002', nombre: 'Impuesto a la renta', claves: ['impuesto_renta'] },
];

/**
 * Clases de activo iniciales. La vida útil tributaria es la de la tabla de vidas útiles del SII (en años normales); la
 * financiera parte igual y el valor residual en 0. Son valores de partida: deben validarse con un contador, que puede
 * cambiarlos en Activo fijo › Clases de activo.
 */
export const CLASES_ACTIVO_INICIALES: { codigo: string; nombre: string; anios: number }[] = [
  { codigo: 'MUE', nombre: 'Muebles y enseres', anios: 7 },
  { codigo: 'COMP', nombre: 'Equipos computacionales', anios: 6 },
  { codigo: 'MAQ', nombre: 'Maquinarias y equipos', anios: 15 },
  { codigo: 'VEH', nombre: 'Vehículos', anios: 7 },
  { codigo: 'INS', nombre: 'Instalaciones', anios: 10 },
  { codigo: 'CONS', nombre: 'Construcciones', anios: 40 },
];

/** Crea las clases de activo iniciales que falten (por código). */
export async function crearClasesActivo(q: Q, tenantId: string): Promise<void> {
  await q(
    `INSERT INTO clases_activo (tenant_id, codigo, nombre, vida_util_financiera_meses, vida_util_tributaria_meses, valor_residual_pct)
     SELECT $1, x.codigo, x.nombre, x.meses, x.meses, 0 FROM jsonb_to_recordset($2::jsonb) AS x(codigo text, nombre text, meses int)
     ON CONFLICT (tenant_id, codigo) DO NOTHING`,
    [tenantId, JSON.stringify(CLASES_ACTIVO_INICIALES.map((c) => ({ codigo: c.codigo, nombre: c.nombre, meses: c.anios * 12 })))],
  );
}

/** Las cuentas imputables son las de 4.º nivel. */
const nivelDe = (codigo: string) => codigo.split('.').length;

/**
 * Crea el plan de cuentas inicial de la empresa según su rubro, la determinación por defecto de todas las claves, una
 * cuenta de gasto por cada categoría de gasto (con su determinación) y un centro de costo por sucursal. Es idempotente:
 * lo que ya existe no se toca.
 */
export async function crearPlanInicial(q: Q, tenantId: string, rubro: string): Promise<void> {
  const cuentas = PLAN.filter((c) => !c.rubros || c.rubros.includes(rubro as Rubro));
  await q(
    `INSERT INTO cuentas (tenant_id, codigo, nombre, tipo, nivel, imputable, exige_auxiliar)
     SELECT $1, x.codigo, x.nombre, x.tipo, x.nivel, x.imputable, x.auxiliar FROM jsonb_to_recordset($2::jsonb)
       AS x(codigo text, nombre text, tipo text, nivel int, imputable boolean, auxiliar text)
     ON CONFLICT (tenant_id, codigo) DO NOTHING`,
    [
      tenantId,
      JSON.stringify(
        cuentas.map((c) => ({
          codigo: c.codigo, nombre: c.nombre, tipo: c.tipo ?? TIPO_RAIZ[c.codigo[0]], nivel: nivelDe(c.codigo), imputable: nivelDe(c.codigo) === 4, auxiliar: c.auxiliar ?? null,
        })),
      ),
    ],
  );
  await enlazarPadres(q);

  // Determinación por defecto de cada clave.
  const defecto = cuentas.flatMap((c) => (c.claves ?? []).map((clave) => ({ clave, codigo: c.codigo, referencia: null as string | null })));
  // Una fila por categoría de gasto: la cuenta de su nombre, o una cuenta nueva si la empresa la renombró o agregó.
  const categoriasGasto = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM categorias_gasto ORDER BY nombre`);
  let siguienteGasto = GASTOS_POR_CATEGORIA.length;
  const nuevas: { codigo: string; nombre: string }[] = [];
  for (const cat of categoriasGasto) {
    const conocida = GASTOS_POR_CATEGORIA.find(([, nombre]) => nombre.toLowerCase() === cat.nombre.toLowerCase());
    let codigo = conocida?.[0];
    if (!codigo) {
      codigo = `6.1.01.${String(++siguienteGasto).padStart(3, '0')}`;
      nuevas.push({ codigo, nombre: cat.nombre });
    }
    defecto.push({ clave: 'gasto', codigo, referencia: cat.id });
  }
  if (nuevas.length) {
    await q(
      `INSERT INTO cuentas (tenant_id, codigo, nombre, tipo, nivel, imputable)
       SELECT $1, x.codigo, x.nombre, 'gasto', 4, true FROM jsonb_to_recordset($2::jsonb) AS x(codigo text, nombre text)
       ON CONFLICT (tenant_id, codigo) DO NOTHING`,
      [tenantId, JSON.stringify(nuevas)],
    );
    await enlazarPadres(q);
  }
  // Restaurante: lo de la categoría Insumos va al inventario de insumos.
  if (rubro === 'restaurante') {
    const [insumos] = await q<{ id: string }>(`SELECT id FROM categorias WHERE lower(nombre) = 'insumos' LIMIT 1`);
    if (insumos) defecto.push({ clave: 'inventario', codigo: '1.1.04.002', referencia: insumos.id });
  }
  await q(
    `INSERT INTO determinacion_cuentas (tenant_id, clave, referencia_id, cuenta_id)
     SELECT $1, x.clave, x.referencia, c.id FROM jsonb_to_recordset($2::jsonb) AS x(clave text, codigo text, referencia uuid)
       JOIN cuentas c ON c.codigo = x.codigo
     ON CONFLICT (tenant_id, clave, COALESCE(referencia_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO NOTHING`,
    [tenantId, JSON.stringify(defecto)],
  );
  // Hito C9.1: por defecto, las multas e intereses fiscales son un gasto rechazado (agregado a la RLI). Por validar con
  // el contador; se cambia en Impuestos › Configuración. Lo que ya existe no se toca.
  await q(
    `INSERT INTO tratamientos_tributarios (tenant_id, cuenta_id, tratamiento)
     SELECT $1, d.cuenta_id, 'agregado' FROM determinacion_cuentas d WHERE d.clave = 'multas_intereses_fiscales' AND d.referencia_id IS NULL
     ON CONFLICT DO NOTHING`,
    [tenantId],
  );
  await crearCentrosDeSucursales(q, tenantId);
  await crearClasesActivo(q, tenantId);
}

/** Completa padre_id según el código: el padre de 1.1.01.001 es 1.1.01. */
async function enlazarPadres(q: Q) {
  await q(
    `UPDATE cuentas c SET padre_id = p.id FROM cuentas p
      WHERE c.padre_id IS NULL AND position('.' IN c.codigo) > 0 AND p.codigo = regexp_replace(c.codigo, '\\.[^.]+$', '')`,
  );
}

/** Un centro de costo por cada sucursal que aún no tiene uno (CC01, CC02...). */
export async function crearCentrosDeSucursales(q: Q, tenantId: string): Promise<void> {
  const sin = await q<{ id: string; nombre: string }>(
    `SELECT s.id, s.nombre FROM sucursales s WHERE NOT EXISTS (SELECT 1 FROM centros_costo c WHERE c.sucursal_id = s.id) ORDER BY s.creado_en`,
  );
  for (const s of sin) {
    const [{ n }] = await q<{ n: number }>(
      `SELECT COALESCE(max(substring(codigo FROM '^CC([0-9]+)$')::int), 0) + 1 AS n FROM centros_costo WHERE codigo ~ '^CC[0-9]+$'`,
    );
    await q(`INSERT INTO centros_costo (tenant_id, codigo, nombre, sucursal_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [
      tenantId, `CC${String(n).padStart(2, '0')}`, s.nombre.slice(0, 80), s.id,
    ]);
  }
}

/**
 * Las empresas registradas antes del hito C2 reciben su plan la primera vez que contabilizan o consultan contabilidad.
 * Se llama dentro de la transacción de la empresa.
 */
export async function asegurarPlan(q: Q, tenantId: string): Promise<void> {
  const [empresa] = await q<{ rubro: string }>(`SELECT rubro FROM tenants WHERE id = $1`, [tenantId]);
  const rubro = empresa?.rubro ?? 'minimarket';
  const [hay] = await q(`SELECT 1 FROM cuentas LIMIT 1`);
  if (hay) {
    // Un plan creado por una versión anterior recibe las claves nuevas de su rubro (crearPlanInicial no toca lo que
    // ya existe). Si no falta ninguna, no se hace nada más.
    const conDefecto = await q<{ clave: string }>(`SELECT DISTINCT clave FROM determinacion_cuentas WHERE referencia_id IS NULL`);
    const tiene = new Set(conDefecto.map((f) => f.clave));
    const delRubro = PLAN.filter((c) => !c.rubros || c.rubros.includes(rubro as Rubro)).flatMap((c) => c.claves ?? []);
    const [clases] = await q(`SELECT 1 FROM clases_activo LIMIT 1`);
    if (delRubro.every((clave) => tiene.has(clave)) && clases) return;
  }
  await crearPlanInicial(q, tenantId, rubro);
}
