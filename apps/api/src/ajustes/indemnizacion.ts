import { diasEntre } from '../comun/fechas';

/**
 * Indemnización por años de servicio (NIC 19; NIIF para las pymes sección 28). Es puro: unidad de crédito proyectada
 * simplificada. Por validar con el contador. Para cada trabajador vigente a la fecha:
 * - s = años de servicio a la fecha (con fracción);
 * - n = años esperados hasta el pago = mín(100 / rotación, años hasta la edad de retiro si se conoce la fecha de nacimiento);
 * - remuneración proyectada = mín(remuneración, tope en UF × UF de la fecha) × (1 + crecimiento)^n;
 * - beneficio atribuido = remuneración proyectada × mín(s, tope de años);
 * - obligación = beneficio × probabilidad / (1 + tasa)^n.
 */

export interface SupuestosIndemnizacion {
  vigenteDesde: string | null;
  tasaDescuento: number;
  rotacion: number;
  crecimientoSalarial: number;
  edadRetiro: number;
  porDefecto: boolean;
}

export const SUPUESTOS_POR_DEFECTO: SupuestosIndemnizacion = { vigenteDesde: null, tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: true };
export const AVISO_SUPUESTOS_DEFECTO = 'Supuestos por defecto (tasa 5 %, rotación 10 %, crecimiento salarial 2 %, retiro a los 65 años): valídalos con tu contador';

export interface TrabajadorIndemnizacion {
  id: string;
  nombre: string;
  fechaIngreso: string;
  fechaNacimiento: string | null;
  remuneracion: number;
  tipo: 'todo_evento' | 'legal';
  probabilidad: number;
  topeAnios: number | null;
  topeUf: number | null;
  fechaRetiro: string | null;
}

export interface CalculoIndemnizacion {
  aniosServicio: number;
  aniosHastaPago: number;
  remuneracionTopada: number;
  remuneracionProyectada: number;
  beneficioAtribuido: number;
  obligacion: number;
}

const DIAS_ANIO = 365.25;
const dos = (x: number) => Math.round(x * 100) / 100;

/** Los supuestos vigentes a una fecha: el último con `vigenteDesde` hasta esa fecha, o los por defecto. */
export function supuestosVigentes(historial: SupuestosIndemnizacion[], fecha: string): SupuestosIndemnizacion {
  let elegido: SupuestosIndemnizacion | null = null;
  for (const s of historial) if (s.vigenteDesde && s.vigenteDesde <= fecha && (!elegido || s.vigenteDesde >= elegido.vigenteDesde!)) elegido = s;
  return elegido ?? SUPUESTOS_POR_DEFECTO;
}

/** Vigente a la fecha: ya ingresó y no se ha retirado (desde el mes de su retiro sale del cálculo). */
export const vigenteAl = (t: Pick<TrabajadorIndemnizacion, 'fechaIngreso' | 'fechaRetiro'>, fecha: string) =>
  t.fechaIngreso <= fecha && (!t.fechaRetiro || t.fechaRetiro.slice(0, 7) > fecha.slice(0, 7));

/** Cálculo de un trabajador a la fecha; null si no está vigente. `uf`: valor de la UF (null: sin tope en UF). */
export function calcularTrabajador(t: TrabajadorIndemnizacion, s: SupuestosIndemnizacion, fecha: string, uf: number | null): CalculoIndemnizacion | null {
  if (!vigenteAl(t, fecha)) return null;
  const servicio = Math.max(0, diasEntre(t.fechaIngreso, fecha)) / DIAS_ANIO;
  let n = 100 / s.rotacion;
  if (t.fechaNacimiento) n = Math.min(n, Math.max(0, s.edadRetiro - diasEntre(t.fechaNacimiento, fecha) / DIAS_ANIO));
  const topada = uf !== null && t.topeUf !== null ? Math.min(t.remuneracion, Math.round(t.topeUf * uf)) : t.remuneracion;
  const proyectada = Math.round(topada * (1 + s.crecimientoSalarial / 100) ** n);
  const anios = t.topeAnios === null ? servicio : Math.min(servicio, t.topeAnios);
  const beneficio = Math.round(proyectada * anios);
  const probabilidad = t.tipo === 'todo_evento' ? 100 : t.probabilidad;
  const obligacion = Math.round((beneficio * probabilidad) / 100 / (1 + s.tasaDescuento / 100) ** n);
  return { aniosServicio: dos(servicio), aniosHastaPago: dos(n), remuneracionTopada: topada, remuneracionProyectada: proyectada, beneficioAtribuido: beneficio, obligacion };
}

export function calcularIndemnizacion(trabajadores: TrabajadorIndemnizacion[], s: SupuestosIndemnizacion, fecha: string, uf: number | null) {
  const calculos = trabajadores.map((t) => ({ trabajador: t, calculo: calcularTrabajador(t, s, fecha, uf) }));
  return { calculos, total: calculos.reduce((x, c) => x + (c.calculo?.obligacion ?? 0), 0) };
}

/**
 * Reparte el ajuste del mes: la provisión objetivo menos su saldo IFRS. La parte por cambio de supuestos (obligación con
 * los supuestos nuevos menos con los del mes anterior) es la ganancia o pérdida actuarial; si aún no había provisión
 * (reconocimiento inicial) no hay remedición y todo va a gasto.
 */
export function repartirIndemnizacion(o: { obligacion: number; obligacionSupuestosAnteriores: number; saldoAnterior: number; cambioSupuestos: boolean }) {
  const ajuste = o.obligacion - o.saldoAnterior;
  const actuarial = o.cambioSupuestos && o.saldoAnterior !== 0 ? o.obligacion - o.obligacionSupuestosAnteriores : 0;
  return { ajuste, actuarial, gasto: ajuste - actuarial };
}
