import type { TipoCuenta } from './plan';

/**
 * Líneas de los estados financieros (NIIF para las pymes) y el mapeo por defecto de cada cuenta del plan. Es un
 * catálogo fijo en el código, no una tabla: la empresa solo elige a qué línea va cada cuenta (tabla mapeo_eeff).
 */

export const ESTADOS_EEFF = ['situacion', 'funcion', 'naturaleza'] as const;
export type EstadoEeff = (typeof ESTADOS_EEFF)[number];

export type SeccionSituacion = 'activo_corriente' | 'activo_no_corriente' | 'pasivo_corriente' | 'pasivo_no_corriente' | 'patrimonio';

export interface LineaEeff {
  codigo: string;
  estado: EstadoEeff;
  nombre: string;
  orden: number;
  /** Situación: la sección; resultados: 'resultados'. */
  seccion: SeccionSituacion | 'resultados';
  /**
   * Situación: 1 en el activo (saldo deudor positivo), -1 en pasivo y patrimonio (saldo acreedor positivo).
   * Resultados: 1 en las líneas de ingresos, -1 en las de costos y gastos.
   */
  signo: 1 | -1;
  /** Solo situación financiera. */
  corriente?: boolean;
  /** Línea que se calcula con otras: no recibe cuentas. */
  calculada?: boolean;
  /** Resultados: recibe cuentas de ingresos y de gastos y se presenta neta (diferencias de cambio y reajustes). */
  neta?: boolean;
}

export const SECCIONES_SITUACION: { clave: SeccionSituacion; nombre: string; tipo: TipoCuenta }[] = [
  { clave: 'activo_corriente', nombre: 'Activos corrientes', tipo: 'activo' },
  { clave: 'activo_no_corriente', nombre: 'Activos no corrientes', tipo: 'activo' },
  { clave: 'pasivo_corriente', nombre: 'Pasivos corrientes', tipo: 'pasivo' },
  { clave: 'pasivo_no_corriente', nombre: 'Pasivos no corrientes', tipo: 'pasivo' },
  { clave: 'patrimonio', nombre: 'Patrimonio', tipo: 'patrimonio' },
];

const sf = (codigo: string, nombre: string, seccion: SeccionSituacion, orden: number, extra: Partial<LineaEeff> = {}): LineaEeff => ({
  codigo, estado: 'situacion', nombre, orden, seccion, signo: seccion.startsWith('activo') ? 1 : -1,
  corriente: seccion === 'patrimonio' ? undefined : seccion.endsWith('_corriente') && !seccion.endsWith('no_corriente'), ...extra,
});
const rf = (codigo: string, nombre: string, orden: number, signo: 1 | -1, calculada = false): LineaEeff => ({
  codigo, estado: 'funcion', nombre, orden, seccion: 'resultados', signo, ...(calculada ? { calculada } : {}),
});
const rn = (codigo: string, nombre: string, orden: number, signo: 1 | -1, calculada = false): LineaEeff => ({
  codigo, estado: 'naturaleza', nombre, orden, seccion: 'resultados', signo, ...(calculada ? { calculada } : {}),
});

