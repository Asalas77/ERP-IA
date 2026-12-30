/** Tipos y textos del módulo de tesorería: bancos, cartolas, conciliación, cheques, rendiciones, financiamiento y nóminas. */
import type { Aprobacion } from '../aprobaciones/tipos';
import type { CuentaCorta } from '../contabilidad/tipos';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export type TipoCuentaTesoreria = 'banco' | 'caja_chica' | 'transbank' | 'inversion' | 'credito';

export const TIPOS_CUENTA_TESORERIA: { valor: TipoCuentaTesoreria; texto: string; ayuda: string }[] = [
  { valor: 'banco', texto: 'Cuenta bancaria', ayuda: 'Cuenta corriente o vista de la empresa' },
  { valor: 'caja_chica', texto: 'Caja chica', ayuda: 'Fondo fijo para gastos menores' },
  { valor: 'transbank', texto: 'Transbank', ayuda: 'Lo que Transbank debe abonar por ventas con tarjeta' },
  { valor: 'inversion', texto: 'Inversiones', ayuda: 'Depósitos a plazo y fondos mutuos' },
  { valor: 'credito', texto: 'Línea o crédito', ayuda: 'Préstamos bancarios' },
];
export const nombreTipoCuenta = (t: string) => TIPOS_CUENTA_TESORERIA.find((x) => x.valor === t)?.texto ?? t;

export const BANCOS: Record<string, string> = {
  bancoestado: 'BancoEstado',
  chile: 'Banco de Chile',
  santander: 'Santander',
  bci: 'BCI',
  scotiabank: 'Scotiabank',
  itau: 'Itaú',
  otro: 'Otro banco',
};
export const nombreBanco = (b: string | null) => (b ? BANCOS[b] ?? b : '');

export interface CuentaTesoreria {
  id: string;
  tipo: TipoCuentaTesoreria;
  nombre: string;
  banco: string | null;
  numero: string | null;
  cuenta: CuentaCorta;
  sucursalId: string | null;
  montoFondo: number | null;
  /** Caja chica: fondo menos gastos rendidos sin reponer. */
  disponible: number | null;
  /** Saldo en pesos (en una cuenta en moneda extranjera, su valor registrado en la contabilidad). */
  saldoContable: number;
  /** Moneda de la cuenta (C7.1): CLP por defecto; USD o EUR solo para bancos. */
  moneda?: 'CLP' | 'USD' | 'EUR';
  /** Saldo en la moneda de la cuenta (null en CLP). */
  saldoOrigen?: number | null;
  saldoCartola: number | null;
  pendientes: number;
  activa: boolean;
}

export type EstadoMovimiento = 'pendiente' | 'propuesto' | 'conciliado' | 'ignorado';

export const ESTADOS_MOVIMIENTO: Record<EstadoMovimiento, { texto: string; tono: Tono }> = {
  pendiente: { texto: 'Pendiente', tono: 'neutra' },
  propuesto: { texto: 'Propuesto', tono: 'practica' },
  conciliado: { texto: 'Conciliado', tono: 'exito' },
  ignorado: { texto: 'Ignorado', tono: 'neutra' },
};

export const REGLAS_CALCE: Record<string, string> = {
  exacta: 'Mismo monto',
  transbank: 'Abono de Transbank',
  rut_en_glosa: 'RUT en la glosa',
  cheque: 'Cheque',
  deposito: 'Depósito',
  regla: 'Regla aprendida',
  manual: 'Manual',
};

export const TIPOS_REFERENCIA: Record<string, string> = {
  pago_proveedor: 'Pago a proveedor',
  cobro: 'Cobro a cliente',
  deposito_cheque: 'Depósito de cheque',
  movimiento_caja: 'Depósito de efectivo',
  transbank: 'Ventas con tarjeta',
  reembolso_anticipo: 'Reembolso del SII',
  anticipo_cliente_devuelto: 'Anticipo devuelto a un cliente',
  anticipo_proveedor_devuelto: 'Anticipo devuelto por un proveedor',
  propina: 'Propinas',
  pago_f29: 'Pago del F29',
  pago_sueldos: 'Pago de sueldos',
  asiento: 'Asiento',
  regla: 'Regla',
};

export interface Conciliacion {
  id: string;
  regla: string;
  confianza: number;
  estado: 'propuesta' | 'confirmada' | 'descartada';
  referencia: { tipo: string; id: string | null; texto: string };
  asientoId: string | null;
}

