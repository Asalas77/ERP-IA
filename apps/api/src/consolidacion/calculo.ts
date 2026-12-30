import { LINEAS_EEFF, LineaEeff, SeccionSituacion } from '../contabilidad/eeff-lineas';

/**
 * Cálculo puro de la consolidación de un grupo de empresas (hito C9.2): conversión a la moneda del grupo, agregación
 * línea a línea, eliminaciones entre empresas (saldos y ventas), inversión contra patrimonio, participaciones no
 * controladoras, asociadas por el método de la participación y eliminaciones manuales. No lee la base: recibe los
 * valores por línea de cada empresa en un corte. Todas las reglas quedan por validar con el contador.
 */

export type MonedaGrupo = 'CLP' | 'USD' | 'EUR';
export type Valores = Record<string, number>;

export interface LineaAjuste {
  linea: string;
  debe: number;
  haber: number;
}

export interface Ajuste {
  tipo: 'saldos' | 'ventas' | 'inversion' | 'no_controladoras' | 'asociada' | 'manual' | 'conversion';
  glosa: string;
  lineas: LineaAjuste[];
}

/** Una fila de los estados consolidados: las del catálogo EEFF y las propias de la consolidación. */
export interface FilaDef {
  codigo: string;
  nombre: string;
  seccion: SeccionSituacion | 'resultados';
  orden: number;
  /** Situación: 1 activo, -1 pasivo y patrimonio. Resultados: siempre se presenta haber − debe. */
  signo: 1 | -1;
  /** Subtotal o total recalculado: no se suma por empresa. */
  calculada: boolean;
}

/** Filas propias de la consolidación. */
export const FILA_NO_CONTROLADORAS = 'sf_no_controladoras';
export const FILA_DIFERENCIA_CONVERSION = 'sf_diferencia_conversion';
export const FILA_ASOCIADAS = 'rf_asociadas';

const deCatalogo = (l: LineaEeff): FilaDef => ({
  codigo: l.codigo, nombre: l.nombre, seccion: l.seccion, orden: l.orden, signo: l.signo,
  // El resultado del período sí se suma por empresa (es el de cada una); los subtotales de resultados no.
  calculada: l.estado === 'funcion' ? Boolean(l.calculada) : false,
});

/** Filas de la situación financiera consolidada, en orden. */
export const FILAS_SITUACION: FilaDef[] = ([
  ...LINEAS_EEFF.filter((l) => l.estado === 'situacion').map(deCatalogo),
  { codigo: FILA_DIFERENCIA_CONVERSION, nombre: 'Diferencia de conversión (otras reservas)', seccion: 'patrimonio', orden: 205, signo: -1, calculada: false },
  { codigo: FILA_NO_CONTROLADORAS, nombre: 'Participaciones no controladoras', seccion: 'patrimonio', orden: 220, signo: -1, calculada: false },
] as FilaDef[]).sort((a, b) => a.orden - b.orden);

/** Filas del estado de resultados por función consolidado, en orden. */
export const FILAS_RESULTADOS: FilaDef[] = ([
  ...LINEAS_EEFF.filter((l) => l.estado === 'funcion').map(deCatalogo),
  { codigo: FILA_ASOCIADAS, nombre: 'Participación en resultados de asociadas', seccion: 'resultados', orden: 98, signo: 1, calculada: false },
] as FilaDef[]).sort((a, b) => a.orden - b.orden);

const FILAS = new Map([...FILAS_SITUACION, ...FILAS_RESULTADOS].map((f) => [f.codigo, f]));
export const filaDef = (codigo: string) => FILAS.get(codigo);

const PATRIMONIO_FILIAL = ['sf_capital', 'sf_resultados_acumulados', 'sf_otras_reservas', FILA_DIFERENCIA_CONVERSION, 'sf_resultado_periodo'];
const ES_ACTIVO = (s: string) => s === 'activo_corriente' || s === 'activo_no_corriente';
const ES_PASIVO = (s: string) => s === 'pasivo_corriente' || s === 'pasivo_no_corriente';

/** Líneas que acepta una eliminación manual: las que reciben cuentas, más no controladoras, conversión y asociadas. */
export const LINEAS_MANUALES = new Set(
  [...FILAS_SITUACION, ...FILAS_RESULTADOS].filter((f) => !f.calculada && f.codigo !== 'sf_resultado_periodo').map((f) => f.codigo),
);

