/** Tipos y textos del módulo de compras: documentos de proveedores, órdenes de compra y pagos. */
import { rutVisible, type CodigoMoneda } from '../../formato';
import type { PresupuestoOrden } from '../presupuestos/tipos';

export type TipoCompra =
  | 'factura' | 'factura_exenta' | 'factura_compra' | 'nota_debito' | 'nota_credito' | 'boleta_honorarios' | 'boleta' | 'sin_documento' | 'factura_extranjera';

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

/** Solo para proveedores extranjeros: sin DTE ni IVA, en la moneda del proveedor (hito C7.1). */
export const TIPO_FACTURA_EXTRANJERA = { valor: 'factura_extranjera' as const, texto: 'Factura extranjera', ayuda: 'Sin IVA; montos en la moneda del documento' };

export const nombreTipo = (t: string) => (t === TIPO_FACTURA_EXTRANJERA.valor ? TIPO_FACTURA_EXTRANJERA.texto : TIPOS_COMPRA.find((x) => x.valor === t)?.texto ?? t);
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
  /** null para los proveedores extranjeros. */
  rut: string | null;
  extranjero?: boolean;
  /** ISO-2, para los extranjeros. */
  pais?: string | null;
  identificadorFiscal?: string | null;
  moneda?: CodigoMoneda;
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
  rut: string | null;
  razonSocial: string;
  extranjero?: boolean;
  pais?: string | null;
  identificadorFiscal?: string | null;
  moneda?: CodigoMoneda;
}

/** Países más comunes para proveedores extranjeros (ISO-2). */
export const PAISES: Record<string, string> = {
  US: 'Estados Unidos', CN: 'China', DE: 'Alemania', ES: 'España', AR: 'Argentina', BR: 'Brasil', PE: 'Perú', MX: 'México', CO: 'Colombia',
  UY: 'Uruguay', PY: 'Paraguay', BO: 'Bolivia', EC: 'Ecuador', CA: 'Canadá', GB: 'Reino Unido', FR: 'Francia', IT: 'Italia', NL: 'Países Bajos',
  CH: 'Suiza', SE: 'Suecia', JP: 'Japón', KR: 'Corea del Sur', TW: 'Taiwán', IN: 'India', VN: 'Vietnam', AU: 'Australia',
};
export const nombrePais = (codigo: string | null | undefined) => (codigo ? PAISES[codigo] ?? codigo : '');

/** RUT para los chilenos; país e identificador fiscal para los extranjeros. */
export function identificacionProveedor(p: { rut: string | null; extranjero?: boolean; pais?: string | null; identificadorFiscal?: string | null }): string {
  if (p.rut) return rutVisible(p.rut);
  return [nombrePais(p.pais) || 'Extranjero', p.identificadorFiscal].filter(Boolean).join(' · ');
}

export type UsoIva = 'afecto' | 'comun' | 'exento';
export const USOS_IVA: Record<UsoIva, string> = {
  afecto: 'Ventas con IVA',
  comun: 'Uso común',
  exento: 'Ventas exentas',
};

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
  /** Para qué se usa la compra; null si el documento no da crédito de IVA. */
  usoIva: UsoIva | null;
  otrosImpuestos: number;
  /** Parte de los otros impuestos que va al costo de los productos (como el de las bebidas). */
  impuestoCosto: number;
  /** Parte que es anticipo de IVA: se descuenta en el F29. */
  ivaAnticipado: number;
  retencion: number;
  total: number;
  saldo?: number;
  /** Moneda del documento (C7.1). Sin informar o CLP: en pesos, como siempre. */
  moneda?: CodigoMoneda;
  tipoCambio?: number | null;
  netoOrigen?: number | null;
  exentoOrigen?: number | null;
  totalOrigen?: number | null;
  saldoOrigen?: number | null;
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
  /** Importación a la que pertenece (C7.2); null o sin informar si no tiene. */
  importacionId?: string | null;
  /** Solo en el detalle. */
  importacion?: { id: string; numero: number; referencia: string; estado: 'abierta' | 'costeada' | 'anulada' } | null;
}

export interface LineaCompra {
  linea: number;
  descripcion: string;
  codigo: string | null;
  productoId: string | null;
  producto: { nombre: string; sku: string; unidad: string; controlLotes?: boolean; packCantidad?: number | null } | null;
  /** Con qué lotes entra, en unidades del producto (M2). */
  lotes?: { codigo: string; vencimiento: string | null; cantidad: number }[];
  categoriaGastoId: string | null;
  categoria: string | null;
  /** Línea de activo fijo: la clase (hito C5.1). Producto, gasto o activo: una de las tres. */
  claseActivoId?: string | null;
  claseActivo?: string | null;
  cantidad: number;
  factor: number;
  costoUnitario: number;
  /** Precio unitario en la moneda del documento (C7.1). */
  costoUnitarioOrigen?: number | null;
  total: number;
  /** Impuesto a las bebidas (ILA) que le toca a la línea: es parte de su costo. */
  impuesto: number;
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
  pagos: { id: string; numero: number; fecha: string; medio: string; monto: number; moneda?: CodigoMoneda; montoOrigen?: number | null; tipoCambio?: number | null }[];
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
  /** Presupuestos (C8.1): la orden excedió el presupuesto al crearla o aprobarla. Sin informar en APIs anteriores. */
  excedePresupuesto?: boolean;
  /** «Excede el presupuesto» si quedó por aprobar por el control bloquear. */
  motivoPorAprobar?: string | null;
}

export interface OrdenDetalle extends Orden {
  aprobadaPor: string | null;
  aprobadaEn: string | null;
  /** La aprobó la regla por monto de la empresa, no una persona. */
  aprobadaPorRegla: boolean;
  /** Impuestos adicionales que traerá la factura: los que se suman al costo al recibir y el anticipo de IVA. */
  impuestoCosto: number;
  ivaAnticipado: number;
  /** Control del presupuesto (C8.1); null sin presupuesto vigente o con control «ninguno». */
  presupuesto?: PresupuestoOrden | null;
  /** Quién aprobó el exceso, cuándo y por qué. */
  excesoAprobado?: { por: string; en: string; motivo: string } | null;
  lineas: { linea: number; productoId: string; descripcion: string; sku: string; unidad: string; cantidad: number; costoUnitario: number; recibida: number; controlLotes?: boolean; packCantidad?: number | null }[];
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
  proveedores: {
    proveedor: ProveedorCorto;
    saldo: number;
    vencido: number;
    proximoVencimiento: string | null;
    tramos: Record<Tramo, number>;
    /** Saldo en la moneda de origen, para los proveedores en moneda extranjera (C7.1). */
    moneda?: CodigoMoneda;
    saldoOrigen?: number | null;
    /** Si el proveedor tiene documentos en varias monedas. */
    saldosOrigen?: { moneda: CodigoMoneda; saldo: number }[];
  }[];
}

export interface Pago {
  id: string;
  numero: number;
  fecha: string;
  medio: string;
  monto: number;
  moneda?: CodigoMoneda;
  montoOrigen?: number | null;
  tipoCambio?: number | null;
  diferenciaCambio?: number | null;
  referencia: string | null;
  nota: string | null;
  estado: string;
  proveedor: ProveedorCorto;
}

/** Hoy en Chile, AAAA-MM-DD. */
export const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
