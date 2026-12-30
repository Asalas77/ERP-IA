import { AdicionalVenta, normalizarRut } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { sumarDias } from '../comun/fechas';
import { baseProporcion, CompraF29, EntradaF29, IlaF29, ImportacionF29, LineaF29, montoDe, periodoAnterior, UsoIva, VentaF29 } from './f29';

/**
 * Lectura de las ventas y compras de un período tributario (AAAA-MM), compartida por los libros, el F29 y la
 * cuadratura del RCV. Las fechas se leen como texto (PGlite entrega las date como medianoche UTC).
 */

export const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Primer y último día de un período AAAA-MM. */
export function rangoPeriodo(periodo: string): { desde: string; hasta: string } {
  const desde = `${periodo}-01`;
  const anio = Number(periodo.slice(0, 4));
  const mes = Number(periodo.slice(5, 7));
  const siguiente = mes === 12 ? `${anio + 1}-01-01` : `${anio}-${String(mes + 1).padStart(2, '0')}-01`;
  return { desde, hasta: sumarDias(siguiente, -1) };
}

const FECHA_CL = (columna: string) => `(${columna} AT TIME ZONE 'America/Santiago')::date`;
const rutDe = (rut: number | null, dv: string | null) => (rut === null || rut === undefined || !dv ? null : normalizarRut({ cuerpo: Number(rut), dv }));

/** Un documento de venta del período, emitido o no. Montos positivos: el signo lo da el tipo (61 resta). */
export interface VentaDoc {
  /** Id del documento tributario, o de la venta si no tiene documento electrónico. */
  id: string;
  documentoId: string | null;
  ventaId: string | null;
  devolucionId: string | null;
  tipoDte: 33 | 34 | 39 | 41 | 56 | 61 | 110;
  folio: number | null;
  fecha: string;
  rut: string | null;
  razonSocial: string | null;
  exento: number;
  neto: number;
  iva: number;
  /** Impuestos adicionales (ILA) cobrados, uno por código, y su suma. */
  adicionales: AdicionalVenta[];
  impuestoAdicional: number;
  total: number;
  /** Estado del documento (o 'sin_documento'). */
  estado: string;
  sinDocumento: boolean;
  numeroVenta: number | null;
}

export interface VentasPeriodo {
  documentos: VentaDoc[];
  sinDocumento: VentaDoc[];
  /** Anulados y rechazados: no cuentan. */
  excluidos: VentaDoc[];
}

/** Hito C7.2: RUT con que el SII registra al receptor de una factura de exportación. */
const RUT_EXTRANJERO = '55555555-5';

const DTE_VALIDOS = [33, 34, 39, 41, 56, 61, 110];

/** Tipo de documento que le corresponde a una venta sin documento electrónico. */
function dteSinDocumento(tipoDocumento: string, neto: number, iva: number): VentaDoc['tipoDte'] {
  const exenta = neto === 0 && iva === 0;
  if (tipoDocumento === 'factura') return exenta ? 34 : 33;
  if (tipoDocumento === 'nota_debito') return 56;
  if (tipoDocumento === 'factura_exportacion') return 110;
  return exenta ? 41 : 39;
}

