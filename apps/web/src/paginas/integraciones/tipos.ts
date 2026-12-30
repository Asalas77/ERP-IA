/** Integraciones: conexiones con otros sistemas, webhooks y llaves. Las formas son las de la API. */
export type Sistema = 'crmv' | 'rrhh' | 'inventario';

export interface Conexion {
  sistema: Sistema;
  activa: boolean;
  urlBase: string;
  tieneLlaveRemota: boolean;
  secretoRotadoEn: string | null;
  ultimoEventoRecibido: { evento: string; recibidoEn: string } | null;
  ultimaEntrega: string | null;
  pendientes: number;
  fallidos: number;
  ultimaCuadratura: { fecha: string; diferencias: { campo: string; local: number; remoto: number }[]; error?: string; realizadaEn: string } | null;
}

export interface Llave {
  id: string;
  nombre: string;
  sistema: Sistema | 'otro';
  prefijo: string;
  permisos: string[];
  ipsPermitidas: string[];
  limitePorMinuto: number;
  /** A nombre de quién queda lo que escribe la llave. Si ya no está activo, la llave no escribe. */
  responsable: { id: string; nombre: string; activo: boolean } | null;
  creadaEn: string;
  usadaEn: string | null;
  revocadaEn: string | null;
}

/** GET /integraciones/responsables */
export interface PersonaResponsable {
  id: string;
  nombre: string;
  rol: string;
  /** Los permisos de una llave que su rol le deja cubrir. */
  permisos: string[];
}

/** GET /integraciones. Las alertas cuentan solo las conexiones: los webhooks llevan su propia cuenta. */
export interface Resumen {
  conexiones: Conexion[];
  llaves: Llave[];
  alertas: { fallidos: number; pendientes: number };
}

export type EstadoEnvio = 'pendiente' | 'entregado' | 'fallido' | 'muerto' | 'descartado';

export interface EventoSaliente {
  id: string;
  evento: string;
  estado: EstadoEnvio;
  intentos: number;
  ultimoError: string | null;
  ultimoCodigo: number | null;
  creadoEn: string;
  entregadoEn: string | null;
}

export interface EventoRecibido {
  eventoId: string;
  evento: string;
  recibidoEn: string;
  resultado: 'aplicado' | 'ignorado' | 'error';
  detalle: string | null;
}

/** GET /integraciones/eventos: lo que puede avisar un webhook. */
export interface EventoCatalogo {
  evento: string;
  grupo: string;
  descripcion: string;
  filtros: ('sucursal' | 'monto')[];
}

export interface Suscripcion {
  id: string;
  nombre: string;
  url: string;
  eventos: string[];
  filtros: { sucursalIds?: string[]; montoMinimo?: number };
  activa: boolean;
  pausadaEn: string | null;
  motivoPausa: string | null;
  secretoRotadoEn: string | null;
  ultimaEntrega: string | null;
  pendientes: number;
  /** Sin entregar: se agotaron los reintentos, o se pausó antes. */
  fallidos: number;
  creadaEn: string;
}

export interface Entrega extends EventoSaliente {
  proximoIntentoEn: string | null;
  cuerpo: unknown;
}

export type Mensaje = { tipo: 'exito' | 'error'; texto: string } | null;

export const SISTEMAS: { valor: Sistema; nombre: string; descripcion: string }[] = [
  { valor: 'crmv', nombre: 'CRMV', descripcion: 'Clientes, cotizaciones y oportunidades de venta' },
  { valor: 'rrhh', nombre: 'RRHH', descripcion: 'Trabajadores, contratos y sueldos' },
  { valor: 'inventario', nombre: 'INVENTARIO', descripcion: 'Tomas de inventario y conteos físicos' },
];
export const nombreSistema = (s: string) => SISTEMAS.find((x) => x.valor === s)?.nombre ?? 'Otro';

/** Pausado por alguien, o solo, después de muchos avisos sin entregar. */
export const estaPausada = (s: Suscripcion) => !s.activa || !!s.pausadaEn;

/** Cómo se llama cada evento en pantalla. El catálogo de la API trae la explicación completa. */
const NOMBRES_EVENTOS: Record<string, string> = {
  ping: 'Aviso de prueba',
  'cliente.guardado': 'Cliente creado o editado', 'producto.guardado': 'Producto creado o editado', 'stock.cambiado': 'Cambio de stock',
  'venta.registrada': 'Venta registrada', 'venta.anulada': 'Venta anulada', 'documento.emitido': 'Documento emitido', 'documento.estado': 'Estado de un documento en el SII',
  'pedido.creado': 'Pedido creado', 'pedido.confirmado': 'Pedido confirmado', 'pedido.cerrado': 'Pedido cerrado', 'pedido.anulado': 'Pedido anulado',
  'despacho.emitido': 'Despacho emitido', 'despacho.anulado': 'Despacho anulado', 'cobro.registrado': 'Cobro registrado', 'cobro.anulado': 'Cobro anulado',
  'compra.aceptada': 'Compra aceptada', 'pago_proveedor.registrado': 'Pago a proveedor registrado', 'pago_proveedor.anulado': 'Pago a proveedor anulado', 'turno.cerrado': 'Turno de caja cerrado',
};
export const nombreEvento = (evento: string) => NOMBRES_EVENTOS[evento] ?? evento;