/* ------------------------------------------------------------------------------------------- montos */

/** Redondeo de la moneda del grupo: pesos enteros, o 2 decimales en USD y EUR. Sin -0. */
export function redondeador(moneda: MonedaGrupo): (x: number) => number {
  return moneda === 'CLP' ? (x) => Math.round(x) || 0 : (x) => Math.round((x + Number.EPSILON * Math.sign(x)) * 100) / 100 || 0;
}

/** Línea de ajuste: positivo al debe, negativo al haber. */
const lineaMonto = (linea: string, monto: number): LineaAjuste => (monto >= 0 ? { linea, debe: monto, haber: 0 } : { linea, debe: 0, haber: -monto });
const conLineas = (lineas: LineaAjuste[]) => lineas.filter((l) => l.debe !== 0 || l.haber !== 0);

/** Efecto de una línea de ajuste en el valor presentado de la fila (activo: debe − haber; pasivo, patrimonio y resultados: haber − debe). */
export function efectoLinea(l: LineaAjuste): number {
  const f = filaDef(l.linea);
  if (!f) return 0;
  if (f.seccion === 'resultados') return l.haber - l.debe;
  return f.signo === 1 ? l.debe - l.haber : l.haber - l.debe;
}

/**
 * Revisa una eliminación manual: líneas válidas, montos no negativos (enteros si el grupo está en pesos), cada línea
 * con debe o haber, y cuadrada. Devuelve el motivo si no sirve, o null.
 */
export function revisarEliminacionManual(lineas: LineaAjuste[], moneda: MonedaGrupo): string | null {
  if (lineas.length < 2) return 'Una eliminación tiene al menos dos líneas';
  const r = redondeador(moneda);
  for (const l of lineas) {
    if (!LINEAS_MANUALES.has(l.linea)) return `La línea ${l.linea} no existe o se calcula con otras: usa una línea de la situación financiera o de resultados por función`;
    if (l.debe < 0 || l.haber < 0) return 'Los montos no pueden ser negativos';
    if (l.debe > 0 && l.haber > 0) return `La línea ${l.linea} lleva debe o haber, no ambos`;
    if (l.debe === 0 && l.haber === 0) return `La línea ${l.linea} no tiene monto`;
    if (r(l.debe) !== l.debe || r(l.haber) !== l.haber) return moneda === 'CLP' ? 'Los montos van en pesos enteros' : 'Los montos van con 2 decimales como máximo';
  }
  const debe = r(lineas.reduce((t, l) => t + l.debe, 0));
  const haber = r(lineas.reduce((t, l) => t + l.haber, 0));
  if (debe !== haber) return `La eliminación no cuadra: debe ${debe}, haber ${haber}`;
  return null;
}

/* ------------------------------------------------------------------------------------------- resultados */

/** Agrega a los valores los subtotales de resultados (cada uno suma las líneas anteriores que no se calculan). */
export function conSubtotales(v: Valores, r: (x: number) => number): Valores {
  const salida: Valores = { ...v };
  for (const f of FILAS_RESULTADOS) {
    if (!f.calculada) continue;
    salida[f.codigo] = r(FILAS_RESULTADOS.filter((x) => !x.calculada && x.orden < f.orden).reduce((t, x) => t + (v[x.codigo] ?? 0), 0));
  }
  return salida;
}

/* ------------------------------------------------------------------------------------------- conversión */

export interface TiposEmpresa {
  /** Pesos por unidad de la moneda del grupo. */
  cierre: number;
  promedio: number;
  historico: number;
  cierreAnterior: number;
}

/**
 * Convierte los valores de una empresa (en pesos) a la moneda del grupo: activos y pasivos al cierre, resultados al
 * promedio, capital al histórico, resultados acumulados y otras reservas al cierre del año anterior. La diferencia que
 * cuadra el balance va a la diferencia de conversión (otros resultados integrales).
 */
