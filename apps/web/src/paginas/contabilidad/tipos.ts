/** Tipos y textos del módulo de contabilidad: plan de cuentas, asientos, libros y períodos. */

export type TipoCuenta = 'activo' | 'pasivo' | 'patrimonio' | 'ingreso' | 'costo' | 'gasto';
export type Libro = 'ambos' | 'ifrs' | 'tributario';
export type TipoAuxiliar = 'cliente' | 'proveedor' | 'banco';

export interface CuentaCorta {
  id: string;
  codigo: string;
  nombre: string;
}

export interface Cuenta extends CuentaCorta {
  tipo: TipoCuenta;
  padreId: string | null;
  nivel: number;
  imputable: boolean;
  exigeAuxiliar: TipoAuxiliar | null;
  exigeCentroCosto: boolean;
  activa: boolean;
  conMovimientos: boolean;
}

export interface CentroCosto {
  id: string;
  codigo: string;
  nombre: string;
  sucursalId: string | null;
  activo: boolean;
}

export interface ValorDimension {
  id: string;
  codigo: string;
  nombre: string;
  activo: boolean;
}

export interface Dimension {
  id: string;
  nombre: string;
  activa: boolean;
  valores: ValorDimension[];
}

export interface Periodo {
  anio: number;
  mes: number;
  estado: 'abierto' | 'cerrado';
  cerradoPor: string | null;
  cerradoEn: string | null;
  asientos: number;
}

export interface AsientoResumen {
  id: string;
  anio: number;
  numero: number;
  /** AAAA-MM-DD */
  fecha: string;
  tipo: string;
  origen: string | null;
  origenId: string | null;
  glosa: string;
  total: number;
  reversaDe: string | null;
  reversadoPor: string | null;
  vigente: boolean;
}

export interface LineaAsiento {
  linea: number;
  cuenta: CuentaCorta;
  debe: number;
  haber: number;
  libro: Libro;
  centroCosto: { id: string; codigo: string; nombre: string } | null;
  dimensiones: { dimension: string; valor: string }[];
  auxiliar: { tipo: string; id: string; nombre: string; rut: string | null } | null;
  glosa: string | null;
}

export interface Asiento extends AsientoResumen {
  creadoPor: string;
  creadoEn: string;
  lineas: LineaAsiento[];
  /** Ruta de la web al hecho de origen, p. ej. '/compras/<id>'. */
  enlace: { ruta: string; texto: string } | null;
}

export interface LineaNueva {
  cuentaId: string;
  debe: number;
  haber: number;
  libro?: Libro;
  centroCostoId?: string | null;
  dimensiones?: Record<string, string>;
  auxiliarTipo?: TipoAuxiliar | null;
  auxiliarId?: string | null;
  glosa?: string;
}

export interface ResumenContable {
  periodoActual: Periodo;
  ultimoAsiento: AsientoResumen | null;
  sinContabilizar: number;
  asientosMes: number;
}

export interface FilaDeterminacion {
  clave: string;
  descripcion: string;
  grupo: string;
  referencia: { tipo: 'categoria' | 'categoria_gasto'; id: string; nombre: string } | null;
  cuenta: CuentaCorta | null;
}

export interface Recurrente {
  id: string;
  glosa: string;
  diaMes: number;
  desde: string;
  hasta: string | null;
  proximo: string;
  activo: boolean;
  total: number;
}

export interface ResultadoRecontabilizar {
  creados: number;
  rehechos: number;
  omitidos: number;
  errores: { origen: string; origenId: string; mensaje: string }[];
}

export interface LibroDiario {
  asientos: Asiento[];
  totalDebe: number;
  totalHaber: number;
  truncado?: boolean;
}

export interface MovimientoMayor {
  asientoId: string;
  numero: number;
  fecha: string;
  glosa: string;
  debe: number;
  haber: number;
  saldo: number;
  auxiliar: string | null;
  tipo: string;
}

export interface LibroMayor {
  cuenta: Cuenta;
  saldoInicial: number;
  movimientos: MovimientoMayor[];
  totalDebe: number;
  totalHaber: number;
  saldoFinal: number;
}

export interface ColumnasBalance {
  debitos: number;
  creditos: number;
  deudor: number;
  acreedor: number;
  activo: number;
  pasivo: number;
  perdida: number;
  ganancia: number;
}

