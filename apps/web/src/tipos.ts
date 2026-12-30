import type { Parametros, ParametrosTributarios } from '@erpia/dominio';

export type Rubro = 'minimarket' | 'botilleria' | 'ferreteria' | 'restaurante';
export type ModoPos = 'rapido' | 'meson' | 'restaurante';

export interface Empresa {
  id: string;
  rut: string;
  razonSocial: string;
  nombreFantasia: string | null;
  giro: string | null;
  rubro: Rubro;
  ambienteSii: 'certificacion' | 'produccion';
  estado: 'puesta_en_marcha' | 'activa' | 'suspendida';
  topeDescuento: number;
  retiroSinAutorizacion: number;
  devolucionSinAutorizacion: number;
  compraSinAprobacion: number;
  /** Los envases retornables se cobran como garantía, fuera de la boleta y sin IVA. */
  garantiaEnvases: boolean;
  facturacionActiva: boolean;
  /** Demostró que el RUT es suyo (el SII aceptó un documento o lo revisó el operador). */
  rutVerificado: boolean;
  creadoEn: string;
}

export interface Yo {
  /** debeCambiarClave: entró con una contraseña temporal y debe cambiarla antes de seguir. */
  usuario: { id: string; nombre: string; email: string; debeCambiarClave: boolean };
  /** Invitaciones de otras empresas que la persona aún no responde. */
  invitacionesPendientes: number;
  empresa: Empresa;
  empresas: { id: string; rut: string; razonSocial: string; nombreFantasia: string | null }[];
  /** Los permisos vienen filtrados: a quien está limitado a algunas sucursales le faltan los que valen para toda la empresa. */
  rol: { id: string; nombre: string; esDueno: boolean; permisos: string[] };
  /** Las sucursales a las que tiene acceso; null (o sin informar, en una copia antigua): todas. */
  sucursales?: string[] | null;
  /** Tasas de impuestos de la empresa, con la fecha desde la que rige cada una. */
  impuestos: ParametrosTributarios;
  /** Topes, plazos y tolerancias de la empresa. */
  parametros: Parametros;
  /** La instalación puede enviar correos. Si no, la app no ofrece nada que dependa de ellos. */
  correoDisponible: boolean;
}

export interface Caja {
  id: string;
  sucursalId: string;
  nombre: string;
  modoPos: ModoPos;
  activa: boolean;
  /** Sigue vendiendo si se corta internet. */
  sinConexion: boolean;
  /** Restaurante: la letra de sus pedidos sin conexión. */
  seriePedido: string | null;
}

export interface Sucursal {
  id: string;
  nombre: string;
  direccion: string | null;
  comuna: string | null;
  codigoSii: number | null;
  activa: boolean;
  cajas: Caja[];
  /** Lleva stock por ubicaciones (bodega y sala). */
  usaUbicaciones?: boolean;
  /** Lista de precios de la sucursal; null: precio de góndola (M1). */
  listaPrecioId?: string | null;
  /** Cambia cada vez que se guarda la ficha: con ella se nota si otra persona la editó (componentes/EdicionSimultanea). */
  version?: string;
}

export interface Miembro {
  id: string;
  nombre: string;
  email: string;
  activa: boolean;
  rol: { id: string; nombre: string; esDueno: boolean };
  desde: string;
  esUstedMismo: boolean;
  /** Las sucursales a las que tiene acceso; null: todas. */
  sucursales?: { id: string; nombre: string }[] | null;
  /** Entra con un código además de su contraseña. */
  segundoFactor?: boolean;
  /** Las llaves de integración de las que responde: si pierde permisos, esas conexiones pueden dejar de funcionar. */
  llavesACargo?: string[];
}

export interface Rol {
  id: string;
  nombre: string;
  esDueno: boolean;
  predeterminado: boolean;
  permisos: string[];
  /** Quien tenga este rol debe activar el segundo factor. */
  exigeSegundoFactor?: boolean;
  usuarios: number;
  /** Lo puede modificar quien consulta (no es Dueño y sus permisos están dentro de los suyos). */
  editable: boolean;
  version?: string;
}