export const LINEAS_EEFF: LineaEeff[] = [
  sf('sf_efectivo', 'Efectivo y equivalentes al efectivo', 'activo_corriente', 10),
  sf('sf_deudores', 'Deudores comerciales y otras cuentas por cobrar', 'activo_corriente', 20),
  sf('sf_inventarios', 'Inventarios', 'activo_corriente', 30),
  sf('sf_impuestos_corrientes_activo', 'Activos por impuestos corrientes', 'activo_corriente', 40),
  sf('sf_otros_activos_corrientes', 'Otros activos corrientes', 'activo_corriente', 50),
  sf('sf_ppe', 'Propiedades, planta y equipo', 'activo_no_corriente', 60),
  sf('sf_intangibles', 'Activos intangibles', 'activo_no_corriente', 70),
  sf('sf_impuestos_diferidos_activo', 'Activos por impuestos diferidos', 'activo_no_corriente', 80),
  sf('sf_otros_activos_no_corrientes', 'Otros activos no corrientes', 'activo_no_corriente', 90),
  sf('sf_acreedores', 'Acreedores comerciales y otras cuentas por pagar', 'pasivo_corriente', 100),
  sf('sf_obligaciones_corrientes', 'Obligaciones financieras corrientes', 'pasivo_corriente', 110),
  sf('sf_impuestos_corrientes_pasivo', 'Pasivos por impuestos corrientes', 'pasivo_corriente', 120),
  sf('sf_beneficios_empleados', 'Provisiones por beneficios a los empleados', 'pasivo_corriente', 130),
  sf('sf_otros_pasivos_corrientes', 'Otros pasivos corrientes', 'pasivo_corriente', 140),
  sf('sf_obligaciones_no_corrientes', 'Obligaciones financieras no corrientes', 'pasivo_no_corriente', 150),
  sf('sf_impuestos_diferidos_pasivo', 'Pasivos por impuestos diferidos', 'pasivo_no_corriente', 160),
  sf('sf_otras_provisiones_no_corrientes', 'Otras provisiones no corrientes', 'pasivo_no_corriente', 170),
  sf('sf_capital', 'Capital', 'patrimonio', 180),
  sf('sf_resultados_acumulados', 'Resultados acumulados', 'patrimonio', 190),
  sf('sf_otras_reservas', 'Otras reservas', 'patrimonio', 200),
  // El resultado del período forma parte del patrimonio hasta el cierre anual: se calcula desde los resultados.
  sf('sf_resultado_periodo', 'Resultado del período', 'patrimonio', 210, { calculada: true }),

  rf('rf_ingresos', 'Ingresos de actividades ordinarias', 10, 1),
  rf('rf_costo_ventas', 'Costo de ventas', 20, -1),
  rf('rf_ganancia_bruta', 'Ganancia bruta', 30, 1, true),
  rf('rf_otros_ingresos', 'Otros ingresos', 40, 1),
  rf('rf_distribucion', 'Costos de distribución', 50, -1),
  rf('rf_administracion', 'Gastos de administración', 60, -1),
  rf('rf_otros_gastos', 'Otros gastos', 70, -1),
  rf('rf_ingresos_financieros', 'Ingresos financieros', 80, 1),
  rf('rf_costos_financieros', 'Costos financieros', 90, -1),
  // Hito C7.1: netas (ganancia menos pérdida).
  { ...rf('rf_diferencias_cambio', 'Diferencias de cambio', 94, 1), neta: true },
  { ...rf('rf_unidades_reajuste', 'Resultado por unidades de reajuste', 96, 1), neta: true },
  rf('rf_antes_impuestos', 'Resultado antes de impuestos', 100, 1, true),
  rf('rf_impuesto', 'Gasto por impuesto a las ganancias', 110, -1),
  rf('rf_resultado', 'Resultado del período', 120, 1, true),

  rn('rn_ingresos', 'Ingresos de actividades ordinarias', 10, 1),
  rn('rn_otros_ingresos', 'Otros ingresos', 20, 1),
  rn('rn_materias_primas', 'Materias primas y mercaderías consumidas', 30, -1),
  rn('rn_beneficios_empleados', 'Gastos por beneficios a los empleados', 40, -1),
  rn('rn_depreciacion', 'Depreciación y amortización', 50, -1),
  rn('rn_otros_gastos', 'Otros gastos por naturaleza', 60, -1),
  rn('rn_ingresos_financieros', 'Ingresos financieros', 70, 1),
  rn('rn_costos_financieros', 'Costos financieros', 80, -1),
  { ...rn('rn_diferencias_cambio', 'Diferencias de cambio', 84, 1), neta: true },
  { ...rn('rn_unidades_reajuste', 'Resultado por unidades de reajuste', 86, 1), neta: true },
  rn('rn_impuesto', 'Gasto por impuesto a las ganancias', 90, -1),
  rn('rn_resultado', 'Resultado del período', 100, 1, true),
];

const POR_CODIGO = new Map(LINEAS_EEFF.map((l) => [l.codigo, l]));
export const lineaEeff = (codigo: string) => POR_CODIGO.get(codigo);

export interface CuentaMapeable {
  codigo: string;
  nombre: string;
  tipo: TipoCuenta;
}

