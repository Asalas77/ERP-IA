import { calcularTotales, normalizarRut, precioUnitarioNeto } from '@erpia/dominio';

/**
 * Arma los cuerpos de POST /v1/empresas/{rut}/documentos de API_SII a partir de ventas y devoluciones.
 * - Boleta (39/41): precios con IVA y el descuento como porcentaje; API_SII calcula lo mismo que el POS.
 * - Factura (33/34) y nota de crédito: cada línea va con su precio neto (6 decimales) ya descontado, para que el
 *   neto de la línea coincida al peso con el que calculó ERP-IA.
 */

export interface LineaDocumento {
  descripcion: string;
  sku: string;
  unidad: string;
  cantidad: number;
  precioUnitario: number;
  descuentoPorcentaje: number;
  exento: boolean;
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

const item = (l: LineaDocumento) => ({
  nombre: l.descripcion.slice(0, 80),
  codigoItem: l.sku.slice(0, 35),
  unidad: l.unidad.slice(0, 4),
  cantidad: l.cantidad,
  ...(l.exento ? { exento: true } : {}),
});

/** Detalle con precios netos ya descontados (facturas y notas de crédito de facturas). */
function detalleNeto(lineas: LineaDocumento[]) {
  const t = calcularTotales(lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.precioUnitario, descuentoPorcentaje: l.descuentoPorcentaje, exento: l.exento })), 'factura');
  return lineas.map((l, i) => ({ ...item(l), precioUnitario: precioUnitarioNeto(t.lineas[i].neto, l.cantidad) }));
}

/** Detalle con precios con IVA y descuento en porcentaje (boletas). */
function detalleBruto(lineas: LineaDocumento[]) {
  return lineas.map((l) => ({
    ...item(l),
    precioUnitario: l.precioUnitario,
    ...(l.descuentoPorcentaje > 0 ? { descuentoPorcentaje: l.descuentoPorcentaje } : {}),
  }));
}

export function cuerpoVenta(v: { id: string; numero: number; tipo: 33 | 34 | 39 | 41; lineas: LineaDocumento[]; receptor: Receptor | null }) {
  const boleta = v.tipo === 39 || v.tipo === 41;
  return {
    idDoc: boleta ? { tipoDte: v.tipo, indServicio: 3 } : { tipoDte: v.tipo, formaPago: 1 },
    ...(v.receptor ? { receptor: receptorDte(v.receptor) } : {}),
    detalle: boleta ? detalleBruto(v.lineas) : detalleNeto(v.lineas),
    origen: { sistema: 'erp-ia', ventaId: v.id, numero: v.numero },
  };
}

/**
 * Nota de crédito (61) de una devolución. Con código 1 anula el documento completo; con código 3 corrige montos.
 * Una nota de crédito siempre lleva precios netos, aunque el documento original sea una boleta.
 */
export function cuerpoNotaCredito(d: {
  devolucionId: string;
  lineas: LineaDocumento[];
  receptor: Receptor;
  referencia: { tipoDte: number; folio: number; fecha: string };
  codigoReferencia: 1 | 3;
  motivo: string;
}) {
  return {
    idDoc: { tipoDte: 61 },
    receptor: receptorDte(d.receptor),
    detalle: detalleNeto(d.lineas),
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
