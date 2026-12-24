import { leerNumero } from '../monedas/tipos-cambio';

/**
 * Reglas del hito C8.1 (presupuestos, real contra presupuesto y compromisos) como funciones puras: disponibilidad con
 * tolerancia y respaldo de la línea de toda la empresa, control de una orden de compra, semáforo, filas del real contra
 * presupuesto, versión desde el real del año anterior y lectura del texto pegado desde Excel. Los servicios juntan los
 * datos (presupuestos/datos.ts) y estas funciones deciden.
 */

export type TipoPresupuestable = 'ingreso' | 'costo' | 'gasto' | 'activo';
export const TIPOS_PRESUPUESTABLES: readonly TipoPresupuestable[] = ['ingreso', 'costo', 'gasto', 'activo'];
export const TIPOS_RESULTADO: readonly TipoPresupuestable[] = ['ingreso', 'costo', 'gasto'];
export type Semaforo = 'bien' | 'atencion' | 'mal';
export type Ambito = 'centro' | 'empresa';

/** Un monto por cuenta, centro de costo (null = sin centro o toda la empresa) y mes (1 a 12). */
export interface Celda {
  cuentaId: string;
  centroCostoId: string | null;
  mes: number;
  monto: number;
}

/** Fila de un presupuesto: los 12 meses de una (cuenta, centro). */
export interface FilaMeses {
  cuentaId: string;
  centroCostoId: string | null;
  meses: number[];
}

export const MESES = 12;
export const cerosMeses = () => Array.from({ length: MESES }, () => 0);
const llave = (cuentaId: string, centroCostoId: string | null) => `${cuentaId}|${centroCostoId ?? ''}`;
const suma = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
/** Porcentaje con un decimal; null si la base es 0. */
export const porcentaje = (parte: number, base: number): number | null => (base === 0 ? null : Math.round((parte / base) * 1000) / 10);

/** Presupuesto con la tolerancia, redondeado al peso. */
export const conTolerancia = (presupuesto: number, toleranciaPct: number) => Math.round(presupuesto * (1 + toleranciaPct / 100));

/** disponible = presupuesto × (1 + tolerancia) − real − compromisos (en pesos). */
export function disponible(d: { presupuesto: number; toleranciaPct: number; real: number; compromisos: number }): number {
  return conTolerancia(d.presupuesto, d.toleranciaPct) - d.real - d.compromisos;
}

/** Celdas agrupadas en filas de 12 meses por (cuenta, centro), en el orden en que aparecen. */
export function aFilas(celdas: Celda[]): FilaMeses[] {
  const filas = new Map<string, FilaMeses>();
  for (const c of celdas) {
    const k = llave(c.cuentaId, c.centroCostoId);
    let f = filas.get(k);
    if (!f) filas.set(k, (f = { cuentaId: c.cuentaId, centroCostoId: c.centroCostoId, meses: cerosMeses() }));
    f.meses[c.mes - 1] += c.monto;
  }
  return [...filas.values()];
}

/* ------------------------------------------------------------------ disponibilidad y control */

/** Lo necesario para controlar contra la versión vigente: sus líneas, el real y los compromisos del año. */
export interface BaseControl {
  toleranciaPct: number;
  /** Líneas del presupuesto (una celda por cuenta, centro y mes; una fila tiene sus 12 meses aunque valgan 0). */
  presupuesto: Celda[];
  real: Celda[];
  compromisos: Celda[];
}

export interface Disponibilidad {
  ambito: Ambito;
  /** Centro de la línea que controla (null en el ámbito de toda la empresa). */
  centroCostoId: string | null;
  presupuesto: number;
  presupuestoConTolerancia: number;
  real: number;
  compromisos: number;
  disponible: number;
}

/**
 * Qué línea del presupuesto controla una cuenta en un centro: la del centro si el presupuesto tiene una; si no, la de
 * toda la empresa (centro NULL); si tampoco, ninguna (la cuenta no se controla).
 */
