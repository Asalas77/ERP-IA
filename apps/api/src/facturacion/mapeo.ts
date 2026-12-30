import { AdicionalVenta, calcularTotales, normalizarRut, precioUnitarioNeto } from '@erpia/dominio';

/**
 * Arma los cuerpos de POST /v1/empresas/{rut}/documentos de API_SII a partir de ventas, devoluciones y despachos.
 * - Boleta (39/41): precios con IVA y el descuento como porcentaje, o en pesos si es de una promoción; API_SII calcula lo
 *   mismo que el POS.
 * - Factura (33/34), guía de despacho (52) y nota de crédito: cada línea va con su precio neto (6 decimales) ya
 *   descontado, para que el neto de la línea coincida al peso con el que calculó ERP-IA.
 */

export interface LineaDocumento {
  descripcion: string;
  sku: string;
  unidad: string;
  cantidad: number;
  precioUnitario: number;
  descuentoPorcentaje: number;
  /** Descuento de una promoción, en pesos. Si es mayor que cero, reemplaza al porcentaje: API_SII admite uno de los dos. */
  descuentoMonto?: number;
  exento: boolean;
  /** Números de serie entregados: van en la descripción de la línea. */
  series?: string[];
}

export interface Receptor {
  rut: number;
  dv: string;
  razonSocial: string;
  giro: string | null;
  direccion: string | null;
  comuna: string | null;
  ciudad: string | null;
  email: string | null;
}

/** Documento al que se refiere otro: la guía que cobra una factura (52), la orden de compra del cliente (801) o la factura del proveedor cuya mercadería se devuelve. */
export interface ReferenciaDocumento {
  tipo: 52 | 801 | 33 | 34;
  /** RUT de quien lo emitió, si es de otro contribuyente. */
  rutEmisor?: string;
  folio: string | number;
  /** AAAA-MM-DD. */
  fecha: string;
}

export function tipoDte(documento: 'boleta' | 'factura', lineas: { exento: boolean }[]): 33 | 34 | 39 | 41 {
  const todoExento = lineas.every((l) => l.exento);
  if (documento === 'boleta') return todoExento ? 41 : 39;
  return todoExento ? 34 : 33;
}

const cortar = (texto: string | null | undefined, max: number) => (texto ? texto.trim().slice(0, max) : undefined);

function receptorDte(r: Receptor) {
  return {
    rut: normalizarRut({ cuerpo: r.rut, dv: r.dv }),
    razonSocial: r.razonSocial.slice(0, 100),
    giro: cortar(r.giro, 40),
    direccion: cortar(r.direccion, 70),
    comuna: cortar(r.comuna, 20),
    ciudad: cortar(r.ciudad, 20),
    correo: cortar(r.email, 80),
  };
}

const descuentoDe = (l: LineaDocumento) =>
  l.descuentoMonto ? { descuentoMonto: l.descuentoMonto } : l.descuentoPorcentaje > 0 ? { descuentoPorcentaje: l.descuentoPorcentaje } : {};

const descripcionSeries = (series: string[] | undefined) => (series?.length ? { descripcion: `N° de serie: ${series.join(', ')}`.slice(0, 1000) } : {});

const item = (l: LineaDocumento) => ({
  nombre: l.descripcion.slice(0, 80),
  ...descripcionSeries(l.series),
  codigoItem: l.sku.slice(0, 35),
  unidad: l.unidad.slice(0, 4),
  cantidad: l.cantidad,
  ...(l.exento ? { exento: true } : {}),
});

/** Detalle con precios netos ya descontados (facturas y notas de crédito de facturas). */
function detalleNeto(lineas: LineaDocumento[], tasaIva: number) {
  const t = calcularTotales(lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.precioUnitario, ...descuentoDe(l), exento: l.exento })), 'factura', tasaIva);
  return lineas.map((l, i) => ({ ...item(l), precioUnitario: precioUnitarioNeto(t.lineas[i].neto, l.cantidad) }));
}