export interface PermisoCatalogo {
  clave: string;
  grupo: string;
  descripcion: string;
  /** 'empresa': muestra o cambia datos de toda la empresa, y no lo tiene quien está limitado a algunas sucursales. */
  alcance?: 'sucursal' | 'empresa';
}

export interface EntradaAuditoria {
  id: string;
  entidad: string;
  entidadId: string | null;
  accion: string;
  cambios: Record<string, unknown>;
  ip: string | null;
  creadoEn: string;
  actor: { nombre: string; email: string } | null;
}

export type TipoProducto = 'simple' | 'pesable' | 'servicio' | 'pack';
export type Unidad = 'UN' | 'KG' | 'MT' | 'LT';

export interface Categoria {
  id: string;
  nombre: string;
  padreId: string | null;
  orden: number;
  activa: boolean;
  /** Estación de comanda (restaurante). */
  estacion: 'cocina' | 'bar' | null;
  productos: number;
  version?: string;
}

export interface Producto {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  /** Id de su foto, si tiene. */
  foto?: string | null;
  categoria: { id: string; nombre: string | null } | null;
  tipo: TipoProducto;
  unidad: Unidad;
  precio: number;
  /** Solo viene si la persona puede ver costos. */
  costoPromedio?: number;
  exento: boolean;
  codigoImpuestoAdicional: number | null;
  esAlcohol: boolean;
  envaseId: string | null;
  /** Es un envase retornable. */
  esEnvase?: boolean;
  packDe: string | null;
  packCantidad: number | null;
  stockMinimo: number;
  ubicacion: string | null;
  activo: boolean;
  codigosBarra: string[];
  gruposModificadores: string[];
  stock: number | null;
  /** Tiene receta vigente, de venta o de producción (C8.2). */
  conReceta?: boolean;
  /** Lotes y vencimientos (M2). Un pack responde por su producto base. */
  controlLotes?: boolean;
  diasAvisoVencimiento?: number;
  vidaUtilDias?: number | null;
  /** Cada unidad se vende con su número de serie. Un pack responde por su producto base. */
  controlSeries?: boolean;
  garantiaMeses?: number | null;
  version?: string;
}

export interface ProductoDetalle extends Producto {
  stockPorSucursal: { sucursal: { id: string; nombre: string; activa: boolean }; cantidad: number; enCamino?: number; comprometido?: number; disponible?: number }[];
  envase: { id: string; nombre: string | null } | null;
  productoBase: { id: string; nombre: string | null } | null;
  /** Receta vigente (C8.2); los costos vienen null si quien consulta no ve costos. */
  receta?: { modo: 'venta' | 'produccion'; costoEstandar: number | null; costoActual: number | null } | null;
}

export interface Movimiento {
  id: string;
  tipo: string;
  cantidad: number;
  saldo: number;
  costoUnitario: number;
  motivo: string | null;
  creadoEn: string;
  sucursal: { id: string; nombre: string };
  usuario: string | null;
  /** El plato vendido que originó el consumo de este insumo (C8.2). */
  productoVenta?: { id: string; nombre: string } | null;
  /** Lotes que movió (M2). */
  lotes?: { id: string; codigo: string; vencimiento: string | null; cantidad: number }[];
}

export interface AlertaStock {
  id: string;
  sku: string;
  nombre: string;
  unidad: Unidad;
  stockMinimo: number;
  stock: number;
  /** En camino entre sucursales (M2). */
  enCamino?: number;
}