export function ambitoDe(presupuesto: Celda[], cuentaId: string, centroCostoId: string | null): { ambito: Ambito; centroCostoId: string | null } | null {
  if (centroCostoId && presupuesto.some((c) => c.cuentaId === cuentaId && c.centroCostoId === centroCostoId)) return { ambito: 'centro', centroCostoId };
  if (presupuesto.some((c) => c.cuentaId === cuentaId && c.centroCostoId === null)) return { ambito: 'empresa', centroCostoId: null };
  return null;
}

/**
 * Disponible de una cuenta, un centro y un mes. Con la línea del centro, el real y los compromisos son los de ese
 * centro; con el respaldo de la línea de toda la empresa, son también los de toda la empresa. null: sin línea.
 */
export function disponibilidad(base: BaseControl, cuentaId: string, centroCostoId: string | null, mes: number): Disponibilidad | null {
  const a = ambitoDe(base.presupuesto, cuentaId, centroCostoId);
  if (!a) return null;
  const enAmbito = (c: Celda) => c.cuentaId === cuentaId && c.mes === mes && (a.ambito === 'empresa' || c.centroCostoId === a.centroCostoId);
  const presupuesto = suma(base.presupuesto.filter((c) => c.cuentaId === cuentaId && c.mes === mes && c.centroCostoId === a.centroCostoId).map((c) => c.monto));
  const real = suma(base.real.filter(enAmbito).map((c) => c.monto));
  const compromisos = suma(base.compromisos.filter(enAmbito).map((c) => c.monto));
  return {
    ...a, presupuesto, presupuestoConTolerancia: conTolerancia(presupuesto, base.toleranciaPct), real, compromisos,
    disponible: disponible({ presupuesto, toleranciaPct: base.toleranciaPct, real, compromisos }),
  };
}

export interface ResultadoControl {
  excede: boolean;
  detalle: (Disponibilidad & { cuentaId: string; mes: number; monto: number; exceso: number; excede: boolean })[];
  /** Cuentas sin línea en el presupuesto: pasan sin control. */
  sinPresupuesto: string[];
}

/**
 * Control de una orden: agrupa sus montos por cuenta, centro y mes, y compara cada grupo con lo disponible (sin contar
 * la propia orden en los compromisos). Una cuenta sin línea en el presupuesto, ni del centro ni de toda la empresa, no
 * se controla: comprar algo no presupuestado pasa sin control.
 */
export function controlarOrden(base: BaseControl, montos: Celda[]): ResultadoControl {
  const grupos = new Map<string, Celda>();
  for (const m of montos) {
    const k = `${llave(m.cuentaId, m.centroCostoId)}|${m.mes}`;
    const g = grupos.get(k);
    if (g) g.monto += m.monto;
    else grupos.set(k, { ...m });
  }
  const detalle: ResultadoControl['detalle'] = [];
  const sinPresupuesto = new Set<string>();
  for (const g of grupos.values()) {
    const monto = Math.round(g.monto);
    const d = disponibilidad(base, g.cuentaId, g.centroCostoId, g.mes);
    if (!d) {
      sinPresupuesto.add(g.cuentaId);
      continue;
    }
    const exceso = Math.max(0, monto - d.disponible);
    detalle.push({ ...d, cuentaId: g.cuentaId, mes: g.mes, monto, exceso, excede: monto > 0 && exceso > 0 });
  }
  return { excede: detalle.some((d) => d.excede), detalle, sinPresupuesto: [...sinPresupuesto] };
}

/* ------------------------------------------------------------------ semáforo */

/**
 * Semáforo de la ejecución acumulada. Gasto, costo y activo: hasta `atencionPct` % bien, más de eso y hasta 100 % atención, más de
 * 100 % mal (sin presupuesto y con real, mal). Ingreso, al revés: 100 % o más bien, desde `atencionPct` % atención, bajo eso mal
 * (sin presupuesto, bien).
 */