export async function ventasDelPeriodo(q: Q, periodo: string): Promise<VentasPeriodo> {
  const { desde, hasta } = rangoPeriodo(periodo);
  const docs = await q<Record<string, any>>(
    `SELECT d.id, d.tipo_dte, d.folio, d.fecha_emision::text AS fecha, d.estado, d.monto_total, d.venta_id, d.devolucion_id,
            v.neto, v.exento, v.iva, v.estado AS venta_estado, v.numero, COALESCE(v.impuesto_adicional, de.impuesto_adicional, 0) AS impuesto_adicional,
            COALESCE(v.detalle_adicional, de.detalle_adicional, '[]') AS detalle_adicional, cl.rut, cl.dv, cl.razon_social
       FROM documentos d
       LEFT JOIN ventas v ON v.id = d.venta_id
       LEFT JOIN devoluciones de ON de.id = d.devolucion_id
       LEFT JOIN clientes cl ON cl.id = COALESCE(v.cliente_id, de.cliente_id)
      WHERE d.estado <> 'por_emitir' AND d.fecha_emision BETWEEN $1::date AND $2::date
      ORDER BY d.fecha_emision, d.tipo_dte, d.folio`,
    [desde, hasta],
  );
  // Notas de crédito: neto y exento desde las líneas devueltas (guardadas a precio neto); el IVA es el resto del total.
  const devoluciones = docs.filter((d) => d.devolucion_id).map((d) => d.devolucion_id as string);
  const montosNc = new Map<string, { neto: number; exento: number }>();
  if (devoluciones.length) {
    const filas = await q<{ devolucion_id: string; neto: string; exento: string }>(
      `SELECT dl.devolucion_id,
              COALESCE(sum(CASE WHEN vl.exento THEN 0 ELSE dl.total END), 0) AS neto,
              COALESCE(sum(CASE WHEN vl.exento THEN dl.total ELSE 0 END), 0) AS exento
         FROM devolucion_lineas dl JOIN devoluciones de ON de.id = dl.devolucion_id
         JOIN venta_lineas vl ON vl.venta_id = de.venta_id AND vl.linea = dl.linea
        WHERE dl.devolucion_id = ANY($1::uuid[]) GROUP BY dl.devolucion_id`,
      [devoluciones],
    );
    for (const f of filas) montosNc.set(f.devolucion_id, { neto: Number(f.neto), exento: Number(f.exento) });
  }
  const documentos: VentaDoc[] = [];
  const excluidos: VentaDoc[] = [];
  for (const d of docs) {
    const tipoDte = Number(d.tipo_dte) as VentaDoc['tipoDte'];
    if (!DTE_VALIDOS.includes(tipoDte)) continue;
    const total = Number(d.monto_total);
    const impuestoAdicional = Number(d.impuesto_adicional);
    let neto: number, exento: number, iva: number;
    if (d.devolucion_id) {
      const m = montosNc.get(d.devolucion_id) ?? { neto: 0, exento: total - impuestoAdicional };
      neto = m.neto;
      exento = m.exento;
      iva = total - neto - exento - impuestoAdicional;
    } else {
      neto = Number(d.neto ?? 0);
      exento = Number(d.exento ?? 0);
      iva = Number(d.iva ?? 0);
    }
    const doc: VentaDoc = {
      id: d.id, documentoId: d.id, ventaId: d.venta_id, devolucionId: d.devolucion_id, tipoDte, folio: d.folio === null ? null : Number(d.folio), fecha: d.fecha,
      rut: tipoDte === 110 ? RUT_EXTRANJERO : rutDe(d.rut, d.dv), razonSocial: d.razon_social ?? null, exento, neto, iva, adicionales: d.detalle_adicional, impuestoAdicional, total, estado: d.estado, sinDocumento: false,
      numeroVenta: d.numero === null || d.numero === undefined ? null : Number(d.numero),
    };
    if (d.estado === 'anulado' || d.estado === 'rechazado' || d.venta_estado === 'anulada') excluidos.push(doc);
    else documentos.push(doc);
  }
  const sin = await q<Record<string, any>>(
    `SELECT v.id, v.numero, v.tipo_documento, v.neto, v.exento, v.iva, v.impuesto_adicional, v.detalle_adicional, v.total, ${FECHA_CL('v.creada_en')}::text AS fecha, cl.rut, cl.dv, cl.razon_social,
            d.id AS documento_id
       FROM ventas v LEFT JOIN documentos d ON d.venta_id = v.id LEFT JOIN clientes cl ON cl.id = v.cliente_id
      WHERE v.estado = 'pagada' AND (d.id IS NULL OR d.estado = 'por_emitir')
        AND ${FECHA_CL('v.creada_en')} BETWEEN $1::date AND $2::date
      ORDER BY v.creada_en`,
    [desde, hasta],
  );
  const sinDocumento: VentaDoc[] = sin.map((v) => ({
    id: v.id, documentoId: v.documento_id ?? null, ventaId: v.id, devolucionId: null, tipoDte: dteSinDocumento(v.tipo_documento, Number(v.neto), Number(v.iva)), folio: null,
    fecha: v.fecha, rut: rutDe(v.rut, v.dv), razonSocial: v.razon_social ?? null, exento: Number(v.exento), neto: Number(v.neto), iva: Number(v.iva),
    adicionales: v.detalle_adicional, impuestoAdicional: Number(v.impuesto_adicional), total: Number(v.total), estado: v.documento_id ? 'por_emitir' : 'sin_documento', sinDocumento: true, numeroVenta: Number(v.numero),
  }));
  return { documentos, sinDocumento, excluidos };
}

