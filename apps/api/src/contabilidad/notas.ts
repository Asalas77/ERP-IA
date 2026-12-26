import { pesos } from '../comun/pesos';

/**
 * Notas a los estados financieros (NIIF para las pymes, sección 8). Generadores puros: reciben los datos que reúne el
 * servicio y devuelven las tablas de la nota y un texto inicial redactado desde ellas, que el contador edita.
 */

export const NOTAS = [
  { clave: 'entidad', titulo: 'Información de la entidad' },
  { clave: 'bases', titulo: 'Bases de preparación' },
  { clave: 'politicas', titulo: 'Políticas contables' },
  { clave: 'efectivo', titulo: 'Efectivo y equivalentes al efectivo' },
  { clave: 'deudores', titulo: 'Deudores comerciales y otras cuentas por cobrar' },
  { clave: 'inventarios', titulo: 'Inventarios' },
  { clave: 'ppe', titulo: 'Propiedades, planta y equipo' },
  // Hito C9.3.
  { clave: 'arrendamientos', titulo: 'Arrendamientos' },
  { clave: 'provisiones', titulo: 'Provisiones' },
  { clave: 'impuestos', titulo: 'Impuesto a las ganancias e impuestos diferidos' },
  // Hito C9.3.
  { clave: 'valor_razonable', titulo: 'Mediciones a valor razonable' },
  { clave: 'patrimonio', titulo: 'Patrimonio' },
  { clave: 'hechos_posteriores', titulo: 'Hechos posteriores' },
] as const;
export type ClaveNota = (typeof NOTAS)[number]['clave'];
export const CLAVES_NOTA = NOTAS.map((n) => n.clave) as ClaveNota[];

export type Celda = string | number | null;
export interface TablaNota {
  titulo: string | null;
  columnas: string[];
  filas: Celda[][];
  total: Celda[] | null;
}
export interface NotaGenerada {
  clave: ClaveNota;
  orden: number;
  titulo: string;
  datos: { tablas: TablaNota[] };
  texto: string;
}

/** 31-12-2026 */
export const fechaTexto = (f: string) => `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}`;
/** Negativo sin −0 (las celdas se comparan y se exportan). */
const menos = (n: number) => (n ? -n : 0);
const tabla = (titulo: string | null, columnas: string[], filas: Celda[][], total: Celda[] | null = null): TablaNota => ({ titulo, columnas, filas, total });

/* ------------------------------------------------------------------------------------------------ datos */

export interface ActivoNota {
  clase: string;
  valor: number;
  fechaAlta: string;
  fechaBaja: string | null;
  /** Depreciación IFRS de los meses anteriores al inicio del ejercicio. */
  depAntes: number;
  /** Depreciación IFRS de los meses del ejercicio hasta la fecha. */
  depEjercicio: number;
}

export interface MovimientoCuenta {
  nombre: string;
  inicial: number;
  cargos: number;
  usos: number;
  final: number;
}

export interface DatosNotas {
  hasta: string;
  desde: string;
  /** Cierre del ejercicio anterior (columna comparativa). */
  finAnterior: string;
  entidad: { razonSocial: string; rut: string; nombreFantasia: string | null; giro: string | null; direccion: string | null; comuna: string | null; ciudad: string | null };
  politica: { norma: 'niif_pymes' | 'niif_completas'; monedaFuncional: string; presentacionGastos: 'funcion' | 'naturaleza'; tasaImpuestoRenta: number };
  primerosEstados: boolean;
  transicion: { fecha: string; filas: { concepto: string; monto: number }[] } | null;
  clases: { nombre: string; vidaFinancieraMeses: number; vidaTributariaMeses: number; residualPct: number }[];
  efectivo: { codigo: string; nombre: string; actual: number; anterior: number }[];
  deudores: { tramos: { nombre: string; saldo: number }[]; bruto: number; estimacion: MovimientoCuenta };
  inventarios: { bruto: number; estimacion: number; brutoAnterior: number; estimacionAnterior: number };
  activos: ActivoNota[];
  provisiones: MovimientoCuenta[];
  impuestos: {
    diferencias: { cuenta: string; baseIfrs: number; baseTributaria: number; diferencia: number; activoPasivo: 'activo' | 'pasivo'; monto: number }[];
    saldoActivo: number;
    saldoPasivo: number;
    tasa: number;
    conciliacion: { resultadoAntesImpuestos: number; impuestoTeorico: number; impuestoDiferido: number; tasaEfectivaPct: number | null };
  };
  patrimonio: { concepto: string; capital: number; resultados_acumulados: number; otras_reservas: number; total: number }[];
  /* Hito C9.3 */
  /** Modelo de medición de PPE de la política vigente. */
  modeloPpe?: 'costo' | 'revaluacion';
  /** Revisiones vigentes de los activos hasta la fecha (deterioro, reversión, revaluación). */
  revisiones?: RevisionNota[];
  arrendamientos?: ArrendamientosNota | null;
  /** Supuestos de la indemnización por años de servicio, si la empresa tiene trabajadores con indemnización. */
  indemnizacion?: { tasaDescuento: number; rotacion: number; crecimientoSalarial: number; edadRetiro: number; porDefecto: boolean; trabajadores: number } | null;
  valorRazonable?: { inversiones: InversionNota[]; activos: { activo: string; clase: string; nivel: number | null; fecha: string; valor: number; fuente: string | null }[] };
  hechosPosteriores?: HechosNota;
}

