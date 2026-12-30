import { Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta } from '../comun/documentacion';
import { fechaIso } from '../comun/fechas';
import { parsearId } from '../comun/id';
import { Permiso, tienePermiso } from '../permisos/catalogo';

/**
 * Documentos relacionados: desde cualquiera, toda su cadena. En ventas, cotización → pedido → guía → factura → nota de
 * crédito y cobro; en compras, orden o importación → recepción y factura → devolución de mercadería, nota y pago. Un anticipo
 * une su cobro con el pedido y con las ventas que paga, y su pago con la orden de compra y con los documentos que paga.
 */

const DIA = (columna: string) => `(${columna} AT TIME ZONE 'America/Santiago')::date`;
/** El documento tributario de una venta, guía o devolución. */
const DTE = (columna: string) => `LEFT JOIN documentos d ON d.${columna} = x.id`;
const DE_DTE = `d.tipo_dte AS dte, d.folio, d.estado AS estado_sii, d.id AS documento_id`;
const SIN_DTE = `NULL::int AS dte, NULL::int AS folio, NULL::text AS estado_sii, NULL::uuid AS documento_id`;

/** Cada tipo, con el permiso para verlo y sus datos. Una fila por id, con las mismas columnas en todos. */
const TIPOS = {
  traslado: { permiso: 'stock.trasladar', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creado_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM traslados x` },
  orden_servicio: { permiso: 'servicio.gestionar', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM ordenes_servicio x` },
  cotizacion: { permiso: 'ventas.crear', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, x.total AS monto, ${SIN_DTE} FROM cotizaciones x` },
  // Ver uno de venta pide pedidos.ver y uno de compra, compras.ver: se revisa por fila.
  contrato: { permiso: 'pedidos.ver', sql: `SELECT x.id, x.numero, x.tipo AS clase, x.estado, x.desde AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM contratos x` },
  pedido: { permiso: 'pedidos.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creado_en')} AS fecha, x.total AS monto, ${SIN_DTE} FROM pedidos x` },
  despacho: {
    permiso: 'pedidos.ver',
    sql: `SELECT x.id, x.numero, x.tipo AS clase, x.estado, x.fecha, CASE WHEN x.tipo = 'venta' THEN x.total END AS monto, ${DE_DTE} FROM despachos x ${DTE('despacho_id')}`,
  },
  venta: {
    permiso: 'documentos.leer',
    sql: `SELECT x.id, x.numero, x.tipo_documento AS clase,
                 CASE WHEN x.estado = 'anulada' OR x.condicion = 'contado' THEN x.estado ELSE COALESCE(x.estado_cobro, x.estado) END AS estado,
                 COALESCE(d.fecha_emision, ${DIA('x.creada_en')}) AS fecha, x.total AS monto, ${DE_DTE} FROM ventas x ${DTE('venta_id')}`,
  },
  devolucion: {
    permiso: 'documentos.leer',
    sql: `SELECT x.id, NULL::bigint AS numero, NULL AS clase, 'registrada' AS estado, COALESCE(d.fecha_emision, ${DIA('x.creada_en')}) AS fecha, x.total AS monto, ${DE_DTE}
            FROM devoluciones x ${DTE('devolucion_id')}`,
  },
  cobro: { permiso: 'cobranza.ver', sql: `SELECT x.id, x.numero, x.medio AS clase, x.estado, x.fecha, x.monto, ${SIN_DTE} FROM cobros x` },
  importacion: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM importaciones x` },
  recurrente: { permiso: 'recurrentes.gestionar', sql: `SELECT x.id, x.numero, x.genera AS clase, x.estado, ${DIA('x.creado_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM recurrentes x` },
  solicitud_compra: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM solicitudes_compra x` },
  cotizacion_compra: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM cotizaciones_compra x` },
  orden_compra: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, ${DIA('x.creada_en')} AS fecha, x.neto AS monto, ${SIN_DTE} FROM ordenes_compra x` },
  recepcion: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, 'registrada' AS estado, ${DIA('x.recibida_en')} AS fecha, NULL::bigint AS monto, ${SIN_DTE} FROM recepciones x` },
  compra: { permiso: 'compras.ver', sql: `SELECT x.id, x.folio AS numero, x.tipo AS clase, x.estado, x.fecha_emision AS fecha, x.total AS monto, ${SIN_DTE} FROM compras x` },
  devolucion_proveedor: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, NULL AS clase, x.estado, x.fecha, x.costo AS monto, ${SIN_DTE} FROM devoluciones_proveedor x` },
  pago: { permiso: 'compras.ver', sql: `SELECT x.id, x.numero, x.medio AS clase, x.estado, x.fecha, x.monto, ${SIN_DTE} FROM pagos_proveedores x` },
} as const satisfies Record<string, { permiso: Permiso; sql: string }>;
type Tipo = keyof typeof TIPOS;

/** Lo que se pagó con un anticipo, mientras el uso siga vigente. */
const USOS = (de: 'cliente' | 'proveedor', documento: string, origen: string) =>
  `(SELECT l.${documento}, l.${origen} FROM usos_anticipo_${de}_lineas l JOIN usos_anticipo_${de} u ON u.id = l.uso_id WHERE u.estado = 'vigente') usos`;

/** Los documentos con líneas a precio de un contrato. */
const DE_CONTRATO = (tipo: 'venta' | 'compra', lineas: string, documento: string) =>
  `(SELECT c.id AS contrato_id, x.${documento} AS documento_id FROM ${lineas} x JOIN contrato_lineas cl ON cl.id = x.contrato_linea_id JOIN contratos c ON c.id = cl.contrato_id AND c.tipo = '${tipo}') k`;

/** Los vínculos: de qué documento sale cada uno. */
const VINCULOS: { de: Tipo; a: Tipo; tabla: string; colDe: string; colA: string }[] = [
  { de: 'contrato', a: 'pedido', tabla: DE_CONTRATO('venta', 'pedido_lineas', 'pedido_id'), colDe: 'contrato_id', colA: 'documento_id' },
  { de: 'contrato', a: 'venta', tabla: DE_CONTRATO('venta', 'venta_lineas', 'venta_id'), colDe: 'contrato_id', colA: 'documento_id' },
  { de: 'contrato', a: 'orden_compra', tabla: DE_CONTRATO('compra', 'orden_compra_lineas', 'orden_compra_id'), colDe: 'contrato_id', colA: 'documento_id' },
  { de: 'traslado', a: 'despacho', tabla: 'despachos', colDe: 'traslado_id', colA: 'id' },
  { de: 'orden_servicio', a: 'cotizacion', tabla: 'ordenes_servicio', colDe: 'id', colA: 'cotizacion_id' },
  { de: 'cotizacion', a: 'pedido', tabla: 'pedidos', colDe: 'cotizacion_id', colA: 'id' },
  { de: 'cotizacion', a: 'venta', tabla: 'ventas', colDe: 'cotizacion_id', colA: 'id' },
  { de: 'pedido', a: 'despacho', tabla: 'despachos', colDe: 'pedido_id', colA: 'id' },
  { de: 'pedido', a: 'venta', tabla: 'ventas', colDe: 'pedido_id', colA: 'id' },
  // Una factura de varios pedidos los tiene en sus líneas.
  { de: 'pedido', a: 'venta', tabla: 'venta_lineas', colDe: 'pedido_id', colA: 'venta_id' },
  { de: 'despacho', a: 'venta', tabla: 'despachos', colDe: 'id', colA: 'venta_id' },
  { de: 'venta', a: 'devolucion', tabla: 'devoluciones', colDe: 'venta_id', colA: 'id' },
  { de: 'venta', a: 'venta', tabla: 'ventas', colDe: 'venta_referencia_id', colA: 'id' },
  { de: 'venta', a: 'cobro', tabla: 'cobro_aplicaciones', colDe: 'venta_id', colA: 'cobro_id' },
  { de: 'venta', a: 'cobro', tabla: USOS('cliente', 'venta_id', 'cobro_id'), colDe: 'venta_id', colA: 'cobro_id' },
  { de: 'pedido', a: 'cobro', tabla: 'cobros', colDe: 'pedido_id', colA: 'id' },
  { de: 'recurrente', a: 'pedido', tabla: `(SELECT recurrente_id, documento_id FROM recurrente_generaciones WHERE documento_tipo = 'pedido') g`, colDe: 'recurrente_id', colA: 'documento_id' },
  { de: 'recurrente', a: 'orden_compra', tabla: `(SELECT recurrente_id, documento_id FROM recurrente_generaciones WHERE documento_tipo = 'orden_compra') g`, colDe: 'recurrente_id', colA: 'documento_id' },
  { de: 'recurrente', a: 'orden_servicio', tabla: `(SELECT recurrente_id, documento_id FROM recurrente_generaciones WHERE documento_tipo = 'orden_servicio') g`, colDe: 'recurrente_id', colA: 'documento_id' },
  { de: 'solicitud_compra', a: 'cotizacion_compra', tabla: 'cotizacion_compra_lineas', colDe: 'solicitud_id', colA: 'cotizacion_id' },
  { de: 'solicitud_compra', a: 'orden_compra', tabla: 'solicitud_compra_ordenes', colDe: 'solicitud_id', colA: 'orden_compra_id' },
  { de: 'cotizacion_compra', a: 'orden_compra', tabla: 'cotizacion_compra_ordenes', colDe: 'cotizacion_id', colA: 'orden_compra_id' },
  { de: 'orden_compra', a: 'recepcion', tabla: 'recepciones', colDe: 'orden_compra_id', colA: 'id' },
  { de: 'orden_compra', a: 'compra', tabla: 'compras', colDe: 'orden_compra_id', colA: 'id' },
  { de: 'importacion', a: 'compra', tabla: 'compras', colDe: 'importacion_id', colA: 'id' },
  { de: 'compra', a: 'compra', tabla: 'compras', colDe: 'referencia_id', colA: 'id' },
  { de: 'compra', a: 'pago', tabla: 'pago_aplicaciones', colDe: 'compra_id', colA: 'pago_id' },
  { de: 'compra', a: 'pago', tabla: USOS('proveedor', 'compra_id', 'pago_id'), colDe: 'compra_id', colA: 'pago_id' },
  { de: 'orden_compra', a: 'pago', tabla: 'pagos_proveedores', colDe: 'orden_compra_id', colA: 'id' },
  { de: 'compra', a: 'devolucion_proveedor', tabla: 'devoluciones_proveedor', colDe: 'compra_id', colA: 'id' },
  // La nota de crédito que acredita la devolución, y la guía con que viajó.
  { de: 'devolucion_proveedor', a: 'compra', tabla: 'compras', colDe: 'devolucion_proveedor_id', colA: 'id' },
  { de: 'devolucion_proveedor', a: 'despacho', tabla: 'despachos', colDe: 'devolucion_proveedor_id', colA: 'id' },
];

/** Un cobro o un pago cubre facturas que no tienen nada que ver entre sí: la cadena llega hasta él, y solo sigue si se partió de ahí. */
const FINALES: Tipo[] = ['contrato', 'cobro', 'pago'];
const MAX_DOCUMENTOS = 100;

const ParametrosSchema = z.object({
  /** `documento` es un documento tributario emitido: se parte de su venta, guía o devolución. */
  tipo: z.enum(['documento', ...(Object.keys(TIPOS) as Tipo[])]),
});

@Injectable()
export class RelacionadosService {
  constructor(private readonly db: DbService) {}

  /** La cadena, sin los documentos que la persona no puede ver. `desde`: de cuáles sale cada uno. */
  obtener(s: Sesion, tipo: Tipo | 'documento', id: string) {
    const puede = tipo === 'contrato' ? tienePermiso(s, 'pedidos.ver') || tienePermiso(s, 'compras.ver') : tienePermiso(s, tipo === 'documento' ? 'documentos.leer' : TIPOS[tipo].permiso);
    if (!puede) throw new ForbiddenException('No tienes permiso para ver este documento');
    return this.db.tx(s.tenantId, async (q) => {
      const raiz = tipo === 'documento' ? await origenDelDocumento(q, id) : { tipo, id };
      const { vistos, desde, truncado } = await recorrer(q, raiz);
      const documentos = [];
      for (const [t, ids] of vistos) {
        if (t !== 'contrato' && !tienePermiso(s, TIPOS[t].permiso) && t !== raiz.tipo) continue;
        let filas = await q(`${TIPOS[t].sql} WHERE x.id = ANY($1::uuid[]) ORDER BY fecha, numero, x.id`, [[...ids]]);
        if (t === 'contrato') filas = filas.filter((f) => tienePermiso(s, f.clase === 'venta' ? 'pedidos.ver' : 'compras.ver'));
        documentos.push(
          ...filas.map((f) => ({
            tipo: t, id: f.id as string, numero: f.numero === null ? null : Number(f.numero), clase: f.clase as string | null, estado: f.estado as string,
            fecha: fechaIso(f.fecha), monto: f.monto === null ? null : Number(f.monto),
            dte: f.documento_id ? { id: f.documento_id as string, tipo: Number(f.dte), folio: f.folio === null ? null : Number(f.folio), estado: f.estado_sii as string } : null,
            actual: t === raiz.tipo && f.id === raiz.id,
            desde: [...(desde.get(f.id) ?? [])],
          })),
        );
      }
      if (!documentos.some((d) => d.actual)) throw new NotFoundException('El documento no existe');
      const visibles = new Set(documentos.map((d) => d.id));
      return { truncado, documentos: documentos.map((d) => ({ ...d, desde: d.desde.filter((x) => visibles.has(x)) })) };
    });
  }
}

async function origenDelDocumento(q: Q, id: string): Promise<{ tipo: Tipo; id: string }> {
  const [d] = await q(`SELECT venta_id, devolucion_id, despacho_id FROM documentos WHERE id = $1`, [id]);
  if (!d) throw new NotFoundException('El documento no existe');
  return d.venta_id ? { tipo: 'venta', id: d.venta_id } : d.devolucion_id ? { tipo: 'devolucion', id: d.devolucion_id } : { tipo: 'despacho', id: d.despacho_id };
}

/** Avanza por niveles, en ambos sentidos, con una consulta por nivel. */
async function recorrer(q: Q, raiz: { tipo: Tipo; id: string }) {
  const vistos = new Map<Tipo, Set<string>>([[raiz.tipo, new Set([raiz.id])]]);
  const desde = new Map<string, Set<string>>();
  let frontera = new Map<Tipo, string[]>([[raiz.tipo, [raiz.id]]]);
  let total = 1;
  let truncado = false;
  while (frontera.size) {
    const partes: string[] = [];
    const params: unknown[] = [];
    const lista = (t: Tipo) => `$${params.push(frontera.get(t))}::uuid[]`;
    for (const [i, v] of VINCULOS.entries()) {
      const filtros = [frontera.has(v.de) && `${v.colDe} = ANY(${lista(v.de)})`, frontera.has(v.a) && `${v.colA} = ANY(${lista(v.a)})`].filter(Boolean);
      if (filtros.length) {
        partes.push(`(SELECT DISTINCT ${i} AS v, ${v.colDe} AS de, ${v.colA} AS a FROM ${v.tabla} WHERE ${v.colDe} IS NOT NULL AND ${v.colA} IS NOT NULL AND (${filtros.join(' OR ')}) ORDER BY 2, 3 LIMIT ${MAX_DOCUMENTOS + 1})`);
      }
    }
    const filas = await q<{ v: number; de: string; a: string }>(partes.join(' UNION ALL '), params);
    const siguiente = new Map<Tipo, string[]>();
    for (const f of filas) {
      const v = VINCULOS[f.v];
      for (const [t, id] of [[v.de, f.de], [v.a, f.a]] as const) {
        if (vistos.get(t)?.has(id)) continue;
        if (total >= MAX_DOCUMENTOS) {
          truncado = true;
          continue;
        }
        total++;
        vistos.set(t, (vistos.get(t) ?? new Set()).add(id));
        if (!FINALES.includes(t)) siguiente.set(t, [...(siguiente.get(t) ?? []), id]);
      }
      desde.set(f.a, (desde.get(f.a) ?? new Set()).add(f.de));
    }
    frontera = siguiente;
  }
  return { vistos, desde, truncado };
}

@ApiTags('Documentos relacionados')
@Controller('relacionados')
export class RelacionadosController {
  constructor(private readonly relacionados: RelacionadosService) {}

  /** El permiso depende del tipo de documento: lo revisa el servicio. */
  @SoloSesion()
  @Get(':id')
  @Consulta(ParametrosSchema)
  obtener(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.relacionados.obtener(s, ParametrosSchema.parse(consulta).tipo, parsearId(id));
  }
}