export function semaforo(tipo: TipoPresupuestable, presupuesto: number, real: number, atencionPct: number): Semaforo {
  const umbral = atencionPct / 100;
  if (tipo === 'ingreso') {
    if (presupuesto <= 0) return 'bien';
    const r = real / presupuesto;
    return r >= 1 ? 'bien' : r >= umbral ? 'atencion' : 'mal';
  }
  if (presupuesto <= 0) return real > 0 ? 'mal' : 'bien';
  const r = real / presupuesto;
  return r <= umbral ? 'bien' : r <= 1 ? 'atencion' : 'mal';
}

/** El semáforo en palabras: la web no depende solo del color. */
export function textoSemaforo(tipo: TipoPresupuestable, s: Semaforo): string {
  if (tipo === 'ingreso') return { bien: 'Cumple el presupuesto', atencion: 'Cerca de la meta', mal: 'Bajo el presupuesto' }[s];
  return { bien: 'Dentro del presupuesto', atencion: 'Cerca del límite', mal: 'Sobre el presupuesto' }[s];
}

/* ------------------------------------------------------------------ real contra presupuesto */

export interface CuentaInfo {
  id: string;
  codigo: string;
  nombre: string;
  tipo: TipoPresupuestable;
}

export interface FilaControlCalculada {
  cuentaId: string;
  tipo: TipoPresupuestable;
  centroCostoId: string | null;
  enPresupuesto: boolean;
  presupuestoMes: number;
  realMes: number;
  presupuestoAcumulado: number;
  realAcumulado: number;
  presupuestoAnual: number;
  realAnual: number;
  compromisos: number;
  disponibleAnual: number;
  variacion: number;
  variacionPct: number | null;
  ejecucionPct: number | null;
  semaforo: Semaforo;
  semaforoTexto: string;
  sobrePresupuestoMes: boolean;
}

export interface TotalControl {
  presupuestoMes: number;
  realMes: number;
  presupuestoAcumulado: number;
  realAcumulado: number;
  presupuestoAnual: number;
  variacion: number;
  variacionPct: number | null;
}

const totalVacio = (): TotalControl => ({ presupuestoMes: 0, realMes: 0, presupuestoAcumulado: 0, realAcumulado: 0, presupuestoAnual: 0, variacion: 0, variacionPct: null });

/** Arma una fila del real contra presupuesto desde sus 12 meses de presupuesto, real y compromisos. */
export function filaControl(d: {
  cuentaId: string; tipo: TipoPresupuestable; centroCostoId: string | null; enPresupuesto: boolean;
  presupuesto: number[]; real: number[]; compromisos: number; mes: number; toleranciaPct: number; atencionPct: number;
}): FilaControlCalculada {
  const acum = (xs: number[]) => suma(xs.slice(0, d.mes));
  const presupuestoAcumulado = acum(d.presupuesto), realAcumulado = acum(d.real);
  const presupuestoAnual = suma(d.presupuesto), realAnual = suma(d.real);
  const presupuestoMes = d.presupuesto[d.mes - 1], realMes = d.real[d.mes - 1];
  const s = semaforo(d.tipo, presupuestoAcumulado, realAcumulado, d.atencionPct);
  return {
    cuentaId: d.cuentaId, tipo: d.tipo, centroCostoId: d.centroCostoId, enPresupuesto: d.enPresupuesto,
    presupuestoMes, realMes, presupuestoAcumulado, realAcumulado, presupuestoAnual, realAnual, compromisos: d.compromisos,
    disponibleAnual: disponible({ presupuesto: presupuestoAnual, toleranciaPct: d.toleranciaPct, real: realAnual, compromisos: d.compromisos }),
    variacion: realAcumulado - presupuestoAcumulado,
    variacionPct: porcentaje(realAcumulado - presupuestoAcumulado, presupuestoAcumulado),
    ejecucionPct: porcentaje(realAcumulado, presupuestoAcumulado),
    semaforo: s,
    semaforoTexto: textoSemaforo(d.tipo, s),
    sobrePresupuestoMes: d.enPresupuesto && d.tipo !== 'ingreso' && realMes > conTolerancia(presupuestoMes, d.toleranciaPct),
  };
}