export interface RevisionNota {
  clase: string;
  tipo: 'deterioro' | 'reversion' | 'revaluacion';
  fecha: string;
  /** valor nuevo − valor libros antes (negativo en un deterioro). */
  diferencia: number;
  /** El activo sigue en uso a la fecha de los estados. */
  vigente: boolean;
}

export interface ArrendamientosNota {
  contratos: { codigo: string; descripcion: string; tipo: string; tratamiento: 'derecho_uso' | 'gasto'; inicio: string; plazoMeses: number; moneda: string; cuota: number; estado: string }[];
  derechoUso: { bruto: number; depreciacion: number };
  pasivo: { corriente: number; noCorriente: number };
  gastoAnio: { depreciacion: number; intereses: number };
  /** Contratos con tratamiento gasto: cuota mensual (en su moneda) y meses del ejercicio hasta la fecha. */
  gastos: { codigo: string; descripcion: string; moneda: string; cuota: number; meses: number }[];
}

export interface InversionNota {
  nombre: string;
  tipo: string;
  nivel: number;
  tecnica: string | null;
  cambiosEn: 'resultado' | 'ori';
  valor: number;
  fecha: string | null;
}

export interface HechosNota {
  anio: number;
  revisada: boolean;
  completada: boolean;
  fechaAutorizacion: string | null;
  /** Los que no ajustan y se revelan. */
  hechos: { fecha: string; descripcion: string; efecto: number | null }[];
}

const NORMA: Record<DatosNotas['politica']['norma'], string> = {
  niif_pymes: 'la Norma Internacional de Información Financiera para Pequeñas y Medianas Entidades (NIIF para las PYMES)',
  niif_completas: 'las Normas Internacionales de Información Financiera (NIIF completas)',
};

/* ------------------------------------------------------------------------------------------------ PPE */

export interface FilaPpe {
  clase: string;
  inicialBruto: number;
  adiciones: number;
  bajas: number;
  finalBruto: number;
  depInicial: number;
  depEjercicio: number;
  depBajas: number;
  depFinal: number;
  valorLibro: number;
}

/**
 * Cuadro de movimiento de PPE por clase (libro IFRS) entre `desde` y `hasta`. Un activo dado de baja antes del
 * ejercicio no aparece; uno dado de baja en el ejercicio sale con su costo y su depreciación acumulada.
 */
