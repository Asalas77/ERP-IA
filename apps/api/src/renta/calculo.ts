/**
 * Cálculo de la renta anual (hito C9.1): factores de IPC, renta líquida imponible (RLI) con sus agregados, deducciones
 * y ajustes manuales, pérdida de arrastre, impuesto de primera categoría, PPM reajustados, corrección monetaria del
 * régimen semi integrado, registros del régimen (RAI, REX, SAC y DDAN) y atribución a los socios del régimen
 * transparente. Es puro: recibe los saldos ya leídos (ver datos.ts) y devuelve la determinación.
 *
 * TODAS las reglas de este archivo están por validar con el contador (decisión abierta 1 del diseño): son una
 * propuesta para que el F22 de prueba coincida con el del contador, no una asesoría tributaria.
 */

/* ------------------------------------------------------------------ formas de las respuestas (contrato con la web) */

export type Regimen = 'pro_pyme_general' | 'pro_pyme_transparente' | 'semi_integrado';
export type EstadoDeterminacion = 'borrador' | 'aprobada' | 'contabilizada';
export type SeccionRenta = 'base' | 'agregado' | 'deduccion' | 'percibido' | 'cm';

export interface LineaRenta {
  /** Clave estable: 'base', 'cuenta:<cuentaId>', 'percibido_clientes', 'pagado_proveedores', 'existencias', 'cm', 'manual:<ajusteId>'. */
  clave: string;
  seccion: SeccionRenta;
  glosa: string;
  /** Efecto en la RLI (+ aumenta). Ya incluye el reemplazo manual, si lo hay. */
  monto: number;
  origen: 'automatica' | 'manual';
  /** Solo si un ajuste reemplazó el monto automático. */
  montoCalculado?: number;
  motivo?: string;
  ajusteId?: string;
  /** Explicación breve de cómo se calculó. */
  detalle?: string;
}

export interface AjusteRenta {
  id: string;
  tipo: 'linea' | 'reemplazo';
  clave: string | null;
  seccion: 'agregado' | 'deduccion' | null;
  glosa: string | null;
  monto: number;
  motivo: string;
  usuario: string | null;
  fecha: string;
}

export interface MesPpm {
  periodo: string;
  nominal: number;
  factor: number;
  reajustado: number;
}

export interface CorreccionMonetaria {
  aplica: boolean;
  factorInicial: number;
  cptInicial: number;
  cmCpt: number;
  aumentos: { periodo: string; monto: number; factor: number; correccion: number }[];
  disminuciones: { periodo: string; monto: number; factor: number; correccion: number }[];
  activos: { activoId: string; codigo: string; descripcion: string; base: number; factor: number; correccion: number }[];
  existencias: number;
  /** Efecto en la RLI. */
  total: number;
}

export interface RegistroTributario {
  registro: 'RAI' | 'REX' | 'SAC' | 'DDAN';
  saldoInicial: number;
  reajuste: number;
  movimientos: { glosa: string; monto: number }[];
  saldoFinal: number;
}

export interface Registros {
  aplica: boolean;
  /** true si los saldos iniciales vienen del año anterior (no se editan). */
  saldosDesdeAnterior: boolean;
  cptFinal: number;
  capitalReajustado: number;
  retirosReajustados: number;
  sinImputar: number;
  registros: RegistroTributario[];
}

export interface Conciliacion {
  resultadoIfrs: number;
  resultadoTributario: number;
  diferencias: { cuentaId: string; codigo: string; nombre: string; ifrs: number; tributario: number; diferencia: number }[];
  rli: number;
  impuestoCorriente: number;
  impuestoDiferido: number;
  /** null si el resultado IFRS antes de impuestos es <= 0. */
  tasaEfectiva: number | null;
}

export interface Atribucion {
  socioId: string;
  rut: string;
  nombre: string;
  porcentaje: number;
  monto: number;
}

