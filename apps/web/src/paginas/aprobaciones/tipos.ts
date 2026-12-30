export type TipoAprobacion = 'orden_compra' | 'pedido' | 'pago_proveedor' | 'nomina_pago' | 'movimiento_stock' | 'solicitud_compra';

/** Una regla de aprobación (la API la llama flujo): qué operaciones retiene y quiénes las aprueban, en orden. */
export interface Flujo {
  id: string;
  nombre: string;
  tipo: TipoAprobacion;
  activo: boolean;
  duenoSeAprueba: boolean;
  condiciones: { montoDesde?: number; sucursalIds?: string[]; descuentoDesde?: number };
  etapas: { nombre: string; roles: string[]; usuarios: string[]; minimo: number }[];
}

export interface EtapaAprobacion {
  nombre: string;
  minimo: number;
  aprobadores: string[];
  decisiones: { por: string; decision: 'aprobada' | 'rechazada'; comentario: string | null; en: string }[];
}

export interface Aprobacion {
  id: string;
  numero: number;
  tipo: TipoAprobacion;
  estado: 'pendiente' | 'aprobada' | 'rechazada' | 'cancelada' | 'con_error';
  titulo: string;
  monto: number;
  sucursal: { id: string; nombre: string } | null;
  documento: { tipo: string; id: string } | null;
  solicitante: { id: string; nombre: string };
  creadaEn: string;
  etapaActual: number;
  error: string | null;
  puedoDecidir: boolean;
  etapas: EtapaAprobacion[];
  detalle?: { etiqueta: string; valor: string }[];
}

interface TextosTipo {
  nombre: string;
  /** Cuándo se pide la aprobación. */
  cuando: string;
  monto: string;
  /** Mientras espera. */
  espera: string;
  /** Al completar la última etapa. */
  hecha: string;
}

export const TIPOS_APROBACION: Record<TipoAprobacion, TextosTipo> = {
  orden_compra: { nombre: 'Órdenes de compra', cuando: 'Al crear la orden', monto: 'Monto neto', espera: 'La orden no se puede enviar ni recibir hasta que se apruebe.', hecha: 'La orden quedó aprobada.' },
  pedido: { nombre: 'Pedidos de venta', cuando: 'Al confirmar el pedido', monto: 'Monto neto', espera: 'El pedido todavía no está confirmado: no reserva mercadería y no se puede cambiar.', hecha: 'El pedido quedó confirmado.' },
  pago_proveedor: { nombre: 'Pagos a proveedores', cuando: 'Al registrar un pago o un anticipo', monto: 'Monto del pago', espera: 'El pago todavía no está registrado: la deuda sigue igual.', hecha: 'El pago quedó registrado.' },
  nomina_pago: { nombre: 'Nóminas de pago', cuando: 'Al aprobar la nómina', monto: 'Total de la nómina', espera: 'La nómina todavía no está aprobada: no se ha registrado ningún pago.', hecha: 'La nómina quedó aprobada y sus pagos, registrados.' },
  movimiento_stock: { nombre: 'Mermas y ajustes de stock', cuando: 'Al registrar una merma o un ajuste a mano', monto: 'Valor al costo', espera: 'El movimiento todavía no está registrado: el stock sigue igual.', hecha: 'El movimiento quedó registrado y el stock ya cambió.' },
  solicitud_compra: { nombre: 'Solicitudes de compra', cuando: 'Al pedir algo', monto: 'Monto estimado', espera: 'La solicitud todavía no llega a quien compra.', hecha: 'La solicitud quedó lista para quien compra.' },
};
export const CLAVES_TIPO = Object.keys(TIPOS_APROBACION) as TipoAprobacion[];

export const ESTADOS_APROBACION: Record<Aprobacion['estado'], { texto: string; tono: 'exito' | 'neutra' | 'practica' | 'peligro' }> = {
  pendiente: { texto: 'Por aprobar', tono: 'practica' },
  aprobada: { texto: 'Aprobada', tono: 'exito' },
  rechazada: { texto: 'Rechazada', tono: 'peligro' },
  cancelada: { texto: 'Cancelada', tono: 'neutra' },
  con_error: { texto: 'Aprobada, sin completar', tono: 'peligro' },
};

/** Sigue en curso: el documento no se puede cambiar ni aprobar por otro lado. */
export const enCurso = (a: Aprobacion | null | undefined): a is Aprobacion => a?.estado === 'pendiente' || a?.estado === 'con_error';

/** La operación no se hizo: quedó esperando aprobación (la API responde 202 con la solicitud en vez del resultado). */
export function porAprobarDe(datos: unknown): Aprobacion | null {
  return (datos as { porAprobar?: Aprobacion } | null | undefined)?.porAprobar ?? null;
}

export type EstadoEtapa = 'completa' | 'rechazada' | 'actual' | 'espera';

const aprobadas = (e: EtapaAprobacion) => e.decisiones.filter((d) => d.decision === 'aprobada').length;
/** Cuántas aprobaciones le faltan. */
export const faltanEn = (e: EtapaAprobacion) => Math.max(0, e.minimo - aprobadas(e));

/** En qué va cada etapa, según sus decisiones: la que toca es la primera sin completar. */
export function avanceDe(a: Aprobacion): EstadoEtapa[] {
  const actual = a.estado === 'pendiente' ? a.etapas.findIndex((e) => faltanEn(e) > 0) : -1;
  return a.etapas.map((e, i) => (e.decisiones.some((d) => d.decision === 'rechazada') ? 'rechazada' : faltanEn(e) === 0 ? 'completa' : i === actual ? 'actual' : 'espera'));
}

/** La etapa que se está decidiendo. */
export const etapaPendiente = (a: Aprobacion): EtapaAprobacion | undefined => a.etapas[avanceDe(a).indexOf('actual')];