export function cuadroPpe(activos: ActivoNota[], desde: string, hasta: string): { filas: FilaPpe[]; total: FilaPpe } {
  const porClase = new Map<string, FilaPpe>();
  const vacia = (clase: string): FilaPpe => ({ clase, inicialBruto: 0, adiciones: 0, bajas: 0, finalBruto: 0, depInicial: 0, depEjercicio: 0, depBajas: 0, depFinal: 0, valorLibro: 0 });
  for (const a of activos) {
    if (a.fechaAlta > hasta) continue;
    if (a.fechaBaja && a.fechaBaja < desde) continue;
    const f = porClase.get(a.clase) ?? vacia(a.clase);
    const existia = a.fechaAlta < desde;
    if (existia) {
      f.inicialBruto += a.valor;
      f.depInicial += a.depAntes;
    } else {
      f.adiciones += a.valor;
    }
    f.depEjercicio += a.depEjercicio;
    if (a.fechaBaja && a.fechaBaja <= hasta) {
      f.bajas += a.valor;
      f.depBajas += (existia ? a.depAntes : 0) + a.depEjercicio;
    }
    porClase.set(a.clase, f);
  }
  const filas = [...porClase.values()].sort((a, b) => a.clase.localeCompare(b.clase, 'es'));
  for (const f of filas) {
    f.finalBruto = f.inicialBruto + f.adiciones - f.bajas;
    f.depFinal = f.depInicial + f.depEjercicio - f.depBajas;
    f.valorLibro = f.finalBruto - f.depFinal;
  }
  const total = vacia('Total');
  for (const f of filas) for (const k of Object.keys(total) as (keyof FilaPpe)[]) if (k !== 'clase') (total[k] as number) += f[k] as number;
  return { filas, total };
}

/* ------------------------------------------------------------------------------------------------ generadores */

type Generador = (d: DatosNotas) => { datos: { tablas: TablaNota[] }; texto: string };

const ENTIDAD: Generador = (d) => {
  const e = d.entidad;
  const domicilio = [e.direccion, e.comuna, e.ciudad].filter(Boolean).join(', ');
  return {
    datos: {
      tablas: [
        tabla(null, ['Dato', 'Valor'], [
          ['Razón social', e.razonSocial], ['RUT', e.rut], ['Nombre de fantasía', e.nombreFantasia], ['Giro', e.giro], ['Domicilio', domicilio || null],
        ]),
      ],
    },
    texto:
      `${e.razonSocial}, RUT ${e.rut}${e.nombreFantasia ? ` («${e.nombreFantasia}»)` : ''}, es una empresa constituida en Chile` +
      `${e.giro ? ` cuyo giro es ${e.giro.charAt(0).toLowerCase()}${e.giro.slice(1)}` : ''}${domicilio ? `, con domicilio en ${domicilio}` : ''}.`,
  };
};

const BASES: Generador = (d) => {
  const tablas: TablaNota[] = [
    tabla(null, ['Concepto', 'Valor'], [
      ['Marco normativo', d.politica.norma === 'niif_pymes' ? 'NIIF para las PYMES' : 'NIIF completas'], ['Moneda funcional y de presentación', d.politica.monedaFuncional],
      ['Fecha de los estados', fechaTexto(d.hasta)], ['Período', `${fechaTexto(d.desde)} al ${fechaTexto(d.hasta)}`],
    ]),
  ];
  let texto =
    `Los estados financieros se prepararon de acuerdo con ${NORMA[d.politica.norma]}, sobre la base del costo histórico. Se presentan en ` +
    `${d.politica.monedaFuncional === 'CLP' ? 'pesos chilenos (CLP), la moneda funcional de la entidad' : `${d.politica.monedaFuncional}, la moneda funcional de la entidad`}, ` +
    `sin decimales, y cubren el período del ${fechaTexto(d.desde)} al ${fechaTexto(d.hasta)}, comparado con el ejercicio anterior.`;
  if (d.primerosEstados) texto += ' Son los primeros estados financieros de la entidad preparados conforme a esta norma.';
  if (d.transicion) {
    texto += ` La fecha de transición es el ${fechaTexto(d.transicion.fecha)}; la conciliación del patrimonio según los principios anteriores (libro tributario) con el patrimonio según la norma se presenta a continuación.`;
    tablas.push(tabla(`Conciliación del patrimonio al ${fechaTexto(d.transicion.fecha)}`, ['Concepto', 'Monto'], d.transicion.filas.map((f) => [f.concepto, f.monto])));
  }
  return { datos: { tablas }, texto };
};