export interface Determinacion {
  anio: number;
  regimen: Regimen;
  estado: EstadoDeterminacion;
  /** false si aún no se guardó (GET de un año sin fila). */
  guardada: boolean;
  lineas: LineaRenta[];
  ajustes: AjusteRenta[];
  subtotal: number;
  perdidaArrastreInicial: number;
  /** true si la pérdida inicial viene de la determinación del año anterior (no se edita). */
  perdidaDesdeAnterior: boolean;
  perdidaImputada: number;
  perdidaArrastreFinal: number;
  rli: number;
  tasa: number;
  /** true si la tasa es la del régimen (no se cambió). */
  tasaPorDefecto: boolean;
  impuesto: number;
  ppm: { nominal: number; reajustado: number; fuente: 'f29' | 'cuenta'; meses: MesPpm[] };
  /** impuesto − PPM reajustado: > 0 a pagar, < 0 a devolver. */
  resultado: number;
  correccionMonetaria: CorreccionMonetaria;
  registros: Registros;
  atribucion: Atribucion[];
  conciliacion: Conciliacion;
  factores: { periodo: string; factor: number }[];
  ipcFaltantes: string[];
  advertencias: string[];
  asientoProvision: { id: string; numero: number; anio: number } | null;
  asientoCm: { id: string; numero: number; anio: number } | null;
  aprobadaPor: string | null;
  aprobadaEn: string | null;
  calculadaEn: string;
}

export interface Socio {
  id: string;
  rut: string;
  nombre: string;
  porcentaje: number;
}

export interface TratamientoCuenta {
  cuentaId: string;
  codigo: string;
  nombre: string;
  tipo: 'ingreso' | 'costo' | 'gasto';
  tratamiento: 'normal' | 'agregado' | 'deduccion';
}

export interface MesIpc {
  periodo: string;
  indice: number | null;
}

/* ------------------------------------------------------------------ textos */

export const AVISO_POR_VALIDAR =
  'Todas las reglas de la renta anual están por validar con el contador: es una propuesta para comparar con su F22, no una asesoría tributaria';
export const AVISO_PERDIDA_REAJUSTE = 'La pérdida de arrastre debe reajustarse por IPC; ajústala a mano si corresponde';
export const AVISO_LIMITE_PERDIDAS = 'Revisa el límite de imputación de pérdidas del art. 31 N° 3 de la LIR';
export const AVISO_CPT =
  'El capital propio tributario se aproxima con el patrimonio del libro tributario: revisa los valores que la ley excluye (intangibles, cuentas de socios, etc.)';
export const AVISO_DEPRECIACION_CM = 'La depreciación tributaria del año no se recalcula sobre el valor corregido';
export const AVISO_EXISTENCIAS = 'Las existencias se corrigen al costo de reposición: ingresa el ajuste';
export const AVISO_RETIROS_EXCESO = 'retiros en exceso: revisa con el contador';

const pesos = (n: number) => `$${(Math.round(n) || 0).toLocaleString('es-CL')}`;
const pct = (f: number) => `${(f * 100).toLocaleString('es-CL', { maximumFractionDigits: 2 })} %`;
const suma = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

/* ------------------------------------------------------------------ factores de IPC */

/** Redondea a 4 decimales (como publica el SII sus factores: 3,9 % = 0,039). */
export const redondear4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Mes anterior a AAAA-MM. */
export function mesAnterior(periodo: string): string {
  const anio = Number(periodo.slice(0, 4));
  const mes = Number(periodo.slice(5, 7));
  return mes === 1 ? `${anio - 1}-12` : `${anio}-${String(mes - 1).padStart(2, '0')}`;
}

export type TablaIpc = Record<string, number>;

/** IPC(noviembre de `anio`) ÷ IPC(`base`) − 1, a 4 decimales. Si falta algún índice: 0, y se anota el mes faltante. */
export function factorDesde(ipc: TablaIpc, base: string, anio: number, faltantes?: Set<string>): number {
  const nov = `${anio}-11`;
  const a = ipc[nov];
  const b = ipc[base];
  if (!a) faltantes?.add(nov);
  if (!b) faltantes?.add(base);
  if (!a || !b) return 0;
  return redondear4(a / b - 1);
}

/** Factor del capital propio inicial y de los saldos iniciales: desde noviembre del año anterior. */
export const factorInicial = (ipc: TablaIpc, anio: number, faltantes?: Set<string>) => factorDesde(ipc, `${anio - 1}-11`, anio, faltantes);