export interface ResultadoReal {
  filas: FilaControlCalculada[];
  totales: { ingresos: TotalControl; costos: TotalControl; gastos: TotalControl; activos: TotalControl; resultado: TotalControl };
  resumen: { gastoEjecutadoPct: number | null; compromisos: number; cuentasSobrePresupuesto: number };
}

/**
 * Real contra presupuesto por fila del presupuesto (cuenta, centro), al mes de corte `mes`.
 * - Una fila de un centro cuenta el real y los compromisos de ese centro; una de toda la empresa, los de toda la empresa.
 * - Con `centroCostoId`, solo las filas de ese centro, y el real y los compromisos (ya filtrados por quien llama) de ese centro.
 * - Las cuentas de resultados con real y sin ninguna fila aparecen con presupuesto 0 (enPresupuesto: false).
 * - Los totales toman el real de todas las cuentas de resultados del ámbito, estén o no presupuestadas, así el resultado
 *   real es el de la empresa (o del centro); el presupuesto, de las filas.
 */
export function realContraPresupuesto(d: {
  presupuesto: Celda[];
  real: Celda[];
  compromisos: Celda[];
  cuentas: Map<string, CuentaInfo>;
  mes: number;
  toleranciaPct: number;
  atencionPct: number;
  centroCostoId: string | null;
}): ResultadoReal {
  const filasPresupuesto = aFilas(d.presupuesto).filter((f) => d.cuentas.has(f.cuentaId) && (d.centroCostoId === null || f.centroCostoId === d.centroCostoId));
  const realPor = (cuentaId: string, centroCostoId: string | null, xs: Celda[]) => {
    const meses = cerosMeses();
    for (const c of xs) if (c.cuentaId === cuentaId && (centroCostoId === null || c.centroCostoId === centroCostoId)) meses[c.mes - 1] += c.monto;
    return meses;
  };
  const filas = filasPresupuesto.map((f) => {
    // Con filtro de centro, las filas son de ese centro; sin filtro, una fila de toda la empresa cuenta todos los centros.
    const ambito = f.centroCostoId;
    return filaControl({
      cuentaId: f.cuentaId, tipo: d.cuentas.get(f.cuentaId)!.tipo, centroCostoId: f.centroCostoId, enPresupuesto: true,
      presupuesto: f.meses, real: realPor(f.cuentaId, ambito, d.real), compromisos: suma(realPor(f.cuentaId, ambito, d.compromisos)),
      mes: d.mes, toleranciaPct: d.toleranciaPct, atencionPct: d.atencionPct,
    });
  });
  const presupuestadas = new Set(aFilas(d.presupuesto).map((f) => f.cuentaId));
  const sinFila = new Set(d.real.filter((c) => !presupuestadas.has(c.cuentaId) && TIPOS_RESULTADO.includes(d.cuentas.get(c.cuentaId)?.tipo as TipoPresupuestable)).map((c) => c.cuentaId));
  for (const cuentaId of sinFila) {
    const real = realPor(cuentaId, null, d.real);
    if (real.every((x) => x === 0)) continue;
    filas.push(filaControl({
      cuentaId, tipo: d.cuentas.get(cuentaId)!.tipo, centroCostoId: d.centroCostoId, enPresupuesto: false, presupuesto: cerosMeses(), real,
      compromisos: suma(realPor(cuentaId, null, d.compromisos)), mes: d.mes, toleranciaPct: d.toleranciaPct, atencionPct: d.atencionPct,
    }));
  }
  filas.sort((a, b) => {
    const ca = d.cuentas.get(a.cuentaId)!.codigo, cb = d.cuentas.get(b.cuentaId)!.codigo;
    return ca.localeCompare(cb, 'es', { numeric: true }) || (a.centroCostoId ?? '').localeCompare(b.centroCostoId ?? '');
  });

  // Totales por tipo: presupuesto desde las filas; real desde todas las cuentas del tipo.
  const porTipo: Record<TipoPresupuestable, TotalControl> = { ingreso: totalVacio(), costo: totalVacio(), gasto: totalVacio(), activo: totalVacio() };
  for (const f of filas) {
    const t = porTipo[f.tipo];
    t.presupuestoMes += f.presupuestoMes;
    t.presupuestoAcumulado += f.presupuestoAcumulado;
    t.presupuestoAnual += f.presupuestoAnual;
  }
  for (const f of filas) {
    // Activos: solo lo de las filas (las cuentas presupuestadas).
    if (f.tipo !== 'activo') continue;
    porTipo.activo.realAcumulado += f.realAcumulado;
    porTipo.activo.realMes += f.realMes;
  }
  for (const c of d.real) {
    const tipo = d.cuentas.get(c.cuentaId)?.tipo;
    if (!tipo || tipo === 'activo') continue;
    if (c.mes <= d.mes) porTipo[tipo].realAcumulado += c.monto;
    if (c.mes === d.mes) porTipo[tipo].realMes += c.monto;
  }
  const cerrar = (t: TotalControl): TotalControl => ({ ...t, variacion: t.realAcumulado - t.presupuestoAcumulado, variacionPct: porcentaje(t.realAcumulado - t.presupuestoAcumulado, t.presupuestoAcumulado) });
  const resultado = totalVacio();
  for (const k of ['presupuestoMes', 'realMes', 'presupuestoAcumulado', 'realAcumulado', 'presupuestoAnual'] as const) {
    resultado[k] = porTipo.ingreso[k] - porTipo.costo[k] - porTipo.gasto[k];
  }
  const gastoP = porTipo.costo.presupuestoAcumulado + porTipo.gasto.presupuestoAcumulado;
  const gastoR = porTipo.costo.realAcumulado + porTipo.gasto.realAcumulado;
  return {
    filas,
    totales: { ingresos: cerrar(porTipo.ingreso), costos: cerrar(porTipo.costo), gastos: cerrar(porTipo.gasto), activos: cerrar(porTipo.activo), resultado: cerrar(resultado) },
    resumen: {
      gastoEjecutadoPct: gastoP > 0 ? porcentaje(gastoR, gastoP) : null,
      compromisos: suma(filas.map((f) => f.compromisos)),
      cuentasSobrePresupuesto: filas.filter((f) => f.sobrePresupuestoMes).length,
    },
  };
}