const POLITICAS: Generador = (d) => {
  const vidas = d.clases.map((c) => `${c.nombre.toLowerCase()}, ${Math.round((c.vidaFinancieraMeses / 12) * 10) / 10} años`).join('; ');
  const parrafos = [
    'Inventarios: se miden al menor valor entre el costo y el valor neto realizable. El costo se determina por el método del costo promedio ponderado. El valor neto realizable es el precio de venta estimado, neto de IVA, menos los costos necesarios para la venta; la diferencia se registra en una estimación que rebaja el inventario.',
    `Propiedades, planta y equipo: se miden al costo menos la depreciación acumulada y las pérdidas por deterioro. La depreciación es lineal durante la vida útil estimada de cada componente${vidas ? ` (${vidas})` : ''}, sin valor residual salvo que se indique.`,
    'Deterioro de deudores: la entidad reconoce la pérdida crediticia esperada de sus cuentas por cobrar con una matriz de tasas por tramo de antigüedad, basada en la experiencia de castigos de los últimos 24 meses o, sin historia suficiente, en tasas estimadas.',
    `Impuestos diferidos: se reconocen sobre las diferencias temporarias entre la base contable y la tributaria de activos y pasivos, a la tasa del impuesto a la renta vigente (${d.politica.tasaImpuestoRenta} %). Los activos y pasivos por impuestos diferidos se presentan sin compensar.`,
    'Reconocimiento de ingresos: los ingresos por ventas se reconocen cuando se transfieren los bienes o se prestan los servicios. Los cobros anticipados y tarjetas de regalo se registran como ingresos diferidos hasta que se devengan.',
    'Beneficios a los empleados: las vacaciones devengadas y no tomadas se provisionan a la remuneración vigente.',
    `Presentación: el estado de resultados se presenta por ${d.politica.presentacionGastos === 'funcion' ? 'función' : 'naturaleza'} de los gastos y el estado de flujos de efectivo por el método indirecto.`,
  ];
  return {
    datos: { tablas: [tabla('Vidas útiles por clase de activo', ['Clase', 'Vida útil financiera (meses)', 'Vida útil tributaria (meses)', 'Valor residual (%)'], d.clases.map((c) => [c.nombre, c.vidaFinancieraMeses, c.vidaTributariaMeses, c.residualPct]))] },
    texto: parrafos.join('\n\n'),
  };
};

const EFECTIVO: Generador = (d) => {
  const actual = d.efectivo.reduce((t, c) => t + c.actual, 0), anterior = d.efectivo.reduce((t, c) => t + c.anterior, 0);
  return {
    datos: { tablas: [tabla(null, ['Cuenta', fechaTexto(d.hasta), fechaTexto(d.finAnterior)], d.efectivo.map((c) => [`${c.codigo} ${c.nombre}`, c.actual, c.anterior]), ['Total', actual, anterior])] },
    texto: `El efectivo y equivalentes al efectivo comprende la caja, los saldos en bancos y las inversiones de corto plazo de gran liquidez. Al ${fechaTexto(d.hasta)} suma ${pesos(actual)} (${pesos(anterior)} al ${fechaTexto(d.finAnterior)}).`,
  };
};

const DEUDORES: Generador = (d) => {
  const e = d.deudores.estimacion;
  const neto = d.deudores.bruto - e.final;
  return {
    datos: {
      tablas: [
        tabla('Antigüedad de los deudores', ['Tramo', 'Saldo'], d.deudores.tramos.map((t) => [t.nombre, t.saldo]), ['Total', d.deudores.bruto]),
        tabla('Movimiento de la estimación por deterioro', ['Concepto', 'Monto'], [
          ['Saldo inicial', e.inicial], ['Cargos a resultados', e.cargos], ['Castigos y liberaciones', menos(e.usos)], ['Saldo final', e.final],
        ]),
      ],
    },
    texto:
      `Los deudores comerciales se presentan netos de la estimación por deterioro (pérdida esperada). Al ${fechaTexto(d.hasta)} el saldo bruto de las cuentas por cobrar ` +
      `es ${pesos(d.deudores.bruto)}, la estimación ${pesos(e.final)} y el saldo neto ${pesos(neto)}. En el ejercicio la estimación pasó de ${pesos(e.inicial)} a ${pesos(e.final)}.`,
  };
};

const INVENTARIOS: Generador = (d) => {
  const i = d.inventarios;
  return {
    datos: {
      tablas: [
        tabla(null, ['Concepto', fechaTexto(d.hasta), fechaTexto(d.finAnterior)], [
          ['Inventario al costo', i.bruto, i.brutoAnterior], ['Estimación de valor neto realizable', menos(i.estimacion), menos(i.estimacionAnterior)],
        ], ['Inventario neto', i.bruto - i.estimacion, i.brutoAnterior - i.estimacionAnterior]),
      ],
    },
    texto:
      `Los inventarios se valorizan al menor entre el costo promedio ponderado y el valor neto realizable. Al ${fechaTexto(d.hasta)} el inventario al costo es ` +
      `${pesos(i.bruto)}, con una estimación de valor neto realizable de ${pesos(i.estimacion)}, lo que da un inventario neto de ${pesos(i.bruto - i.estimacion)}.`,
  };
};