export interface Cliente {
  id: string;
  /** null en los clientes extranjeros (C7.2). */
  rut: string | null;
  /** Cliente extranjero, sin RUT: se le emiten facturas de exportación (C7.2). */
  extranjero?: boolean;
  /** Código de país de Aduana (Anexo 51-9). */
  pais?: number | null;
  paisNombre?: string | null;
  identificadorFiscal?: string | null;
  razonSocial: string;
  giro: string | null;
  direccion: string | null;
  comuna: string | null;
  ciudad: string | null;
  email: string | null;
  telefono: string | null;
  /** Compra para revender: su factura lleva el impuesto adicional de las bebidas (ILA). */
  revende?: boolean;
  /** Tiene giro, dirección y comuna: se le puede facturar. */
  facturable: boolean;
  /** Crédito: 0 = solo contado. Vienen desde la tesorería (C3). */
  limiteCredito?: number;
  diasCredito?: number;
  bloqueado?: boolean;
  motivoBloqueo?: string | null;
  activo?: boolean;
  /** Deuda vigente: saldo de facturas a crédito pendientes más cheques protestados. */
  deuda?: number;
  /** Anticipos recibidos y sin usar: aumentan lo que puede comprar a crédito. */
  saldoAFavor?: number;
  /** Lista de precios del cliente; null: la de la sucursal (M1). */
  listaPrecioId?: string | null;
  version?: string;
}

export interface Documento {
  id: string;
  tipoDte: number;
  folio: number | null;
  fechaEmision: string | null;
  montoTotal: number;
  estado: string;
  estadoSii: string | null;
  glosaSii: string | null;
  ventaId: string | null;
  ventaNumero: number | null;
  devolucionId: string | null;
  /** La guía de despacho que emitió este documento (M3). */
  despacho?: { id: string; numero: number; anulado: boolean } | null;
  intentos: number;
  ultimoError: string | null;
  creadoEn: string;
  cliente?: string | null;
}

export interface DocumentoResumen {
  id: string;
  tipoDte: number;
  folio: number | null;
  estado: string;
  error: string | null;
}

export interface OpcionModificador {
  id: string;
  nombre: string;
  precioExtra: number;
  activo: boolean;
}

export interface GrupoModificadores {
  id: string;
  nombre: string;
  obligatorio: boolean;
  maximo: number;
  activo: boolean;
  opciones: OpcionModificador[];
}

export interface CotizacionResumen {
  id: string;
  numero: number;
  estado: 'vigente' | 'vendida' | 'pedida' | 'anulada';
  vencida: boolean;
  total: number;
  validaHasta: string;
  creadaEn: string;
  tipoDocumento: 'boleta' | 'factura';
  cliente: string | null;
  vendedor: string;
}

export interface Cotizacion {
  id: string;
  numero: number;
  estado: 'vigente' | 'vendida' | 'pedida' | 'anulada';
  vencida: boolean;
  tipoDocumento: 'boleta' | 'factura';
  validaHasta: string;
  creadaEn: string;
  vendedor: string;
  sucursal: { nombre: string; direccion: string | null };
  nota: string | null;
  venta: { id: string; numero: number } | null;
  /** El pedido que la tomó (M3). */
  pedido?: { id: string; numero: number } | null;
  cliente: Omit<Cliente, 'facturable'> | null;
  lineas: {
    linea: number; productoId: string; descripcion: string; cantidad: number; precioUnitario: number; descuentoPorcentaje: number; descuento: number; total: number; exento: boolean;
    /** La promoción que ya viene dentro del precio o del descuento (M1). */
    promocion?: { id: string; nombre: string } | null;
    /** Precio de góndola del día en que se cotizó. */
    precioBase?: number | null;
  }[];
  totales: { descuento: number; neto: number; exento: number; iva: number; impuestoAdicional?: number; total: number };
}

export interface Comanda {
  id: string;
  pedido: number;
  pedidoSerie: string | null;
  /** Sin número, si es de una mesa que todavía no paga. */
  venta: number | null;
  mesa: string | null;
  estado: 'pendiente' | 'lista';
  creadaEn: string;
  listaEn: string | null;
  lineas: { descripcion: string; cantidad: number; modificadores: string[]; nota: string | null }[];
}