/** Suma filas del real contra presupuesto (para agrupar por línea de los estados). */
export function sumarFilas(filas: FilaControlCalculada[], tipo: TipoPresupuestable, toleranciaPct: number, atencionPct: number): Omit<FilaControlCalculada, 'cuentaId' | 'centroCostoId'> {
  const s = (k: keyof FilaControlCalculada) => suma(filas.map((f) => f[k] as number));
  const presupuestoAcumulado = s('presupuestoAcumulado'), realAcumulado = s('realAcumulado');
  const presupuestoMes = s('presupuestoMes'), realMes = s('realMes');
  const presupuestoAnual = s('presupuestoAnual'), realAnual = s('realAnual'), compromisos = s('compromisos');
  const enPresupuesto = filas.some((f) => f.enPresupuesto);
  const sem = semaforo(tipo, presupuestoAcumulado, realAcumulado, atencionPct);
  return {
    tipo, enPresupuesto, presupuestoMes, realMes, presupuestoAcumulado, realAcumulado, presupuestoAnual, realAnual, compromisos,
    disponibleAnual: disponible({ presupuesto: presupuestoAnual, toleranciaPct, real: realAnual, compromisos }),
    variacion: realAcumulado - presupuestoAcumulado,
    variacionPct: porcentaje(realAcumulado - presupuestoAcumulado, presupuestoAcumulado),
    ejecucionPct: porcentaje(realAcumulado, presupuestoAcumulado),
    semaforo: sem,
    semaforoTexto: textoSemaforo(tipo, sem),
    sobrePresupuestoMes: enPresupuesto && tipo !== 'ingreso' && realMes > conTolerancia(presupuestoMes, toleranciaPct),
  };
}