/** Las ventas que cuentan para el F29: los documentos vigentes y las ventas sin documento. */
export function ventasF29(v: VentasPeriodo): VentaF29[] {
  return [...v.documentos, ...v.sinDocumento].map((d) => ({
    id: d.id, tipo: d.sinDocumento ? ('venta' as const) : ('documento' as const), tipoDte: d.tipoDte, folio: d.folio, neto: d.neto, exento: d.exento, iva: d.iva,
    total: d.total, sinDocumento: d.sinDocumento, documentoId: d.documentoId, ventaId: d.ventaId, adicionales: d.adicionales,
  }));
}

export interface CompraDoc {
  id: string;
  tipo: string;
  tipoDte: number | null;
  folio: number | null;
  fecha: string;
  rut: string;
  razonSocial: string;
  proveedorId: string;
  exento: number;
  neto: number;
  iva: number;
  ivaNoRecuperable: number;
  usoIva: UsoIva;
  otrosImpuestos: number;
  /** Parte de los otros impuestos que es anticipo de IVA. */
  ivaAnticipado: number;
  retencion: number;
  total: number;
  estado: string;
  origen: string;
  /**
   * La factura es de activo fijo (línea 525 del F29): la mayor parte de su neto viene de líneas clasificadas como
   * activo fijo. Una factura mixta va completa a una sola línea (525 si es mayoritariamente activo, 520 si no).
   * Regla pendiente de validar con un contador.
   */
  activoFijo: boolean;
}

/** Compras cuyo período tributario es el indicado (su período explícito o el mes de su emisión). */
export async function comprasDelPeriodo(q: Q, periodo: string, estados: string[]): Promise<CompraDoc[]> {
  const filas = await q<Record<string, any>>(
    `SELECT c.*, c.fecha_emision::text AS fecha, p.rut, p.dv, p.razon_social,
            COALESCE((SELECT sum(l.total) FILTER (WHERE l.clase_activo_id IS NOT NULL) * 2 > sum(l.total) FROM compra_lineas l WHERE l.compra_id = c.id), false) AS activo_fijo
       FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
      WHERE COALESCE(c.periodo_tributario, to_char(c.fecha_emision, 'YYYY-MM')) = $1 AND c.estado = ANY($2::text[])
        -- Hito C7.1: los documentos de proveedores extranjeros no van al RCV, a los libros ni al F29.
        AND NOT p.extranjero
      ORDER BY c.fecha_emision, c.tipo, c.folio`,
    [periodo, estados],
  );
  return filas.map((c) => ({
    id: c.id, tipo: c.tipo, tipoDte: c.tipo_dte === null ? null : Number(c.tipo_dte), folio: c.folio === null ? null : Number(c.folio), fecha: c.fecha,
    rut: normalizarRut({ cuerpo: Number(c.rut), dv: c.dv }), razonSocial: c.razon_social, proveedorId: c.proveedor_id, exento: Number(c.exento),
    neto: Number(c.neto), iva: Number(c.iva), ivaNoRecuperable: Number(c.iva_no_recuperable), usoIva: c.uso_iva, otrosImpuestos: Number(c.otros_impuestos), ivaAnticipado: Number(c.iva_anticipado),
    retencion: Number(c.retencion), total: Number(c.total), estado: c.estado, origen: c.origen, activoFijo: c.activo_fijo === true,
  }));
}

