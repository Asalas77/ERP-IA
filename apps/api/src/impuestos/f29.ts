import { CODIGOS_F29, CodigoF29, GLOSA_IVA_NO_RECUPERABLE } from './f29-codigos';

/**
 * Cálculo de la propuesta de F29. Es puro: recibe los documentos del período ya leídos y devuelve las líneas con su
 * origen y sus advertencias. Los códigos y su estado de validación están en f29-codigos.ts.
 */

export interface DocumentoLinea {
  id: string | null;
  /** documento: documento tributario emitido; venta: venta sin documento electrónico; compra: documento de proveedor. */
  tipo: 'documento' | 'venta' | 'compra';
  tipoDte: number | null;
  folio: number | null;
  monto: number;
  /** Ventas: documento tributario emitido (para abrir su PDF) y venta de origen. */
  documentoId?: string | null;
  ventaId?: string | null;
  /** Ruta de la pantalla del documento: la compra o el documento emitido (las ventas sin documento no tienen). */
  enlace: string | null;
}

export interface LineaF29 {
  codigo: number | null;
  /** Identifica las líneas informativas del IVA de uso común, que no tienen código en el formulario. */
  clave?: 'uso_comun_porcentaje' | 'uso_comun_sin_credito';
  glosa: string;
  monto: number;
  cantidad?: number;
  /** Código del F29 donde va la cantidad (por ejemplo 503 para la cantidad de facturas de la línea 502). */
  codigoCantidad?: number;
  seccion: CodigoF29['seccion'] | 'informacion';
  origen: { tipo: 'documentos' | 'calculo' | 'manual'; detalle?: string };
  documentos?: DocumentoLinea[];
}

/** Venta del período: un documento emitido o una venta sin documento electrónico (con el tipo que le correspondería). */
export interface VentaF29 {
  id: string;
  tipo: 'documento' | 'venta';
  tipoDte: 33 | 34 | 39 | 41 | 56 | 61 | 110;
  folio: number | null;
  neto: number;
  exento: number;
  iva: number;
  total: number;
  sinDocumento: boolean;
  documentoId: string | null;
  ventaId: string | null;
}

/** Uso del IVA de una compra: ventas afectas, uso común (crédito proporcional) o ventas exentas (sin crédito). */
export const USOS_IVA = ['afecto', 'comun', 'exento'] as const;
export type UsoIva = (typeof USOS_IVA)[number];

export interface CompraF29 {
  id: string;
  tipo: string;
  tipoDte: number | null;
  folio: number | null;
  neto: number;
  exento: number;
  iva: number;
  ivaNoRecuperable: number;
  retencion: number;
  total: number;
  /** Anticipo de IVA que trae la factura (harina, carne, faenamiento). */
  ivaAnticipado: number;
  /** Para qué se usa la compra; sin informar, para ventas afectas (crédito completo). */
  usoIva?: UsoIva;
  /** Factura mayoritariamente de activo fijo (ver CompraDoc en datos.ts). */
  activoFijo: boolean;
}

/** Importación con su DIN pagada en el período: el IVA pagado en Aduana da crédito (línea 535). */
export interface ImportacionF29 {
  id: string;
  numero: number;
  dinNumero: string | null;
  iva: number;
}

export interface EntradaF29 {
  periodo: string;
  /** Porcentaje (0,25 = 0,25 %). */
  tasaPpm: number;
  rubro: string;
  ventas: VentaF29[];
  compras: CompraF29[];
  /** Hito C7.2: importaciones con la DIN pagada en el período (IVA de importación). */
  importaciones?: ImportacionF29[];
  /** Facturas de venta con bebidas afectas al impuesto adicional (ILA), y el neto de esas líneas. */
  facturasConIla?: { cantidad: number; neto: number };
  remanente: {
    /** Declaración del mes anterior: su línea 77. */
    anterior: { periodo: string; monto77: number } | null;
    utmActual: number | null;
    utmAnterior: number | null;
    /** Remanente ingresado a mano: gana sobre el calculado. */
    manual: number | null;
  };
  /**
   * Proporción del IVA de uso común (artículo 43 del reglamento del IVA): ventas netas afectas y totales acumuladas en
   * el año desde el primer mes con compras de uso común. `manual`: porcentaje ingresado a mano, que gana.
   */
  proporcion?: { desde: string; afectas: number; total: number; manual: number | null };
  /** Anticipo de IVA: remanente del mes anterior (su código 573) y lo que se ingresa a mano (null si no hay). */
  anticipo: { monto573: number; remanenteManual: number | null; devolucion: number | null };
}