/** Hito C9.3: deterioro, reversiones y revaluaciones por clase (del ejercicio y acumulados de los activos en uso). */
export function cuadroRevisiones(revisiones: RevisionNota[], desde: string, hasta: string) {
  const porClase = new Map<string, { clase: string; deterioro: number; reversion: number; revaluacion: number; acumulado: number }>();
  for (const r of revisiones) {
    if (r.fecha > hasta) continue;
    const f = porClase.get(r.clase) ?? { clase: r.clase, deterioro: 0, reversion: 0, revaluacion: 0, acumulado: 0 };
    if (r.fecha >= desde) f[r.tipo] += r.diferencia;
    if (r.vigente) f.acumulado += r.diferencia;
    porClase.set(r.clase, f);
  }
  return [...porClase.values()].sort((a, b) => a.clase.localeCompare(b.clase, 'es'));
}

const PPE: Generador = (d) => {
  const { filas, total } = cuadroPpe(d.activos, d.desde, d.hasta);
  const fila = (f: FilaPpe): Celda[] => [f.clase, f.inicialBruto, f.adiciones, menos(f.bajas), f.finalBruto, menos(f.depInicial), menos(f.depEjercicio), f.depBajas, menos(f.depFinal), f.valorLibro];
  const tablas = [
    tabla(
      `Movimiento del ${fechaTexto(d.desde)} al ${fechaTexto(d.hasta)}`,
      ['Clase', 'Costo inicial', 'Adiciones', 'Bajas', 'Costo final', 'Depreciación acumulada inicial', 'Depreciación del ejercicio', 'Bajas de depreciación', 'Depreciación acumulada final', 'Valor libro'],
      filas.map(fila),
      fila(total).map((c, i) => (i === 0 ? 'Total' : c)),
    ),
  ];
  const revaluacion = d.modeloPpe === 'revaluacion';
  let texto =
    `Las propiedades, planta y equipo se miden ${revaluacion ? 'según el modelo de revaluación: al valor razonable a la fecha de la revaluación menos la depreciación y el deterioro posteriores' : 'al costo menos la depreciación acumulada y las pérdidas por deterioro'}. ` +
    `En el ejercicio hubo adiciones por ${pesos(total.adiciones)} y bajas por ${pesos(total.bajas)}; la depreciación del ejercicio fue ${pesos(total.depEjercicio)}.`;
  const revisiones = cuadroRevisiones(d.revisiones ?? [], d.desde, d.hasta);
  if (revisiones.length) {
    const acumulado = revisiones.reduce((t, r) => t + r.acumulado, 0);
    const libroClase = new Map(filas.map((f) => [f.clase, f.valorLibro]));
    tablas.push(
      tabla(
        'Deterioro y revaluación',
        ['Clase', 'Deterioro del ejercicio', 'Reversiones del ejercicio', 'Revaluación del ejercicio', 'Ajuste acumulado de los activos en uso', 'Valor libro con deterioro y revaluación'],
        revisiones.map((r) => [r.clase, r.deterioro, r.reversion, r.revaluacion, r.acumulado, (libroClase.get(r.clase) ?? 0) + r.acumulado]),
        [
          'Total', revisiones.reduce((t, r) => t + r.deterioro, 0), revisiones.reduce((t, r) => t + r.reversion, 0), revisiones.reduce((t, r) => t + r.revaluacion, 0), acumulado,
          total.valorLibro + acumulado,
        ],
      ),
    );
    texto += ` El deterioro, sus reversiones y las revaluaciones ajustan el valor libro en ${pesos(acumulado)}. Al ${fechaTexto(d.hasta)} el valor libro es ${pesos(total.valorLibro + acumulado)}.`;
  } else {
    texto += ` Al ${fechaTexto(d.hasta)} el valor libro es ${pesos(total.valorLibro)}.`;
  }
  return { datos: { tablas }, texto };
};