/** Detalle con precios con IVA y el descuento aparte (boletas). */
function detalleBruto(lineas: LineaDocumento[]) {
  return lineas.map((l) => ({
    ...item(l),
    precioUnitario: l.precioUnitario,
    ...descuentoDe(l),
  }));
}

/** Impuestos adicionales (ILA) del documento: API_SII los suma a su total. */
const adicionalesDte = (adicionales: AdicionalVenta[] = []) =>
  adicionales.length ? { impuestosAdicionales: adicionales.map((a) => ({ codigo: a.codigo, tasa: a.tasa, monto: a.monto })) } : {};

const referenciasDte = (referencias: ReferenciaDocumento[] = []) =>
  referencias.length
    ? { referencias: referencias.map((r) => ({ tipoDocRef: String(r.tipo), folioRef: r.folio, fechaRef: r.fecha, ...(r.rutEmisor ? { rutOtroContribuyente: r.rutEmisor } : {}) })) }
    : {};

export function cuerpoVenta(v: {
  /** Tasa de IVA (%) de la fecha de la venta. */
  tasaIva: number;
  id: string;
  numero: number;
  tipo: 33 | 34 | 39 | 41;
  lineas: LineaDocumento[];
  receptor: Receptor | null;
  /** Vencimiento (AAAA-MM-DD) de una venta a crédito; nulo si es al contado. */
  vencimiento?: string | null;
  /** La de la venta, aunque se emita después (por ejemplo, pasada la medianoche). Sin indicar, API_SII usa la de hoy. */
  fechaEmision?: string;
  referencias?: ReferenciaDocumento[];
  adicionales?: AdicionalVenta[];
}) {
  const boleta = v.tipo === 39 || v.tipo === 41;
  // Forma de pago del documento (FmaPago): 1 contado, 2 crédito.
  const pago = v.vencimiento ? { formaPago: 2, fechaVencimiento: v.vencimiento } : { formaPago: 1 };
  return {
    idDoc: { tipoDte: v.tipo, ...(v.fechaEmision ? { fechaEmision: v.fechaEmision } : {}), ...(boleta ? { indServicio: 3 } : pago) },
    ...(v.receptor ? { receptor: receptorDte(v.receptor) } : {}),
    detalle: boleta ? detalleBruto(v.lineas) : detalleNeto(v.lineas, v.tasaIva),
    ...(boleta ? {} : adicionalesDte(v.adicionales)),
    ...referenciasDte(v.referencias),
    origen: { sistema: 'erp-ia', ventaId: v.id, numero: v.numero },
  };
}

/** Quién lleva la mercadería y cuándo sale, como lo guarda `despachos.transporte` y lo pide API_SII (ver pedidos/transporte.ts). */
export interface Transporte {
  categoria: 'autogestionado' | 'tercerizado';
  transportista?: { rut: string };
  chofer?: { rut?: string; nombre?: string };
  patente?: string;
  patenteCarro?: string;
  fechaSalida?: string;
  horaSalida?: string;
  /** Solo si es tercerizado: datos obligatorios que se declaran desconocidos. */
  sinDato?: string[];
}

/**
 * Guía de despacho (52, hito M3). La de venta (indicador 1) lleva los precios netos del pedido, como la factura que la
 * cobrará. La de traslado interno (indicador 5) va a nombre de la misma empresa, y la de devolución (indicador 7), a nombre
 * del proveedor. Ninguna de las dos es una venta: van sin precios, con el motivo (API_SII lo exige si falta el precio).
 */