export function comprasF29(compras: CompraDoc[]): CompraF29[] {
  return compras.map((c) => ({
    id: c.id, tipo: c.tipo, tipoDte: c.tipoDte, folio: c.folio, neto: c.neto, exento: c.exento, iva: c.iva, ivaNoRecuperable: c.ivaNoRecuperable,
    retencion: c.retencion, total: c.total, activoFijo: c.activoFijo, ivaAnticipado: c.ivaAnticipado, usoIva: c.usoIva,
  }));
}

/** Lo que se ingresa a mano en el F29 (null si no hay): remanente de crédito, y remanente y devolución de anticipo. */
export interface ManualF29 {
  remanente: number | null;
  anticipoRemanente: number | null;
  anticipoDevolucion: number | null;
  /** Porcentaje de crédito del IVA de uso común. */
  proporcion: number | null;
  /** ILA: porcentaje del crédito de las compras y remanente del mes anterior. */
  ilaProporcion: number | null;
  ilaRemanente: number | null;
}

/** Lo ingresado a mano en una declaración guardada. */
export function manualDe(lineas: LineaF29[] | undefined): ManualF29 {
  const de = (codigo: number) => lineas?.find((l) => l.codigo === codigo && l.origen.tipo === 'manual')?.monto ?? null;
  const conClave = (clave: LineaF29['clave']) => lineas?.find((l) => l.clave === clave && l.origen.tipo === 'manual')?.monto ?? null;
  return {
    remanente: de(504), anticipoRemanente: de(557), anticipoDevolucion: de(558), proporcion: conClave('uso_comun_porcentaje'),
    ilaProporcion: conClave('ila_porcentaje'), ilaRemanente: de(508),
  };
}

/**
 * Datos del período para el cálculo del F29. `manual`: lo que se ingresó a mano. Lo usan la propuesta
 * de F29 y el IVA estimado del panel del dueño (hito C5.3), que calcula sin guardar nada.
 */
export async function entradaF29(q: Q, tenantId: string, periodo: string, manual: ManualF29): Promise<EntradaF29> {
  const [t] = await q<{ tasa_ppm: string; rubro: string }>(`SELECT tasa_ppm, rubro FROM tenants WHERE id = $1`, [tenantId]);
  const anterior = periodoAnterior(periodo);
  const [decAnterior] = await q<{ lineas: LineaF29[] }>(
    `SELECT lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado <> 'rectificada'
      ORDER BY CASE estado WHEN 'borrador' THEN 1 ELSE 0 END LIMIT 1`,
    [anterior],
  );
  const utm = new Map(
    (await q<{ periodo: string; valor: string }>(`SELECT periodo, valor FROM utm_empresa WHERE periodo = ANY($1::text[])`, [[periodo, anterior]])).map((u) => [u.periodo, Number(u.valor)]),
  );
  const delPeriodo = await ventasDelPeriodo(q, periodo);
  const ventas = ventasF29(delPeriodo);
  const compras = await comprasDelPeriodo(q, periodo, ['aceptada']);
  const [sueldos] = await q<{ impuesto: string }>(`SELECT COALESCE(sum(impuesto_unico), 0) AS impuesto FROM sueldos WHERE periodo = $1 AND estado = 'vigente'`, [periodo]);
  return {
    periodo,
    impuestoUnico: Number(sueldos.impuesto),
    tasaPpm: Number(t.tasa_ppm),
    rubro: t.rubro,
    ventas,
    proporcion: await proporcionDe(q, periodo, ventas, manual.proporcion),
    compras: comprasF29(compras),
    ila: await ilaDelPeriodo(q, delPeriodo, compras, decAnterior ? montoDe(decAnterior.lineas, 507) : 0, manual),
    importaciones: await importacionesDelPeriodo(q, periodo),
    facturasConIla: await facturasConIla(q, periodo),
    remanente: {
      anterior: decAnterior ? { periodo: anterior, monto77: montoDe(decAnterior.lineas, 77) } : null,
      utmActual: utm.get(periodo) ?? null,
      utmAnterior: utm.get(anterior) ?? null,
      manual: manual.remanente,
    },
    anticipo: { monto573: decAnterior ? montoDe(decAnterior.lineas, 573) : 0, remanenteManual: manual.anticipoRemanente, devolucion: manual.anticipoDevolucion },
  };
}