/** Factor de un movimiento del mes AAAA-MM de `anio`: desde el mes anterior (enero: diciembre del año anterior); diciembre: 0. */
export function factorMovimiento(ipc: TablaIpc, periodo: string, anio: number, faltantes?: Set<string>): number {
  if (periodo.slice(5, 7) === '12') return 0;
  return factorDesde(ipc, mesAnterior(periodo), anio, faltantes);
}

/** Factor del PPM del F29 del período `m` (pagado en m + 1): IPC(nov) ÷ IPC(m) − 1; el de diciembre: 0. */
export function factorPpm(ipc: TablaIpc, periodo: string, anio: number, faltantes?: Set<string>): number {
  if (periodo.slice(5, 7) === '12') return 0;
  return factorDesde(ipc, periodo, anio, faltantes);
}

/** Los 12 meses del año comercial. */
export const mesesDelAnio = (anio: number) => Array.from({ length: 12 }, (_, i) => `${anio}-${String(i + 1).padStart(2, '0')}`);

/* ------------------------------------------------------------------ pérdida, impuesto y resultado */

/**
 * Imputa la pérdida de arrastre: con subtotal positivo se imputa hasta el subtotal; con subtotal ≤ 0 la RLI es 0 y la
 * pérdida crece en el valor absoluto del subtotal.
 */
export function imputarPerdida(subtotal: number, perdidaInicial: number): { perdidaImputada: number; perdidaArrastreFinal: number; rli: number } {
  const inicial = Math.max(0, perdidaInicial);
  if (subtotal > 0) {
    const imputada = Math.min(inicial, subtotal);
    return { perdidaImputada: imputada, perdidaArrastreFinal: inicial - imputada, rli: subtotal - imputada };
  }
  return { perdidaImputada: 0, perdidaArrastreFinal: inicial + Math.abs(subtotal), rli: 0 };
}

/** Impuesto de primera categoría: RLI × tasa ÷ 100, al peso. */
export const impuestoDe = (rli: number, tasa: number) => Math.round((Math.max(0, rli) * tasa) / 100);

/** Tasa del crédito por impuesto de primera categoría sobre un retiro: tasa ÷ (100 − tasa) (12,5 % → 0,142857, como lo publica el SII en su circular 53 de 2025). */
export const tasaCredito = (tasa: number) => (tasa >= 100 ? 0 : Math.round((tasa / (100 - tasa)) * 1_000_000) / 1_000_000);

/** PPM por mes con su factor y el reajustado. */
export function reajustarPpm(meses: { periodo: string; nominal: number }[], ipc: TablaIpc, anio: number, faltantes?: Set<string>): MesPpm[] {
  return meses.map((m) => {
    const factor = factorPpm(ipc, m.periodo, anio, faltantes);
    return { periodo: m.periodo, nominal: m.nominal, factor, reajustado: Math.round(m.nominal * (1 + factor)) };
  });
}

/* ------------------------------------------------------------------ corrección monetaria */

export interface EntradaCm {
  anio: number;
  /** Activos − pasivos del libro tributario al 31-12 del año anterior. */
  cptInicial: number;
  /** Abonos netos a capital pagado del año, por mes. */
  capital: { periodo: string; monto: number }[];
  /** Cargos a retiros de socios del año, por mes. */
  retiros: { periodo: string; monto: number }[];
  /** Activos vigentes al 1-1 (periodoAlta null: base = valor neto tributario al 31-12 anterior) y altas del año (base = costo). */
  activos: { activoId: string; codigo: string; descripcion: string; base: number; periodoAlta: string | null }[];
  /** Ajuste manual (reemplazo de la clave cm_existencias). */
  existencias: number;
}

