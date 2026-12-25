import type { CompraDoc, VentaDoc, VentasPeriodo } from './datos';

/**
 * Libros de compras y ventas del período, armados desde lo registrado en ERP-IA. Es puro: recibe los documentos ya
 * leídos (ver datos.ts). Las notas de crédito van con signo negativo.
 */

export type TipoLibro = 'compras' | 'ventas';

export interface FilaLibro {
  id: string | null;
  tipoDte: number | null;
  folio: number | null;
  fecha: string;
  rut: string | null;
  razonSocial: string | null;
  exento: number;
  neto: number;
  /** En compras: IVA recuperable. */
  iva: number;
  ivaNoRecuperable: number;
  otrosImpuestos: number;
  retencion: number;
  total: number;
  enlace: string | null;
  /** Compras: si el documento da derecho a crédito fiscal. */
  credito?: boolean;
  /** Compras: tipo de documento de ERP-IA (factura, boleta_honorarios...). */
  tipo?: string;
  /** Ventas: estado del documento. */
  estado?: string;
  /** Ventas: documento tributario (para abrir su PDF) y venta de origen. */
  documentoId?: string | null;
  ventaId?: string | null;
  /** Resúmenes de boletas: cuántas son y su rango de folios. */
  cantidad?: number;
  folioDesde?: number | null;
  folioHasta?: number | null;
}

export interface Totales {
  cantidad: number;
  exento: number;
  neto: number;
  iva: number;
  ivaNoRecuperable: number;
  otrosImpuestos: number;
  retencion: number;
  total: number;
}

export interface SeccionLibro {
  clave: string;
  titulo: string;
  documentos: FilaLibro[];
  totales: Totales;
}

export interface Libro {
  periodo: string;
  tipo: TipoLibro;
  secciones: SeccionLibro[];
  totales: Totales;
  advertencias: string[];
}

const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;

export function sumar(filas: FilaLibro[]): Totales {
  const t: Totales = { cantidad: 0, exento: 0, neto: 0, iva: 0, ivaNoRecuperable: 0, otrosImpuestos: 0, retencion: 0, total: 0 };
  for (const f of filas) {
    t.cantidad += f.cantidad ?? 1;
    t.exento += f.exento;
    t.neto += f.neto;
    t.iva += f.iva;
    t.ivaNoRecuperable += f.ivaNoRecuperable;
    t.otrosImpuestos += f.otrosImpuestos;
    t.retencion += f.retencion;
    t.total += f.total;
  }
  return t;
}

function sumarTotales(ts: Totales[]): Totales {
  const t: Totales = { cantidad: 0, exento: 0, neto: 0, iva: 0, ivaNoRecuperable: 0, otrosImpuestos: 0, retencion: 0, total: 0 };
  for (const x of ts) for (const k of Object.keys(t) as (keyof Totales)[]) t[k] += x[k];
  return t;
}

const seccion = (clave: string, titulo: string, documentos: FilaLibro[]): SeccionLibro => ({ clave, titulo, documentos, totales: sumar(documentos) });

/* ------------------------------------------------------------------------------------------------ ventas */

function filaVenta(d: VentaDoc): FilaLibro {
  const s = d.tipoDte === 61 ? -1 : 1;
  return {
    id: d.id, tipoDte: d.tipoDte, folio: d.folio, fecha: d.fecha, rut: d.rut, razonSocial: d.razonSocial, exento: s * d.exento, neto: s * d.neto, iva: s * d.iva,
    ivaNoRecuperable: 0, otrosImpuestos: s * d.impuestoAdicional, retencion: 0, total: s * d.total, estado: d.estado,
    documentoId: d.documentoId, ventaId: d.ventaId,
    enlace: d.documentoId ? `/documentos?documento=${d.documentoId}` : null,
  };
}

/** Boletas resumidas por día y tipo, con su cantidad y su rango de folios. */
function resumenBoletas(boletas: VentaDoc[]): FilaLibro[] {
  const grupos = new Map<string, VentaDoc[]>();
  for (const b of boletas) {
    const k = `${b.fecha}|${b.tipoDte}`;
    grupos.set(k, [...(grupos.get(k) ?? []), b]);
  }
  return [...grupos.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, docs]) => {
      const folios = docs.map((d) => d.folio).filter((f): f is number => f !== null);
      const t = sumar(docs.map(filaVenta));
      return {
        id: null, tipoDte: docs[0].tipoDte, folio: null, fecha: docs[0].fecha, rut: null, razonSocial: null, exento: t.exento, neto: t.neto, iva: t.iva,
        ivaNoRecuperable: 0, otrosImpuestos: 0, retencion: 0, total: t.total, enlace: null, cantidad: docs.length,
        folioDesde: folios.length ? Math.min(...folios) : null, folioHasta: folios.length ? Math.max(...folios) : null,
      };
    });
}

