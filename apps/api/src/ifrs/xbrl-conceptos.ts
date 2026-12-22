import { LINEAS_EEFF } from '../contabilidad/eeff-lineas';

/**
 * Mapeo de las líneas de los estados financieros (eeff-lineas.ts) y sus totales a conceptos de la taxonomía IFRS
 * completa (prefijo ifrs-full). Una línea sin un concepto claro sale como extensión erpia: (y queda en las
 * advertencias del documento). Varias líneas pueden ir al mismo concepto: sus valores se suman en un solo hecho.
 */

export const TAXONOMIA_IFRS = 'https://xbrl.ifrs.org/taxonomy/2024-03-27/full_ifrs_entry_point_2024-03-27.xsd';
export const NS_IFRS = 'https://xbrl.ifrs.org/taxonomy/2024-03-27/ifrs-full';
export const NS_ERPIA = 'https://erpia.cl/xbrl/2026/extension';

export interface ConceptoXbrl {
  linea: string;
  nombre: string;
  concepto: string;
  tipo: 'instante' | 'duracion';
  extension: boolean;
}

/** Totales de la situación financiera que no son líneas del catálogo. */
export const TOTALES_SITUACION = [
  { linea: 'total_activo_corriente', nombre: 'Total activos corrientes', concepto: 'CurrentAssets' },
  { linea: 'total_activo_no_corriente', nombre: 'Total activos no corrientes', concepto: 'NoncurrentAssets' },
  { linea: 'total_activos', nombre: 'Total activos', concepto: 'Assets' },
  { linea: 'total_pasivo_corriente', nombre: 'Total pasivos corrientes', concepto: 'CurrentLiabilities' },
  { linea: 'total_pasivo_no_corriente', nombre: 'Total pasivos no corrientes', concepto: 'NoncurrentLiabilities' },
  { linea: 'total_pasivos', nombre: 'Total pasivos', concepto: 'Liabilities' },
  { linea: 'total_patrimonio', nombre: 'Total patrimonio', concepto: 'Equity' },
  { linea: 'total_pasivos_patrimonio', nombre: 'Total pasivos y patrimonio', concepto: 'EquityAndLiabilities' },
] as const;

/** Concepto ifrs-full de cada línea; `null`: sin concepto claro (extensión). */
const CONCEPTO_LINEA: Record<string, string | null> = {
  sf_efectivo: 'CashAndCashEquivalents',
  sf_deudores: 'TradeAndOtherCurrentReceivables',
  sf_inventarios: 'Inventories',
  sf_impuestos_corrientes_activo: 'CurrentTaxAssetsCurrent',
  sf_otros_activos_corrientes: 'OtherCurrentNonfinancialAssets',
  sf_ppe: 'PropertyPlantAndEquipment',
  sf_intangibles: 'IntangibleAssetsOtherThanGoodwill',
  sf_impuestos_diferidos_activo: 'DeferredTaxAssets',
  sf_otros_activos_no_corrientes: 'OtherNoncurrentNonfinancialAssets',
  sf_acreedores: 'TradeAndOtherCurrentPayables',
  sf_obligaciones_corrientes: 'OtherCurrentFinancialLiabilities',
  sf_impuestos_corrientes_pasivo: 'CurrentTaxLiabilitiesCurrent',
  sf_beneficios_empleados: 'CurrentProvisionsForEmployeeBenefits',
  sf_otros_pasivos_corrientes: 'OtherCurrentNonfinancialLiabilities',
  sf_obligaciones_no_corrientes: 'OtherNoncurrentFinancialLiabilities',
  sf_impuestos_diferidos_pasivo: 'DeferredTaxLiabilities',
  sf_otras_provisiones_no_corrientes: 'OtherNoncurrentProvisions',
  sf_capital: 'IssuedCapital',
  // Los resultados acumulados incluyen el resultado del período (los dos van a RetainedEarnings y se suman).
  sf_resultados_acumulados: 'RetainedEarnings',
  sf_resultado_periodo: 'RetainedEarnings',
  sf_otras_reservas: 'OtherReserves',

  rf_ingresos: 'Revenue',
  rf_costo_ventas: 'CostOfSales',
  rf_ganancia_bruta: 'GrossProfit',
  rf_otros_ingresos: 'OtherIncome',
  rf_distribucion: 'DistributionCosts',
  rf_administracion: 'AdministrativeExpense',
  rf_otros_gastos: 'OtherExpenseByFunction',
  rf_ingresos_financieros: 'FinanceIncome',
  rf_costos_financieros: 'FinanceCosts',
  rf_diferencias_cambio: 'ForeignExchangeGainLoss',
  // Propio de Chile (reajustes por la UF): sin concepto IFRS claro.
  rf_unidades_reajuste: null,
  rf_antes_impuestos: 'ProfitLossBeforeTax',
  rf_impuesto: 'IncomeTaxExpenseContinuingOperations',
  rf_resultado: 'ProfitLoss',

  rn_ingresos: 'Revenue',
  rn_otros_ingresos: 'OtherIncome',
  rn_materias_primas: 'RawMaterialsAndConsumablesUsed',
  rn_beneficios_empleados: 'EmployeeBenefitsExpense',
  rn_depreciacion: 'DepreciationAndAmortisationExpense',
  rn_otros_gastos: 'OtherExpenseByNature',
  rn_ingresos_financieros: 'FinanceIncome',
  rn_costos_financieros: 'FinanceCosts',
  rn_diferencias_cambio: 'ForeignExchangeGainLoss',
  rn_unidades_reajuste: null,
  rn_impuesto: 'IncomeTaxExpenseContinuingOperations',
  rn_resultado: 'ProfitLoss',
};

/** Nombre del concepto de extensión de una línea sin concepto IFRS: erpia:ResultadoPorUnidadesDeReajuste. */
function extensionDe(nombre: string): string {
  const limpio = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return `erpia:${limpio
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('')}`;
}

export function conceptosXbrl(): ConceptoXbrl[] {
  const lineas = LINEAS_EEFF.map((l): ConceptoXbrl => {
    const c = CONCEPTO_LINEA[l.codigo];
    return {
      linea: l.codigo, nombre: l.nombre, concepto: c ? `ifrs-full:${c}` : extensionDe(l.nombre), tipo: l.estado === 'situacion' ? 'instante' : 'duracion', extension: !c,
    };
  });
  const totales = TOTALES_SITUACION.map((t): ConceptoXbrl => ({ linea: t.linea, nombre: t.nombre, concepto: `ifrs-full:${t.concepto}`, tipo: 'instante', extension: false }));
  return [...lineas, ...totales];
}