export function cuerpoGuia(g: {
  /** Tasa de IVA (%) de la fecha de la venta. */
  tasaIva: number;
  id: string;
  numero: number;
  tipo: 'venta' | 'traslado' | 'devolucion';
  /** Por qué se devuelve la mercadería al proveedor. */
  motivoDevolucion?: string;
  /** AAAA-MM-DD. */
  fecha: string;
  lineas: LineaDocumento[];
  receptor: Receptor;
  /** De dónde sale. Nulo: API_SII usa la dirección de la empresa. */
  origen: { direccion: string; comuna: string } | null;
  destino: { direccion: string; comuna: string; ciudad: string | null };
  transporte: Transporte;
  referencias?: ReferenciaDocumento[];
  adicionales?: AdicionalVenta[];
}) {
  const sinPrecio = {
    venta: null,
    traslado: 'Traslado entre sucursales de la misma empresa',
    devolucion: `Devolución de mercadería al proveedor${g.motivoDevolucion ? `: ${g.motivoDevolucion}` : ''}`.slice(0, 200),
  }[g.tipo];
  return {
    idDoc: { tipoDte: 52, fechaEmision: g.fecha, indTraslado: { venta: 1, traslado: 5, devolucion: 7 }[g.tipo] },
    receptor: receptorDte(g.receptor),
    detalle: sinPrecio ? g.lineas.map(item) : detalleNeto(g.lineas, g.tasaIva),
    ...adicionalesDte(g.adicionales),
    traslado: {
      ...g.transporte,
      ...(g.origen ? { origen: g.origen } : {}),
      destino: { direccion: g.destino.direccion, comuna: g.destino.comuna, ...(g.destino.ciudad ? { ciudad: g.destino.ciudad } : {}) },
      ...(sinPrecio ? { motivoSinPrecio: sinPrecio } : {}),
    },
    ...referenciasDte(g.referencias),
    origen: { sistema: 'erp-ia', despachoId: g.id, numero: g.numero },
  };
}

/**
 * Nota de crédito (61) de una devolución. Con código 1 anula el documento completo; con código 3 corrige montos.
 * Una nota de crédito siempre lleva precios netos, aunque el documento original sea una boleta.
 */
export function cuerpoNotaCredito(d: {
  /** Tasa de IVA (%) de la fecha de la venta. */
  tasaIva: number;
  devolucionId: string;
  lineas: LineaDocumento[];
  receptor: Receptor;
  referencia: { tipoDte: number; folio: number; fecha: string };
  codigoReferencia: 1 | 3;
  motivo: string;
  adicionales?: AdicionalVenta[];
}) {
  return {
    idDoc: { tipoDte: 61 },
    receptor: receptorDte(d.receptor),
    detalle: detalleNeto(d.lineas, d.tasaIva),
    ...adicionalesDte(d.adicionales),
    referencias: [
      {
        tipoDocRef: String(d.referencia.tipoDte),
        folioRef: d.referencia.folio,
        fechaRef: d.referencia.fecha,
        codRef: d.codigoReferencia,
        razonRef: d.motivo.slice(0, 90),
      },
    ],
    origen: { sistema: 'erp-ia', devolucionId: d.devolucionId },
  };
}

/**
 * Nota de débito (56) por intereses por mora: una línea afecta con el interés neto y referencia a la factura más
 * antigua de las que generaron el interés (código 3: corrige montos).
 */
export function cuerpoNotaDebito(d: {
  ventaId: string;
  numero: number;
  neto: number;
  glosa: string;
  receptor: Receptor;
  referencia: { tipoDte: number; folio: number; fecha: string };
}) {
  return {
    idDoc: { tipoDte: 56, formaPago: 2 },
    receptor: receptorDte(d.receptor),
    detalle: [{ nombre: d.glosa.slice(0, 80), codigoItem: 'INTERES-MORA', unidad: 'UN', cantidad: 1, precioUnitario: d.neto }],
    referencias: [
      {
        tipoDocRef: String(d.referencia.tipoDte),
        folioRef: d.referencia.folio,
        fechaRef: d.referencia.fecha,
        codRef: 3,
        razonRef: d.glosa.slice(0, 90),
      },
    ],
    origen: { sistema: 'erp-ia', ventaId: d.ventaId, numero: d.numero },
  };
}