export interface Movimiento {
  id: string;
  fecha: string;
  glosa: string;
  documento: string | null;
  monto: number;
  /** En una cuenta en moneda extranjera: el monto en esa moneda (con signo) y su tipo de cambio. */
  montoOrigen?: number | null;
  tipoCambio?: number | null;
  saldo: number | null;
  estado: EstadoMovimiento;
  conciliacion: Conciliacion | null;
}

export interface PaginaMovimientos {
  datos: Movimiento[];
  siguiente: string | null;
}

export interface Candidato {
  tipo: string;
  id: string;
  fecha: string;
  monto: number;
  texto: string;
}

export interface ResultadoCartola {
  formato: string;
  filas: number;
  nuevas: number;
  repetidas: number;
  ignoradas: { fila: number; motivo: string }[];
  importacionId: string;
  propuestas: number;
}

export interface InformeConciliacion {
  hasta: string;
  saldoCartola: number;
  saldoContable: number;
  bancoNoConciliado: Movimiento[];
  libroNoConciliado: Candidato[];
  diferencia: number;
}

export interface SemanaFlujo {
  desde: string;
  hasta: string;
  cobros: number;
  vencidoPorCobrar: number;
  pagos: number;
  cuotas: number;
  inversiones: number;
  crm: number;
  neto: number;
  saldo: number;
}

export interface Flujo {
  saldoInicial: number;
  semanas: SemanaFlujo[];
  /** Monedas convertidas al tipo de cambio vigente (C7.1). */
  conversiones?: { moneda: 'USD' | 'EUR' | 'CLF'; valor: number; fecha: string }[];
  advertencias?: string[];
}

export type EstadoCheque = 'en_cartera' | 'depositado' | 'cobrado' | 'protestado' | 'anulado';

export const ESTADOS_CHEQUE: Record<EstadoCheque, { texto: string; tono: Tono }> = {
  en_cartera: { texto: 'En cartera', tono: 'practica' },
  depositado: { texto: 'Depositado', tono: 'neutra' },
  cobrado: { texto: 'Cobrado', tono: 'exito' },
  protestado: { texto: 'Protestado', tono: 'peligro' },
  anulado: { texto: 'Anulado', tono: 'neutra' },
};

export interface Cheque {
  id: string;
  tipo: 'recibido' | 'girado';
  banco: string | null;
  numero: string | null;
  libradorRut: string | null;
  libradorNombre: string | null;
  fechaEmision: string | null;
  fechaCobro: string | null;
  monto: number;
  estado: EstadoCheque;
  /** De un cheque protestado: lo que falta regularizar. Solo viene en la ficha del cliente. */
  pendiente?: number;
  cobroId: string | null;
  pagoProveedorId: string | null;
  cuentaTesoreriaId: string | null;
  /** Cliente (recibido) o proveedor (girado), cuando la API lo trae. */
  contraparte?: { id: string; nombre: string } | null;
}

export type TipoRendicion = 'fondo_por_rendir' | 'caja_chica';

export const TIPOS_RENDICION: Record<TipoRendicion, string> = {
  fondo_por_rendir: 'Fondo por rendir',
  caja_chica: 'Caja chica',
};

export const ESTADOS_RENDICION: Record<string, { texto: string; tono: Tono }> = {
  abierta: { texto: 'Abierta', tono: 'practica' },
  rendida: { texto: 'Rendida', tono: 'neutra' },
  cerrada: { texto: 'Cerrada', tono: 'exito' },
};

export const DOCUMENTOS_GASTO: Record<string, string> = {
  factura: 'Factura',
  boleta: 'Boleta',
  sin_documento: 'Sin documento',
};

export interface Rendicion {
  id: string;
  numero: number;
  tipo: TipoRendicion;
  responsableNombre: string | null;
  cuentaTesoreria: { id: string; nombre: string } | null;
  montoEntregado: number;
  totalGastos: number;
  estado: 'abierta' | 'rendida' | 'cerrada';
  creadaEn: string;
  cerradaEn: string | null;
}

export interface GastoRendicion {
  id: string;
  fecha: string;
  descripcion: string;
  categoria: { id: string; nombre: string } | null;
  tipoDocumento: 'boleta' | 'factura' | 'sin_documento';
  folio: string | null;
  rutEmisor: string | null;
  neto: number;
  iva: number;
  total: number;
  centroCosto: { id: string; nombre: string } | null;
}

export interface RendicionDetalle extends Rendicion {
  gastos: GastoRendicion[];
  /** Asientos generados al rendir y al cerrar, si la API los informa. */
  asientos?: { id: string; texto: string }[];
}

