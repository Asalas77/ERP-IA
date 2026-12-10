/**
 * Indicadores financieros (hito C5.3). Fórmulas puras sobre los mismos saldos de los estados financieros: el servicio
 * arma la base con `baseDesdeEstados` a partir de `estadosEn`, sin recalcular nada.
 *
 * Los semáforos son ORIENTATIVOS: umbrales simples y comunes para una pyme, que no reemplazan el análisis del contador
 * ni la comparación con el propio rubro. Los indicadores sin un umbral sensato (que dependen del giro, como el margen
 * bruto o los días de inventario) no llevan semáforo.
 */

export type UnidadIndicador = 'veces' | '%' | 'dias' | 'pesos';
export type Semaforo = 'bien' | 'atencion' | 'mal' | null;

export interface Indicador {
  clave: string;
  nombre: string;
  valor: number | null;
  anterior: number | null;
  unidad: UnidadIndicador;
  formula: string;
  interpretacion: string;
  semaforo: Semaforo;
}

export interface GrupoIndicadores {
  clave: 'liquidez' | 'endeudamiento' | 'rentabilidad' | 'actividad';
  titulo: string;
  indicadores: Indicador[];
}

/** Cifras de los estados que usan los indicadores. Montos en pesos, todos en positivo salvo los resultados. */
export interface BaseIndicadores {
  /** Días del período de los resultados (del 1 de enero a la fecha, ambos incluidos). */
  dias: number;
  activoCorriente: number;
  activoTotal: number;
  pasivoCorriente: number;
  pasivoTotal: number;
  patrimonio: number;
  inventarios: number;
  deudores: number;
  acreedores: number;
  /** Ingresos de actividades ordinarias del período. */
  ingresos: number;
  /** Costo de ventas del período (en positivo). */
  costoVentas: number;
  /** Gastos de operación sin depreciación ni remuneraciones (en positivo): la aproximación de las compras de gastos. */
  gastosOperacion: number;
  resultadoOperacional: number;
  resultado: number;
}

/* ------------------------------------------------------------------ base desde los estados */

interface CuentaLinea {
  codigo: string;
  nombre: string;
  actual: number;
}
interface LineaResultado {
  codigo: string;
  actual: number;
  cuentas: unknown[];
}
/** Lo que se usa de la respuesta de `estadosEn` (situación y resultados). */
export interface EstadosParaIndicadores {
  desde: string;
  hasta: string;
  situacion: {
    secciones: { clave: string; total: { actual: number }; lineas: { codigo: string; actual: number }[] }[];
    totalActivos: { actual: number };
  };
  resultados: { presentacion: 'funcion' | 'naturaleza'; lineas: LineaResultado[] };
}

const bajo = (codigo: string, prefijo: string) => codigo === prefijo || codigo.startsWith(`${prefijo}.`);

/** Días entre dos fechas AAAA-MM-DD, ambas incluidas. */
export const diasPeriodo = (desde: string, hasta: string) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000) + 1;

export function baseDesdeEstados(e: EstadosParaIndicadores): BaseIndicadores {
  const seccion = (clave: string) => e.situacion.secciones.find((s) => s.clave === clave)?.total.actual ?? 0;
  const lineaSf = (codigo: string) => e.situacion.secciones.flatMap((s) => s.lineas).find((l) => l.codigo === codigo)?.actual ?? 0;
  const funcion = e.resultados.presentacion === 'funcion';
  const r = (codigo: string) => e.resultados.lineas.find((l) => l.codigo === codigo)?.actual ?? 0;
  const p = funcion ? 'rf' : 'rn';
  const ingresos = r(`${p}_ingresos`);
  // Las líneas de costos y gastos vienen en negativo en el estado de resultados.
  const costoVentas = -r(funcion ? 'rf_costo_ventas' : 'rn_materias_primas');
  const financieros = r(`${p}_ingresos_financieros`) + r(`${p}_costos_financieros`);
  const impuesto = r(`${p}_impuesto`);
  const resultado = r(`${p}_resultado`);
  // Gastos de operación: las cuentas de gastos (sin costo de ventas, financieros ni impuesto), sin depreciación (6.1.04)
  // ni beneficios a los empleados (6.1.05 o remuneraciones), que no se compran a proveedores.
  const lineasGasto = funcion ? ['rf_distribucion', 'rf_administracion', 'rf_otros_gastos'] : ['rn_otros_gastos'];
  const gastosOperacion = -e.resultados.lineas
    .filter((l) => lineasGasto.includes(l.codigo))
    .flatMap((l) => l.cuentas as CuentaLinea[])
    .filter((c) => !bajo(c.codigo, '6.1.04') && !bajo(c.codigo, '6.1.05') && !/remuneraci|sueldo/i.test(c.nombre))
    .reduce((t, c) => t + c.actual, 0);
  return {
    dias: diasPeriodo(e.desde, e.hasta),
    activoCorriente: seccion('activo_corriente'),
    activoTotal: e.situacion.totalActivos.actual,
    pasivoCorriente: seccion('pasivo_corriente'),
    pasivoTotal: seccion('pasivo_corriente') + seccion('pasivo_no_corriente'),
    patrimonio: seccion('patrimonio'),
    inventarios: lineaSf('sf_inventarios'),
    deudores: lineaSf('sf_deudores'),
    acreedores: lineaSf('sf_acreedores'),
    ingresos,
    costoVentas,
    gastosOperacion: Math.max(0, gastosOperacion),
    resultadoOperacional: resultado - financieros - impuesto,
    resultado,
  };
}