/** Hito C9.3: arrendamientos (NIIF 16; sección 20). */
const ARRENDAMIENTOS: Generador = (d) => {
  const a = d.arrendamientos;
  if (!a || !a.contratos.length) {
    return { datos: { tablas: [] }, texto: 'La entidad no tiene contratos de arrendamiento registrados.' };
  }
  const TRATAMIENTO = { derecho_uso: 'Derecho de uso', gasto: 'Gasto' } as const;
  const neto = a.derechoUso.bruto - a.derechoUso.depreciacion;
  const tablas: TablaNota[] = [
    tabla('Contratos', ['Código', 'Descripción', 'Tipo', 'Tratamiento', 'Inicio', 'Plazo (meses)', 'Moneda', 'Cuota mensual', 'Estado'],
      a.contratos.map((c) => [c.codigo, c.descripcion, c.tipo, TRATAMIENTO[c.tratamiento], fechaTexto(c.inicio), c.plazoMeses, c.moneda, c.cuota, c.estado])),
    tabla(`Saldos al ${fechaTexto(d.hasta)}`, ['Concepto', 'Monto'], [
      ['Activo por derecho de uso', a.derechoUso.bruto], ['Depreciación acumulada del derecho de uso', menos(a.derechoUso.depreciacion)], ['Derecho de uso neto', neto],
      ['Pasivo por arrendamiento corriente', a.pasivo.corriente], ['Pasivo por arrendamiento no corriente', a.pasivo.noCorriente],
    ]),
    tabla(`Gasto del ${fechaTexto(d.desde)} al ${fechaTexto(d.hasta)}`, ['Concepto', 'Monto'], [
      ['Depreciación del derecho de uso', a.gastoAnio.depreciacion], ['Intereses del pasivo por arrendamiento', a.gastoAnio.intereses],
    ], ['Total', a.gastoAnio.depreciacion + a.gastoAnio.intereses]),
  ];
  if (a.gastos.length) {
    tablas.push(tabla('Arrendamientos reconocidos como gasto', ['Código', 'Descripción', 'Moneda', 'Cuota mensual', 'Meses del ejercicio'], a.gastos.map((g) => [g.codigo, g.descripcion, g.moneda, g.cuota, g.meses])));
  }
  const conDerecho = a.contratos.filter((c) => c.tratamiento === 'derecho_uso').length;
  return {
    datos: { tablas },
    texto:
      `La entidad tiene ${a.contratos.length} contrato${a.contratos.length === 1 ? '' : 's'} de arrendamiento` +
      `${conDerecho ? `, ${conDerecho} reconocido${conDerecho === 1 ? '' : 's'} como activo por derecho de uso y pasivo por arrendamiento, medido al valor presente de las cuotas descontadas a la tasa incremental de endeudamiento` : ''}. ` +
      `Al ${fechaTexto(d.hasta)} el derecho de uso neto es ${pesos(neto)} y el pasivo por arrendamiento ${pesos(a.pasivo.corriente + a.pasivo.noCorriente)} ` +
      `(${pesos(a.pasivo.corriente)} corriente). En el ejercicio la depreciación del derecho de uso fue ${pesos(a.gastoAnio.depreciacion)} y los intereses ${pesos(a.gastoAnio.intereses)}.` +
      (a.gastos.length ? ' Los arrendamientos de corto plazo o tratados como gasto se reconocen en resultado en forma lineal.' : ''),
  };
};

const PROVISIONES: Generador = (d) => {
  const filas = d.provisiones.map((p): Celda[] => [p.nombre, p.inicial, p.cargos, menos(p.usos), p.final]);
  const total = d.provisiones.reduce((t, p) => t + p.final, 0);
  const tablas = [tabla(null, ['Provisión', 'Saldo inicial', 'Constituciones', 'Usos y reversos', 'Saldo final'], filas, ['Total', null, null, null, total])];
  let texto = `Las provisiones corresponden principalmente a las vacaciones devengadas del personal. Al ${fechaTexto(d.hasta)} suman ${pesos(total)}.`;
  // Hito C9.3: indemnización por años de servicio con sus supuestos vigentes.
  const i = d.indemnizacion;
  if (i) {
    tablas.push(
      tabla('Supuestos de la indemnización por años de servicio', ['Supuesto', 'Valor'], [
        ['Tasa de descuento anual (%)', i.tasaDescuento], ['Rotación anual (%)', i.rotacion], ['Crecimiento salarial anual (%)', i.crecimientoSalarial], ['Edad de retiro', i.edadRetiro],
        ['Trabajadores considerados', i.trabajadores],
      ]),
    );
    texto +=
      ` La provisión de indemnización por años de servicio se calcula con el método de la unidad de crédito proyectada (simplificado), con una tasa de descuento de ${i.tasaDescuento} %, ` +
      `una rotación de ${i.rotacion} % y un crecimiento salarial de ${i.crecimientoSalarial} % anuales${i.porDefecto ? ' (supuestos por defecto)' : ''}.`;
  }
  return { datos: { tablas }, texto };
};