export interface ResultadoF29 {
  lineas: LineaF29[];
  advertencias: string[];
}

const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;
const suma = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

/** Período anterior a AAAA-MM. */
export function periodoAnterior(periodo: string): string {
  let anio = Number(periodo.slice(0, 4));
  let mes = Number(periodo.slice(5, 7)) - 1;
  if (mes < 1) {
    mes = 12;
    anio--;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

function linea(c: CodigoF29, monto: number, extra: Partial<LineaF29> = {}): LineaF29 {
  return {
    codigo: c.codigo, glosa: c.glosa, monto, seccion: c.seccion, origen: { tipo: 'calculo' },
    ...(c.codigoCantidad !== undefined ? { codigoCantidad: c.codigoCantidad } : {}),
    ...extra,
  };
}

/** Línea que suma un monto de documentos, con su cantidad y el detalle de cada uno. */
function deDocumentos(c: CodigoF29, docs: DocumentoLinea[], detalle?: string): LineaF29 {
  return linea(c, suma(docs, (d) => d.monto), { cantidad: docs.length, origen: { tipo: 'documentos', ...(detalle ? { detalle } : {}) }, documentos: docs });
}

const docVenta = (v: VentaF29, monto: number): DocumentoLinea => ({
  id: v.id, tipo: v.tipo, tipoDte: v.tipoDte, folio: v.folio, monto, documentoId: v.documentoId, ventaId: v.ventaId, enlace: v.tipo === 'documento' ? `/documentos?documento=${v.id}` : null,
});
const docCompra = (c: CompraF29, monto: number): DocumentoLinea => ({ id: c.id, tipo: 'compra', tipoDte: c.tipoDte, folio: c.folio, monto, enlace: `/compras/${c.id}` });

/** Porcentaje del IVA de uso común que da crédito, con un decimal (el libro de compras informa el factor con tres). */
export function porcentajeUsoComun(p: NonNullable<EntradaF29['proporcion']>): number {
  if (p.manual !== null) return p.manual;
  if (p.total <= 0) return 100;
  return Math.round(Math.min(1, Math.max(0, p.afectas) / p.total) * 1000) / 10;
}

/** Neto y exento de unas ventas que cuentan para la proporción. Las exportaciones dan derecho a crédito: van como afectas. */
export function baseProporcion(ventas: VentaF29[]): { afectas: number; total: number } {
  const r = { afectas: 0, total: 0 };
  for (const v of ventas) {
    const s = v.tipoDte === 61 ? -1 : 1;
    r.afectas += s * (v.neto + (v.tipoDte === 110 ? v.exento : 0));
    r.total += s * (v.neto + v.exento);
  }
  return r;
}

export function calcularF29(e: EntradaF29): ResultadoF29 {
  const C = CODIGOS_F29;
  const advertencias: string[] = [];
  const comunes = e.compras.filter((c) => c.usoIva === 'comun' && c.iva - c.ivaNoRecuperable > 0);
  const porcentaje = e.proporcion ? porcentajeUsoComun(e.proporcion) : 100;
  const recuperable = (c: CompraF29) => c.iva - c.ivaNoRecuperable;
  const ivaCredito = (c: CompraF29) => (c.usoIva === 'comun' ? Math.round((recuperable(c) * porcentaje) / 100) : recuperable(c));
  const ventas = (dte: number[]) => e.ventas.filter((v) => dte.includes(v.tipoDte));

  /* ---------------------------------------------------------------- débitos */
  const sinDoc = e.ventas.filter((v) => v.sinDocumento);
  const l502 = deDocumentos(C.facturasEmitidas, ventas([33]).map((v) => docVenta(v, v.iva)), sinDoc.some((v) => v.tipoDte === 33) ? 'Incluye ventas con factura sin documento electrónico' : undefined);
  const l111 = deDocumentos(C.boletas, ventas([39]).map((v) => docVenta(v, v.iva)), sinDoc.some((v) => v.tipoDte === 39) ? 'Incluye ventas con boleta sin documento electrónico' : 'Las boletas exentas (41) no tienen IVA');
  const l513 = deDocumentos(C.notasDebitoEmitidas, ventas([56]).map((v) => docVenta(v, v.iva)));
  const l509 = deDocumentos(C.notasCreditoEmitidas, ventas([61]).map((v) => docVenta(v, v.iva)));
  // Hito C7.2: las exportaciones no generan débito; se informan solo si hubo (así el F29 sin exportaciones no cambia).
  const exportaciones = ventas([110]);
  const l20 = exportaciones.length
    ? deDocumentos(C.exportaciones, exportaciones.map((v) => docVenta(v, v.exento + v.neto)), 'Facturas de exportación (110): exentas, no suman al total de débitos')
    : null;
  if (l20) advertencias.push('Las exportaciones (código 20) deben validarlas tu contador antes de presentar');
  const total538 = l502.monto + l111.monto + l513.monto - l509.monto;
  const l538 = linea(C.totalDebitos, total538, { origen: { tipo: 'calculo', detalle: '502 + 111 + 513 − 509' } });

  /* ---------------------------------------------------------------- créditos */
  const delGiro = e.compras.filter((c) => (c.tipo === 'factura' || c.tipo === 'factura_compra') && !c.activoFijo);
  const l520 = deDocumentos(C.facturasRecibidas, delGiro.map((c) => docCompra(c, ivaCredito(c))), 'IVA recuperable de las facturas (33) y facturas de compra (46) aceptadas');
  const activo = e.compras.filter((c) => (c.tipo === 'factura' || c.tipo === 'factura_compra') && c.activoFijo);
  const l525 = deDocumentos(C.activoFijo, activo.map((c) => docCompra(c, ivaCredito(c))));
  const l528 = deDocumentos(C.notasCreditoRecibidas, e.compras.filter((c) => c.tipo === 'nota_credito').map((c) => docCompra(c, ivaCredito(c))));
  const l532 = deDocumentos(C.notasDebitoRecibidas, e.compras.filter((c) => c.tipo === 'nota_debito').map((c) => docCompra(c, ivaCredito(c))));

  let l504: LineaF29;
  const r = e.remanente;
  if (r.manual !== null) {
    l504 = linea(C.remanenteAnterior, r.manual, { origen: { tipo: 'manual', detalle: 'Ingresado a mano' } });
  } else if (r.anterior) {
    const ant = r.anterior;
    if (r.utmActual && r.utmAnterior) {
      const reajustado = Math.round((ant.monto77 * r.utmActual) / r.utmAnterior);
      l504 = linea(C.remanenteAnterior, reajustado, {
        origen: { tipo: 'calculo', detalle: `Código 77 de ${mesTexto(ant.periodo)} (${pesos(ant.monto77)}) reajustado por la UTM (${pesos(r.utmActual)} / ${pesos(r.utmAnterior)})` },
      });
    } else {
      l504 = linea(C.remanenteAnterior, ant.monto77, { origen: { tipo: 'calculo', detalle: `Código 77 de ${mesTexto(ant.periodo)}, sin reajuste` } });
      if (ant.monto77 > 0) {
        advertencias.push(`Falta la UTM de ${mesTexto(ant.periodo)} o de ${mesTexto(e.periodo)}: el remanente del mes anterior no se reajustó. Ingrésala en la configuración tributaria`);
      }
    }
  } else {
    l504 = linea(C.remanenteAnterior, 0, { origen: { tipo: 'calculo', detalle: 'Sin declaración del mes anterior en ERP-IA' } });
    advertencias.push('Si tenías remanente del mes anterior, ingrésalo');
  }
  // Hito C7.2: IVA de las DIN pagadas en el período; la línea aparece solo si hubo importaciones.
  const importaciones = e.importaciones ?? [];
  const l535 = importaciones.length
    ? linea(C.ivaImportaciones, suma(importaciones, (i) => i.iva), {
        cantidad: importaciones.length,
        origen: { tipo: 'documentos', detalle: 'IVA pagado en las DIN del período' },
        documentos: importaciones.map((i) => ({ id: i.id, tipo: 'compra' as const, tipoDte: null, folio: i.dinNumero === null ? null : Number(i.dinNumero) || null, monto: i.iva, enlace: `/importaciones/${i.id}` })),
      })
    : null;
  if (l535) advertencias.push('El IVA de importaciones (código 535) debe validarlo tu contador antes de presentar');
  const total537 = l520.monto + l525.monto - l528.monto + l532.monto + l504.monto + (l535?.monto ?? 0);
  const l537 = linea(C.totalCreditos, total537, { origen: { tipo: 'calculo', detalle: `520 + 525 − 528 + 532 + 504${l535 ? ' + 535' : ''}` } });

  const noRecuperables = e.compras.filter((c) => c.ivaNoRecuperable > 0);
  const lNoRec: LineaF29 = {
    codigo: null, glosa: GLOSA_IVA_NO_RECUPERABLE, monto: suma(noRecuperables, (c) => c.ivaNoRecuperable), cantidad: noRecuperables.length, seccion: 'informacion',
    origen: { tipo: 'documentos', detalle: 'Solo informativo: no entra a los créditos' }, documentos: noRecuperables.map((c) => docCompra(c, c.ivaNoRecuperable)),
  };

  const usoComun: LineaF29[] = [];
  if (e.proporcion && (comunes.length || e.proporcion.manual !== null)) {
    const { desde, afectas, total, manual } = e.proporcion;
    const meses = desde === e.periodo ? mesTexto(desde) : `${mesTexto(desde)} a ${mesTexto(e.periodo)}`;
    usoComun.push(
      {
        codigo: null, clave: 'uso_comun_porcentaje', glosa: 'Porcentaje del IVA de uso común que da crédito', monto: porcentaje, seccion: 'informacion',
        origen: manual !== null
          ? { tipo: 'manual', detalle: 'Ingresado a mano' }
          : { tipo: 'calculo', detalle: total > 0 ? `Ventas afectas ${pesos(afectas)} de ${pesos(total)} netos, ${meses}` : `Sin ventas de ${meses}: se toma el crédito completo` },
      },
      {
        codigo: null, clave: 'uso_comun_sin_credito', glosa: 'IVA de uso común sin derecho a crédito', cantidad: comunes.length, seccion: 'informacion',
        monto: suma(comunes, (c) => (c.tipo === 'nota_credito' ? -1 : 1) * (recuperable(c) - ivaCredito(c))),
        origen: { tipo: 'documentos', detalle: 'Ya está descontado de los créditos; pasa a gasto al presentar el F29' },
        documentos: comunes.map((c) => docCompra(c, (c.tipo === 'nota_credito' ? -1 : 1) * (recuperable(c) - ivaCredito(c)))),
      },
    );
    advertencias.push('El crédito proporcional del IVA de uso común debe validarlo tu contador antes de presentar');
  }

  /* ---------------------------------------------------------------- determinación */
  const l89 = linea(C.ivaDeterminado, Math.max(0, total538 - total537), { origen: { tipo: 'calculo', detalle: 'máx(0, 538 − 537)' } });
  const l77 = linea(C.remanenteSiguiente, Math.max(0, total537 - total538), { origen: { tipo: 'calculo', detalle: 'máx(0, 537 − 538)' } });

  /* ---------------------------------------------------------------- anticipo de IVA (aparece solo si lo hay) */
  const conAnticipo = e.compras.filter((c) => c.ivaAnticipado > 0);
  const a = e.anticipo;
  const anticipos: LineaF29[] = [];
  let imputado = 0;
  if (conAnticipo.length || a.monto573 > 0 || a.remanenteManual !== null || a.devolucion !== null) {
    const l556 = deDocumentos(C.anticipoPeriodo, conAnticipo.map((c) => docCompra(c, c.tipo === 'nota_credito' ? -c.ivaAnticipado : c.ivaAnticipado)), 'Facturas aceptadas, menos notas de crédito');
    const conUtm = r.utmActual && r.utmAnterior;
    const l557 =
      a.remanenteManual !== null
        ? linea(C.anticipoRemanenteAnterior, a.remanenteManual, { origen: { tipo: 'manual', detalle: 'Ingresado a mano' } })
        : linea(C.anticipoRemanenteAnterior, conUtm ? Math.round((a.monto573 * r.utmActual!) / r.utmAnterior!) : a.monto573, {
            origen: { tipo: 'calculo', detalle: a.monto573 ? `Código 573 del mes anterior (${pesos(a.monto573)})${conUtm ? ' reajustado por la UTM' : ', sin reajuste'}` : 'Sin remanente del mes anterior en ERP-IA' },
          });
    if (a.remanenteManual === null && a.monto573 > 0 && !conUtm) advertencias.push('El remanente de IVA anticipado no se reajustó: falta la UTM de este mes o del anterior. Ingrésala en la configuración tributaria');
    const l558 = linea(C.anticipoDevolucion, a.devolucion ?? 0, {
      origen: a.devolucion === null ? { tipo: 'calculo', detalle: 'Sin devolución solicitada' } : { tipo: 'manual', detalle: 'Ingresada a mano' },
    });
    const l543 = linea(C.anticipoTotal, Math.max(0, l556.monto + l557.monto - l558.monto), { origen: { tipo: 'calculo', detalle: '556 + 557 − 558' } });
    imputado = Math.min(l543.monto, l89.monto);
    const l598 = linea(C.anticipoImputado, imputado, { origen: { tipo: 'calculo', detalle: 'El menor entre 543 y 89' } });
    const l573 = linea(C.anticipoRemanente, l543.monto - imputado, { origen: { tipo: 'calculo', detalle: '543 − 598' } });
    anticipos.push(l556, l557, l558, l543, l598, l573);
    advertencias.push('El IVA anticipado (códigos 556 a 598) debe validarlo tu contador antes de presentar');
  }

  /* ---------------------------------------------------------------- PPM */
  const signo = (v: VentaF29) => (v.tipoDte === 61 ? -1 : 1);
  const l563 = linea(C.basePpm, suma(e.ventas, (v) => signo(v) * (v.neto + v.exento)), {
    cantidad: e.ventas.length,
    origen: { tipo: 'documentos', detalle: 'Neto + exento de las ventas − notas de crédito + notas de débito' },
    documentos: e.ventas.map((v) => docVenta(v, signo(v) * (v.neto + v.exento))),
  });
  const l115 = linea(C.tasaPpm, e.tasaPpm, { origen: { tipo: 'calculo', detalle: 'Tasa de PPM de la configuración tributaria' } });
  const l62 = linea(C.ppm, Math.round((l563.monto * e.tasaPpm) / 100), { origen: { tipo: 'calculo', detalle: '563 × 115 / 100' } });

  /* ---------------------------------------------------------------- retenciones */
  const l151 = deDocumentos(C.retencionHonorarios, e.compras.filter((c) => c.tipo === 'boleta_honorarios').map((c) => docCompra(c, c.retencion)), 'Retención de las boletas de honorarios aceptadas');
  const l39 = deDocumentos(C.retencionIvaCompras, e.compras.filter((c) => c.tipo === 'factura_compra').map((c) => docCompra(c, c.retencion)), 'Debe validarlo tu contador');
  if (l39.monto > 0) advertencias.push('La retención de IVA de las facturas de compra (código 39) debe validarla tu contador antes de presentar');
  const l48 = linea(C.impuestoUnico, 0, { origen: { tipo: 'calculo', detalle: 'Llega desde RRHH (hito C6)' } });

  /* ---------------------------------------------------------------- total */
  const l91 = linea(C.totalAPagar, l89.monto - imputado + l62.monto + l151.monto + l39.monto + l48.monto, { origen: { tipo: 'calculo', detalle: `89${anticipos.length ? ' − 598' : ''} + 62 + 151 + 39 + 48` } });

  /* ---------------------------------------------------------------- advertencias */
  if (sinDoc.length) {
    const total = suma(sinDoc, (v) => v.total);
    const iva = suma(sinDoc, (v) => v.iva);
    advertencias.unshift(
      `Hay ${sinDoc.length} venta${sinDoc.length === 1 ? '' : 's'} sin documento electrónico por ${pesos(total)} (IVA ${pesos(iva)}): se incluyen en el F29 porque hubo venta. Emite sus documentos o revísalas con tu contador`,
    );
  }
  // Las exportaciones no obligan a proporcionalizar el crédito (el exportador lo recupera): no cuentan aquí.
  const noNC = e.ventas.filter((v) => v.tipoDte !== 61 && v.tipoDte !== 110);
  if (suma(noNC, (v) => v.exento) > 0 && suma(noNC, (v) => v.neto) > 0 && !e.compras.some((c) => c.usoIva === 'comun' || c.usoIva === 'exento')) {
    advertencias.push('Hubo ventas exentas y afectas: indica qué compras son de uso común o para ventas exentas, porque su IVA no da todo el crédito');
  }
  // La venta al consumidor final no lleva ILA (el de las compras ya es costo); la venta a otro comerciante, sí.
  const ila = e.facturasConIla;
  if (ila?.cantidad) {
    advertencias.push(
      `Hay ${ila.cantidad === 1 ? '1 factura' : `${ila.cantidad} facturas`} con bebidas afectas al impuesto adicional (ILA) por ${pesos(ila.neto)} neto: ` +
        'si el comprador es otro comerciante, ese impuesto y su crédito se declaran aparte; revísalo con tu contador',
    );
  }

  return {
    lineas: [l502, l111, l513, l509, ...(l20 ? [l20] : []), l538, l520, l525, l528, l532, ...(l535 ? [l535] : []), l504, l537, lNoRec, ...usoComun, l89, l77, ...anticipos, l563, l115, l62, l151, l39, l48, l91],
    advertencias,
  };
}

/** Monto de un código en las líneas (0 si no está). */
export const montoDe = (lineas: LineaF29[], codigo: number): number => lineas.find((l) => l.codigo === codigo)?.monto ?? 0;