export function convertirEmpresa(v: Valores, t: TiposEmpresa, r: (x: number) => number): { valores: Valores; diferencia: number } {
  const salida: Valores = {};
  for (const [codigo, monto] of Object.entries(v)) {
    const f = filaDef(codigo);
    if (!f || f.calculada) continue;
    let tipo: number;
    if (f.seccion === 'resultados' || codigo === 'sf_resultado_periodo') tipo = t.promedio;
    else if (codigo === 'sf_capital') tipo = t.historico;
    else if (codigo === 'sf_resultados_acumulados' || codigo === 'sf_otras_reservas') tipo = t.cierreAnterior;
    else if (codigo === FILA_DIFERENCIA_CONVERSION) continue;
    else tipo = t.cierre;
    salida[codigo] = r(monto / tipo);
  }
  const { activos, pasivos, patrimonio } = totalesSituacion(salida, r);
  const diferencia = r(activos - pasivos - patrimonio);
  salida[FILA_DIFERENCIA_CONVERSION] = diferencia;
  return { valores: salida, diferencia };
}

/** Totales de la situación financiera de unos valores (el patrimonio incluye el resultado y las no controladoras). */
export function totalesSituacion(v: Valores, r: (x: number) => number) {
  let activos = 0, pasivos = 0, patrimonio = 0;
  for (const f of FILAS_SITUACION) {
    const x = v[f.codigo] ?? 0;
    if (ES_ACTIVO(f.seccion)) activos += x;
    else if (ES_PASIVO(f.seccion)) pasivos += x;
    else patrimonio += x;
  }
  return { activos: r(activos), pasivos: r(pasivos), patrimonio: r(patrimonio), diferencia: r(activos - pasivos - patrimonio) };
}

/* ------------------------------------------------------------------------------------------- entrada */

export interface EmpresaCorte {
  empresaId: string;
  nombre: string;
  rol: 'matriz' | 'filial' | 'asociada';
  /** Porcentaje (100 en la matriz). */
  participacion: number;
  /** Valores por línea en pesos: `sf_*` (con `sf_resultado_periodo`) y `rf_*` que reciben cuentas. */
  valores: Valores;
  /** Patrimonio en pesos al cierre del año anterior al corte (filiales con cuenta de inversión). */
  patrimonioInicio?: { capital: number; resultadosAcumulados: number; otrasReservas: number } | null;
  /** Saldo en pesos, en la matriz, de la cuenta de inversión en esta empresa al corte; null si no tiene cuenta. */
  saldoInversion?: number | null;
  /** Tipos de cambio para convertirla (solo si el grupo no está en pesos). */
  tipos?: TiposEmpresa;
}

export interface SaldoEntreEmpresas {
  acreedoraId: string;
  deudoraId: string;
  /** Según la que cobra (sus clientes con el RUT de la otra), en pesos. */
  porCobrar: number;
  /** Según la que paga (sus proveedores con el RUT de la otra), en pesos. */
  porPagar: number;
  /** Lo que la deudora le pagó por adelantado, según la que lo recibió (un pasivo) y según la que lo pagó (un activo). */
  anticipoRecibido?: number;
  anticipoEntregado?: number;
}

export interface TransaccionEntreEmpresas {
  vendedoraId: string;
  compradoraId: string;
  /** Ventas netas de la vendedora a la compradora, en pesos. */
  ventas: number;
  /** Compras netas de la compradora a la vendedora, en pesos. */
  compras: number;
  /**
   * Cómo registró la compradora esas compras, por línea de resultados por función (en pesos): la eliminación abona
   * esas líneas en proporción. Sin compras registradas, todo va a costo de ventas.
   */
  destino?: Record<string, number>;
}

export interface EntradaCorte {
  moneda: MonedaGrupo;
  hasta: string;
  /** La matriz primero; luego filiales y asociadas. */
  empresas: EmpresaCorte[];
  saldos: SaldoEntreEmpresas[];
  transacciones: TransaccionEntreEmpresas[];
  /** Eliminaciones manuales del año del corte, en la moneda del grupo. */
  manuales: { glosa: string; lineas: LineaAjuste[] }[];
}

export interface DetalleSaldo {
  acreedora: { empresaId: string; nombre: string };
  deudora: { empresaId: string; nombre: string };
  porCobrar: number;
  porPagar: number;
  eliminado: number;
  diferencia: number;
}

export interface DetalleTransaccion {
  vendedora: { empresaId: string; nombre: string };
  compradora: { empresaId: string; nombre: string };
  ventas: number;
  compras: number;
  eliminado: number;
  diferencia: number;
}

