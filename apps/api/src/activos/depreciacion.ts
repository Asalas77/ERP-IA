/**
 * Cálculo de la depreciación de un activo fijo. Es puro: recibe el activo con sus componentes, el período y lo ya
 * depreciado, y devuelve el monto de cada componente (libro IFRS) y el del activo completo (libro tributario).
 *
 * Método lineal y mensual:
 * - Empieza el mes siguiente al del alta, en los dos libros. La depreciación instantánea (régimen Pro Pyme) va entera
 *   el mismo mes del alta, solo en el libro tributario.
 * - IFRS, por componente: (valor − residual) / vida útil financiera en meses.
 * - Tributario, por el activo completo: valor / vida útil tributaria en meses. La acelerada usa un tercio de la vida
 *   tributaria (redondeado hacia abajo y con un mínimo de 12 meses).
 * - Cada cuota se redondea a pesos; la última ajusta para que el total sea exactamente valor − residual, y nunca se
 *   deprecia más que eso.
 * - Convención de bajas: el activo no se deprecia en el mes de su baja ni después (el mes de la baja no lleva cuota).
 *   Es la convención más simple y conservadora; debe validarla un contador.
 * - Hito C9.3: desde el mes siguiente a la última revisión vigente del activo (deterioro, reversión, revaluación o vida
 *   útil), la cuota IFRS de cada componente es (valor nuevo − residual) / meses restantes de esa revisión: un cambio de
 *   estimación prospectivo. Antes de la primera revisión todo sigue igual. La tributaria nunca cambia.
 */

export type MetodoTributario = 'normal' | 'acelerada' | 'instantanea';

export interface ComponenteDepreciable {
  id: string;
  valor: number;
  vidaUtilMeses: number;
  valorResidual: number;
}

/** La última revisión vigente de un activo, desde la que se deprecia en el libro IFRS (hito C9.3). */
export interface RevisionDepreciacion {
  /** AAAA-MM de la revisión: desde el mes siguiente se deprecia con estos valores. */
  periodo: string;
  componentes: {
    id: string;
    valorNuevo: number;
    mesesRestantes: number;
    valorResidual: number;
    /** Depreciación IFRS del componente hasta el mes de la revisión, incluido. */
    depreciadoAntes: number;
  }[];
}

export interface ActivoDepreciable {
  fechaAlta: string;
  /** AAAA-MM-DD, o null si sigue en uso. */
  fechaBaja: string | null;
  valor: number;
  vidaTributariaMeses: number;
  metodoTributario: MetodoTributario;
  componentes: ComponenteDepreciable[];
  /** Hito C9.3: la última revisión vigente, si tiene. */
  revision?: RevisionDepreciacion | null;
}

export interface YaDepreciado {
  /** Por id de componente. */
  ifrs: Record<string, number>;
  tributario: number;
}

export interface CuotaDepreciacion {
  ifrs: { componenteId: string; monto: number }[];
  tributario: number;
}

/** Número de mes absoluto de un AAAA-MM o AAAA-MM-DD (para restar períodos). */
export const mesAbsoluto = (fecha: string) => Number(fecha.slice(0, 4)) * 12 + Number(fecha.slice(5, 7)) - 1;

/** AAAA-MM de un número de mes absoluto. */
export const periodoDe = (mes: number) => `${Math.floor(mes / 12)}-${String((mes % 12) + 1).padStart(2, '0')}`;