export interface Balance {
  filas: ({ cuenta: CuentaCorta & { tipo: TipoCuenta } } & ColumnasBalance)[];
  totales: ColumnasBalance;
  /** ganancia − pérdida */
  resultado: number;
  cuadra: boolean;
}

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export const TIPOS_CUENTA: { valor: TipoCuenta; texto: string }[] = [
  { valor: 'activo', texto: 'Activo' },
  { valor: 'pasivo', texto: 'Pasivo' },
  { valor: 'patrimonio', texto: 'Patrimonio' },
  { valor: 'ingreso', texto: 'Ingreso' },
  { valor: 'costo', texto: 'Costo' },
  { valor: 'gasto', texto: 'Gasto' },
];
export const nombreTipoCuenta = (t: string) => TIPOS_CUENTA.find((x) => x.valor === t)?.texto ?? t;

export const TIPOS_ASIENTO: Record<string, { texto: string; tono: Tono }> = {
  apertura: { texto: 'Apertura', tono: 'neutra' },
  automatico: { texto: 'Automático', tono: 'neutra' },
  manual: { texto: 'Manual', tono: 'neutra' },
  recurrente: { texto: 'Recurrente', tono: 'neutra' },
  reversa: { texto: 'Reversa', tono: 'practica' },
  ajuste: { texto: 'Ajuste', tono: 'neutra' },
  cierre: { texto: 'Cierre', tono: 'neutra' },
};
export const nombreTipoAsiento = (t: string) => TIPOS_ASIENTO[t]?.texto ?? t;

export const ORIGENES: Record<string, string> = {
  turno: 'Cierre de turno',
  venta: 'Venta',
  devolucion: 'Devolución',
  movimiento_caja: 'Movimiento de caja',
  movimiento_stock: 'Movimiento de stock',
  compra: 'Compra',
  recepcion: 'Recepción de mercadería',
  pago_proveedor: 'Pago a proveedor',
};
export const nombreOrigen = (o: string) => ORIGENES[o] ?? o;

export const AUXILIARES: Record<TipoAuxiliar, string> = { cliente: 'Cliente', proveedor: 'Proveedor', banco: 'Banco' };

export const LIBROS: { valor: Libro; texto: string }[] = [
  { valor: 'ambos', texto: 'Ambos libros' },
  { valor: 'ifrs', texto: 'Solo IFRS' },
  { valor: 'tributario', texto: 'Solo tributario' },
];

export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const nombrePeriodo = (anio: number, mes: number) => `${MESES[mes - 1] ?? mes} ${anio}`;

/** "N° 15/2026". */
export const numeroAsiento = (a: { numero: number; anio: number }) => `N° ${a.numero}/${a.anio}`;

/** Hoy en Chile, AAAA-MM-DD. */
export const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
export const inicioMes = (dia = hoy()) => `${dia.slice(0, 7)}-01`;
export const inicioAnio = (dia = hoy()) => `${dia.slice(0, 4)}-01-01`;

/** Resta meses a una fecha AAAA-MM-DD (el día se ajusta al último del mes si no existe). */
export function restarMeses(dia: string, meses: number): string {
  const [a, m, d] = dia.split('-').map(Number);
  const base = new Date(a, m - 1 - meses, 1);
  const ultimo = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  base.setDate(Math.min(d, ultimo));
  return base.toLocaleDateString('sv-SE');
}

/** Monto en pesos a partir de lo que escribe el usuario o trae una planilla: "1.234.567", "$ 1234", 1234.4. */
export function leerMonto(valor: unknown): number {
  if (typeof valor === 'number') return Number.isFinite(valor) ? Math.round(valor) : NaN;
  const texto = String(valor ?? '').trim();
  if (!texto) return 0;
  const limpio = texto.replace(/[$\s]/g, '').replace(/\./g, '').replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

/** Descarga una tabla como CSV con punto y coma (así la abre Excel en Chile) y BOM para los acentos. */
export function descargarCsv(nombre: string, filas: (string | number | null | undefined)[][]) {
  const celda = (v: string | number | null | undefined) => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const texto = filas.map((f) => f.map(celda).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿', texto], { type: 'text/csv;charset=utf-8' }));
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre.endsWith('.csv') ? nombre : `${nombre}.csv`;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