export function libroVentas(periodo: string, v: VentasPeriodo): Libro {
  const de = (tipos: number[]) => v.documentos.filter((d) => tipos.includes(d.tipoDte));
  const secciones = [
    seccion('facturas', 'Facturas', de([33, 34]).map(filaVenta)),
    seccion('boletas', 'Boletas (resumen por día)', resumenBoletas(de([39, 41]))),
    seccion('notasDebito', 'Notas de débito', de([56]).map(filaVenta)),
    seccion('notasCredito', 'Notas de crédito', de([61]).map(filaVenta)),
    // Hito C7.2: la sección aparece solo si hubo facturas de exportación (así el libro sin exportaciones no cambia).
    ...(de([110]).length ? [seccion('exportaciones', 'Facturas de exportación', de([110]).map(filaVenta))] : []),
    seccion('sinDocumento', 'Ventas sin documento electrónico', v.sinDocumento.map((d) => ({ ...filaVenta(d), enlace: null }))),
  ];
  const excluidos = seccion('excluidos', 'Anulados y rechazados (no cuentan)', v.excluidos.map(filaVenta));
  const advertencias: string[] = [];
  if (v.sinDocumento.length) {
    const total = v.sinDocumento.reduce((a, d) => a + d.total, 0);
    const n = v.sinDocumento.length;
    advertencias.push(`Hay ${n} venta${n === 1 ? '' : 's'} sin documento electrónico por ${pesos(total)}: el F29 las cuenta porque hubo venta, pero no van en el libro electrónico`);
  }
  if (v.excluidos.length) advertencias.push(`${v.excluidos.length} documento${v.excluidos.length === 1 ? '' : 's'} anulado${v.excluidos.length === 1 ? '' : 's'} o rechazado${v.excluidos.length === 1 ? '' : 's'} no se cuentan`);
  return { periodo, tipo: 'ventas', secciones: [...secciones, excluidos], totales: sumarTotales(secciones.map((s) => s.totales)), advertencias };
}

/* ------------------------------------------------------------------------------------------------ compras */

/** Tipos de compra que dan derecho a crédito fiscal. */
const CON_CREDITO = ['factura', 'factura_compra', 'nota_debito', 'nota_credito'];

function filaCompra(c: CompraDoc): FilaLibro {
  const s = c.tipo === 'nota_credito' ? -1 : 1;
  const credito = CON_CREDITO.includes(c.tipo) && c.iva - c.ivaNoRecuperable > 0;
  return {
    id: c.id, tipoDte: c.tipoDte, folio: c.folio, fecha: c.fecha, rut: c.rut, razonSocial: c.razonSocial, exento: s * c.exento, neto: s * c.neto,
    iva: s * (c.iva - c.ivaNoRecuperable), ivaNoRecuperable: s * c.ivaNoRecuperable, otrosImpuestos: s * c.otrosImpuestos, retencion: s * c.retencion,
    total: s * c.total, enlace: `/compras/${c.id}`, credito, tipo: c.tipo,
  };
}

export function libroCompras(periodo: string, compras: CompraDoc[]): Libro {
  const de = (tipos: string[]) => compras.filter((c) => tipos.includes(c.tipo)).map(filaCompra);
  const secciones = [
    seccion('facturas', 'Facturas y notas de proveedores', de(['factura', 'factura_exenta', 'nota_debito', 'nota_credito'])),
    seccion('facturasCompra', 'Facturas de compra (46)', de(['factura_compra'])),
    seccion('honorarios', 'Boletas de honorarios', de(['boleta_honorarios'])),
    seccion('sinCredito', 'Boletas y gastos sin documento (no dan crédito)', de(['boleta', 'sin_documento']).map((f) => ({ ...f, credito: false }))),
  ];
  const advertencias: string[] = [];
  const noRec = compras.reduce((a, c) => a + c.ivaNoRecuperable, 0);
  if (noRec > 0) advertencias.push(`El IVA no recuperable (${pesos(noRec)}) no da crédito fiscal: se muestra aparte`);
  const comun = compras.reduce((a, c) => a + (c.usoIva === 'comun' ? (c.tipo === 'nota_credito' ? -1 : 1) * (c.iva - c.ivaNoRecuperable) : 0), 0);
  if (comun) advertencias.push(`Hay ${pesos(comun)} de IVA de uso común: da crédito solo en la proporción que calcula el F29`);
  return { periodo, tipo: 'compras', secciones, totales: sumarTotales(secciones.map((s) => s.totales)), advertencias };
}

/* ------------------------------------------------------------------------------------------------ CSV */

const celda = (v: string | number | boolean | null | undefined) => {
  const t = v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : String(v);
  return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** El libro en CSV para Excel: separador `;`, encabezados en español y BOM UTF-8. */
export function libroCsv(libro: Libro): string {
  const ventas = libro.tipo === 'ventas';
  const encabezado = [
    'Sección', 'Tipo DTE', 'Folio', 'Fecha', 'RUT', 'Razón social', 'Exento', 'Neto', ventas ? 'IVA' : 'IVA recuperable', 'IVA no recuperable',
    'Otros impuestos', 'Retención', 'Total', ...(ventas ? ['Cantidad', 'Folio desde', 'Folio hasta'] : ['Crédito']),
  ];
  const filas: (string | number | boolean | null | undefined)[][] = [encabezado];
  for (const s of libro.secciones) {
    for (const d of s.documentos) {
      filas.push([
        s.titulo, d.tipoDte, d.folio, d.fecha, d.rut, d.razonSocial, d.exento, d.neto, d.iva, d.ivaNoRecuperable, d.otrosImpuestos, d.retencion, d.total,
        ...(ventas ? [d.cantidad ?? 1, d.folioDesde, d.folioHasta] : [d.credito]),
      ]);
    }
  }
  const t = libro.totales;
  filas.push(['Total', null, null, null, null, null, t.exento, t.neto, t.iva, t.ivaNoRecuperable, t.otrosImpuestos, t.retencion, t.total, ...(ventas ? [t.cantidad, null, null] : [null])]);
  return `\uFEFF${filas.map((f) => f.map(celda).join(';')).join('\r\n')}\r\n`;
}