export interface Mapeo {
  situacion: string | null;
  funcion: string | null;
  naturaleza: string | null;
}

/** La cuenta es esa o cuelga de ella (1.1.01 incluye 1.1.01.003, pero no 1.1.010). */
const bajo = (codigo: string, prefijo: string) => codigo === prefijo || codigo.startsWith(`${prefijo}.`);
const RESULTADO: TipoCuenta[] = ['ingreso', 'costo', 'gasto'];
export const esDeResultado = (tipo: TipoCuenta) => RESULTADO.includes(tipo);

/**
 * Línea por defecto de una cuenta en cada estado, por el prefijo de su código en el plan y por su tipo. Las de balance
 * van solo a la situación financiera y las de resultado solo a los estados de resultados. Una cuenta sin regla cae en
 * la línea «otros» de su tipo.
 */
export function mapeoPorDefecto(c: CuentaMapeable): Mapeo {
  const k = c.codigo;
  if (!esDeResultado(c.tipo)) {
    let situacion: string;
    if (c.tipo === 'activo') {
      if (bajo(k, '1.1.01')) situacion = 'sf_efectivo';
      else if (bajo(k, '1.1.02')) situacion = 'sf_deudores';
      else if (bajo(k, '1.1.03')) situacion = 'sf_impuestos_corrientes_activo';
      // Incluye las mercaderías en tránsito de las importaciones abiertas (1.1.04.004, hito C7.2) y las despachadas con
      // guía por facturar (1.1.04.005, hito M3), y la devuelta a proveedores por acreditar (1.1.04.006).
      else if (bajo(k, '1.1.04')) situacion = 'sf_inventarios';
      else if (bajo(k, '1.2.01')) situacion = 'sf_ppe';
      // Hito C9.3: el derecho de uso de los arrendamientos se presenta con las propiedades, planta y equipo.
      else if (bajo(k, '1.2.04')) situacion = 'sf_ppe';
      else if (bajo(k, '1.2.03')) situacion = 'sf_impuestos_diferidos_activo';
      else if (bajo(k, '1.2')) situacion = 'sf_otros_activos_no_corrientes';
      else situacion = 'sf_otros_activos_corrientes';
    } else if (c.tipo === 'pasivo') {
      // Hito C5.2: la provisión de vacaciones es un beneficio a los empleados. Los ingresos diferidos y los anticipos de
      // clientes son otro pasivo: se pagan con mercadería, no con dinero.
      if (bajo(k, '2.1.03.004') || bajo(k, '2.1.03.007')) situacion = 'sf_beneficios_empleados';
      else if (bajo(k, '2.1.03.005') || bajo(k, '2.1.03.006')) situacion = 'sf_otros_pasivos_corrientes';
      else if (bajo(k, '2.1.01') || bajo(k, '2.1.03')) situacion = /remuneraci/i.test(c.nombre) ? 'sf_beneficios_empleados' : 'sf_acreedores';
      else if (bajo(k, '2.1.02')) situacion = 'sf_impuestos_corrientes_pasivo';
      else if (bajo(k, '2.1.04')) situacion = 'sf_obligaciones_corrientes';
      else if (bajo(k, '2.2.01')) situacion = 'sf_impuestos_diferidos_pasivo';
      // Hito C9.3: pasivo por arrendamiento no corriente y provisión de indemnización por años de servicio.
      else if (bajo(k, '2.2.02')) situacion = 'sf_obligaciones_no_corrientes';
      else if (bajo(k, '2.2.03')) situacion = 'sf_otras_provisiones_no_corrientes';
      else situacion = 'sf_otros_pasivos_corrientes';
    } else {
      if (bajo(k, '3.1.01')) situacion = 'sf_capital';
      else if (bajo(k, '3.1.02')) situacion = 'sf_resultados_acumulados';
      else situacion = 'sf_otras_reservas';
    }
    return { situacion, funcion: null, naturaleza: null };
  }
  // Hito C7.1: diferencias de cambio (ganancia y pérdida) y resultado por unidades de reajuste.
  if (bajo(k, '4.2.01.004') || bajo(k, '6.1.06')) return { situacion: null, funcion: 'rf_diferencias_cambio', naturaleza: 'rn_diferencias_cambio' };
  if (bajo(k, '4.2.01.005')) return { situacion: null, funcion: 'rf_unidades_reajuste', naturaleza: 'rn_unidades_reajuste' };
  if (c.tipo === 'ingreso') {
    if (bajo(k, '4.1')) return { situacion: null, funcion: 'rf_ingresos', naturaleza: 'rn_ingresos' };
    // Hito C9.3: la ganancia por valor razonable de inversiones (4.2.01.011) también es un ingreso financiero.
    if (bajo(k, '4.2.01.002') || bajo(k, '4.2.01.011')) return { situacion: null, funcion: 'rf_ingresos_financieros', naturaleza: 'rn_ingresos_financieros' };
    return { situacion: null, funcion: 'rf_otros_ingresos', naturaleza: 'rn_otros_ingresos' };
  }
  if (bajo(k, '5')) return { situacion: null, funcion: 'rf_costo_ventas', naturaleza: 'rn_materias_primas' };
  if (bajo(k, '6.1.01')) {
    const personal = /remuneraci|sueldo/i.test(c.nombre);
    return { situacion: null, funcion: 'rf_administracion', naturaleza: personal ? 'rn_beneficios_empleados' : 'rn_otros_gastos' };
  }
  if (bajo(k, '6.1.03')) return { situacion: null, funcion: 'rf_costos_financieros', naturaleza: 'rn_costos_financieros' };
  // Hito C9.3: la pérdida por deterioro de activos (6.1.04.010) va a otros gastos, no a la depreciación.
  if (bajo(k, '6.1.04.010')) return { situacion: null, funcion: 'rf_otros_gastos', naturaleza: 'rn_otros_gastos' };
  if (bajo(k, '6.1.04')) return { situacion: null, funcion: 'rf_administracion', naturaleza: 'rn_depreciacion' };
  if (bajo(k, '6.1.05')) return { situacion: null, funcion: 'rf_administracion', naturaleza: 'rn_beneficios_empleados' };
  if (bajo(k, '6.2')) return { situacion: null, funcion: 'rf_impuesto', naturaleza: 'rn_impuesto' };
  return { situacion: null, funcion: 'rf_otros_gastos', naturaleza: 'rn_otros_gastos' };
}

