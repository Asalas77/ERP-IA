import type { ZodTypeAny } from 'zod';
import type { Q } from '../comun/db.service';
import {
  ClienteSchema, CobroSchema, CompraSchema, DespachoSchema, DocumentoSchema, PagoProveedorSchema, PedidoSchema, ProductoSchema, SolicitudCompraSchema, ContratoSchema, StockCambiadoSchema, TurnoSchema, VentaSchema,
} from './esquemas';
import { CLIENTES, COBROS, COMPRAS, DESPACHOS, DOCUMENTOS, type Forma, PAGOS_PROVEEDORES, PEDIDOS, PRODUCTOS, SOLICITUDES_COMPRA, CONTRATOS, TURNOS, VENTAS } from './formas';
import type { PermisoIntegracion } from './permisos';

/** Por qué se puede filtrar un evento. Los que no traen ese dato llegan siempre. */
export type FiltroEvento = 'sucursal' | 'monto';

interface DefinicionEvento {
  grupo: string;
  descripcion: string;
  /** El permiso de una llave que deja leer lo mismo. */
  permiso: PermisoIntegracion;
  filtros: readonly FiltroEvento[];
  /** Forma de `datos`. */
  datos: ZodTypeAny;
  /** Cómo se arma, si los datos son los de un registro. */
  forma?: Forma<any>;
}

/**
 * Los eventos que ERP-IA avisa. Es la única lista: de aquí salen lo que se puede elegir en una suscripción, la pantalla, la
 * especificación y la guía. Para avisar uno, `anotarEvento` en la transacción del hecho (ver anotar.ts).
 */