const IMPUESTOS: Generador = (d) => {
  const i = d.impuestos;
  const c = i.conciliacion;
  return {
    datos: {
      tablas: [
        tabla('Diferencias temporarias', ['Cuenta', 'Base IFRS', 'Base tributaria', 'Diferencia', 'Genera', 'Impuesto diferido'],
          i.diferencias.map((x) => [x.cuenta, x.baseIfrs, x.baseTributaria, x.diferencia, x.activoPasivo === 'activo' ? 'Activo' : 'Pasivo', x.monto])),
        tabla('Saldos por impuestos diferidos', ['Concepto', 'Monto'], [['Activo por impuestos diferidos', i.saldoActivo], ['Pasivo por impuestos diferidos', i.saldoPasivo]]),
        tabla('Conciliación de la tasa efectiva', ['Concepto', 'Monto'], [
          ['Resultado antes de impuestos', c.resultadoAntesImpuestos], [`Impuesto teórico (${i.tasa} %)`, c.impuestoTeorico],
          ['Gasto (ingreso) por impuestos diferidos', c.impuestoDiferido], ['Impuesto corriente', 'Pendiente (C9)'],
          ['Tasa efectiva (%)', c.tasaEfectivaPct],
        ]),
      ],
    },
    texto:
      i.tasa === 0
        ? 'La entidad tributa en el régimen Pro Pyme transparente: no reconoce impuestos diferidos.'
        : `Los impuestos diferidos se calculan a la tasa de ${i.tasa} % sobre las diferencias temporarias. Al ${fechaTexto(d.hasta)} el activo por impuestos diferidos es ` +
          `${pesos(i.saldoActivo)} y el pasivo ${pesos(i.saldoPasivo)}, presentados sin compensar. El impuesto a la renta corriente se incorporará con la declaración anual (pendiente).`,
  };
};

const PATRIMONIO: Generador = (d) => {
  const final = d.patrimonio.at(-1);
  return {
    datos: {
      tablas: [tabla(null, ['Concepto', 'Capital', 'Resultados acumulados', 'Otras reservas', 'Total'], d.patrimonio.map((p) => [p.concepto, p.capital, p.resultados_acumulados, p.otras_reservas, p.total]))],
    },
    texto: `El patrimonio está formado por el capital pagado, los resultados acumulados y otras reservas. Al ${fechaTexto(d.hasta)} suma ${pesos(final?.total ?? 0)}, con un capital de ${pesos(final?.capital ?? 0)}.`,
  };
};