/* ------------------------------------------------------------------ versiones */

/**
 * Versión nueva desde el real del año anterior (o desde otra versión): cada mes por (1 + ajustePct/100), redondeado al
 * peso. Un real negativo (por ejemplo, un gasto con más abonos que cargos) queda en 0, y las filas en cero se omiten.
 */
export function proyectar(filas: FilaMeses[], ajustePct: number): FilaMeses[] {
  const factor = 1 + ajustePct / 100;
  return filas
    .map((f) => ({ ...f, meses: f.meses.map((m) => Math.max(0, Math.round(m * factor))) }))
    .filter((f) => f.meses.some((m) => m > 0));
}

/* ------------------------------------------------------------------ texto pegado desde Excel */

export interface FilaTexto {
  linea: number;
  texto: string;
  codigoCuenta: string;
  /** Código o nombre del centro; null = toda la empresa. */
  centro: string | null;
  meses: number[];
}

export interface ResultadoTextoPresupuesto {
  validos: FilaTexto[];
  errores: { linea: number; texto: string; mensaje: string }[];
}

/**
 * Lee el texto pegado desde Excel: por línea `codigo_cuenta;centro_costo;m1;…;m12` (14 columnas) o
 * `codigo_cuenta;m1;…;m12` (13 columnas), separadas por punto y coma o tabulador. Los montos aceptan coma o punto
 * decimal y punto de miles, y se redondean al peso; una celda vacía es 0. Las líneas vacías se omiten y una fila de
 * títulos al comienzo se ignora. La cuenta y el centro se resuelven después, contra el plan de la empresa.
 */
export function parsearTextoPresupuesto(texto: string): ResultadoTextoPresupuesto {
  const validos: FilaTexto[] = [];
  const errores: ResultadoTextoPresupuesto['errores'] = [];
  texto.replace(/\r/g, '').split('\n').forEach((cruda, i) => {
    const linea = i + 1;
    const t = cruda.trim();
    if (!t) return;
    const corto = t.slice(0, 120);
    const partes = t.split(/[;\t]/).map((x) => x.trim());
    const codigo = partes[0] ?? '';
    if (!/^[0-9]+(\.[0-9]+)*$/.test(codigo)) {
      // Títulos: la primera fila con letras en la columna de la cuenta se ignora.
      if (!validos.length && !errores.length && /[a-záéíóúñ]/i.test(codigo)) return;
      errores.push({ linea, texto: corto, mensaje: 'El código de la cuenta no es válido: usa el código del plan, como 5.1.01.001' });
      return;
    }
    let centro: string | null;
    let celdas: string[];
    if (partes.length === MESES + 2) {
      centro = partes[1] || null;
      celdas = partes.slice(2);
    } else if (partes.length === MESES + 1) {
      centro = null;
      celdas = partes.slice(1);
    } else {
      errores.push({ linea, texto: corto, mensaje: `Se esperaban 13 o 14 columnas (cuenta, centro opcional y 12 meses) y hay ${partes.length}` });
      return;
    }
    const meses: number[] = [];
    for (const [j, celda] of celdas.entries()) {
      if (!celda) {
        meses.push(0);
        continue;
      }
      const n = leerNumero(celda);
      if (n === null || n < 0) {
        errores.push({ linea, texto: corto, mensaje: `El monto del mes ${j + 1} no es un número mayor o igual a 0` });
        return;
      }
      if (n >= 1e13) {
        errores.push({ linea, texto: corto, mensaje: `El monto del mes ${j + 1} es demasiado grande` });
        return;
      }
      meses.push(Math.round(n));
    }
    validos.push({ linea, texto: corto, codigoCuenta: codigo, centro, meses });
  });
  return { validos, errores };
}