/** Corrección monetaria (régimen semi integrado). Total (efecto en la RLI) = −(CPT + aumentos − disminuciones) + activos + existencias. */
export function calcularCm(e: EntradaCm, ipc: TablaIpc, faltantes?: Set<string>): CorreccionMonetaria {
  const fi = factorInicial(ipc, e.anio, faltantes);
  const movimiento = (m: { periodo: string; monto: number }) => {
    const factor = factorMovimiento(ipc, m.periodo, e.anio, faltantes);
    return { periodo: m.periodo, monto: m.monto, factor, correccion: Math.round(m.monto * factor) };
  };
  const aumentos = e.capital.filter((m) => m.monto !== 0).map(movimiento);
  const disminuciones = e.retiros.filter((m) => m.monto !== 0).map(movimiento);
  const activos = e.activos
    .filter((a) => a.base > 0)
    .map((a) => {
      const factor = a.periodoAlta ? factorMovimiento(ipc, a.periodoAlta, e.anio, faltantes) : fi;
      return { activoId: a.activoId, codigo: a.codigo, descripcion: a.descripcion, base: a.base, factor, correccion: Math.round(a.base * factor) };
    });
  const cmCpt = Math.round(e.cptInicial * fi);
  const capital = cmCpt + suma(aumentos.map((a) => a.correccion)) - suma(disminuciones.map((d) => d.correccion));
  const total = -capital + suma(activos.map((a) => a.correccion)) + e.existencias;
  return { aplica: true, factorInicial: fi, cptInicial: e.cptInicial, cmCpt, aumentos, disminuciones, activos, existencias: e.existencias, total };
}

/** Corrección del capital propio (con signo): la que va contra la revalorización del capital propio en el asiento. */
export const correccionCapital = (cm: CorreccionMonetaria) =>
  cm.cmCpt + suma(cm.aumentos.map((a) => a.correccion)) - suma(cm.disminuciones.map((d) => d.correccion));

export const CM_NO_APLICA: CorreccionMonetaria = {
  aplica: false, factorInicial: 0, cptInicial: 0, cmCpt: 0, aumentos: [], disminuciones: [], activos: [], existencias: 0, total: 0,
};

/* ------------------------------------------------------------------ registros del régimen */

/** Imputa los retiros: primero al RAI (hasta su saldo), luego al REX; el resto queda sin imputar. */
export function imputarRetiros(retiros: number, rai: number, rex: number): { aRai: number; aRex: number; sinImputar: number } {
  const total = Math.max(0, retiros);
  const aRai = Math.min(total, Math.max(0, rai));
  const aRex = Math.min(total - aRai, Math.max(0, rex));
  return { aRai, aRex, sinImputar: total - aRai - aRex };
}

export interface SaldosRegistros {
  rai: number;
  rex: number;
  sac: number;
  ddan: number;
}

export interface EntradaRegistros {
  anio: number;
  regimen: Regimen;
  iniciales: SaldosRegistros;
  desdeAnterior: boolean;
  /** Activos − pasivos del libro tributario al 31-12 del año (sin cierres). */
  patrimonioFinal: number;
  /** true si la provisión del impuesto ya está contabilizada (ya está en el patrimonio). */
  provisionContabilizada: boolean;
  /** Saldo acreedor de capital pagado al 31-12 del año anterior. */
  capitalInicial: number;
  capital: { periodo: string; monto: number }[];
  retiros: { periodo: string; monto: number }[];
  /** Ingresos no renta del año (deducciones), en positivo. */
  deducciones: number;
  impuesto: number;
  ppmNominal: number;
  tasa: number;
  /** Parte (%) del crédito que se restituye en el semi integrado ese año. */
  restitucionCredito: number;
  /** Movimiento manual del DDAN (reemplazo de la clave ddan_movimiento). */
  ddanMovimiento: number;
}

export const REGISTROS_NO_APLICA = (desdeAnterior: boolean): Registros => ({
  aplica: false, saldosDesdeAnterior: desdeAnterior, cptFinal: 0, capitalReajustado: 0, retirosReajustados: 0, sinImputar: 0, registros: [],
});

/**
 * Registros RAI, REX, SAC y (semi integrado) DDAN. Los saldos iniciales se reajustan con el factor inicial. El RAI se
 * determina cada año (CPT final + retiros − capital − REX), así que su saldo inicial se reversa en los movimientos.
 */
