/** Tipos y textos del módulo de cobranza: cuentas por cobrar, cobros, castigos, factoring e intereses por mora. */
import type { UsoAnticipo } from '../../componentes/Anticipos';
import type { CodigoMoneda } from '../../formato';
import type { Cheque } from '../tesoreria/tipos';

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export type TramoCobranza = 'al_dia' | '1_30' | '31_60' | '61_90' | 'mas_90';

export const TRAMOS_COBRANZA: { clave: TramoCobranza; texto: string }[] = [
  { clave: 'al_dia', texto: 'Al día' },
  { clave: '1_30', texto: '1 a 30 días' },
  { clave: '31_60', texto: '31 a 60' },
  { clave: '61_90', texto: '61 a 90' },
  { clave: 'mas_90', texto: 'Más de 90' },
];

export interface ClienteCredito {
  id: string;
  /** null en los clientes extranjeros (C7.2). */
  rut: string | null;
  razonSocial: string;
  bloqueado: boolean;
  limiteCredito: number;
  diasCredito?: number;
  motivoBloqueo?: string | null;
}

export interface Antiguedad {
  al: string;
  tramos: TramoCobranza[];
  clientes: { cliente: ClienteCredito; tramos: Record<TramoCobranza, number>; total: number; /** Anticipos sin usar: no se restan del total. */ saldoAFavor: number }[];
  totales: Record<TramoCobranza, number> & { total?: number; saldoAFavor: number };
}

export type EstadoCobro = 'pendiente' | 'pagada' | 'castigada' | 'cedida';

export const ESTADOS_COBRO: Record<EstadoCobro, { texto: string; tono: Tono }> = {
  pendiente: { texto: 'Por cobrar', tono: 'practica' },
  pagada: { texto: 'Pagada', tono: 'exito' },
  castigada: { texto: 'Castigada', tono: 'peligro' },
  cedida: { texto: 'Cedida', tono: 'neutra' },
};

export interface VentaCredito {
  id: string;
  numero: number;
  folio: number | null;
  fecha: string;
  vencimiento: string | null;
  total: number;
  saldo: number;
  estadoCobro: EstadoCobro;
  diasAtraso: number;
  /** Cesión a factoring vigente, si la API la informa (para marcarla pagada por el deudor). */
  cesion?: { id: string; factoringNombre: string; conResponsabilidad: boolean; estado: string } | null;
  cliente?: { id: string; rut: string | null; razonSocial: string };
  /** Moneda de la venta (C7.2: facturas de exportación en USD o EUR). Sin informar o CLP: en pesos. */
  moneda?: CodigoMoneda;
  tipoCambio?: number | null;
  totalOrigen?: number | null;
  /** Saldo en la moneda de origen; `saldo` es su equivalente en pesos al tipo del documento. */
  saldoOrigen?: number | null;
  tipoDocumento?: string;
}

export type MedioCobro = 'transferencia' | 'cheque' | 'efectivo' | 'tarjeta' | 'compensacion';

export const MEDIOS_COBRO: Record<MedioCobro, string> = {
  transferencia: 'Transferencia',
  cheque: 'Cheque',
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  compensacion: 'Compensación con lo que le debemos',
};

export interface AplicacionCobro {
  ventaId?: string | null;
  chequeId?: string | null;
  monto: number;
  /** En un cobro en moneda extranjera (C7.2). */
  montoOrigen?: number | null;
  /** Texto para mostrar ("Factura N° 123" o "Cheque protestado N° 55"), si la API lo trae. */
  texto?: string;
  numero?: number;
  folio?: number | null;
}

export interface Cobro {
  id: string;
  numero: number;
  cliente: { id: string; rut: string | null; razonSocial: string };
  fecha: string;
  medio: MedioCobro;
  /** Pesos recibidos. */
  monto: number;
  /** Cobro en moneda extranjera (C7.2). Sin informar o CLP: en pesos. */
  moneda?: CodigoMoneda;
  montoOrigen?: number | null;
  tipoCambio?: number | null;
  /** monto − pesos rebajados de las ventas: positivo = ganancia, negativo = pérdida. */
  diferenciaCambio?: number;
  referencia?: string | null;
  estado: 'vigente' | 'anulado';
  aplicaciones: AplicacionCobro[];
  asientoId: string | null;
  /** Lo recibido que no pagó nada: queda a favor del cliente. */
  anticipo: number;
  anticipoDisponible: number;
  pedido: { id: string; numero: number } | null;
  usosAnticipo: UsoAnticipoCliente[];
}

/** Lo que se hizo con el saldo a favor de un cliente: pagar facturas o devolverle el dinero. */
export interface UsoAnticipoCliente extends UsoAnticipo {
  lineas: { cobroId: string; cobroNumero: number; ventaId: string | null; ventaNumero: number | null; folio: number | null; monto: number }[];
}

/** GET /cobros/anticipos: solo cobros con algo disponible. */
export interface AnticiposClientes {
  total: number;
  clientes: {
    cliente: { id: string; rut: string | null; razonSocial: string };
    disponible: number;
    cobros: { cobroId: string; numero: number; fecha: string; medio: MedioCobro; anticipo: number; disponible: number; pedido: { id: string; numero: number } | null }[];
  }[];
}

export interface FichaCliente {
  cliente: ClienteCredito & { diasCredito: number; motivoBloqueo: string | null };
  deuda: number;
  /** Límite menos deuda, más el saldo a favor. */
  disponible: number;
  saldoAFavor: number;
  ventas: VentaCredito[];
  cobros: Cobro[];
  cheques: Cheque[];
}

export interface InteresPropuesto {
  cliente: { id: string; rut: string | null; razonSocial: string };
  ventas: { id: string; numero: number; folio: number | null; saldo: number; diasAtraso: number; interes: number }[];
  monto: number;
}

/** Los cheques protestados por regularizar: son deuda. En la ficha solo vienen los recibidos del cliente. */
export const protestadosDe = (f: FichaCliente) => f.cheques.filter((c) => c.estado === 'protestado' && (c.pendiente ?? c.monto) > 0);

/** Texto de una venta a crédito: "Factura N° 123" o "Venta N° 45" si aún no tiene folio. */
export const nombreVenta = (v: { numero: number; folio: number | null; tipoDocumento?: string }) =>
  v.tipoDocumento === 'factura_exportacion'
    ? v.folio ? `Factura de exportación N° ${v.folio}` : `Exportación N° ${v.numero}`
    : v.folio ? `Factura N° ${v.folio}` : `Venta N° ${v.numero}`;