/* ------------------------------------------------------------------ fórmulas */

const redondear = (n: number, decimales: number) => {
  const f = 10 ** decimales;
  return Math.round(n * f) / f;
};
const DECIMALES: Record<UnidadIndicador, number> = { veces: 2, '%': 1, dias: 0, pesos: 0 };

/** División con denominador 0 → null. */
export const dividir = (a: number, b: number): number | null => (b === 0 ? null : a / b);

const numero = (n: number, decimales = 2) => n.toLocaleString('es-CL', { minimumFractionDigits: 0, maximumFractionDigits: decimales });
const pesos = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('es-CL')}`;

/** Semáforo de "más es mejor": bien desde `bien`, atención desde `atencion`, mal bajo eso. */
const mayorMejor = (bien: number, atencion: number) => (v: number | null): Semaforo => (v === null ? null : v >= bien ? 'bien' : v >= atencion ? 'atencion' : 'mal');
/** Semáforo de "menos es mejor": bien hasta `bien`, atención hasta `atencion`, mal sobre eso. */
const menorMejor = (bien: number, atencion: number) => (v: number | null): Semaforo => (v === null ? null : v <= bien ? 'bien' : v <= atencion ? 'atencion' : 'mal');

/**
 * Umbrales orientativos de los semáforos (ver el comentario del archivo):
 * - Razón corriente: ≥ 1,5 bien; 1 a 1,5 atención; < 1 mal.
 * - Prueba ácida: ≥ 1 bien; 0,7 a 1 atención; < 0,7 mal.
 * - Capital de trabajo: > 0 bien; 0 atención; < 0 mal.
 * - Pasivo / patrimonio: ≤ 1 bien; 1 a 2 atención; > 2 mal (con patrimonio negativo, mal).
 * - Pasivo / activo: ≤ 50 % bien; 50 a 70 % atención; > 70 % mal.
 * - Margen operacional y neto: ≥ 5 % bien; 0 a 5 % atención; < 0 mal.
 * - ROE: ≥ 10 % bien; 0 a 10 % atención; < 0 mal. ROA: ≥ 5 % bien; 0 a 5 % atención; < 0 mal.
 * - Días de cobro: ≤ 45 bien; 45 a 90 atención; > 90 mal.
 * - Sin semáforo: margen bruto, días de inventario y días de pago (dependen del rubro y de las condiciones de cada negocio).
 */
export const SEMAFOROS = {
  razon_corriente: mayorMejor(1.5, 1),
  prueba_acida: mayorMejor(1, 0.7),
  capital_trabajo: (v: number | null): Semaforo => (v === null ? null : v > 0 ? 'bien' : v === 0 ? 'atencion' : 'mal'),
  pasivo_patrimonio: menorMejor(1, 2),
  pasivo_activo: menorMejor(50, 70),
  margen_operacional: mayorMejor(5, 0),
  margen_neto: mayorMejor(5, 0),
  roe: mayorMejor(10, 0),
  roa: mayorMejor(5, 0),
  dias_cobro: menorMejor(45, 90),
} satisfies Record<string, (v: number | null) => Semaforo>;

interface Definicion {
  clave: string;
  nombre: string;
  unidad: UnidadIndicador;
  formula: string;
  /** Valor sin redondear (null si el denominador es 0). */
  calcular: (b: BaseIndicadores) => number | null;
  /** Qué significa el valor; `sinValor` explica por qué no se calcula. */
  interpretar: (v: number, b: BaseIndicadores) => string;
  sinValor: string;
  semaforo?: (v: number | null, b: BaseIndicadores) => Semaforo;
}

const anualizar = (b: BaseIndicadores) => (b.resultado * 365) / b.dias;

const GRUPOS: { clave: GrupoIndicadores['clave']; titulo: string; definiciones: Definicion[] }[] = [
  {
    clave: 'liquidez',
    titulo: 'Liquidez',
    definiciones: [
      {
        clave: 'razon_corriente', nombre: 'Razón corriente', unidad: 'veces', formula: 'Activo corriente / pasivo corriente',
        calcular: (b) => dividir(b.activoCorriente, b.pasivoCorriente),
        interpretar: (v) => `Por cada $1 de deuda de corto plazo hay $${numero(v)} en activos corrientes para pagarla.`,
        sinValor: 'No se calcula: el pasivo corriente es 0 (no hay deudas de corto plazo).',
        semaforo: SEMAFOROS.razon_corriente,
      },
      {
        clave: 'prueba_acida', nombre: 'Prueba ácida', unidad: 'veces', formula: '(Activo corriente − inventarios) / pasivo corriente',
        calcular: (b) => dividir(b.activoCorriente - b.inventarios, b.pasivoCorriente),
        interpretar: (v) => `Sin contar el inventario, por cada $1 de deuda de corto plazo hay $${numero(v)} en activos corrientes.`,
        sinValor: 'No se calcula: el pasivo corriente es 0 (no hay deudas de corto plazo).',
        semaforo: SEMAFOROS.prueba_acida,
      },
      {
        clave: 'capital_trabajo', nombre: 'Capital de trabajo', unidad: 'pesos', formula: 'Activo corriente − pasivo corriente',
        calcular: (b) => b.activoCorriente - b.pasivoCorriente,
        interpretar: (v) =>
          v >= 0
            ? `Los activos corrientes superan a las deudas de corto plazo en ${pesos(v)}.`
            : `Las deudas de corto plazo superan a los activos corrientes en ${pesos(-v)}.`,
        sinValor: '',
        semaforo: SEMAFOROS.capital_trabajo,
      },
    ],
  },
  {
    clave: 'endeudamiento',
    titulo: 'Endeudamiento',
    definiciones: [
      {
        clave: 'pasivo_patrimonio', nombre: 'Pasivo total / patrimonio', unidad: 'veces', formula: 'Pasivo total / patrimonio',
        calcular: (b) => dividir(b.pasivoTotal, b.patrimonio),
        interpretar: (v, b) =>
          b.patrimonio < 0
            ? 'El patrimonio es negativo: las pérdidas acumuladas superan el capital. Revisa la situación con tu contador.'
            : `Por cada $1 de los dueños, la empresa debe $${numero(v)} a terceros.`,
        sinValor: 'No se calcula: el patrimonio es 0.',
        semaforo: (v, b) => (v === null ? null : b.patrimonio < 0 ? 'mal' : SEMAFOROS.pasivo_patrimonio(v)),
      },
      {
        clave: 'pasivo_activo', nombre: 'Pasivo total / activo total', unidad: '%', formula: 'Pasivo total / activo total × 100',
        calcular: (b) => {
          const r = dividir(b.pasivoTotal, b.activoTotal);
          return r === null ? null : r * 100;
        },
        interpretar: (v) => `El ${numero(v, 1)} % de los activos se financia con deudas a terceros.`,
        sinValor: 'No se calcula: el activo total es 0.',
        semaforo: SEMAFOROS.pasivo_activo,
      },
    ],
  },
  {
    clave: 'rentabilidad',
    titulo: 'Rentabilidad',
    definiciones: [
      {
        clave: 'margen_bruto', nombre: 'Margen bruto', unidad: '%', formula: '(Ingresos − costo de ventas) / ingresos × 100',
        calcular: (b) => {
          const r = dividir(b.ingresos - b.costoVentas, b.ingresos);
          return r === null ? null : r * 100;
        },
        interpretar: (v) => `De cada $100 vendidos quedan $${numero(v, 1)} después del costo de lo vendido.`,
        sinValor: 'No se calcula: no hay ingresos en el período.',
      },
      {
        clave: 'margen_operacional', nombre: 'Margen operacional', unidad: '%',
        formula: 'Resultado operacional / ingresos × 100 (resultado operacional: el resultado sin ingresos y costos financieros ni impuesto)',
        calcular: (b) => {
          const r = dividir(b.resultadoOperacional, b.ingresos);
          return r === null ? null : r * 100;
        },
        interpretar: (v) => `De cada $100 vendidos quedan $${numero(v, 1)} después de los costos y gastos de la operación.`,
        sinValor: 'No se calcula: no hay ingresos en el período.',
        semaforo: SEMAFOROS.margen_operacional,
      },
      {
        clave: 'margen_neto', nombre: 'Margen neto', unidad: '%', formula: 'Resultado del período / ingresos × 100',
        calcular: (b) => {
          const r = dividir(b.resultado, b.ingresos);
          return r === null ? null : r * 100;
        },
        interpretar: (v) => `De cada $100 vendidos, el resultado final es de $${numero(v, 1)}.`,
        sinValor: 'No se calcula: no hay ingresos en el período.',
        semaforo: SEMAFOROS.margen_neto,
      },
      {
        clave: 'roe', nombre: 'Rentabilidad del patrimonio (ROE) anualizada', unidad: '%',
        formula: '(Resultado del período × 365 / días del período) / patrimonio × 100',
        calcular: (b) => {
          const r = dividir(anualizar(b), b.patrimonio);
          return r === null ? null : r * 100;
        },
        interpretar: (v, b) =>
          b.patrimonio < 0
            ? 'El patrimonio es negativo: la rentabilidad sobre él no tiene una lectura útil.'
            : `A este ritmo, en un año el negocio rendiría un ${numero(v, 1)} % sobre lo invertido por los dueños.`,
        sinValor: 'No se calcula: el patrimonio es 0.',
        semaforo: (v, b) => (v === null ? null : b.patrimonio < 0 ? 'mal' : SEMAFOROS.roe(v)),
      },
      {
        clave: 'roa', nombre: 'Rentabilidad de los activos (ROA) anualizada', unidad: '%',
        formula: '(Resultado del período × 365 / días del período) / activo total × 100',
        calcular: (b) => {
          const r = dividir(anualizar(b), b.activoTotal);
          return r === null ? null : r * 100;
        },
        interpretar: (v) => `A este ritmo, en un año los activos rendirían un ${numero(v, 1)} %.`,
        sinValor: 'No se calcula: el activo total es 0.',
        semaforo: SEMAFOROS.roa,
      },
    ],
  },
  {
    clave: 'actividad',
    titulo: 'Actividad',
    definiciones: [
      {
        clave: 'dias_inventario', nombre: 'Días de inventario', unidad: 'dias', formula: 'Inventarios / costo de ventas × días del período',
        calcular: (b) => {
          const r = dividir(b.inventarios, b.costoVentas);
          return r === null ? null : r * b.dias;
        },
        interpretar: (v) => `Al ritmo de venta del período, el inventario actual alcanza para ${numero(Math.round(v), 0)} días.${pocaActividad(v)}`,
        sinValor: 'No se calcula: no hay costo de ventas en el período.',
      },
      {
        clave: 'dias_cobro', nombre: 'Días de cobro', unidad: 'dias', formula: 'Deudores comerciales / ingresos × días del período',
        calcular: (b) => {
          const r = dividir(b.deudores, b.ingresos);
          return r === null ? null : r * b.dias;
        },
        interpretar: (v) => `En promedio, los clientes tardan unos ${numero(Math.round(v), 0)} días en pagar (los deudores incluyen el IVA).${pocaActividad(v)}`,
        sinValor: 'No se calcula: no hay ingresos en el período.',
        semaforo: SEMAFOROS.dias_cobro,
      },
      {
        clave: 'dias_pago', nombre: 'Días de pago', unidad: 'dias',
        formula:
          'Acreedores comerciales / (costo de ventas + compras de gastos) × días del período. Aproximado: las compras de gastos se estiman con los gastos de operación sin depreciación ni remuneraciones',
        calcular: (b) => {
          const r = dividir(b.acreedores, b.costoVentas + b.gastosOperacion);
          return r === null ? null : r * b.dias;
        },
        interpretar: (v) => `En promedio, la empresa tarda unos ${numero(Math.round(v), 0)} días en pagar a sus proveedores.${pocaActividad(v)}`,
        sinValor: 'No se calcula: no hay costo de ventas ni gastos de operación en el período.',
      },
    ],
  },
];

function indicador(d: Definicion, actual: BaseIndicadores, anterior: BaseIndicadores | null): Indicador {
  const bruto = d.calcular(actual);
  const valor = bruto === null ? null : redondear(bruto, DECIMALES[d.unidad]);
  const brutoAnterior = anterior ? d.calcular(anterior) : null;
  return {
    clave: d.clave,
    nombre: d.nombre,
    valor,
    anterior: brutoAnterior === null ? null : redondear(brutoAnterior, DECIMALES[d.unidad]),
    unidad: d.unidad,
    formula: d.formula,
    interpretacion: bruto === null ? d.sinValor : d.interpretar(bruto, actual),
    semaforo: d.semaforo ? d.semaforo(bruto, actual) : null,
  };
}

/** Los cuatro grupos de indicadores, con el valor actual y el del mismo día del año anterior. */
/** Más de un año de rotación suele indicar poca actividad en el período, no un problema real de plazos. */
const pocaActividad = (dias: number) => (dias > 365 ? ' Con tan poca actividad en el período, este indicador todavía no es representativo.' : '');

export function calcularIndicadores(actual: BaseIndicadores, anterior: BaseIndicadores | null): GrupoIndicadores[] {
  return GRUPOS.map((g) => ({ clave: g.clave, titulo: g.titulo, indicadores: g.definiciones.map((d) => indicador(d, actual, anterior)) }));
}
