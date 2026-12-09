/** Tipos y textos del módulo de compras: documentos de proveedores, órdenes de compra y pagos. */

export type TipoCompra = 'factura' | 'factura_exenta' | 'factura_compra' | 'nota_debito' | 'nota_credito' | 'boleta_honorarios' | 'boleta' | 'sin_documento';

export const TIPOS_COMPRA: { valor: TipoCompra; texto: string; ayuda: string }[] = [
  { valor: 'factura', texto: 'Factura', ayuda: 'Precios netos, sin IVA' },
  { valor: 'factura_exenta', texto: 'Factura exenta', ayuda: 'Sin IVA' },
  { valor: 'factura_compra', texto: 'Factura de compra', ayuda: 'Precios netos; la empresa retiene el IVA' },
  { valor: 'nota_debito', texto: 'Nota de débito', ayuda: 'Precios netos, sin IVA' },
  { valor: 'nota_credito', texto: 'Nota de crédito', ayuda: 'Precios netos, sin IVA' },
  { valor: 'boleta_honorarios', texto: 'Boleta de honorarios', ayuda: 'Monto bruto; se retiene el impuesto' },
  { valor: 'boleta', texto: 'Boleta', ayuda: 'Precios con IVA incluido (no da crédito fiscal)' },
  { valor: 'sin_documento', texto: 'Sin documento', ayuda: 'Compra informal, sin respaldo tributario' },
];

export const nombreTipo = (t: string) => TIPOS_COMPRA.find((x) => x.valor === t)?.texto ?? t;
export const nombreCompra = (t: string, folio: number | null) => `${nombreTipo(t)}${folio ? ` N° ${folio}` : ''}`;

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';
export const ESTADOS_COMPRA: Record<string, { texto: string; tono: Tono }> = {
  por_revisar: { texto: 'Por revisar', tono: 'practica' },
  aceptada: { texto: 'Aceptada', tono: 'exito' },
  reclamada: { texto: 'Reclamada', tono: 'peligro' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export const ESTADOS_ORDEN: Record<string, { texto: string; tono: Tono }> = {
  por_aprobar: { texto: 'Por aprobar', tono: 'practica' },
  aprobada: { texto: 'Aprobada', tono: 'neutra' },
  recibida_parcial: { texto: 'Recibida en parte', tono: 'practica' },
  recibida: { texto: 'Recibida', tono: 'exito' },
  cerrada: { texto: 'Cerrada', tono: 'neutra' },
  anulada: { texto: 'Anulada', tono: 'neutra' },
};

export const MEDIOS_PAGO: Record<string, string> = { transferencia: 'Transferencia', cheque: 'Cheque', efectivo: 'Efectivo', tarjeta: 'Tarjeta' };

export interface Proveedor {
  id: string;
  rut: string;
  razonSocial: string;
  giro: string | null;
  direccion: string | null;
  comuna: string | null;
  email: string | null;
  telefono: string | null;
  contacto: string | null;
  diasCredito: number;
  banco: string | null;
  tipoCuenta: string | null;
  numeroCuenta: string | null;
  categoriaGastoId: string | null;
  activo: boolean;
}

export interface CategoriaGasto {
  id: string;
  nombre: string;
}

export interface ProveedorCorto {
  id: string;
  rut: string;
  razonSocial: string;
}

export interface Compra {
  id: string;
  tipo: TipoCompra;
  tipoDte: number | null;
  folio: number | null;
  fechaEmision: string;
  fechaVencimiento: string | null;
  neto: number;
  exento: number;
  iva: number;
  ivaNoRecuperable: number;
  otrosImpuestos: number;
  retencion: number;
  total: number;
  saldo?: number;
  origen: 'api_sii' | 'manual';
  estado: string;
  estadoSii: string | null;
  plazoReclamo: string | null;
  acuseRecibo: boolean;
  ordenCompraId: string | null;
  referenciaId: string | null;
  sucursalId: string;
  ingresaStock: boolean;
  nota: string | null;
  creadaEn: string;
  proveedor?: ProveedorCorto;
}

export interface LineaCompra {
  linea: number;
  descripcion: string;
  codigo: string | null;
  productoId: string | null;
  producto: { nombre: string; sku: string; unidad: string } | null;
  categoriaGastoId: string | null;
  categoria: string | null;
  /** Línea de activo fijo: la clase (hito C5.1). Producto, gasto o activo: una de las tres. */
  claseActivoId?: string | null;
  claseActivo?: string | null;
  cantidad: number;
  factor: number;
  costoUnitario: number;
  total: number;
  exento: boolean;
}

export interface DocumentoCorto {
  id: string;
  tipo: string;
  folio: number | null;
  total: number;
  estado?: string;
}

export interface CompraDetalle extends Omit<Compra, 'proveedor'> {
  proveedor: Proveedor;
  lineas: LineaCompra[];
  pagos: { id: string; numero: number; fecha: string; medio: string; monto: number }[];
  notas: DocumentoCorto[];
  referencia: DocumentoCorto | null;
  cruce: {
    ordenCompraId: string;
    conRecepciones: boolean;
    cuadra: boolean;
    lineas: { productoId: string; nombre: string; pedido: number; recibido: number; facturado: number; costoOrden: number | null; costoFactura: number | null; avisos: string[] }[];
  } | null;
}

export interface ResumenCompras {
  porRevisar: number;
  plazoPronto: number;
  sincronizadoEn: string | null;
  facturacionActiva: boolean;
}

export interface Orden {
  id: string;
  numero: number;
  estado: string;
  proveedor: ProveedorCorto;
  sucursal: { id: string; nombre: string };
  fechaEntrega: string | null;
  nota: string | null;
  neto: number;
  creadaPor: string;
  creadaEn: string;
}

export interface OrdenDetalle extends Orden {
  aprobadaPor: string | null;
  aprobadaEn: string | null;
  lineas: { linea: number; productoId: string; descripcion: string; sku: string; unidad: string; cantidad: number; costoUnitario: number; recibida: number }[];
  recepciones: { id: string; numero: number; recibidaEn: string; documento: string | null; recibidaPor: string }[];
  documentos: DocumentoCorto[];
}

export type Tramo = 'porVencer' | 'd1a30' | 'd31a60' | 'd61a90' | 'mas90';
export const TRAMOS: { clave: Tramo; texto: string }[] = [
  { clave: 'porVencer', texto: 'Por vencer' },
  { clave: 'd1a30', texto: '1 a 30 días' },
  { clave: 'd31a60', texto: '31 a 60' },
  { clave: 'd61a90', texto: '61 a 90' },
  { clave: 'mas90', texto: 'Más de 90' },
];

export interface CuentasPorPagar {
  totales: { saldo: number; vencido: number; venceEstaSemana: number; tramos: Record<Tramo, number> };
  proveedores: { proveedor: ProveedorCorto; saldo: number; vencido: number; proximoVencimiento: string | null; tramos: Record<Tramo, number> }[];
}

export interface Pago {
  id: string;
  numero: number;
  fecha: string;
  medio: string;
  monto: number;
  referencia: string | null;
  nota: string | null;
  estado: string;
  proveedor: ProveedorCorto;
}

/** Hoy en Chile, AAAA-MM-DD. */
export const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