export interface Cuota {
  numero: number;
  vencimiento: string;
  /** En pesos: estimados al tipo de cambio inicial si no está pagada; reales si lo está. */
  capital: number;
  interes: number;
  cuota: number;
  pagadaEn: string | null;
  pagoAsientoId: string | null;
  /** Créditos en UF o dólares (C7.1): montos en la moneda del crédito. */
  capitalOrigen?: number | null;
  interesOrigen?: number | null;
  cuotaOrigen?: number | null;
  /** Tipo de cambio del pago (null si no está pagada o es en pesos). */
  tipoCambio?: number | null;
  /** Reajuste o diferencia de cambio del capital al pagar (positivo = pérdida). */
  reajuste?: number;
}

export type MonedaCredito = 'CLP' | 'CLF' | 'USD';

export interface Credito {
  id: string;
  cuentaTesoreria: { id: string; nombre: string } | null;
  banco: string | null;
  numero: string | null;
  capital: number;
  tasaMensual: number;
  cuotas: number;
  fechaInicio: string;
  diaPago: number;
  estado: 'vigente' | 'pagado' | 'anulado';
  /** En pesos: valor registrado, con los ajustes mensuales. */
  saldoCapital?: number;
  cuotasPagadas?: number;
  moneda?: MonedaCredito;
  capitalOrigen?: number | null;
  /** Al desembolso. */
  tipoCambio?: number | null;
  saldoCapitalOrigen?: number | null;
}

/** POST /tesoreria/traspasos: respuesta (y cada elemento de GET /tesoreria/traspasos). */
export interface Traspaso {
  id: string;
  fecha: string;
  glosa: string;
  salida: { cuentaId: string; nombre: string; moneda: string; monto: number; pesos: number; tipoCambio: number | null };
  entrada: { cuentaId: string; nombre: string; moneda: string; monto: number; pesos: number; tipoCambio: number | null };
  /** Pesos de entrada − pesos de salida: positivo = ganancia, negativo = pérdida. */
  diferenciaCambio: number;
  asientoId: string | null;
}

/** El detalle trae la tabla de cuotas; se acepta en `cuotas` (arreglo) o en `tablaCuotas`. */
export interface CreditoDetalle extends Omit<Credito, 'cuotas'> {
  cuotas: number | Cuota[];
  tablaCuotas?: Cuota[];
}

export const tablaDe = (c: CreditoDetalle): Cuota[] => (Array.isArray(c.cuotas) ? c.cuotas : c.tablaCuotas ?? []);

export const ESTADOS_FINANCIAMIENTO: Record<string, { texto: string; tono: Tono }> = {
  vigente: { texto: 'Vigente', tono: 'practica' },
  pagado: { texto: 'Pagado', tono: 'exito' },
  rescatada: { texto: 'Rescatada', tono: 'exito' },
  anulado: { texto: 'Anulado', tono: 'neutra' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export const TIPOS_INVERSION: Record<string, string> = {
  deposito_plazo: 'Depósito a plazo',
  fondo_mutuo: 'Fondo mutuo',
};

export interface Inversion {
  id: string;
  cuentaTesoreria: { id: string; nombre: string } | null;
  tipo: 'deposito_plazo' | 'fondo_mutuo';
  institucion: string;
  monto: number;
  tasaPeriodo: number | null;
  fechaInicio: string;
  fechaVencimiento: string | null;
  montoAlVencer: number | null;
  estado: 'vigente' | 'rescatada' | 'anulada';
}

export const ESTADOS_NOMINA: Record<string, { texto: string; tono: Tono }> = {
  borrador: { texto: 'Borrador', tono: 'practica' },
  aprobada: { texto: 'Aprobada', tono: 'exito' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export interface Nomina {
  id: string;
  numero: number;
  cuentaTesoreria: { id: string; nombre: string } | null;
  estado: 'borrador' | 'aprobada' | 'anulada';
  total: number;
  creadaPor: string | null;
  creadaEn: string;
  aprobadaPor: string | null;
  aprobadaEn: string | null;
}

export interface LineaNomina {
  compraId: string;
  compra: { tipo: string; folio: number | null; fechaVencimiento: string | null } | null;
  proveedor: { id: string; rut: string; razonSocial: string };
  monto: number;
  pagoProveedorId: string | null;
  /** Le faltan banco, tipo o número de cuenta: el archivo sale incompleto para ese proveedor. */
  sinDatosBancarios: boolean;
}

export interface NominaDetalle extends Nomina {
  /** La solicitud de aprobación, si calzó con una regla: mientras espera sigue en borrador y no hay pagos. */
  aprobacion?: Aprobacion | null;
  lineas: LineaNomina[];
}