export function calcularRegistros(e: EntradaRegistros, ipc: TablaIpc, faltantes?: Set<string>): { registros: Registros; advertencias: string[] } {
  if (e.regimen === 'pro_pyme_transparente') return { registros: REGISTROS_NO_APLICA(e.desdeAnterior), advertencias: [] };
  const advertencias: string[] = [];
  const fi = factorInicial(ipc, e.anio, faltantes);
  const reajuste = (n: number) => Math.round(n * fi);
  const conFactor = (m: { periodo: string; monto: number }) => Math.round(m.monto * (1 + factorMovimiento(ipc, m.periodo, e.anio, faltantes)));

  const cptFinal = e.patrimonioFinal - (e.provisionContabilizada ? 0 : e.impuesto - e.ppmNominal);
  const capitalReajustado = Math.round(e.capitalInicial * (1 + fi)) + suma(e.capital.map(conFactor));
  const retirosReajustados = suma(e.retiros.map(conFactor));

  // REX.
  const rexInicial = e.iniciales.rex + reajuste(e.iniciales.rex);
  const rexAntes = rexInicial + e.deducciones;
  // RAI.
  const raiInicial = e.iniciales.rai + reajuste(e.iniciales.rai);
  const raiAntes = Math.max(0, cptFinal + retirosReajustados - capitalReajustado - rexAntes);
  const imp = imputarRetiros(retirosReajustados, raiAntes, rexAntes);
  if (imp.sinImputar > 0) advertencias.push(`${pesos(imp.sinImputar)} de ${AVISO_RETIROS_EXCESO}`);

  const rai: RegistroTributario = {
    registro: 'RAI', saldoInicial: e.iniciales.rai, reajuste: reajuste(e.iniciales.rai),
    movimientos: [
      { glosa: 'Saldo inicial reajustado reversado: el RAI se determina cada año', monto: -raiInicial },
      { glosa: 'Capital propio tributario final', monto: cptFinal },
      { glosa: 'Retiros del año reajustados', monto: retirosReajustados },
      { glosa: 'Capital aportado reajustado', monto: -capitalReajustado },
      { glosa: 'Saldo del REX antes de retiros', monto: -rexAntes },
      ...(raiAntes === 0 && cptFinal + retirosReajustados - capitalReajustado - rexAntes < 0
        ? [{ glosa: 'Resultado negativo: el RAI queda en 0', monto: -(cptFinal + retirosReajustados - capitalReajustado - rexAntes) }]
        : []),
      { glosa: 'Retiros imputados al RAI', monto: -imp.aRai },
    ],
    saldoFinal: raiAntes - imp.aRai,
  };
  const rex: RegistroTributario = {
    registro: 'REX', saldoInicial: e.iniciales.rex, reajuste: reajuste(e.iniciales.rex),
    movimientos: [
      { glosa: 'Ingresos no renta y exentos del año', monto: e.deducciones },
      { glosa: 'Retiros imputados al REX', monto: -imp.aRex },
    ],
    saldoFinal: rexAntes - imp.aRex,
  };
  const sacDisponible = e.iniciales.sac + reajuste(e.iniciales.sac) + e.impuesto;
  const credito = Math.min(Math.max(0, sacDisponible), Math.round(imp.aRai * tasaCredito(e.tasa)));
  const sac: RegistroTributario = {
    registro: 'SAC', saldoInicial: e.iniciales.sac, reajuste: reajuste(e.iniciales.sac),
    movimientos: [
      { glosa: 'Impuesto de primera categoría del año', monto: e.impuesto },
      { glosa: `Crédito asignado a los retiros imputados al RAI (${pct(tasaCredito(e.tasa))})`, monto: -credito },
    ],
    saldoFinal: sacDisponible - credito,
  };
  const registros = [rai, rex, sac];
  if (e.regimen === 'semi_integrado') {
    if (e.restitucionCredito > 0) {
      advertencias.push(`Régimen semi integrado: revisa la restitución del ${e.restitucionCredito.toLocaleString('es-CL')} % del crédito por impuesto de primera categoría asignado a los retiros`);
    }
    advertencias.push('El DDAN (depreciación acelerada) no se calcula: ingresa su movimiento del año como ajuste si corresponde');
    registros.push({
      registro: 'DDAN', saldoInicial: e.iniciales.ddan, reajuste: reajuste(e.iniciales.ddan),
      movimientos: [{ glosa: 'Movimiento del año (manual)', monto: e.ddanMovimiento }],
      saldoFinal: e.iniciales.ddan + reajuste(e.iniciales.ddan) + e.ddanMovimiento,
    });
  }
  return {
    registros: { aplica: true, saldosDesdeAnterior: e.desdeAnterior, cptFinal, capitalReajustado, retirosReajustados, sinImputar: imp.sinImputar, registros },
    advertencias,
  };
}