const CATALOGO = {
  'cliente.guardado': {
    grupo: 'Clientes', permiso: 'clientes.leer', filtros: [], datos: ClienteSchema, forma: CLIENTES,
    descripcion: 'Un cliente se creó o se editó en ERP-IA (o llegó desde otro sistema conectado). A CRMV, RRHH o INVENTARIO no se les avisa lo que ellos mismos enviaron.',
  },
  'producto.guardado': {
    grupo: 'Productos y stock', permiso: 'productos.leer', filtros: [], datos: ProductoSchema, forma: PRODUCTOS,
    descripcion: 'Un producto se creó o se editó, o cambió su precio o su foto. La importación masiva no envía un evento por producto: léelos con GET /productos?desde=.',
  },
  'stock.cambiado': {
    grupo: 'Productos y stock', permiso: 'stock.leer', filtros: ['sucursal'], datos: StockCambiadoSchema,
    descripcion: 'Cambió la existencia de uno o más productos en una sucursal. Una venta de diez productos es un solo aviso, con lo que quedó de cada uno.',
  },
  'venta.registrada': { grupo: 'Ventas', permiso: 'ventas.leer', filtros: ['sucursal', 'monto'], datos: VentaSchema, forma: VENTAS, descripcion: 'Se registró una venta en la caja o una factura a una empresa.' },
  'venta.anulada': {
    grupo: 'Ventas', permiso: 'ventas.leer', filtros: ['sucursal', 'monto'], datos: VentaSchema, forma: VENTAS,
    descripcion: 'Una venta se anuló o se devolvió completa. Una devolución parcial se avisa con el documento.emitido de su nota de crédito.',
  },
  'documento.emitido': { grupo: 'Ventas', permiso: 'documentos.leer', filtros: ['sucursal', 'monto'], datos: DocumentoSchema, forma: DOCUMENTOS, descripcion: 'Una boleta, factura, guía o nota obtuvo su folio.' },
  'documento.estado': { grupo: 'Ventas', permiso: 'documentos.leer', filtros: ['sucursal', 'monto'], datos: DocumentoSchema, forma: DOCUMENTOS, descripcion: 'Cambió el estado de un documento en el SII: enviado, aceptado, con reparos o rechazado.' },
  'pedido.creado': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: PedidoSchema, forma: PEDIDOS, descripcion: 'Se creó un pedido de venta, en borrador.' },
  'pedido.confirmado': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: PedidoSchema, forma: PEDIDOS, descripcion: 'Un pedido se confirmó: su mercadería queda comprometida.' },
  'pedido.cerrado': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: PedidoSchema, forma: PEDIDOS, descripcion: 'Un pedido se entregó y facturó completo, o se cerró a mano.' },
  'pedido.anulado': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: PedidoSchema, forma: PEDIDOS, descripcion: 'Un pedido se anuló sin entregar nada.' },
  'despacho.emitido': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: DespachoSchema, forma: DESPACHOS, descripcion: 'Salió mercadería con su guía: la entrega de un pedido, un traslado o una devolución a proveedor.' },
  'despacho.anulado': { grupo: 'Pedidos y despachos', permiso: 'pedidos.leer', filtros: ['sucursal', 'monto'], datos: DespachoSchema, forma: DESPACHOS, descripcion: 'Una guía de despacho se anuló y su mercadería volvió al stock.' },
  'cobro.registrado': { grupo: 'Cobranza', permiso: 'cuentas_por_cobrar.leer', filtros: ['monto'], datos: CobroSchema, forma: COBROS, descripcion: 'Un cliente pagó, o dejó un anticipo.' },
  'cobro.anulado': { grupo: 'Cobranza', permiso: 'cuentas_por_cobrar.leer', filtros: ['monto'], datos: CobroSchema, forma: COBROS, descripcion: 'Un cobro se anuló: lo que había pagado vuelve a deberse.' },
  'contrato.guardado': { grupo: 'Ventas', permiso: 'pedidos.leer', filtros: [], datos: ContratoSchema, forma: CONTRATOS, descripcion: 'Un contrato marco de venta se creó o cambió de condiciones o de estado.' },
  'solicitud_compra.creada': { grupo: 'Compras', permiso: 'compras.leer', filtros: ['sucursal'], datos: SolicitudCompraSchema, forma: SOLICITUDES_COMPRA, descripcion: 'Alguien pidió comprar algo para su sucursal.' },
  'compra.aceptada': { grupo: 'Compras', permiso: 'compras.leer', filtros: ['sucursal', 'monto'], datos: CompraSchema, forma: COMPRAS, descripcion: 'Se aceptó un documento de un proveedor: queda por pagar y su mercadería entra al stock.' },
  'pago_proveedor.registrado': { grupo: 'Compras', permiso: 'compras.leer', filtros: ['monto'], datos: PagoProveedorSchema, forma: PAGOS_PROVEEDORES, descripcion: 'Se le pagó a un proveedor.' },
  'pago_proveedor.anulado': { grupo: 'Compras', permiso: 'compras.leer', filtros: ['monto'], datos: PagoProveedorSchema, forma: PAGOS_PROVEEDORES, descripcion: 'Un pago a proveedor se anuló.' },
  'turno.cerrado': { grupo: 'Caja', permiso: 'ventas.leer', filtros: ['sucursal', 'monto'], datos: TurnoSchema, forma: TURNOS, descripcion: 'Una caja cerró su turno.' },
} as const satisfies Record<string, DefinicionEvento>;

export type NombreEvento = keyof typeof CATALOGO;
export const EVENTOS: Record<NombreEvento, DefinicionEvento> = CATALOGO;
export const NOMBRES_EVENTOS = Object.keys(CATALOGO) as [NombreEvento, ...NombreEvento[]];

/** Los que reciben CRMV, RRHH e INVENTARIO. Los mismos están en el disparador `anotar_eventos_avisar` (migración 064). */
export const EVENTOS_DE_CONEXIONES: readonly NombreEvento[] = ['cliente.guardado', 'producto.guardado'];

/** El monto de un evento, para `montoMinimo`: el de un cobro o un pago, o el total del documento. */
export const montoDe = (datos: any): number => Number(datos.monto ?? datos.montoTotal ?? datos.totales?.total ?? datos.total ?? 0);

/** Los datos de varios registros a la vez, por id. */
export async function datosDeEvento(q: Q, evento: NombreEvento, ids: string[]): Promise<Map<string, unknown>> {
  return new Map(((await EVENTOS[evento].forma!.cargar(q, ids)) as { id: string }[]).map((d) => [d.id, d]));
}