/** Último día del período AAAA-MM. */
export function finDeMes(periodo: string): string {
  const anio = Number(periodo.slice(0, 4));
  const mes = Number(periodo.slice(5, 7));
  return `${periodo}-${String(new Date(Date.UTC(anio, mes, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** Vida tributaria en meses según el método (la instantánea no tiene vida: va entera el mes del alta). */
export function vidaTributaria(vidaNormalMeses: number, metodo: MetodoTributario): number {
  if (metodo === 'acelerada') return Math.max(12, Math.floor(vidaNormalMeses / 3));
  if (metodo === 'instantanea') return 1;
  return vidaNormalMeses;
}

/**
 * Cuota lineal del mes `n` (1 = el primer mes que deprecia) de una base con su vida útil: la cuota redondeada, o lo
 * que falta si es la última (o una posterior), sin pasar nunca de la base.
 */
function cuota(base: number, vida: number, n: number, ya: number): number {
  const pendiente = base - ya;
  if (n < 1 || pendiente <= 0 || vida < 1) return 0;
  if (n >= vida) return pendiente;
  return Math.min(Math.round(base / vida), pendiente);
}

/** Lo que se deprecia en el período AAAA-MM, por componente (IFRS) y por el activo completo (tributario). */
export function depreciacionDelPeriodo(activo: ActivoDepreciable, periodo: string, ya: YaDepreciado): CuotaDepreciacion {
  const mes = mesAbsoluto(periodo);
  const alta = mesAbsoluto(activo.fechaAlta);
  const enUso = activo.fechaBaja === null || mes < mesAbsoluto(activo.fechaBaja);
  const revision = activo.revision && mes > mesAbsoluto(activo.revision.periodo) ? activo.revision : null;
  const ifrs = activo.componentes.map((c) => {
    const r = revision?.componentes.find((x) => x.id === c.id);
    if (!enUso) return { componenteId: c.id, monto: 0 };
    if (r) {
      const n = mes - mesAbsoluto(revision!.periodo);
      return { componenteId: c.id, monto: cuota(Math.max(0, r.valorNuevo - r.valorResidual), r.mesesRestantes, n, (ya.ifrs[c.id] ?? 0) - r.depreciadoAntes) };
    }
    return { componenteId: c.id, monto: cuota(Math.max(0, c.valor - c.valorResidual), c.vidaUtilMeses, mes - alta, ya.ifrs[c.id] ?? 0) };
  });
  let tributario = 0;
  if (enUso) {
    // La instantánea deprecia todo el mes del alta (n = 1 con vida 1); las demás, desde el mes siguiente.
    const n = activo.metodoTributario === 'instantanea' ? mes - alta + 1 : mes - alta;
    tributario = cuota(activo.valor, vidaTributaria(activo.vidaTributariaMeses, activo.metodoTributario), n, ya.tributario);
  }
  return { ifrs, tributario };
}

export interface FilaTabla {
  periodo: string;
  ifrs: number;
  tributario: number;
  acumuladoIfrs: number;
  acumuladoTributario: number;
  /** true si el mes aún no tiene su depreciación generada. */
  proyeccion: boolean;
}

/**
 * Tabla de depreciación del activo, mes a mes desde el primer mes que deprecia hasta que termina en los dos libros (o
 * hasta su baja). Los meses ya generados usan los montos guardados; los demás son proyección.
 */
export function tablaDepreciacion(
  activo: ActivoDepreciable,
  generados: Map<string, { ifrs: Record<string, number>; tributario: number }>,
  limiteMeses = 1200,
): FilaTabla[] {
  const filas: FilaTabla[] = [];
  const alta = mesAbsoluto(activo.fechaAlta);
  const ya: YaDepreciado = { ifrs: {}, tributario: 0 };
  // Con una revisión, lo depreciable es lo ya depreciado hasta ella más lo que queda desde su valor nuevo.
  const baseIfrs = activo.componentes.reduce((t, c) => {
    const r = activo.revision?.componentes.find((x) => x.id === c.id);
    return t + (r ? r.depreciadoAntes + Math.max(0, r.valorNuevo - r.valorResidual) : Math.max(0, c.valor - c.valorResidual));
  }, 0);
  let acumuladoIfrs = 0;
  for (let mes = alta; mes <= alta + limiteMeses; mes++) {
    const periodo = periodoDe(mes);
    if (activo.fechaBaja && mes >= mesAbsoluto(activo.fechaBaja)) break;
    const real = generados.get(periodo);
    let porComponente: Record<string, number>;
    let tributario: number;
    if (real) {
      porComponente = real.ifrs;
      tributario = real.tributario;
    } else {
      const c = depreciacionDelPeriodo(activo, periodo, ya);
      porComponente = Object.fromEntries(c.ifrs.map((x) => [x.componenteId, x.monto]));
      tributario = c.tributario;
    }
    const ifrs = Object.values(porComponente).reduce((t, m) => t + m, 0);
    for (const [id, m] of Object.entries(porComponente)) ya.ifrs[id] = (ya.ifrs[id] ?? 0) + m;
    ya.tributario += tributario;
    acumuladoIfrs += ifrs;
    if (ifrs || tributario) {
      filas.push({ periodo, ifrs, tributario, acumuladoIfrs, acumuladoTributario: ya.tributario, proyeccion: !real });
    }
    if (acumuladoIfrs >= baseIfrs && ya.tributario >= activo.valor && mes > alta) break;
  }
  return filas;
}