export interface ResultadoCorte {
  hasta: string;
  /** Matriz y filiales (las asociadas no se suman línea a línea), con sus valores en la moneda del grupo y sus subtotales. */
  empresas: { empresaId: string; nombre: string; rol: 'matriz' | 'filial'; participacion: number; valores: Valores }[];
  eliminaciones: Valores;
  consolidado: Valores;
  ajustes: Ajuste[];
  totales: { activos: number; pasivos: number; patrimonio: number; diferencia: number };
  resultado: { consolidado: number; controladora: number; noControladoras: number };
  asociadas: { empresaId: string; nombre: string; participacion: number; patrimonio: number; valorParticipacion: number; resultadoParticipacion: number }[];
  conversion: { empresaId: string; nombre: string; cierre: number; promedio: number; historico: number; diferencia: number }[];
  intercompania: { saldos: DetalleSaldo[]; transacciones: DetalleTransaccion[]; advertencias: string[] };
  advertencias: string[];
  /** Hay no controladoras (alguna filial con menos del 100 %). */
  hayNoControladoras: boolean;
}

/* ------------------------------------------------------------------------------------------- eliminaciones */

const formato = (moneda: MonedaGrupo, x: number) =>
  moneda === 'CLP'
    ? `$${Math.round(x).toLocaleString('es-CL')}`
    : `${moneda} ${x.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Saldos por cobrar y por pagar entre empresas consolidadas: se elimina el menor de los dos lados de cada par (Debe
 * acreedores / Haber deudores) y la diferencia se informa. Igual con los anticipos: Debe otros pasivos (lo recibido del
 * cliente) / Haber otros activos (lo adelantado al proveedor).
 */
export function eliminarSaldos(
  saldos: SaldoEntreEmpresas[],
  nombre: (id: string) => string,
  convertir: (x: number) => number,
  moneda: MonedaGrupo,
): { ajustes: Ajuste[]; detalle: DetalleSaldo[]; advertencias: string[] } {
  const ajustes: Ajuste[] = [];
  const detalle: DetalleSaldo[] = [];
  const advertencias: string[] = [];
  for (const s of saldos) {
    const recibido = convertir(s.anticipoRecibido ?? 0), entregado = convertir(s.anticipoEntregado ?? 0);
    const adelantado = Math.max(0, Math.min(recibido, entregado));
    if (adelantado) {
      ajustes.push({
        tipo: 'saldos', glosa: `Anticipos de ${nombre(s.deudoraId)} (entregados) a ${nombre(s.acreedoraId)} (recibidos)`,
        lineas: [lineaMonto('sf_otros_pasivos_corrientes', adelantado), lineaMonto('sf_otros_activos_corrientes', -adelantado)],
      });
    }
    if (recibido !== entregado) {
      advertencias.push(
        `Los anticipos que ${nombre(s.acreedoraId)} recibió de ${nombre(s.deudoraId)} (${formato(moneda, recibido)}) no coinciden con los que ${nombre(s.deudoraId)} registró (${formato(moneda, entregado)})`,
      );
    }
    if (!s.porCobrar && !s.porPagar) continue;
    const porCobrar = convertir(s.porCobrar), porPagar = convertir(s.porPagar);
    const eliminado = Math.max(0, Math.min(porCobrar, porPagar));
    const diferencia = convertir(s.porCobrar - s.porPagar);
    const a = nombre(s.acreedoraId), d = nombre(s.deudoraId);
    detalle.push({ acreedora: { empresaId: s.acreedoraId, nombre: a }, deudora: { empresaId: s.deudoraId, nombre: d }, porCobrar, porPagar, eliminado, diferencia });
    if (eliminado) {
      ajustes.push({ tipo: 'saldos', glosa: `Saldos entre ${a} (por cobrar) y ${d} (por pagar)`, lineas: [lineaMonto('sf_acreedores', eliminado), lineaMonto('sf_deudores', -eliminado)] });
    }
    if (diferencia) {
      advertencias.push(
        `Lo que ${a} tiene por cobrar a ${d} (${formato(moneda, porCobrar)}) no coincide con lo que ${d} tiene por pagar (${formato(moneda, porPagar)}): documentos en tránsito o mal registrados`,
      );
    }
  }
  return { ajustes, detalle, advertencias };
}

export const ADVERTENCIA_VENTAS =
  'Se supone que lo comprado entre empresas ya se vendió a terceros: si queda en inventario, elimina la utilidad no realizada con una eliminación manual';

/**
 * Reparte `monto` entre las líneas de resultados según los pesos positivos de `destino` (lo que la compradora registró
 * en cada una); el resto del redondeo va a la línea mayor. Sin pesos positivos, todo a costo de ventas.
 */
export function prorratearHaber(monto: number, destino: Record<string, number>, r: (x: number) => number): { linea: string; monto: number }[] {
  const pesos = Object.entries(destino).filter(([linea, w]) => w > 0 && filaDef(linea)?.seccion === 'resultados' && !filaDef(linea)!.calculada);
  const total = pesos.reduce((t, [, w]) => t + w, 0);
  if (!pesos.length || !total) return [{ linea: 'rf_costo_ventas', monto }];
  pesos.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const partes = pesos.map(([linea, w]) => ({ linea, monto: r((monto * w) / total) }));
  partes[0].monto = r(partes[0].monto + monto - partes.reduce((t, x) => t + x.monto, 0));
  return partes.filter((x) => x.monto !== 0);
}

/**
 * Ventas y compras entre empresas consolidadas: se elimina el monto de la venta (Debe ingresos) contra las líneas donde
 * la compradora registró la compra (Haber costo de ventas, gastos de administración...).
 */
export function eliminarVentas(
  transacciones: TransaccionEntreEmpresas[],
  nombre: (id: string) => string,
  convertir: (x: number) => number,
  moneda: MonedaGrupo,
  r: (x: number) => number = redondeador(moneda),
): { ajustes: Ajuste[]; detalle: DetalleTransaccion[]; advertencias: string[] } {
  const ajustes: Ajuste[] = [];
  const detalle: DetalleTransaccion[] = [];
  const advertencias: string[] = [];
  for (const t of transacciones) {
    if (!t.ventas && !t.compras) continue;
    const ventas = convertir(t.ventas), compras = convertir(t.compras);
    const eliminado = Math.max(0, ventas);
    const diferencia = convertir(t.ventas - t.compras);
    const v = nombre(t.vendedoraId), c = nombre(t.compradoraId);
    detalle.push({ vendedora: { empresaId: t.vendedoraId, nombre: v }, compradora: { empresaId: t.compradoraId, nombre: c }, ventas, compras, eliminado, diferencia });
    if (eliminado) {
      const reparto = t.compras ? prorratearHaber(eliminado, t.destino ?? {}, r) : [{ linea: 'rf_costo_ventas', monto: eliminado }];
      ajustes.push({
        tipo: 'ventas', glosa: `Ventas de ${v} a ${c}`,
        lineas: [lineaMonto('rf_ingresos', eliminado), ...reparto.map((x) => lineaMonto(x.linea, -x.monto))],
      });
    }
    if (diferencia) {
      advertencias.push(`Las ventas de ${v} a ${c} (${formato(moneda, ventas)}) no coinciden con las compras que registró ${c} (${formato(moneda, compras)})`);
    }
  }
  if (detalle.some((d) => d.eliminado)) advertencias.push(ADVERTENCIA_VENTAS);
  return { ajustes, detalle, advertencias };
}

/**
 * Inversión de la matriz contra el patrimonio de la filial (simplificación: el patrimonio al cierre del año anterior,
 * ya en la moneda del grupo): Haber otros activos no corrientes por el saldo de la cuenta de inversión; Debe capital,
 * resultados acumulados y otras reservas por la participación. La diferencia positiva es plusvalía (intangibles); la
 * negativa, ganancia por compra en condiciones ventajosas (resultados acumulados).
 */
export function eliminarInversion(
  f: { nombre: string; participacion: number; saldoInversion: number; patrimonio: { capital: number; resultadosAcumulados: number; otrasReservas: number } },
  r: (x: number) => number,
  moneda: MonedaGrupo,
): { ajuste: Ajuste; plusvalia: number; advertencia: string } {
  const p = f.participacion / 100;
  const capital = r(p * f.patrimonio.capital);
  const acumulados = r(p * f.patrimonio.resultadosAcumulados);
  const reservas = r(p * f.patrimonio.otrasReservas);
  const diferencia = r(f.saldoInversion - capital - acumulados - reservas);
  const lineas = conLineas([
    lineaMonto('sf_capital', capital),
    lineaMonto('sf_resultados_acumulados', acumulados - (diferencia < 0 ? -diferencia : 0)),
    lineaMonto('sf_otras_reservas', reservas),
    lineaMonto('sf_intangibles', diferencia > 0 ? diferencia : 0),
    lineaMonto('sf_otros_activos_no_corrientes', -f.saldoInversion),
  ]);
  const advertencia =
    diferencia > 0
      ? `Plusvalía de ${f.nombre}: ${formato(moneda, diferencia)}, calculada con su patrimonio al cierre del año anterior; debería medirse a valor razonable a la fecha de adquisición`
      : diferencia < 0
        ? `Ganancia por compra en condiciones ventajosas de ${f.nombre}: ${formato(moneda, -diferencia)} a resultados acumulados, calculada con su patrimonio al cierre del año anterior; debería medirse a valor razonable a la fecha de adquisición`
        : `La inversión en ${f.nombre} se elimina con su patrimonio al cierre del año anterior; debería medirse a valor razonable a la fecha de adquisición`;
  return { ajuste: { tipo: 'inversion', glosa: `Inversión en ${f.nombre} contra su patrimonio (${f.participacion} %)`, lineas }, plusvalia: diferencia, advertencia };
}

/**
 * Participaciones no controladoras de una filial con menos del 100 %: (100 − p) % de cada línea de su patrimonio al
 * corte (incluidos su resultado y su diferencia de conversión) se reclasifica a «Participaciones no controladoras».
 * El resultado atribuible es (100 − p) % de su resultado del período.
 */
export function noControladoras(
  f: { nombre: string; participacion: number; valores: Valores },
  r: (x: number) => number,
): { ajuste: Ajuste | null; patrimonio: number; resultado: number } {
  const parte = (100 - f.participacion) / 100;
  if (parte <= 0) return { ajuste: null, patrimonio: 0, resultado: 0 };
  const lineas: LineaAjuste[] = [];
  let total = 0;
  for (const codigo of PATRIMONIO_FILIAL) {
    const m = r(parte * (f.valores[codigo] ?? 0));
    if (!m) continue;
    lineas.push(lineaMonto(codigo, m));
    total += m;
  }
  total = r(total);
  if (total) lineas.push(lineaMonto(FILA_NO_CONTROLADORAS, -total));
  const resultado = r(parte * (conSubtotales(f.valores, r).rf_resultado ?? 0));
  return {
    ajuste: lineas.length ? { tipo: 'no_controladoras', glosa: `Participaciones no controladoras de ${f.nombre} (${r(100 - f.participacion)} %)`, lineas } : null,
    patrimonio: total,
    resultado,
  };
}

/**
 * Asociada por el método de la participación: valor = p % de su patrimonio al corte; participación en el resultado =
 * p % de su resultado del período. La inversión se ajusta desde el saldo de la cuenta de inversión (0 si no hay) al
 * valor por participación; la participación en el resultado va a «Participación en resultados de asociadas» y el resto
 * del ajuste, a resultados acumulados.
 */
export function metodoParticipacion(
  a: { nombre: string; participacion: number; valores: Valores; saldoInversion: number },
  r: (x: number) => number,
): { ajuste: Ajuste | null; patrimonio: number; valor: number; resultado: number } {
  const p = a.participacion / 100;
  const patrimonio = totalesSituacion(a.valores, r).patrimonio;
  const valor = r(p * patrimonio);
  const resultado = r(p * (conSubtotales(a.valores, r).rf_resultado ?? 0));
  const delta = r(valor - a.saldoInversion);
  const lineas = conLineas([lineaMonto('sf_otros_activos_no_corrientes', delta), lineaMonto(FILA_ASOCIADAS, -resultado), lineaMonto('sf_resultados_acumulados', -r(delta - resultado))]);
  return {
    ajuste: lineas.length ? { tipo: 'asociada', glosa: `Asociada ${a.nombre} por el método de la participación (${a.participacion} %)`, lineas } : null,
    patrimonio, valor, resultado,
  };
}

/* ------------------------------------------------------------------------------------------- corte */

export const ADVERTENCIA_GENERAL =
  'Las reglas de consolidación (eliminaciones, inversión, no controladoras, asociadas y conversión) están por validar con el contador';

/** Consolida un corte: convierte, agrega la matriz y las filiales, y aplica todas las eliminaciones y ajustes. */
export function consolidarCorte(e: EntradaCorte): ResultadoCorte {
  const r = redondeador(e.moneda);
  const advertencias: string[] = [];
  const convierte = e.moneda !== 'CLP';
  const nombres = new Map(e.empresas.map((x) => [x.empresaId, x.nombre]));
  const nombre = (id: string) => nombres.get(id) ?? id;

  // 1-2. Valores de cada empresa en la moneda del grupo.
  const conversion: ResultadoCorte['conversion'] = [];
  const valoresDe = new Map<string, Valores>();
  for (const x of e.empresas) {
    let v: Valores = { ...x.valores };
    if (convierte) {
      if (!x.tipos) throw new Error(`Faltan los tipos de cambio de ${x.nombre}`);
      const c = convertirEmpresa(x.valores, x.tipos, r);
      v = c.valores;
      conversion.push({ empresaId: x.empresaId, nombre: x.nombre, cierre: x.tipos.cierre, promedio: x.tipos.promedio, historico: x.tipos.historico, diferencia: c.diferencia });
    } else {
      for (const k of Object.keys(v)) v[k] = r(v[k]);
      v[FILA_DIFERENCIA_CONVERSION] = 0;
    }
    valoresDe.set(x.empresaId, conSubtotales(v, r));
    const t = totalesSituacion(v, r);
    if (t.diferencia) {
      advertencias.push(`La situación financiera de ${x.nombre} al ${e.hasta} no cuadra por ${formato(e.moneda, t.diferencia)}: revisa el mapeo de sus cuentas`);
    }
  }
  const matriz = e.empresas.find((x) => x.rol === 'matriz');
  const tiposMatriz = matriz?.tipos;
  const alCierre = (x: number) => r(convierte && tiposMatriz ? x / tiposMatriz.cierre : x);
  const alPromedio = (x: number) => r(convierte && tiposMatriz ? x / tiposMatriz.promedio : x);

  // 3. Agregación de la matriz y las filiales.
  const consolidadas = e.empresas.filter((x) => x.rol !== 'asociada');
  const ajustes: Ajuste[] = [];

  // 4. Eliminaciones automáticas entre empresas consolidadas.
  const saldos = eliminarSaldos(e.saldos, nombre, alCierre, e.moneda);
  const ventas = eliminarVentas(e.transacciones, nombre, alPromedio, e.moneda);
  ajustes.push(...saldos.ajustes, ...ventas.ajustes);

  // 5-6. Inversión contra patrimonio y no controladoras de cada filial.
  let resultadoNoControladoras = 0;
  let hayNoControladoras = false;
  for (const f of e.empresas.filter((x) => x.rol === 'filial')) {
    const v = valoresDe.get(f.empresaId)!;
    if (f.saldoInversion === null || f.saldoInversion === undefined) {
      advertencias.push(`${f.nombre} no tiene una cuenta de inversión de la matriz: no se elimina la inversión contra su patrimonio`);
    } else {
      const p0 = f.patrimonioInicio ?? { capital: 0, resultadosAcumulados: 0, otrasReservas: 0 };
      const t = f.tipos;
      const patrimonio =
        convierte && t
          ? { capital: r(p0.capital / t.historico), resultadosAcumulados: r(p0.resultadosAcumulados / t.cierreAnterior), otrasReservas: r(p0.otrasReservas / t.cierreAnterior) }
          : { capital: r(p0.capital), resultadosAcumulados: r(p0.resultadosAcumulados), otrasReservas: r(p0.otrasReservas) };
      const inv = eliminarInversion({ nombre: f.nombre, participacion: f.participacion, saldoInversion: alCierre(f.saldoInversion), patrimonio }, r, e.moneda);
      ajustes.push(inv.ajuste);
      advertencias.push(inv.advertencia);
    }
    if (f.participacion < 100) hayNoControladoras = true;
    const nc = noControladoras({ nombre: f.nombre, participacion: f.participacion, valores: v }, r);
    if (nc.ajuste) ajustes.push(nc.ajuste);
    resultadoNoControladoras += nc.resultado;
  }

  // 7. Asociadas por el método de la participación.
  const asociadas: ResultadoCorte['asociadas'] = [];
  for (const a of e.empresas.filter((x) => x.rol === 'asociada')) {
    if (a.saldoInversion === null || a.saldoInversion === undefined) {
      advertencias.push(`La asociada ${a.nombre} no tiene una cuenta de inversión de la matriz: se toma 0 como saldo previo`);
    }
    const m = metodoParticipacion({ nombre: a.nombre, participacion: a.participacion, valores: valoresDe.get(a.empresaId)!, saldoInversion: alCierre(a.saldoInversion ?? 0) }, r);
    if (m.ajuste) ajustes.push(m.ajuste);
    asociadas.push({ empresaId: a.empresaId, nombre: a.nombre, participacion: a.participacion, patrimonio: m.patrimonio, valorParticipacion: m.valor, resultadoParticipacion: m.resultado });
  }

  // 8. Eliminaciones manuales del año.
  for (const m of e.manuales) ajustes.push({ tipo: 'manual', glosa: m.glosa, lineas: m.lineas });

  // 9. Columna de eliminaciones y consolidado.
  const eliminaciones: Valores = {};
  for (const f of [...FILAS_SITUACION, ...FILAS_RESULTADOS]) eliminaciones[f.codigo] = 0;
  let deltaResultado = 0;
  for (const a of ajustes) {
    for (const l of a.lineas) {
      const ef = efectoLinea(l);
      if (!(l.linea in eliminaciones)) continue;
      eliminaciones[l.linea] += ef;
      if (filaDef(l.linea)!.seccion === 'resultados') deltaResultado += ef;
    }
  }
  // Lo que cambian los resultados cambia el resultado del período en el patrimonio.
  eliminaciones.sf_resultado_periodo += deltaResultado;
  const suma: Valores = {};
  for (const f of [...FILAS_SITUACION, ...FILAS_RESULTADOS]) {
    suma[f.codigo] = r(consolidadas.reduce((t, x) => t + (valoresDe.get(x.empresaId)![f.codigo] ?? 0), 0));
  }
  const consolidado: Valores = {};
  for (const f of [...FILAS_SITUACION, ...FILAS_RESULTADOS]) {
    if (!f.calculada) consolidado[f.codigo] = r(suma[f.codigo] + eliminaciones[f.codigo]);
  }
  Object.assign(consolidado, conSubtotales(consolidado, r));
  for (const f of [...FILAS_SITUACION, ...FILAS_RESULTADOS]) {
    eliminaciones[f.codigo] = f.calculada ? r(consolidado[f.codigo] - suma[f.codigo]) : r(eliminaciones[f.codigo]);
  }

  const totales = totalesSituacion(consolidado, r);
  if (totales.diferencia) {
    advertencias.push(
      `La situación financiera consolidada al ${e.hasta} no cuadra: activos ${formato(e.moneda, totales.activos)}, pasivos y patrimonio ${formato(e.moneda, r(totales.pasivos + totales.patrimonio))} (diferencia ${formato(e.moneda, totales.diferencia)})`,
    );
  }
  const resultadoConsolidado = consolidado.rf_resultado ?? 0;
  const nc = r(resultadoNoControladoras);

  return {
    hasta: e.hasta,
    empresas: consolidadas.map((x) => ({ empresaId: x.empresaId, nombre: x.nombre, rol: x.rol as 'matriz' | 'filial', participacion: x.participacion, valores: valoresDe.get(x.empresaId)! })),
    eliminaciones,
    consolidado,
    ajustes,
    totales,
    resultado: { consolidado: resultadoConsolidado, controladora: r(resultadoConsolidado - nc), noControladoras: nc },
    asociadas,
    conversion,
    intercompania: { saldos: saldos.detalle, transacciones: ventas.detalle, advertencias: [...saldos.advertencias, ...ventas.advertencias] },
    advertencias: [...saldos.advertencias, ...ventas.advertencias, ...advertencias],
    hayNoControladoras,
  };
}