/* ------------------------------------------------------------------ determinación completa */

export interface CuentaConSaldo {
  cuentaId: string;
  codigo: string;
  nombre: string;
  /** Saldo deudor (debe − haber) del año en el libro tributario. */
  saldo: number;
}

export interface EntradaRenta {
  anio: number;
  regimen: Regimen;
  tasa: number;
  ipc: TablaIpc;
  /** Resultado tributario del año (acreedor positivo), sin el impuesto a la renta ni la corrección monetaria. */
  resultadoTributario: number;
  tratamientos: (CuentaConSaldo & { tratamiento: 'agregado' | 'deduccion' })[];
  /** Saldos deudores al 1-1 (31-12 anterior) y al 31-12 de clientes, proveedores (acreedor en negativo) e inventario. */
  /** Tasa de IVA (%) al cierre del año. */
  tasaIva: number;
  /** Parte (%) del crédito que se restituye en el régimen semi integrado ese año. */
  restitucionCredito: number;
  percibido: { clientes: [number, number]; proveedores: [number, number]; inventario: [number, number] };
  cm: Omit<EntradaCm, 'anio' | 'existencias'>;
  perdidaInicial: number;
  ppm: { fuente: 'f29' | 'cuenta'; meses: { periodo: string; nominal: number }[] };
  socios: Socio[];
  registros: Pick<EntradaRegistros, 'iniciales' | 'desdeAnterior' | 'patrimonioFinal' | 'provisionContabilizada' | 'capitalInicial'>;
  conciliacion: { resultadoIfrs: number; diferencias: Conciliacion['diferencias']; impuestoDiferido: number };
  ajustes: AjusteRenta[];
}

export type CalculoRenta = Pick<
  Determinacion,
  | 'lineas' | 'subtotal' | 'perdidaImputada' | 'perdidaArrastreFinal' | 'rli' | 'impuesto' | 'ppm' | 'resultado' | 'correccionMonetaria' | 'registros'
  | 'atribucion' | 'conciliacion' | 'factores' | 'ipcFaltantes' | 'advertencias'
>;

/** Claves de reemplazo que no son líneas: el movimiento de existencias de la CM y el del DDAN. */
export const CLAVES_ESPECIALES = ['cm_existencias', 'ddan_movimiento'] as const;

const ORDEN_SECCION: Record<SeccionRenta, number> = { base: 0, agregado: 1, deduccion: 2, percibido: 3, cm: 4 };
const ES_PRO_PYME = (r: Regimen) => r === 'pro_pyme_general' || r === 'pro_pyme_transparente';

/** Línea manual de un ajuste: el monto va positivo en agregados y negativo en deducciones. */
export function lineaManual(a: AjusteRenta): LineaRenta {
  const seccion = a.seccion ?? 'agregado';
  return {
    clave: `manual:${a.id}`, seccion, glosa: a.glosa ?? 'Ajuste manual', monto: seccion === 'deduccion' ? -Math.abs(a.monto) : Math.abs(a.monto), origen: 'manual',
    motivo: a.motivo, ajusteId: a.id,
  };
}