/** Datos de Aduana de una venta de exportación tal como se guardan en `ventas.aduana` (códigos del Anexo 51). */
export interface AduanaVenta {
  modalidad: number;
  clausula: number;
  totalClausula: number;
  via: number;
  puertoEmbarque: number;
  puertoDesembarque: number;
  paisDestino: number;
  formaPago: number;
  flete: number | null;
  seguro: number | null;
  totalBultos: number | null;
  tipoBulto: number | null;
  pesoBruto: number | null;
  pesoNeto: number | null;
  unidadPeso: number | null;
  nombreTransporte: string | null;
  /** 1 contado, 2 crédito (FmaPago del documento). */
  condicion: 'contado' | 'credito';
}

/**
 * Factura de exportación (110, hito C7.2). Los montos van en la moneda de la venta; todo es exento. El receptor va sin
 * RUT (API_SII usa 55555555-5) y con su dirección en el extranjero; su identificador fiscal y su país van en
 * `exportacion.extranjero`.
 */
export function cuerpoExportacion(v: {
  id: string;
  numero: number;
  glosaMoneda: string;
  tipoCambio: number;
  lineas: { descripcion: string; sku: string; unidad: string; cantidad: number; precioUnitarioOrigen: number; series?: string[] }[];
  receptor: { razonSocial: string; direccion: string | null; ciudad: string | null; email: string | null; pais: number; identificadorFiscal: string | null };
  aduana: AduanaVenta;
}) {
  const a = v.aduana;
  const opcional = <T>(clave: string, valor: T | null | undefined) => (valor === null || valor === undefined ? {} : { [clave]: valor });
  return {
    idDoc: { tipoDte: 110, formaPago: a.condicion === 'contado' ? 1 : 2 },
    receptor: {
      razonSocial: v.receptor.razonSocial.slice(0, 100),
      direccion: cortar(v.receptor.direccion, 70),
      ciudad: cortar(v.receptor.ciudad, 20),
      correo: cortar(v.receptor.email, 80),
    },
    detalle: v.lineas.map((l) => ({
      nombre: l.descripcion.slice(0, 80),
      ...descripcionSeries(l.series),
      codigoItem: l.sku.slice(0, 35),
      unidad: l.unidad.slice(0, 4),
      cantidad: l.cantidad,
      precioUnitario: l.precioUnitarioOrigen,
      exento: true,
    })),
    exportacion: {
      moneda: v.glosaMoneda,
      tipoCambio: v.tipoCambio,
      formaPagoExportacion: a.formaPago,
      extranjero: { ...(v.receptor.identificadorFiscal ? { numId: v.receptor.identificadorFiscal.slice(0, 20) } : {}), nacionalidad: v.receptor.pais },
      aduana: {
        codigoModalidadVenta: a.modalidad,
        codigoClausulaVenta: a.clausula,
        totalClausulaVenta: a.totalClausula,
        codigoViaTransporte: a.via,
        ...opcional('nombreTransporte', a.nombreTransporte ? a.nombreTransporte.slice(0, 40) : null),
        codigoPuertoEmbarque: a.puertoEmbarque,
        codigoPuertoDesembarque: a.puertoDesembarque,
        ...opcional('pesoBruto', a.pesoBruto),
        ...opcional('codigoUnidadPesoBruto', a.pesoBruto ? a.unidadPeso : null),
        ...opcional('pesoNeto', a.pesoNeto),
        ...opcional('codigoUnidadPesoNeto', a.pesoNeto ? a.unidadPeso : null),
        totalItems: v.lineas.length,
        totalBultos: a.totalBultos ?? 1,
        ...(a.tipoBulto ? { bultos: [{ codigoTipo: a.tipoBulto, cantidad: a.totalBultos ?? 1 }] } : {}),
        ...opcional('montoFlete', a.flete || null),
        ...opcional('montoSeguro', a.seguro || null),
        codigoPaisReceptor: v.receptor.pais,
        codigoPaisDestino: a.paisDestino,
      },
    },
    origen: { sistema: 'erp-ia', ventaId: v.id, numero: v.numero },
  };
}