/**
 * Revisa que una línea pueda recibir la cuenta en ese estado. Devuelve el motivo si no puede, o null.
 * Una cuenta complementaria (de activo con saldo acreedor, como la depreciación acumulada, o de pasivo con saldo
 * deudor) puede ir a una línea del otro lado del balance; el patrimonio no se mezcla con activos ni pasivos.
 */
export function revisarLinea(c: CuentaMapeable & { complementaria: boolean }, estado: EstadoEeff, codigo: string): string | null {
  const l = lineaEeff(codigo);
  if (!l || l.estado !== estado) return `La línea ${codigo} no pertenece al estado ${NOMBRE_ESTADO[estado]}`;
  if (l.calculada) return `La línea «${l.nombre}» se calcula con otras: no recibe cuentas`;
  if (estado === 'situacion') {
    if (esDeResultado(c.tipo)) return 'Una cuenta de resultados no va en la situación financiera: su saldo entra en el resultado del período';
    const tipoLinea = SECCIONES_SITUACION.find((s) => s.clave === l.seccion)!.tipo;
    if (tipoLinea === c.tipo) return null;
    if (c.complementaria && tipoLinea !== 'patrimonio' && c.tipo !== 'patrimonio') return null;
    return `Una cuenta de ${c.tipo} no va en una línea de ${tipoLinea}`;
  }
  if (!esDeResultado(c.tipo)) return 'Una cuenta de balance no va en el estado de resultados';
  if (l.neta) return null;
  if (c.tipo === 'ingreso' && l.signo !== 1) return 'Una cuenta de ingresos no va en una línea de costos o gastos';
  if (c.tipo !== 'ingreso' && l.signo !== -1) return 'Una cuenta de costos o gastos no va en una línea de ingresos';
  return null;
}

export const NOMBRE_ESTADO: Record<EstadoEeff, string> = {
  situacion: 'de situación financiera',
  funcion: 'de resultados por función',
  naturaleza: 'de resultados por naturaleza',
};