/**
 * Ventas acumuladas para la proporción del IVA de uso común: del primer mes del año con compras de uso común hasta el
 * período. Sin esas compras ni un porcentaje a mano, no hace falta.
 */
async function proporcionDe(q: Q, periodo: string, ventas: VentaF29[], manual: number | null): Promise<EntradaF29['proporcion']> {
  const mes = `COALESCE(periodo_tributario, to_char(fecha_emision, 'YYYY-MM'))`;
  const [{ desde }] = await q<{ desde: string | null }>(
    `SELECT min(${mes}) AS desde FROM compras WHERE uso_iva = 'comun' AND estado = 'aceptada' AND iva > iva_no_recuperable AND ${mes} BETWEEN $1 AND $2`,
    [`${periodo.slice(0, 4)}-01`, periodo],
  );
  if (!desde && manual === null) return undefined;
  const base = baseProporcion(ventas);
  for (let p = periodoAnterior(periodo); desde && p >= desde; p = periodoAnterior(p)) {
    const b = baseProporcion(ventasF29(await ventasDelPeriodo(q, p)));
    base.afectas += b.afectas;
    base.total += b.total;
  }
  return { desde: desde ?? periodo, ...base, manual };
}

/** Impuesto de cada línea de venta `l`: el que se cobró o el de su producto (un pack, el de su base). Solo los que se declaran en el F29. */
const IMPUESTO_LINEA = `JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de
       JOIN impuestos_adicionales i ON i.codigo = COALESCE(l.codigo_impuesto, p.codigo_impuesto_adicional, b.codigo_impuesto_adicional) AND i.f29_debito IS NOT NULL`;