/** Hito C9.3: inversiones por nivel de la jerarquía y activos revaluados (NIIF 13). */
const VALOR_RAZONABLE: Generador = (d) => {
  const v = d.valorRazonable ?? { inversiones: [], activos: [] };
  if (!v.inversiones.length && !v.activos.length) {
    return { datos: { tablas: [] }, texto: 'La entidad no tiene activos medidos a valor razonable.' };
  }
  const tablas: TablaNota[] = [];
  const total = v.inversiones.reduce((t, i) => t + i.valor, 0);
  if (v.inversiones.length) {
    const porNivel = [1, 2, 3].map((nivel) => v.inversiones.filter((i) => i.nivel === nivel).reduce((t, i) => t + i.valor, 0));
    tablas.push(
      tabla('Inversiones a valor razonable', ['Inversión', 'Tipo', 'Nivel', 'Técnica de valoración', 'Cambios en', 'Fecha de la valorización', 'Valor razonable'],
        v.inversiones.map((i) => [i.nombre, i.tipo, i.nivel, i.tecnica, i.cambiosEn === 'ori' ? 'Otros resultados integrales' : 'Resultado', i.fecha ? fechaTexto(i.fecha) : null, i.valor]),
        ['Total', null, null, null, null, null, total]),
      tabla('Jerarquía del valor razonable', ['Nivel', 'Monto'], [['Nivel 1 (precios cotizados)', porNivel[0]], ['Nivel 2 (datos observables)', porNivel[1]], ['Nivel 3 (datos no observables)', porNivel[2]]], ['Total', total]),
    );
  }
  if (v.activos.length) {
    tablas.push(tabla('Activos fijos revaluados', ['Activo', 'Clase', 'Nivel', 'Fecha de la revaluación', 'Valor razonable', 'Fuente'],
      v.activos.map((a) => [a.activo, a.clase, a.nivel, fechaTexto(a.fecha), a.valor, a.fuente])));
  }
  return {
    datos: { tablas },
    texto:
      'El valor razonable es el precio que se recibiría por vender un activo en una transacción ordenada entre participantes del mercado a la fecha de medición. Las mediciones se clasifican ' +
      'en tres niveles: precios cotizados en mercados activos (nivel 1), otros datos observables (nivel 2) y datos no observables (nivel 3).' +
      (v.inversiones.length ? ` Al ${fechaTexto(d.hasta)} las inversiones medidas a valor razonable suman ${pesos(total)}.` : '') +
      (v.activos.length ? ` Hay ${v.activos.length} activo${v.activos.length === 1 ? '' : 's'} fijo${v.activos.length === 1 ? '' : 's'} medido${v.activos.length === 1 ? '' : 's'} según el modelo de revaluación.` : ''),
  };
};

/** Hito C9.3: desde la revisión de hechos posteriores del ejercicio (NIC 10; sección 32). */
const HECHOS: Generador = (d) => {
  const h = d.hechosPosteriores;
  const tablas: TablaNota[] = [];
  if (h && h.revisada && !h.completada) {
    tablas.push(tabla('Advertencia', ['Detalle'], [[`La revisión de hechos posteriores de ${h.anio} no está completa`]]));
  }
  if (!h || (!h.hechos.length && !h.fechaAutorizacion)) {
    return { datos: { tablas }, texto: 'No existen hechos posteriores que informar.' };
  }
  const autorizacion = h.fechaAutorizacion ? `Los estados financieros fueron autorizados para su emisión el ${fechaTexto(h.fechaAutorizacion)}.` : '';
  if (!h.hechos.length) {
    return {
      datos: { tablas },
      texto: `${autorizacion} Entre el ${fechaTexto(`${h.anio}-12-31`)} y la fecha de autorización no hay hechos posteriores que requieran ajustes o revelaciones en los estados financieros.`.trim(),
    };
  }
  tablas.push(tabla('Hechos posteriores que no implican ajustes', ['Fecha', 'Descripción', 'Efecto estimado'], h.hechos.map((x) => [fechaTexto(x.fecha), x.descripcion, x.efecto])));
  return {
    datos: { tablas },
    texto: `${autorizacion} Entre el ${fechaTexto(`${h.anio}-12-31`)} y la fecha de autorización ocurrieron los siguientes hechos que no implican ajustes a los estados financieros, pero se revelan por su importancia: ${h.hechos.map((x) => `${x.descripcion.replace(/\.$/, '')} (${fechaTexto(x.fecha)})`).join('; ')}.`.trim(),
  };
};

const GENERADORES: Record<ClaveNota, Generador> = {
  entidad: ENTIDAD, bases: BASES, politicas: POLITICAS, efectivo: EFECTIVO, deudores: DEUDORES, inventarios: INVENTARIOS, ppe: PPE, arrendamientos: ARRENDAMIENTOS,
  provisiones: PROVISIONES, impuestos: IMPUESTOS, valor_razonable: VALOR_RAZONABLE, patrimonio: PATRIMONIO, hechos_posteriores: HECHOS,
};

export function generarNota(clave: ClaveNota, d: DatosNotas): NotaGenerada {
  const i = NOTAS.findIndex((n) => n.clave === clave);
  return { clave, orden: i + 1, titulo: NOTAS[i].titulo, ...GENERADORES[clave](d) };
}

export function generarNotas(d: DatosNotas): NotaGenerada[] {
  return CLAVES_NOTA.map((c) => generarNota(c, d));
}