export function calcularRenta(e: EntradaRenta): CalculoRenta {
  const faltantes = new Set<string>();
  const advertencias: string[] = [AVISO_POR_VALIDAR];
  const reemplazos = new Map(e.ajustes.filter((a) => a.tipo === 'reemplazo' && a.clave).map((a) => [a.clave!, a]));
  const aplicar = (l: LineaRenta): LineaRenta => {
    const a = reemplazos.get(l.clave);
    if (!a || l.clave === 'base') return l;
    return { ...l, montoCalculado: l.monto, monto: Math.round(a.monto), motivo: a.motivo, ajusteId: a.id };
  };
  const factores = mesesDelAnio(e.anio).map((periodo) => ({ periodo, factor: factorMovimiento(e.ipc, periodo, e.anio, faltantes) }));

  // 1. Base.
  const lineas: LineaRenta[] = [
    {
      clave: 'base', seccion: 'base', glosa: 'Resultado tributario del año', monto: e.resultadoTributario, origen: 'automatica',
      detalle: 'Ingresos − costos − gastos del libro tributario, sin el impuesto a la renta ni la corrección monetaria',
    },
  ];
  // 2 y 3. Agregados y deducciones por cuenta.
  for (const c of e.tratamientos) {
    if (c.tratamiento === 'agregado' && c.saldo > 0) {
      lineas.push({ clave: `cuenta:${c.cuentaId}`, seccion: 'agregado', glosa: `${c.codigo} ${c.nombre}`, monto: c.saldo, origen: 'automatica', detalle: 'Saldo deudor neto del año (gasto rechazado o no deducible)' });
    }
    if (c.tratamiento === 'deduccion' && c.saldo < 0) {
      lineas.push({ clave: `cuenta:${c.cuentaId}`, seccion: 'deduccion', glosa: `${c.codigo} ${c.nombre}`, monto: c.saldo, origen: 'automatica', detalle: 'Saldo acreedor neto del año (ingreso no renta o exento)' });
    }
  }
  // 4. Pro Pyme: base percibida y pagada (art. 14 D).
  if (ES_PRO_PYME(e.regimen)) {
    const conIva = 1 + e.tasaIva / 100;
    const divisor = `÷ ${conIva.toLocaleString('es-CL', { maximumFractionDigits: 5 })}`;
    const dCli = e.percibido.clientes[1] - e.percibido.clientes[0];
    const dProv = -(e.percibido.proveedores[1] - e.percibido.proveedores[0]);
    const dInv = e.percibido.inventario[1] - e.percibido.inventario[0];
    lineas.push(
      { clave: 'percibido_clientes', seccion: 'percibido', glosa: `Ventas no cobradas (variación de clientes ${divisor})`, monto: -Math.round(dCli / conIva) || 0, origen: 'automatica', detalle: `Clientes: ${pesos(e.percibido.clientes[0])} al 1-1 y ${pesos(e.percibido.clientes[1])} al 31-12` },
      { clave: 'pagado_proveedores', seccion: 'percibido', glosa: `Gastos no pagados (variación de proveedores ${divisor})`, monto: Math.round(dProv / conIva) || 0, origen: 'automatica', detalle: `Proveedores: ${pesos(-e.percibido.proveedores[0])} al 1-1 y ${pesos(-e.percibido.proveedores[1])} al 31-12` },
      { clave: 'existencias', seccion: 'percibido', glosa: 'Existencias rebajadas al comprarlas (variación de inventario)', monto: -dInv || 0, origen: 'automatica', detalle: `Inventario: ${pesos(e.percibido.inventario[0])} al 1-1 y ${pesos(e.percibido.inventario[1])} al 31-12` },
    );
    advertencias.push(`Base percibida y pagada (art. 14 D): los ajustes de clientes y proveedores suponen ventas y compras afectas a IVA (${divisor}) y el de existencias rebaja las compras del año; son una aproximación`);
  }
  // 5. Corrección monetaria (semi integrado).
  let correccionMonetaria = CM_NO_APLICA;
  if (e.regimen === 'semi_integrado') {
    const existencias = Math.round(reemplazos.get('cm_existencias')?.monto ?? 0);
    correccionMonetaria = calcularCm({ ...e.cm, anio: e.anio, existencias }, e.ipc, faltantes);
    lineas.push({ clave: 'cm', seccion: 'cm', glosa: 'Corrección monetaria', monto: correccionMonetaria.total, origen: 'automatica', detalle: '−(capital propio inicial + aumentos − disminuciones) + activo fijo + existencias, por los factores de IPC' });
    advertencias.push(AVISO_CPT, AVISO_DEPRECIACION_CM, AVISO_EXISTENCIAS);
  }
  // Reemplazos y líneas manuales.
  const todas = [...lineas.map(aplicar), ...e.ajustes.filter((a) => a.tipo === 'linea').map(lineaManual)];
  todas.sort((a, b) => ORDEN_SECCION[a.seccion] - ORDEN_SECCION[b.seccion] || (a.origen === b.origen ? 0 : a.origen === 'automatica' ? -1 : 1));

  // 6 a 8. Subtotal, pérdida, RLI e impuesto.
  const subtotal = suma(todas.map((l) => l.monto));
  const perdida = imputarPerdida(subtotal, e.perdidaInicial);
  if (e.regimen === 'semi_integrado') advertencias.push(AVISO_LIMITE_PERDIDAS);
  if (e.perdidaInicial > 0) advertencias.push(AVISO_PERDIDA_REAJUSTE);
  const transparente = e.regimen === 'pro_pyme_transparente';
  const tasa = transparente ? 0 : e.tasa;
  const impuesto = transparente ? 0 : impuestoDe(perdida.rli, tasa);

  // Atribución a los socios (transparente).
  let atribucion: Atribucion[] = [];
  if (transparente) {
    atribucion = e.socios.map((s) => ({ socioId: s.id, rut: s.rut, nombre: s.nombre, porcentaje: s.porcentaje, monto: Math.round((perdida.rli * s.porcentaje) / 100) }));
    const total = Math.round(suma(e.socios.map((s) => s.porcentaje)) * 10_000) / 10_000;
    if (!e.socios.length) advertencias.push('No hay socios registrados: regístralos en Impuestos › Configuración para atribuirles la renta');
    else if (total !== 100) advertencias.push(`Los porcentajes de los socios suman ${total.toLocaleString('es-CL')} %, no 100 %: la atribución queda incompleta`);
  }

  // 9 y 10. PPM y resultado.
  const meses = reajustarPpm(e.ppm.meses, e.ipc, e.anio, e.ppm.fuente === 'f29' ? faltantes : undefined);
  const ppm = {
    nominal: suma(meses.map((m) => m.nominal)),
    reajustado: suma(meses.map((m) => m.reajustado)),
    fuente: e.ppm.fuente,
    meses: e.ppm.fuente === 'f29' ? meses : [],
  };
  if (e.ppm.fuente === 'cuenta') {
    advertencias.push('No hay F29 presentados del año: el PPM sale del saldo de la cuenta PPM por recuperar al 31-12, sin reajuste');
  }
  const resultado = impuesto - ppm.reajustado;

  // Registros del régimen.
  const deducciones = -suma(todas.filter((l) => l.seccion === 'deduccion').map((l) => l.monto));
  const reg = calcularRegistros(
    {
      anio: e.anio, regimen: e.regimen, ...e.registros, capital: e.cm.capital, retiros: e.cm.retiros, deducciones, impuesto, ppmNominal: ppm.nominal, tasa, restitucionCredito: e.restitucionCredito,
      ddanMovimiento: Math.round(reemplazos.get('ddan_movimiento')?.monto ?? 0),
    },
    e.ipc,
    faltantes,
  );
  advertencias.push(...reg.advertencias);

  // Conciliación con el resultado financiero.
  const antesImpuestos = e.conciliacion.resultadoIfrs;
  const conciliacion: Conciliacion = {
    resultadoIfrs: e.conciliacion.resultadoIfrs,
    resultadoTributario: e.resultadoTributario,
    diferencias: e.conciliacion.diferencias,
    rli: perdida.rli,
    impuestoCorriente: impuesto,
    impuestoDiferido: e.conciliacion.impuestoDiferido,
    tasaEfectiva: antesImpuestos > 0 ? redondear4((impuesto + e.conciliacion.impuestoDiferido) / antesImpuestos) : null,
  };

  const ipcFaltantes = [...faltantes].sort();
  if (ipcFaltantes.length) {
    advertencias.splice(1, 0, `Falta el IPC de ${ipcFaltantes.map((p) => `${p.slice(5, 7)}-${p.slice(0, 4)}`).join(', ')}: los factores que lo usan quedan en 0. Cárgalo en Impuestos › Configuración`);
  }
  return {
    lineas: todas, subtotal, perdidaImputada: perdida.perdidaImputada, perdidaArrastreFinal: perdida.perdidaArrastreFinal, rli: perdida.rli, impuesto, ppm, resultado,
    correccionMonetaria, registros: reg.registros, atribucion, conciliacion, factores, ipcFaltantes, advertencias,
  };
}