async function ilaDelPeriodo(q: Q, ventas: VentasPeriodo, compras: CompraDoc[], remanenteAnterior: number, manual: ManualF29): Promise<IlaF29> {
  const impuestos = await q<{ codigo: number; nombre: string; debito: number; compras: number; credito: number }>(
    `SELECT codigo, nombre, f29_debito AS debito, f29_compras AS compras, f29_credito AS credito FROM impuestos_adicionales WHERE f29_debito IS NOT NULL ORDER BY codigo`,
  );
  const docs = [...ventas.documentos, ...ventas.sinDocumento];
  const ids = (xs: (string | null)[]) => xs.filter((x) => x !== null);
  // Las líneas de una venta están con IVA; las de una devolución con documento, a precio neto.
  const [vendido] = await q<{ afectas: string; total: string }>(
    `SELECT COALESCE(sum(x.neto) FILTER (WHERE x.cobrado), 0) AS afectas, COALESCE(sum(x.neto), 0) AS total FROM (
       SELECT l.total * 100 / (100 + tasa_impuesto('iva', ${FECHA_CL('v.creada_en')})) AS neto, l.codigo_impuesto IS NOT NULL AS cobrado
         FROM ventas v JOIN venta_lineas l ON l.venta_id = v.id ${IMPUESTO_LINEA} WHERE v.id = ANY($1::uuid[]) AND NOT l.exento
       UNION ALL
       SELECT -dl.total, l.codigo_impuesto IS NOT NULL
         FROM devoluciones de JOIN devolucion_lineas dl ON dl.devolucion_id = de.id JOIN venta_lineas l ON l.venta_id = de.venta_id AND l.linea = dl.linea ${IMPUESTO_LINEA}
        WHERE de.id = ANY($2::uuid[]) AND NOT l.exento) x`,
    [ids(docs.filter((d) => !d.devolucionId).map((d) => d.ventaId)), ids(docs.map((d) => d.devolucionId))],
  );
  const recargado = await q<{ compra_id: string; codigo: number; monto: string }>(
    `SELECT l.compra_id, i.codigo, sum(l.impuesto) AS monto
       FROM compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de
       JOIN impuestos_adicionales i ON i.codigo = COALESCE(l.codigo_impuesto, p.codigo_impuesto_adicional, b.codigo_impuesto_adicional) AND i.f29_debito IS NOT NULL
      WHERE l.compra_id = ANY($1::uuid[]) AND l.impuesto > 0 GROUP BY l.compra_id, i.codigo`,
    [compras.map((c) => c.id)],
  );
  return {
    impuestos: impuestos.map((i) => ({ codigo: Number(i.codigo), nombre: i.nombre, f29: { debito: Number(i.debito), compras: Number(i.compras), credito: Number(i.credito) } })),
    compras: compras.flatMap((c) =>
      recargado.filter((r) => r.compra_id === c.id).map((r) => ({ compraId: c.id, tipo: c.tipo, tipoDte: c.tipoDte, folio: c.folio, codigo: Number(r.codigo), monto: Number(r.monto) }))),
    base: { afectas: Math.round(Number(vendido.afectas)), total: Math.round(Number(vendido.total)) },
    remanenteAnterior, proporcionManual: manual.ilaProporcion, remanenteManual: manual.ilaRemanente,
  };
}

/** Facturas de venta del período con productos afectos al impuesto a las bebidas en que no se cobró. */
async function facturasConIla(q: Q, periodo: string): Promise<{ cantidad: number; neto: number }> {
  const { desde, hasta } = rangoPeriodo(periodo);
  const [f] = await q<{ cantidad: string; neto: string }>(
    `SELECT count(DISTINCT v.id) AS cantidad, COALESCE(round(sum(l.total * 100 / (100 + tasa_impuesto('iva', COALESCE(d.fecha_emision, ${FECHA_CL('v.creada_en')}))))), 0) AS neto
       FROM ventas v LEFT JOIN documentos d ON d.venta_id = v.id AND d.fecha_emision IS NOT NULL JOIN venta_lineas l ON l.venta_id = v.id ${IMPUESTO_LINEA}
      WHERE v.tipo_documento = 'factura' AND v.estado = 'pagada' AND NOT l.exento
        AND i.tratamiento = 'costo' AND l.codigo_impuesto IS NULL
        AND COALESCE(d.fecha_emision, ${FECHA_CL('v.creada_en')}) BETWEEN $1::date AND $2::date`,
    [desde, hasta],
  );
  return { cantidad: Number(f.cantidad), neto: Number(f.neto) };
}

/** Hito C7.2: importaciones con la DIN pagada en el período y su IVA (crédito de la línea 535 del F29). */
export async function importacionesDelPeriodo(q: Q, periodo: string): Promise<ImportacionF29[]> {
  const { desde, hasta } = rangoPeriodo(periodo);
  const filas = await q<{ id: string; numero: string; din_numero: string | null; iva: string }>(
    `SELECT id, numero, din_numero, iva FROM importaciones
      WHERE pago_fecha BETWEEN $1::date AND $2::date AND estado <> 'anulada' AND iva > 0
      ORDER BY pago_fecha, numero`,
    [desde, hasta],
  );
  return filas.map((f) => ({ id: f.id, numero: Number(f.numero), dinNumero: f.din_numero, iva: Number(f.iva) }));
}
