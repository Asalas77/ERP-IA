import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { aPesos, calcularIva, CODIGOS_MONEDA, Moneda, netoDesdeBruto, normalizarRut, ParametrosTributarios, parsearRut, redondearMoneda, tasaEn } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { altaDesdeCompra, quitarActivosDeCompra } from '../activos/activos.service';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { ajustarOrden, anularCompraDeContrato, recibirDeOrden } from '../contratos/consumo';
import { prorratear } from '../contabilidad/motor';
import { AJUSTES_SQL } from '../monedas/saldos';
import { tipoCambioDe } from '../monedas/tipos-cambio';
import { diasEntre, fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { ApiSiiCliente, ErrorApiSii } from '../facturacion/api-sii.cliente';
import { FacturacionService } from '../facturacion/facturacion.service';
import { anotarEvento } from '../integracion/anotar';
import { tienePermiso } from '../permisos/catalogo';
import { LotesEntradaSchema, lotesPorRevertir, validarLotesDeLineas } from '../stock/lotes';
import { bloquearProductos, LoteMovimiento, registrarMovimiento } from '../stock/movimientos';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { leerDetalleDte, LineaDte } from './dte-xml';
import { ImpuestosDte, otrosImpuestosDe, repartirImpuestoDeCompra } from './impuestos-adicionales';
import { parametrosTributarios } from '../impuestos/parametros';
import { aProveedor, proveedorPorRut, rutProveedor } from './proveedores';
import { PAGADO_CON_ANTICIPOS_SQL } from './anticipos';
import { listarDevoluciones } from '../devoluciones-proveedor/consultas';
import { acreditarDevolucion, creditosDeNota, exigirPorAcreditar, reabrirDevolucion } from '../devoluciones-proveedor/creditos';
import { exigirImportacionAbierta, importacionResumida, vincularCompra } from '../importaciones/vinculos';
import { USOS_IVA, type UsoIva } from '../impuestos/f29';
import { parametros } from '../parametros/parametros';

export const TIPOS_COMPRA = [
  'factura', 'factura_exenta', 'factura_compra', 'nota_debito', 'nota_credito', 'boleta_honorarios', 'boleta', 'sin_documento',
  // Hito C7.1: factura de un proveedor extranjero (sin DTE ni IVA).
  'factura_extranjera',
] as const;
/** Tipos que admiten una moneda distinta del peso: los DTE chilenos van siempre en pesos. */
export const TIPOS_EN_MONEDA_EXTRANJERA: TipoCompra[] = ['factura_extranjera', 'sin_documento'];
export type TipoCompra = (typeof TIPOS_COMPRA)[number];

const TIPO_POR_DTE: Record<number, TipoCompra> = { 33: 'factura', 34: 'factura_exenta', 46: 'factura_compra', 56: 'nota_debito', 61: 'nota_credito' };
const DTE_POR_TIPO: Partial<Record<TipoCompra, number>> = { factura: 33, factura_exenta: 34, factura_compra: 46, nota_debito: 56, nota_credito: 61 };
export const CON_IVA: TipoCompra[] = ['factura', 'factura_compra', 'nota_debito', 'nota_credito'];
/** Documentos con impuestos adicionales aparte del precio. */
const CON_IMPUESTOS_ADICIONALES: TipoCompra[] = ['factura', 'nota_debito', 'nota_credito'];
/** Documentos que traen mercadería al stock por defecto. */
const INGRESAN_STOCK: TipoCompra[] = ['factura', 'factura_exenta', 'factura_compra', 'boleta', 'sin_documento', 'factura_extranjera'];

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');

const LineaCompraSchema = z
  .object({
    descripcion: z.string().trim().min(1).max(200),
    productoId: z.string().uuid().nullish(),
    categoriaGastoId: z.string().uuid().nullish(),
    /** Activo fijo: la clase del activo que se da de alta al aceptar el documento. */
    claseActivoId: z.string().uuid().nullish(),
    cantidad: z.number().positive().max(1e9),
    /** Unidades del producto por cada unidad del documento. */
    factor: z.number().positive().max(100000).default(1),
    /** Neto en facturas y notas; con IVA incluido en boletas; bruto en honorarios. En la moneda del documento. */
    costoUnitario: z.number().min(0).max(1e10),
    exento: z.boolean().default(false),
    /** Lotes de la mercadería (hito M2), en unidades del producto. Lo que no se indique entra sin lote. */
    lotes: LotesEntradaSchema.optional(),
  })
  .refine((l) => [l.productoId, l.categoriaGastoId, l.claseActivoId].filter(Boolean).length <= 1, { message: 'Una línea es mercadería, gasto o activo fijo: solo una' });

export const CompraManualSchema = z.object({
  proveedorId: z.string().uuid(),
  tipo: z.enum(TIPOS_COMPRA),
  folio: z.number().int().positive().max(1e12).optional(),
  fechaEmision: Fecha,
  fechaVencimiento: Fecha.optional(),
  sucursalId: z.string().uuid(),
  ordenCompraId: z.string().uuid().optional(),
  referenciaId: z.string().uuid().optional(),
  nota: z.string().trim().max(500).optional(),
  lineas: z.array(LineaCompraSchema).min(1).max(300),
  /** Hito C7.1: moneda del documento (solo factura extranjera o sin documento pueden ir en otra moneda). */
  moneda: z.enum(CODIGOS_MONEDA).default('CLP'),
  /** Pesos por unidad de la moneda; por defecto, el vigente a la fecha de emisión. */
  tipoCambio: z.number().positive().max(1e11).optional(),
  /** Hito C7.2: importación a la que pertenece (la factura del proveedor extranjero o un gasto de internación). */
  importacionId: z.string().uuid().optional(),
  /** Impuestos adicionales que trae la factura además del IVA y que no se recuperan (como el de las bebidas): se suman al total y al costo. */
  impuestoCosto: z.number().int().min(0).max(1e12).default(0),
  /** IVA anticipado (harina, carne, faenamiento): se suma al total y se descuenta del IVA a pagar en el F29. */
  ivaAnticipado: z.number().int().min(0).max(1e12).default(0),
  /** Para qué se usa la compra: decide cuánto de su IVA da crédito. Por defecto, como la última compra al mismo proveedor. */
  usoIva: z.enum(USOS_IVA).optional(),
  /** Solo en una nota de crédito: la devolución de mercadería que acreditará al aceptarla. */
  devolucionProveedorId: z.string().uuid().optional(),
});

export const ClasificarSchema = z.object({
  lineas: z.array(LineaCompraSchema).min(1).max(1000),
  ordenCompraId: z.string().uuid().nullish(),
  referenciaId: z.string().uuid().nullish(),
  sucursalId: z.string().uuid().optional(),
  fechaVencimiento: Fecha.optional(),
  ingresaStock: z.boolean().optional(),
  nota: z.string().trim().max(500).nullish(),
});

export const ListarComprasSchema = z.object({
  estado: z.enum(['por_revisar', 'aceptada', 'reclamada', 'anulada']).optional(),
  proveedorId: z.string().uuid().optional(),
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  buscar: z.string().trim().max(80).optional(),
  conSaldo: z.enum(['1']).optional(),
  /** Hito C7.2: solo los documentos que no están vinculados a una importación. */
  sinImportacion: z.enum(['1']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

export const ReclamarSchema = z.object({ glosa: z.string().trim().min(3).max(256) });
export const AcuseSchema = z.object({ recinto: z.string().trim().min(2).max(80), rutFirma: z.string().trim().min(3).max(12) });
export const UsoIvaSchema = z.object({ uso: z.enum(USOS_IVA) });
export const AceptarSchema = z.object({
  categoriaGastoId: z.string().uuid().optional(),
  /** Solo en una nota de crédito: la devolución de mercadería que acredita. Sin él, la que se indicó al registrarla; nulo, ninguna. */
  devolucionProveedorId: z.string().uuid().nullish(),
});

/**
 * Lo que cada documento le debe al proveedor: total menos la retención (que va al SII), pagos, anticipos aplicados y notas
 * de crédito. Los anticipos sin usar no se restan. En
 * moneda extranjera (hito C7.1), `saldo` es el valor registrado en pesos (al tipo del documento más los ajustes
 * mensuales registrados) y `saldo_origen`, lo que falta pagar en la moneda del documento (NULL en pesos).
 */
export const SALDOS_SQL = `
  SELECT c.id,
         CASE WHEN c.tipo = 'nota_credito' THEN
                CASE WHEN c.referencia_id IS NULL AND c.estado = 'aceptada' THEN -c.total ELSE 0 END
              WHEN c.estado <> 'aceptada' THEN 0
              ELSE c.total - c.retencion
                   - COALESCE((SELECT sum(a.monto) FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
                                WHERE a.compra_id = c.id AND p.estado = 'vigente'), 0)
                   - ${PAGADO_CON_ANTICIPOS_SQL('c.id')}
                   - COALESCE((SELECT sum(n.total) FROM compras n WHERE n.referencia_id = c.id AND n.tipo = 'nota_credito' AND n.estado = 'aceptada'), 0)
                   + CASE WHEN c.moneda = 'CLP' THEN 0 ELSE ${AJUSTES_SQL('proveedor', 'c.id', "'infinity'::date")} END
         END AS saldo,
         CASE WHEN c.moneda = 'CLP' THEN NULL
              WHEN c.estado <> 'aceptada' THEN 0
              ELSE c.total_origen - COALESCE((SELECT sum(a.monto_origen) FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
                                               WHERE a.compra_id = c.id AND p.estado = 'vigente'), 0)
         END AS saldo_origen
    FROM compras c`;

interface DteRecibido {
  id: string;
  tipoDte: number;
  folio: number;
  rutEmisor: string;
  razonSocialEmisor: string;
  fechaEmision: string;
  montoNeto: number | null;
  montoExento: number | null;
  iva: number | null;
  montoTotal: number;
  otrosImpuestos?: ImpuestosDte;
  estadoComercial: string;
  plazoReclamoHasta: string;
  acuseReciboMercaderias?: boolean | null;
}

const redondear = (n: number) => Math.round(n);

/**
 * Totales de un documento en moneda extranjera (hito C7.1): sin IVA, todo exento. Los montos se calculan en la moneda
 * de origen y pasan a pesos al tipo de cambio del documento; el total en pesos se reparte entre las líneas en
 * proporción a su monto de origen, para que sumen exacto.
 */
export function totalesEnMoneda(moneda: Moneda, tipoCambio: number, lineas: { cantidad: number; costoUnitario: number }[]) {
  const origen = lineas.map((l) => redondearMoneda(l.cantidad * l.costoUnitario, moneda));
  const exentoOrigen = redondearMoneda(origen.reduce((t, m) => t + m, 0), moneda);
  const total = aPesos(exentoOrigen, tipoCambio);
  const pesos = lineas.length ? prorratear(total, origen) : [];
  return {
    neto: 0, exento: total, iva: 0, ivaNoRecuperable: 0, retencion: 0, total, lineas: pesos,
    origen: { neto: 0, exento: exentoOrigen, total: exentoOrigen, lineas: origen, costos: lineas.map((l) => l.costoUnitario) },
  };
}

/** Totales de un documento ingresado a mano, según su tipo (ver el comentario de cada caso), con las tasas vigentes en su fecha. */
export function totalesCompra(tipo: TipoCompra, fecha: string, lineas: { cantidad: number; costoUnitario: number; exento: boolean }[], parametros: ParametrosTributarios) {
  const tasaIva = tasaEn(parametros.iva, fecha);
  const montos = lineas.map((l) => ({ total: redondear(l.cantidad * l.costoUnitario), exento: l.exento }));
  const suma = (f: (m: { total: number; exento: boolean }) => boolean) => montos.filter(f).reduce((a, m) => a + m.total, 0);
  const r = { neto: 0, exento: 0, iva: 0, ivaNoRecuperable: 0, retencion: 0, total: 0, lineas: montos.map((m) => m.total) };
  if (CON_IVA.includes(tipo)) {
    // Precios netos: el IVA se calcula sobre la suma afecta, como en el documento.
    r.neto = suma((m) => !m.exento);
    r.exento = suma((m) => m.exento);
    r.iva = calcularIva(r.neto, tasaIva);
    // En la factura de compra (46) el comprador retiene el IVA completo y lo paga al SII.
    if (tipo === 'factura_compra') r.retencion = r.iva;
  } else if (tipo === 'boleta') {
    // Precios con IVA y sin derecho a crédito fiscal: el IVA queda como no recuperable (es costo).
    const bruto = suma(() => true);
    r.neto = netoDesdeBruto(bruto, tasaIva);
    r.iva = bruto - r.neto;
    r.ivaNoRecuperable = r.iva;
  } else if (tipo === 'boleta_honorarios') {
    // Montos brutos: la empresa paga el líquido al profesional y la retención al SII.
    r.exento = suma(() => true);
    r.retencion = redondear((r.exento * tasaEn(parametros.retencionHonorarios, fecha)) / 100);
  } else {
    r.exento = suma(() => true);
  }
  r.total = r.neto + r.exento + r.iva;
  return r;
}

export function aCompra(c: Record<string, any>) {
  return {
    id: c.id as string,
    tipo: c.tipo as TipoCompra,
    tipoDte: c.tipo_dte === null ? null : Number(c.tipo_dte),
    folio: c.folio === null ? null : Number(c.folio),
    fechaEmision: fechaIso(c.fecha_emision),
    fechaVencimiento: fechaIso(c.fecha_vencimiento),
    neto: Number(c.neto),
    exento: Number(c.exento),
    iva: Number(c.iva),
    ivaNoRecuperable: Number(c.iva_no_recuperable),
    /** Para qué se usa la compra (null si el documento no da crédito de IVA). */
    usoIva: (CON_IVA.includes(c.tipo) && Number(c.iva) > 0 ? c.uso_iva : null) as UsoIva | null,
    otrosImpuestos: Number(c.otros_impuestos),
    /** Parte de los otros impuestos que va al costo de la mercadería (como el de las bebidas). */
    impuestoCosto: Number(c.impuesto_costo),
    /** Parte que es anticipo de IVA: se descuenta en el F29. */
    ivaAnticipado: Number(c.iva_anticipado),
    retencion: Number(c.retencion),
    total: Number(c.total),
    saldo: c.saldo === undefined ? undefined : Number(c.saldo),
    moneda: (c.moneda ?? 'CLP') as Moneda,
    tipoCambio: c.tipo_cambio === null || c.tipo_cambio === undefined ? null : Number(c.tipo_cambio),
    netoOrigen: c.neto_origen === null || c.neto_origen === undefined ? null : Number(c.neto_origen),
    exentoOrigen: c.exento_origen === null || c.exento_origen === undefined ? null : Number(c.exento_origen),
    totalOrigen: c.total_origen === null || c.total_origen === undefined ? null : Number(c.total_origen),
    saldoOrigen: c.saldo_origen === null || c.saldo_origen === undefined ? null : Number(c.saldo_origen),
    origen: c.origen as 'api_sii' | 'manual',
    estado: c.estado as string,
    estadoSii: c.estado_sii as string | null,
    plazoReclamo: fechaIso(c.plazo_reclamo),
    acuseRecibo: c.acuse_recibo as boolean,
    ordenCompraId: c.orden_compra_id as string | null,
    referenciaId: c.referencia_id as string | null,
    sucursalId: c.sucursal_id as string,
    ingresaStock: c.ingresa_stock as boolean,
    nota: c.nota as string | null,
    importacionId: (c.importacion_id ?? null) as string | null,
    creadaEn: c.creada_en as Date,
    proveedor: c.razon_social ? { id: c.proveedor_id as string, rut: rutProveedor(c.rut, c.dv), razonSocial: c.razon_social as string } : undefined,
  };
}

@Injectable()
export class ComprasService {
  private readonly log = new Logger('Compras');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
    private readonly apiSii: ApiSiiCliente,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    // Trae cada 30 minutos los documentos que los proveedores enviaron a la empresa.
    worker.registrarExterno('compras.sincronizar', async ({ tenantId }) => {
      const activa = await this.db.tx(tenantId, (q) => q<{ activa: boolean }>(`SELECT facturacion_activa AS activa FROM tenants WHERE id = $1`, [tenantId]));
      if (!activa[0]?.activa) return undefined;
      await this.sincronizarEmpresa(tenantId, null);
      return { repetirEnSegundos: 1800 };
    });
  }

  /* ------------------------------------------------------------------ consultas */

  async listar(s: Sesion, f: z.infer<typeof ListarComprasSchema>) {
    const rut = f.buscar ? parsearRut(f.buscar) : null;
    const folio = f.buscar && /^\d+$/.test(f.buscar) ? Number(f.buscar) : null;
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT c.*, sa.saldo, sa.saldo_origen, p.rut, p.dv, p.razon_social
           FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id
          WHERE ($1::text IS NULL OR c.estado = $1)
            AND ($2::uuid IS NULL OR c.proveedor_id = $2)
            AND ($3::date IS NULL OR c.fecha_emision >= $3)
            AND ($4::date IS NULL OR c.fecha_emision <= $4)
            AND ($5::text IS NULL OR lower(p.razon_social) LIKE '%' || lower($5) || '%' OR p.rut = $6 OR c.folio = $7)
            AND (NOT $8 OR sa.saldo <> 0)
            AND (NOT $10 OR c.importacion_id IS NULL)
          ORDER BY c.fecha_emision DESC, c.creada_en DESC
          LIMIT $9`,
        [
          f.estado ?? null, f.proveedorId ?? null, f.desde ?? null, f.hasta ?? null, f.buscar || null, rut?.cuerpo ?? -1, folio ?? -1, f.conSaldo === '1', f.limite,
          f.sinImportacion === '1',
        ],
      ),
    );
    return filas.map(aCompra);
  }

  /** Cuántos documentos esperan revisión y cuántos vencen su plazo de reclamo pronto. */
  async resumen(s: Sesion) {
    const [r] = await this.db.tx(s.tenantId, async (q) =>
      q<{ por_revisar: string; plazo_pronto: string; sincronizado: Date | null; facturacion: boolean }>(
        `SELECT (SELECT count(*) FROM compras WHERE estado = 'por_revisar') AS por_revisar,
                (SELECT count(*) FROM compras WHERE estado = 'por_revisar' AND estado_sii = 'pendiente'
                    AND plazo_reclamo BETWEEN $1::date AND $1::date + $3::int) AS plazo_pronto,
                t.recibidos_sincronizados_en AS sincronizado, t.facturacion_activa AS facturacion
           FROM tenants t WHERE t.id = $2`,
        [hoyEnChile(), s.tenantId, (await parametros(q)).avisoReclamoDias],
      ),
    );
    return { porRevisar: Number(r.por_revisar), plazoPronto: Number(r.plazo_pronto), sincronizadoEn: r.sincronizado, facturacionActiva: r.facturacion };
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  async obtenerEn(q: Q, id: string) {
    const [c] = await q(
      `WITH saldos AS (${SALDOS_SQL})
       SELECT c.*, sa.saldo, sa.saldo_origen, p.rut, p.dv, p.razon_social FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id WHERE c.id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('El documento no existe');
    const lineas = await q(
      `SELECT l.*, pr.nombre AS producto, pr.sku, pr.unidad, pr.pack_cantidad, COALESCE(pb.control_lotes, pr.control_lotes) AS control_lotes,
              cg.nombre AS categoria, ca.nombre AS clase_activo,
              (SELECT a.id FROM activos a WHERE a.compra_id = l.compra_id AND a.linea = l.linea) AS activo_id
         FROM compra_lineas l LEFT JOIN productos pr ON pr.id = l.producto_id LEFT JOIN productos pb ON pb.id = pr.pack_de
              LEFT JOIN categorias_gasto cg ON cg.id = l.categoria_gasto_id LEFT JOIN clases_activo ca ON ca.id = l.clase_activo_id
        WHERE l.compra_id = $1 ORDER BY l.linea`,
      [id],
    );
    const pagos = await q(
      `SELECT p.id, p.numero, p.fecha, p.medio, a.monto, a.monto_origen FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
        WHERE a.compra_id = $1 AND p.estado = 'vigente'
       UNION ALL
       -- Lo pagado con un anticipo: el pago de donde salió, con la fecha en que se usó.
       SELECT p.id, p.numero, u.fecha, 'anticipo', sum(ul.monto), NULL FROM usos_anticipo_proveedor_lineas ul JOIN usos_anticipo_proveedor u ON u.id = ul.uso_id
              JOIN pagos_proveedores p ON p.id = ul.pago_id
        WHERE ul.compra_id = $1 AND u.estado = 'vigente' GROUP BY p.id, u.id
        ORDER BY 3, 2`,
      [id],
    );
    const notas = await q(`SELECT id, tipo, folio, total, estado FROM compras WHERE referencia_id = $1 ORDER BY fecha_emision`, [id]);
    const [referencia] = c.referencia_id ? await q(`SELECT id, tipo, folio, total FROM compras WHERE id = $1`, [c.referencia_id]) : [];
    const [proveedor] = await q(`SELECT * FROM proveedores WHERE id = $1`, [c.proveedor_id]);
    const [devolucion] = c.devolucion_proveedor_id ? await q<{ id: string; numero: string }>(`SELECT id, numero FROM devoluciones_proveedor WHERE id = $1`, [c.devolucion_proveedor_id]) : [];
    const porAcreditar = c.tipo === 'nota_credito' && c.estado === 'por_revisar' ? (await listarDevoluciones(q, { estado: 'emitida', proveedorId: c.proveedor_id, limite: 200, desde: 0 })).datos : [];
    return {
      ...aCompra(c),
      proveedor: aProveedor(proveedor),
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), descripcion: l.descripcion as string, codigo: l.codigo as string | null,
        productoId: l.producto_id as string | null,
        producto: l.producto
          ? { nombre: l.producto as string, sku: l.sku as string, unidad: l.unidad as string, controlLotes: l.control_lotes as boolean, packCantidad: l.pack_cantidad === null ? null : Number(l.pack_cantidad) }
          : null,
        lotes: l.lotes as { codigo: string; vencimiento: string | null; cantidad: number }[],
        categoriaGastoId: l.categoria_gasto_id as string | null, categoria: l.categoria as string | null,
        claseActivoId: l.clase_activo_id as string | null, claseActivo: l.clase_activo_id ? { id: l.clase_activo_id as string, nombre: l.clase_activo as string } : null,
        activoId: (l.activo_id ?? null) as string | null,
        cantidad: Number(l.cantidad), factor: Number(l.factor), costoUnitario: Number(l.costo_unitario), total: Number(l.total), exento: l.exento as boolean,
        impuesto: Number(l.impuesto),
        costoUnitarioOrigen: l.costo_unitario_origen === null ? null : Number(l.costo_unitario_origen),
        totalOrigen: l.total_origen === null ? null : Number(l.total_origen),
      })),
      pagos: pagos.map((p) => ({
        id: p.id as string, numero: Number(p.numero), fecha: fechaIso(p.fecha), medio: p.medio as string, monto: Number(p.monto),
        montoOrigen: p.monto_origen === null ? null : Number(p.monto_origen),
      })),
      notas: notas.map((n) => ({ id: n.id as string, tipo: n.tipo as string, folio: n.folio === null ? null : Number(n.folio), total: Number(n.total), estado: n.estado as string })),
      referencia: referencia ? { id: referencia.id as string, tipo: referencia.tipo as string, folio: referencia.folio === null ? null : Number(referencia.folio), total: Number(referencia.total) } : null,
      cruce: c.orden_compra_id ? await this.cruce(q, c.orden_compra_id, id) : null,
      importacion: c.importacion_id ? await importacionResumida(q, c.importacion_id) : null,
      /** Nota de crédito: la devolución de mercadería que acredita (o acreditará al aceptarla). */
      devolucionProveedor: devolucion ? { id: devolucion.id, numero: Number(devolucion.numero) } : null,
      /** Nota de crédito por aceptar: las devoluciones a ese proveedor que esperan una. */
      devolucionesPorAcreditar: porAcreditar,
    };
  }

  /**
   * Cruce de tres vías: por producto, lo pedido en la orden, lo recibido en bodega y lo facturado. Marca diferencias
   * de cantidad y costos que se alejan de lo acordado más que la tolerancia de la empresa.
   */
  private async cruce(q: Q, ordenId: string, compraId: string) {
    const filas = await q<{ producto_id: string; nombre: string; pedido: string; costo_oc: string; recibido: string; facturado: string; costo_factura: string | null }>(
      `SELECT l.producto_id, pr.nombre, sum(l.cantidad) AS pedido, max(l.costo_unitario) AS costo_oc,
              COALESCE((SELECT sum(rl.cantidad) FROM recepcion_lineas rl JOIN recepciones r ON r.id = rl.recepcion_id
                         WHERE r.orden_compra_id = $1 AND rl.producto_id = l.producto_id), 0) AS recibido,
              COALESCE((SELECT sum(cl.cantidad * cl.factor) FROM compra_lineas cl WHERE cl.compra_id = $2 AND cl.producto_id = l.producto_id), 0) AS facturado,
              (SELECT sum(cl.total) / NULLIF(sum(cl.cantidad * cl.factor), 0) FROM compra_lineas cl WHERE cl.compra_id = $2 AND cl.producto_id = l.producto_id) AS costo_factura
         FROM orden_compra_lineas l JOIN productos pr ON pr.id = l.producto_id
        WHERE l.orden_compra_id = $1
        GROUP BY l.producto_id, pr.nombre
        ORDER BY pr.nombre`,
      [ordenId, compraId],
    );
    const [{ recepciones }] = await q<{ recepciones: string }>(`SELECT count(*) AS recepciones FROM recepciones WHERE orden_compra_id = $1`, [ordenId]);
    const { compraToleranciaCosto: tolerancia } = await parametros(q);
    const lineas = filas.map((f) => {
      const pedido = Number(f.pedido), recibido = Number(f.recibido), facturado = Number(f.facturado);
      const costoOc = Number(f.costo_oc), costoFactura = f.costo_factura === null ? null : Number(f.costo_factura);
      const referencia = Number(recepciones) > 0 ? recibido : pedido;
      const avisos: string[] = [];
      if (facturado > referencia) avisos.push(Number(recepciones) > 0 ? 'Se factura más de lo recibido' : 'Se factura más de lo pedido');
      if (facturado > 0 && facturado < referencia) avisos.push('Se factura menos de lo recibido o pedido');
      if (costoFactura !== null && costoOc > 0 && (Math.abs(costoFactura - costoOc) / costoOc) * 100 > tolerancia + 1e-9) avisos.push(`El costo difiere de la orden en más de un ${tolerancia.toLocaleString('es-CL')} %`);
      return { productoId: f.producto_id, nombre: f.nombre, pedido, recibido, facturado, costoOrden: costoOc, costoFactura, avisos };
    });
    return { ordenCompraId: ordenId, conRecepciones: Number(recepciones) > 0, lineas, cuadra: lineas.every((l) => !l.avisos.length) };
  }

  /* ------------------------------------------------------------------ registro manual */

  registrarManual(s: Sesion, d: z.infer<typeof CompraManualSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [proveedor] = await q(`SELECT * FROM proveedores WHERE id = $1`, [d.proveedorId]);
      if (!proveedor) throw new NotFoundException('El proveedor no existe');
      if (DTE_POR_TIPO[d.tipo] && !d.folio) throw new BadRequestException('Indica el folio del documento');
      const otrosImpuestos = d.impuestoCosto + d.ivaAnticipado;
      if (otrosImpuestos && !CON_IMPUESTOS_ADICIONALES.includes(d.tipo)) {
        throw new BadRequestException('Los impuestos adicionales van en facturas y notas de proveedores; en los demás documentos ya vienen en el precio');
      }
      if (d.tipo === 'nota_credito' && !d.referenciaId) throw new BadRequestException('Indica la factura que corrige la nota de crédito');
      // Hito C7.1: los proveedores extranjeros no emiten DTE chilenos; la factura extranjera es solo de ellos.
      if (proveedor.extranjero && !TIPOS_EN_MONEDA_EXTRANJERA.includes(d.tipo)) {
        throw new BadRequestException('Un proveedor extranjero no emite documentos tributarios chilenos: registra una factura extranjera o una compra sin documento');
      }
      if (d.tipo === 'factura_extranjera' && !proveedor.extranjero) throw new BadRequestException('La factura extranjera es solo para proveedores extranjeros');
      if (d.moneda !== 'CLP' && !TIPOS_EN_MONEDA_EXTRANJERA.includes(d.tipo)) {
        throw new BadRequestException('Los documentos tributarios chilenos van en pesos: en otra moneda solo se registran facturas extranjeras o compras sin documento');
      }
      if (d.moneda === 'CLP' && d.tipoCambio !== undefined) throw new BadRequestException('Un documento en pesos no lleva tipo de cambio');
      if (d.referenciaId) {
        const [ref] = await q<{ moneda: string }>(`SELECT moneda FROM compras WHERE id = $1`, [d.referenciaId]);
        if (ref && ref.moneda !== 'CLP') throw new BadRequestException('Un documento en moneda extranjera no se corrige con una nota de crédito');
      }
      if (d.devolucionProveedorId) {
        if (d.tipo !== 'nota_credito') throw new BadRequestException('Solo una nota de crédito acredita una devolución de mercadería');
        await exigirPorAcreditar(q, { devolucionId: d.devolucionProveedorId, proveedorId: d.proveedorId });
      }
      await this.validarLineas(q, d.lineas);
      const enMoneda = d.moneda !== 'CLP';
      const tipoCambio = enMoneda ? await tipoCambioDe(q, d.moneda, d.fechaEmision, d.tipoCambio) : null;
      const t = enMoneda ? totalesEnMoneda(d.moneda, tipoCambio!, d.lineas) : { ...totalesCompra(d.tipo, d.fechaEmision, d.lineas, await parametrosTributarios(q)), origen: null };
      const vencimiento = d.fechaVencimiento ?? sumarDias(d.fechaEmision, Number(proveedor.dias_credito));
      const [c] = await q(
        `INSERT INTO compras (tenant_id, proveedor_id, tipo, tipo_dte, folio, fecha_emision, fecha_vencimiento, neto, exento, iva, iva_no_recuperable,
                              retencion, total, origen, sucursal_id, orden_compra_id, referencia_id, ingresa_stock, nota, creada_por,
                              moneda, tipo_cambio, neto_origen, exento_origen, total_origen, otros_impuestos, impuesto_costo, iva_anticipado, devolucion_proveedor_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'manual',$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING id`,
        [
          s.tenantId, d.proveedorId, d.tipo, DTE_POR_TIPO[d.tipo] ?? null, d.folio ?? null, d.fechaEmision, vencimiento, t.neto, t.exento, t.iva,
          t.ivaNoRecuperable, t.retencion, t.total + otrosImpuestos, d.sucursalId, d.ordenCompraId ?? null, d.referenciaId ?? null, INGRESAN_STOCK.includes(d.tipo),
          d.nota ?? null, s.usuarioId, d.moneda, tipoCambio, t.origen?.neto ?? null, t.origen?.exento ?? null, t.origen?.total ?? null, otrosImpuestos, d.impuestoCosto, d.ivaAnticipado, d.devolucionProveedorId ?? null,
        ],
      ).catch((e) => {
        if (/compras_documento_idx/.test(String(e?.message))) throw new ConflictException('Ese documento de ese proveedor ya está registrado');
        throw e;
      });
      await this.guardarLineas(q, s.tenantId, c.id, enMoneda ? conCostoEnPesos(d.lineas, t.lineas) : d.lineas, t.lineas, t.origen);
      await this.fijarUsoIva(q, c.id, d.usoIva ?? null);
      // Hito C7.2: queda vinculado a la importación desde que nace (con las mismas reglas que al vincularlo después).
      if (d.importacionId) await vincularCompra(q, s, d.importacionId, c.id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: c.id, accion: 'registrar',
        cambios: {
          tipo: d.tipo, folio: d.folio ?? null, total: t.total + otrosImpuestos, ...(enMoneda ? { moneda: d.moneda, tipoCambio, totalOrigen: t.origen!.total } : {}),
          ...(d.importacionId ? { importacionId: d.importacionId } : {}),
        },
        ip: s.ip,
      });
      return this.obtenerEn(q, c.id);
    });
  }

  private async validarLineas(q: Q, lineas: z.infer<typeof LineaCompraSchema>[]) {
    await validarLotesDeLineas(q, lineas.map((l) => ({ ...l, unidades: l.cantidad * l.factor })));
    const productos = [...new Set(lineas.map((l) => l.productoId).filter((v): v is string => !!v))];
    if (productos.length) {
      const filas = await q<{ id: string; tipo: string; nombre: string }>(`SELECT id, tipo, nombre FROM productos WHERE id = ANY($1::uuid[])`, [productos]);
      if (filas.length !== productos.length) throw new BadRequestException('Uno de los productos no existe');
      const servicio = filas.find((p) => p.tipo === 'servicio');
      if (servicio) throw new BadRequestException(`${servicio.nombre} es un servicio: clasifícalo como gasto`);
    }
    const categorias = [...new Set(lineas.map((l) => l.categoriaGastoId).filter((v): v is string => !!v))];
    if (categorias.length) {
      const [{ n }] = await q<{ n: string }>(`SELECT count(*) AS n FROM categorias_gasto WHERE id = ANY($1::uuid[])`, [categorias]);
      if (Number(n) !== categorias.length) throw new BadRequestException('Una de las categorías de gasto no existe');
    }
    const clases = [...new Set(lineas.map((l) => l.claseActivoId).filter((v): v is string => !!v))];
    if (clases.length) {
      const filas = await q<{ nombre: string; activa: boolean }>(`SELECT nombre, activa FROM clases_activo WHERE id = ANY($1::uuid[])`, [clases]);
      if (filas.length !== clases.length) throw new BadRequestException('Una de las clases de activo no existe');
      const inactiva = filas.find((c) => !c.activa);
      if (inactiva) throw new BadRequestException(`La clase de activo ${inactiva.nombre} está inactiva`);
    }
  }

  private async guardarLineas(
    q: Q,
    tenantId: string,
    compraId: string,
    lineas: {
      descripcion: string; productoId?: string | null; categoriaGastoId?: string | null; claseActivoId?: string | null; cantidad: number; factor: number; costoUnitario: number;
      exento: boolean; codigo?: string | null; codigoImpuesto?: number | null; lotes?: LoteMovimiento[];
    }[],
    totales: number[],
    origen: { costos: number[]; lineas: number[] } | null = null,
  ) {
    await q(`DELETE FROM compra_lineas WHERE compra_id = $1`, [compraId]);
    await q(
      `INSERT INTO compra_lineas (tenant_id, compra_id, linea, descripcion, codigo, producto_id, categoria_gasto_id, clase_activo_id, cantidad, factor, costo_unitario, total, exento,
                                  costo_unitario_origen, total_origen, lotes, codigo_impuesto)
       SELECT $1, $2, x.linea, x.descripcion, x.codigo, x.producto_id, x.categoria_gasto_id, x.clase_activo_id, x.cantidad, x.factor, x.costo, x.total, x.exento,
              x.costo_origen, x.total_origen, x.lotes, x.codigo_impuesto
         FROM jsonb_to_recordset($3::jsonb)
           AS x(linea int, descripcion text, codigo text, producto_id uuid, categoria_gasto_id uuid, clase_activo_id uuid, cantidad numeric, factor numeric, costo numeric, total bigint, exento boolean,
                costo_origen numeric, total_origen numeric, lotes jsonb, codigo_impuesto int)`,
      [
        tenantId,
        compraId,
        JSON.stringify(
          lineas.map((l, i) => ({
            linea: i + 1, descripcion: l.descripcion, codigo: l.codigo ?? null, producto_id: l.productoId ?? null, categoria_gasto_id: l.categoriaGastoId ?? null,
            clase_activo_id: l.claseActivoId ?? null, cantidad: l.cantidad, factor: l.factor, costo: l.costoUnitario, total: totales[i], exento: l.exento,
            costo_origen: origen ? origen.costos[i] : null, total_origen: origen ? origen.lineas[i] : null, lotes: l.lotes ?? [], codigo_impuesto: l.codigoImpuesto ?? null,
          })),
        ),
      ],
    );
    await repartirImpuestoDeCompra(q, compraId);
  }

  /* ------------------------------------------------------------------ revisión */

  /**
   * Clasifica las líneas de un documento por revisar: cada una es mercadería (un producto) o gasto (una categoría).
   * Lo que se aprende de un código del proveedor queda guardado para sus próximas facturas.
   */
  clasificar(s: Sesion, id: string, d: z.infer<typeof ClasificarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT * FROM compras WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El documento no existe');
      if (c.estado !== 'por_revisar') throw new ConflictException('Solo se puede cambiar un documento por revisar');
      await this.validarLineas(q, d.lineas);
      const anteriores = await q<{ linea: number; codigo: string | null; codigo_impuesto: number | null; total: string }>(`SELECT linea, codigo, codigo_impuesto, total FROM compra_lineas WHERE compra_id = $1 ORDER BY linea`, [id]);
      let totales: number[];
      let origen: { costos: number[]; lineas: number[] } | null = null;
      if (c.origen === 'api_sii') {
        // Los montos vienen del SII y no se cambian: solo la clasificación y la conversión de unidades.
        if (anteriores.length && d.lineas.length !== anteriores.length) throw new BadRequestException('Un documento del SII mantiene sus líneas: solo se clasifican');
        totales = anteriores.length ? anteriores.map((l) => Number(l.total)) : [Number(c.neto) + Number(c.exento)];
      } else if (c.moneda !== 'CLP') {
        // En moneda extranjera los costos de las líneas vienen en la moneda del documento, al tipo de cambio guardado.
        const t = totalesEnMoneda(c.moneda, Number(c.tipo_cambio), d.lineas);
        totales = t.lineas;
        origen = t.origen;
        await q(
          `UPDATE compras SET neto = 0, exento = $2, iva = 0, iva_no_recuperable = 0, retencion = 0, total = $2, neto_origen = 0, exento_origen = $3, total_origen = $3 WHERE id = $1`,
          [id, t.total, t.origen.total],
        );
      } else {
        const t = totalesCompra(c.tipo, fechaIso(c.fecha_emision)!, d.lineas, await parametrosTributarios(q));
        totales = t.lineas;
        await q(`UPDATE compras SET neto = $2, exento = $3, iva = $4, iva_no_recuperable = $5, retencion = $6, total = $7 WHERE id = $1`, [
          id, t.neto, t.exento, t.iva, t.ivaNoRecuperable, t.retencion, t.total + Number(c.otros_impuestos),
        ]);
        await this.fijarUsoIva(q, id, c.uso_iva);
      }
      const conCodigo = d.lineas.map((l, i) => ({ ...l, codigo: anteriores[i]?.codigo ?? null, codigoImpuesto: anteriores[i]?.codigo_impuesto ?? null }));
      await this.guardarLineas(q, s.tenantId, id, origen ? conCostoEnPesos(conCodigo, totales) : conCodigo, totales, origen);
      for (const l of conCodigo) {
        if (l.codigo && l.productoId) {
          await q(
            `INSERT INTO proveedor_productos (tenant_id, proveedor_id, codigo, producto_id, factor) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (tenant_id, proveedor_id, codigo) DO UPDATE SET producto_id = EXCLUDED.producto_id, factor = EXCLUDED.factor`,
            [s.tenantId, c.proveedor_id, l.codigo, l.productoId, l.factor],
          );
        }
      }
      // Si todo el documento es un mismo gasto, esa categoría se propone para el proveedor desde ahora.
      const categorias = [...new Set(d.lineas.map((l) => l.categoriaGastoId ?? null))];
      if (categorias.length === 1 && categorias[0]) {
        await q(`UPDATE proveedores SET categoria_gasto_id = $2 WHERE id = $1 AND categoria_gasto_id IS NULL`, [c.proveedor_id, categorias[0]]);
      }
      if (d.ordenCompraId !== undefined) await this.validarOrden(q, d.ordenCompraId, c.proveedor_id);
      await q(
        `UPDATE compras SET orden_compra_id = CASE WHEN $2 THEN $3::uuid ELSE orden_compra_id END,
                            referencia_id = CASE WHEN $4 THEN $5::uuid ELSE referencia_id END,
                            sucursal_id = COALESCE($6::uuid, sucursal_id),
                            fecha_vencimiento = COALESCE($7::date, fecha_vencimiento),
                            ingresa_stock = COALESCE($8, ingresa_stock),
                            nota = CASE WHEN $9 THEN $10 ELSE nota END
          WHERE id = $1`,
        [
          id, d.ordenCompraId !== undefined, d.ordenCompraId ?? null, d.referenciaId !== undefined, d.referenciaId ?? null, d.sucursalId ?? null,
          d.fechaVencimiento ?? null, d.ingresaStock ?? null, d.nota !== undefined, d.nota ?? null,
        ],
      );
      return this.obtenerEn(q, id);
    });
  }

  private async validarOrden(q: Q, ordenId: string | null, proveedorId: string) {
    if (!ordenId) return;
    const [o] = await q<{ proveedor_id: string; estado: string }>(`SELECT proveedor_id, estado FROM ordenes_compra WHERE id = $1`, [ordenId]);
    if (!o) throw new BadRequestException('La orden de compra no existe');
    if (o.proveedor_id !== proveedorId) throw new BadRequestException('La orden de compra es de otro proveedor');
    if (o.estado === 'anulada' || o.estado === 'por_aprobar') throw new BadRequestException(`La orden de compra está ${o.estado === 'anulada' ? 'anulada' : 'sin aprobar'}`);
  }

  /**
   * Acepta el documento: en el SII (si llegó desde API_SII y sigue pendiente dentro del plazo) y en ERP-IA, donde
   * queda por pagar e ingresa su mercadería al stock. Si la orden de compra ya tuvo recepciones, el stock ya entró.
   */
  async aceptar(s: Sesion, id: string, d: z.infer<typeof AceptarSchema>) {
    const previa = await this.db.tx(s.tenantId, (q) => this.prepararAceptacion(q, id, d));
    if (previa.avisarSii) {
      if (!tienePermiso(s, 'compras.aprobar')) throw new BadRequestException('Aceptar un documento ante el SII requiere el permiso para aprobar compras');
      const { key } = await this.facturacion.credencial(s.tenantId);
      await this.apiSii.pedir('POST', `/dte-recibidos/${previa.apiSiiId}/aceptar`, { key, cuerpo: {} }).catch((e) => {
        throw this.facturacion.traducir(e);
      });
    }
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT * FROM compras WHERE id = $1 FOR UPDATE`, [id]);
      if (c.estado !== 'por_revisar') throw new ConflictException('El documento ya fue revisado');
      if (d.categoriaGastoId && previa.sinLineas) {
        await this.guardarLineas(q, s.tenantId, id, [{ descripcion: `Documento ${c.folio ?? ''}`.trim(), categoriaGastoId: d.categoriaGastoId, cantidad: 1, factor: 1, costoUnitario: Number(c.neto) + Number(c.exento), exento: false }], [Number(c.neto) + Number(c.exento)]);
      }
      // El código de impuesto de un producto pudo cambiar desde que se clasificó.
      await repartirImpuestoDeCompra(q, id);
      const ingresos = await ingresarStockCompra(q, s, c);
      await q(
        `UPDATE compras SET estado = 'aceptada', revisada_por = $2, revisada_en = now(),
                            estado_sii = CASE WHEN $3 THEN 'aceptado' ELSE estado_sii END,
                            devolucion_proveedor_id = $4
          WHERE id = $1`,
        [id, s.usuarioId, previa.avisarSii, previa.devolucionId],
      );
      anotarEvento(q, 'compra.aceptada', id);
      // Antes del asiento, que necesita saber cuánto de la devolución acredita la nota.
      if (previa.devolucionId) await acreditarDevolucion(q, s, this.auditoria, { notaId: id, devolucionId: previa.devolucionId, proveedorId: c.proveedor_id });
      // Queda por pagar: su asiento contra proveedores, con el IVA crédito y la mercadería o el gasto.
      await contabilizar(q, s.tenantId, { tipo: 'compra', id }, s.usuarioId);
      // Las líneas de activo fijo quedan dadas de alta como activos en uso (su asiento es el de la compra).
      const activos = await altaDesdeCompra(q, s.tenantId, id, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: id, accion: 'aceptar',
        cambios: { total: Number(c.total), productosIngresados: ingresos, avisoSii: previa.avisarSii, activos, ...(previa.devolucionId ? { devolucionProveedorId: previa.devolucionId } : {}) }, ip: s.ip,
      });
      return this.obtenerEn(q, id);
    });
  }

  private async prepararAceptacion(q: Q, id: string, d: z.infer<typeof AceptarSchema>) {
    const [c] = await q(`SELECT * FROM compras WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('El documento no existe');
    if (c.estado !== 'por_revisar') throw new ConflictException('El documento ya fue revisado');
    const lineas = await q<{ producto_id: string | null; categoria_gasto_id: string | null; clase_activo_id: string | null }>(
      `SELECT producto_id, categoria_gasto_id, clase_activo_id FROM compra_lineas WHERE compra_id = $1`,
      [id],
    );
    if (!lineas.length && !d.categoriaGastoId) throw new BadRequestException('El documento no tiene líneas: indica la categoría de gasto');
    if (lineas.some((l) => !l.producto_id && !l.categoria_gasto_id && !l.clase_activo_id)) {
      throw new BadRequestException('Clasifica todas las líneas como producto, gasto o activo fijo antes de aceptar');
    }
    // Antes de avisar al SII: entre que se guardó y ahora, otro ingreso pudo crear uno de estos lotes con otra fecha.
    await validarLotesDeLineas(q, (await lineasDeMercaderia(q, id)).map((l) => ({ productoId: l.producto_id, unidades: Number(l.cantidad) * Number(l.factor), lotes: l.lotes })));
    if (c.tipo === 'nota_credito' && !c.referencia_id) {
      // Una nota de crédito sin factura asociada queda como saldo a favor con el proveedor; se permite.
    }
    if (d.devolucionProveedorId && c.tipo !== 'nota_credito') throw new BadRequestException('Solo una nota de crédito acredita una devolución de mercadería');
    const devolucionId = (d.devolucionProveedorId === undefined ? c.devolucion_proveedor_id : d.devolucionProveedorId) as string | null;
    // También antes de avisar al SII: después ya no hay vuelta atrás.
    if (devolucionId) await creditosDeNota(q, { notaId: id, devolucionId, proveedorId: c.proveedor_id, bloquear: false });
    const vencido = c.plazo_reclamo ? diasEntre(hoyEnChile(), fechaIso(c.plazo_reclamo)!) < 0 : true;
    return { avisarSii: c.origen === 'api_sii' && c.estado_sii === 'pendiente' && !vencido, apiSiiId: c.api_sii_id as string, sinLineas: !lineas.length, devolucionId };
  }

  /**
   * Deja el uso del IVA de una compra; null = como la factura que corrige o la última compra al mismo proveedor. El IVA
   * de lo que se usa para ventas exentas no se recupera.
   */
  private async fijarUsoIva(q: Q, id: string, uso: UsoIva | null) {
    await q(
      `UPDATE compras c SET uso_iva = u.uso, iva_no_recuperable = CASE WHEN u.uso = 'exento' THEN c.iva ELSE 0 END
         FROM (SELECT COALESCE($2,
                 (SELECT r.uso_iva FROM compras r JOIN compras x ON x.referencia_id = r.id WHERE x.id = $1),
                 (SELECT p.uso_iva FROM compras p JOIN compras x ON x.proveedor_id = p.proveedor_id
                   WHERE x.id = $1 AND p.id <> $1 AND p.tipo = ANY($3::text[]) AND p.iva > 0 AND p.estado <> 'anulada' ORDER BY p.creada_en DESC LIMIT 1),
                 'afecto') AS uso) u
        WHERE c.id = $1 AND c.tipo = ANY($3::text[])`,
      [id, uso, CON_IVA],
    );
  }

  /** Cambia para qué se usa una compra. Si ya estaba aceptada y su IVA deja de recuperarse (o vuelve), se rehace su asiento. */
  cambiarUsoIva(s: Sesion, id: string, uso: UsoIva) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT *, COALESCE(periodo_tributario, to_char(fecha_emision, 'YYYY-MM')) AS periodo FROM compras WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El documento no existe');
      if (!CON_IVA.includes(c.tipo) || !Number(c.iva)) throw new BadRequestException('Este documento no tiene IVA que dé crédito');
      if (c.estado !== 'por_revisar' && c.estado !== 'aceptada') throw new ConflictException(`El documento está ${c.estado}`);
      if (c.uso_iva === uso) return this.obtenerEn(q, id);
      const declaraciones = await q<{ estado: string }>(`SELECT estado FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado <> 'rectificada'`, [c.periodo]);
      if (c.estado === 'aceptada' && declaraciones.length && !declaraciones.some((d) => d.estado === 'borrador')) {
        throw new ConflictException(`El F29 de ${c.periodo.slice(5, 7)}-${c.periodo.slice(0, 4)} ya está presentado: rectifícalo para cambiar el uso de esta compra`);
      }
      await this.fijarUsoIva(q, id, uso);
      if (c.estado === 'aceptada' && (c.uso_iva === 'exento' || uso === 'exento')) {
        const reversa = await anularContabilizacion(q, s.tenantId, { tipo: 'compra', id }, { glosa: `Cambio del uso del IVA de ${etiquetaTipo(c.tipo).toLowerCase()} N° ${c.folio}`, usuarioId: s.usuarioId });
        if (reversa) await contabilizar(q, s.tenantId, { tipo: 'compra', id }, s.usuarioId);
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: id, accion: 'uso_iva', cambios: { antes: c.uso_iva, despues: uso }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  /** Reclama el documento ante el SII (dentro de los 8 días) y lo saca de las cuentas por pagar. */
  async reclamar(s: Sesion, id: string, d: z.infer<typeof ReclamarSchema>) {
    const [c] = await this.db.tx(s.tenantId, (q) => q(`SELECT * FROM compras WHERE id = $1`, [id]));
    if (!c) throw new NotFoundException('El documento no existe');
    if (c.estado !== 'por_revisar') throw new ConflictException('Solo se reclama un documento por revisar');
    if (c.origen !== 'api_sii') throw new BadRequestException('Un documento ingresado a mano no se reclama ante el SII: anúlalo');
    if (c.plazo_reclamo && diasEntre(hoyEnChile(), fechaIso(c.plazo_reclamo)!) < 0) throw new ConflictException('Venció el plazo de 8 días para reclamar el documento');
    const { key } = await this.facturacion.credencial(s.tenantId);
    await this.apiSii.pedir('POST', `/dte-recibidos/${c.api_sii_id}/rechazar`, { key, cuerpo: { glosa: d.glosa } }).catch((e) => {
      throw this.facturacion.traducir(e);
    });
    return this.db.tx(s.tenantId, async (q) => {
      await q(`UPDATE compras SET estado = 'reclamada', estado_sii = 'rechazado', revisada_por = $2, revisada_en = now(), nota = $3 WHERE id = $1`, [id, s.usuarioId, d.glosa]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: id, accion: 'reclamar', cambios: { glosa: d.glosa }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  /** Acuse de recibo de las mercaderías (Ley 19.983): con él, la factura ya no se puede reclamar por su contenido. */
  async acuse(s: Sesion, id: string, d: z.infer<typeof AcuseSchema>) {
    const rutFirma = parsearRut(d.rutFirma);
    if (!rutFirma) throw new BadRequestException('El RUT de quien firma no es válido');
    const [c] = await this.db.tx(s.tenantId, (q) => q(`SELECT * FROM compras WHERE id = $1`, [id]));
    if (!c) throw new NotFoundException('El documento no existe');
    if (c.origen !== 'api_sii') throw new BadRequestException('El acuse de recibo es solo para documentos recibidos desde el SII');
    if (c.acuse_recibo) throw new ConflictException('El documento ya tiene acuse de recibo');
    const { key } = await this.facturacion.credencial(s.tenantId);
    await this.apiSii
      .pedir('POST', `/dte-recibidos/${c.api_sii_id}/recibo-mercaderias`, { key, cuerpo: { recinto: d.recinto, rutFirma: normalizarRut(rutFirma) } })
      .catch((e) => {
        throw this.facturacion.traducir(e);
      });
    return this.db.tx(s.tenantId, async (q) => {
      await q(`UPDATE compras SET acuse_recibo = true WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: id, accion: 'acuse_recibo', cambios: { recinto: d.recinto }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  /** Anula un documento ingresado a mano. Si ya estaba aceptado y no tiene pagos, devuelve su mercadería del stock. */
  anular(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT * FROM compras WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El documento no existe');
      if (c.origen !== 'manual') throw new BadRequestException('Un documento recibido desde el SII no se anula: si no corresponde, reclámalo');
      if (c.estado === 'anulada') throw new ConflictException('El documento ya está anulado');
      const [{ pagos }] = await q<{ pagos: string }>(
        `SELECT count(*) AS pagos FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id WHERE a.compra_id = $1 AND p.estado = 'vigente'`,
        [id],
      );
      if (Number(pagos) > 0) throw new ConflictException('El documento tiene pagos: anula primero los pagos');
      const usos = await q<{ numero: string }>(
        `SELECT DISTINCT u.numero FROM usos_anticipo_proveedor_lineas l JOIN usos_anticipo_proveedor u ON u.id = l.uso_id WHERE l.compra_id = $1 AND u.estado = 'vigente' ORDER BY u.numero`,
        [id],
      );
      if (usos.length) throw new ConflictException(`El documento se pagó con anticipos: anula primero ${usos.length === 1 ? 'el uso' : 'los usos'} N° ${usos.map((u) => u.numero).join(', ')} del anticipo`);
      const [devuelta] = await q<{ numero: string }>(`SELECT numero FROM devoluciones_proveedor WHERE compra_id = $1 AND estado <> 'anulada' ORDER BY numero LIMIT 1`, [id]);
      if (devuelta) throw new ConflictException(`Parte de su mercadería se devolvió al proveedor: anula primero la devolución N° ${devuelta.numero}`);
      if (c.importacion_id) await exigirImportacionAbierta(q, c.importacion_id, 'anular uno de sus documentos');
      // Sus activos fijos se borran si aún no tienen depreciación ni baja.
      if (c.estado === 'aceptada') await quitarActivosDeCompra(q, id);
      if (c.estado === 'aceptada') {
        const movimientos = await q<{ id: string; producto_id: string; sucursal_id: string; cantidad: string }>(
          `SELECT id, producto_id, sucursal_id, cantidad FROM movimientos_stock WHERE origen_tipo = 'compra' AND origen_id = $1`,
          [id],
        );
        // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
        await bloquearProductos(q, movimientos.map((m) => m.producto_id));
        for (const m of movimientos) {
          await registrarMovimiento(q, {
            tenantId: s.tenantId, productoId: m.producto_id, sucursalId: m.sucursal_id, tipo: 'ajuste', cantidad: -Number(m.cantidad),
            motivo: `Anulación de ${etiquetaTipo(c.tipo).toLowerCase()}${c.folio ? ` N° ${c.folio}` : ''}`, usuarioId: s.usuarioId, origen: { tipo: 'compra', id },
            // La cantidad ya se validó al entrar; de un lote puede quedar una fracción si lo consumió una receta.
            lotes: await lotesPorRevertir(q, m.id), fraccionable: true,
          });
        }
      }
      await q(`UPDATE compras SET estado = 'anulada' WHERE id = $1`, [id]);
      await anularCompraDeContrato(q, s.tenantId, id);
      if (c.estado === 'aceptada') {
        if (c.devolucion_proveedor_id) await reabrirDevolucion(q, s, this.auditoria, { devolucionId: c.devolucion_proveedor_id, motivo: `se anuló la nota de crédito${c.folio ? ` N° ${c.folio}` : ''}` });
        await anularContabilizacion(q, s.tenantId, { tipo: 'compra', id }, {
          glosa: `Anulación de ${etiquetaTipo(c.tipo).toLowerCase()}${c.folio ? ` N° ${c.folio}` : ''}`, usuarioId: s.usuarioId,
        });
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'compra', entidadId: id, accion: 'anular', cambios: { estadoAnterior: c.estado }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  /* ------------------------------------------------------------------ sincronización con API_SII */

  async sincronizar(s: Sesion) {
    const r = await this.sincronizarEmpresa(s.tenantId, s.usuarioId);
    await this.db.tx(s.tenantId, (q) =>
      this.trabajos.encolar(q, s.tenantId, { tipo: 'compras.sincronizar', ejecutarEn: new Date(Date.now() + 1_800_000), claveUnica: 'compras-sincronizar', maxIntentos: 20 }),
    );
    return r;
  }

  /**
   * Trae de API_SII los documentos recibidos del mes actual y el anterior. Los nuevos entran por revisar, con su
   * proveedor (creado si no existía) y sus líneas leídas del XML y clasificadas con lo aprendido. Los existentes
   * actualizan su estado en el SII.
   */
  async sincronizarEmpresa(tenantId: string, usuarioId: string | null) {
    const { key, rut } = await this.facturacion.credencial(tenantId);
    const hoy = hoyEnChile();
    const periodos = [hoy.slice(0, 7), sumarDias(`${hoy.slice(0, 7)}-01`, -1).slice(0, 7)];
    const recibidos: DteRecibido[] = [];
    try {
      for (const periodo of periodos) {
        for (let pagina = 1; pagina <= 50; pagina++) {
          const r = await this.apiSii.pedir<{ datos: DteRecibido[]; paginacion: { paginas: number } }>('GET', `/empresas/${rut}/dte-recibidos`, {
            key, consulta: { periodo, pagina: String(pagina), porPagina: '200' },
          });
          recibidos.push(...r.datos);
          if (pagina >= r.paginacion.paginas) break;
        }
      }
    } catch (e) {
      if (e instanceof ErrorApiSii && e.estado === 403) {
        throw new ConflictException('La conexión con API_SII no tiene permiso para leer documentos recibidos: vuelve a conectar la facturación electrónica');
      }
      throw this.facturacion.traducir(e);
    }
    let nuevos = 0, actualizados = 0;
    const existentes = new Map(
      (await this.db.tx(tenantId, (q) => q<{ id: string; api_sii_id: string; estado_sii: string | null; acuse_recibo: boolean }>(
        `SELECT id, api_sii_id, estado_sii, acuse_recibo FROM compras WHERE api_sii_id = ANY($1::uuid[])`, [recibidos.map((r) => r.id)],
      ))).map((c) => [c.api_sii_id, c]),
    );
    for (const dte of recibidos) {
      const tipo = TIPO_POR_DTE[dte.tipoDte];
      if (!tipo) continue;
      const previo = existentes.get(dte.id);
      if (previo) {
        if (previo.estado_sii !== dte.estadoComercial || previo.acuse_recibo !== Boolean(dte.acuseReciboMercaderias)) {
          await this.db.tx(tenantId, (q) => q(`UPDATE compras SET estado_sii = $2, acuse_recibo = $3 WHERE id = $1`, [previo.id, dte.estadoComercial, Boolean(dte.acuseReciboMercaderias)]));
          actualizados++;
        }
        continue;
      }
      let detalle: ReturnType<typeof leerDetalleDte> = { lineas: [], vencimiento: null, referencias: [] };
      try {
        const xml = await this.apiSii.pedir<Buffer>('GET', `/dte-recibidos/${dte.id}/xml`, { key, binario: true });
        detalle = leerDetalleDte(xml.toString('latin1'));
      } catch (e) {
        // Sin detalle, el documento entra igual con sus totales y se clasifica completo como un gasto.
        this.log.warn(`No se pudo leer el XML del DTE ${dte.id}: ${(e as Error).message}`);
      }
      await this.db.tx(tenantId, (q) => this.insertarRecibido(q, tenantId, dte, tipo, detalle, usuarioId));
      nuevos++;
    }
    await this.db.tx(tenantId, (q) => q(`UPDATE tenants SET recibidos_sincronizados_en = now() WHERE id = $1`, [tenantId]));
    return { revisados: recibidos.length, nuevos, actualizados };
  }

  private async insertarRecibido(q: Q, tenantId: string, dte: DteRecibido, tipo: TipoCompra, detalle: ReturnType<typeof leerDetalleDte>, usuarioId: string | null) {
    const rut = parsearRut(dte.rutEmisor);
    if (!rut) throw new Error(`RUT de emisor inválido en el DTE ${dte.id}`);
    const proveedor = await proveedorPorRut(q, tenantId, rut, dte.razonSocialEmisor);
    const [sucursal] = await q<{ id: string }>(`SELECT id FROM sucursales WHERE activa ORDER BY creado_en LIMIT 1`);
    const lineas = await this.clasificarLineas(q, proveedor, detalle.lineas);
    let referenciaId: string | null = null;
    for (const ref of detalle.referencias) {
      const [r] = await q<{ id: string }>(`SELECT id FROM compras WHERE proveedor_id = $1 AND tipo_dte = $2 AND folio = $3 AND estado <> 'anulada'`, [proveedor.id, ref.tipoDte, ref.folio]);
      if (r) {
        referenciaId = r.id;
        break;
      }
    }
    const fecha = String(dte.fechaEmision).slice(0, 10);
    const vencimiento = detalle.vencimiento ?? sumarDias(fecha, Number(proveedor.dias_credito));
    const iva = Number(dte.iva ?? 0);
    const otros = otrosImpuestosDe(dte.otrosImpuestos, await parametrosTributarios(q));
    const estado = dte.estadoComercial === 'rechazado' ? 'reclamada' : 'por_revisar';
    const [c] = await q(
      `INSERT INTO compras (tenant_id, proveedor_id, tipo, tipo_dte, folio, fecha_emision, fecha_vencimiento, neto, exento, iva, otros_impuestos, retencion, total,
                            origen, api_sii_id, estado, estado_sii, plazo_reclamo, acuse_recibo, referencia_id, sucursal_id, ingresa_stock, creada_por, impuesto_costo, iva_anticipado)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'api_sii',$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        tenantId, proveedor.id, tipo, dte.tipoDte, dte.folio, fecha, vencimiento, Number(dte.montoNeto ?? 0), Number(dte.montoExento ?? 0), iva,
        otros.total, tipo === 'factura_compra' ? iva : 0, Number(dte.montoTotal), dte.id, estado, dte.estadoComercial,
        String(dte.plazoReclamoHasta).slice(0, 10), Boolean(dte.acuseReciboMercaderias), referenciaId, sucursal.id,
        INGRESAN_STOCK.includes(tipo), usuarioId, otros.costo, otros.anticipo,
      ],
    );
    if (!c) return;
    await this.fijarUsoIva(q, c.id, null);
    if (lineas.length) await this.guardarLineas(q, tenantId, c.id, lineas, detalle.lineas.map((l) => Math.round(l.monto)));
    await this.auditoria.registrar(q, {
      tenantId, actorId: usuarioId, entidad: 'compra', entidadId: c.id, accion: 'recibir',
      cambios: { tipoDte: dte.tipoDte, folio: dte.folio, emisor: dte.rutEmisor, total: Number(dte.montoTotal) },
    });
  }

  /** Propone producto o categoría para cada línea: por lo aprendido del proveedor, el código de barra o el SKU. */
  private async clasificarLineas(q: Q, proveedor: Record<string, any>, lineas: LineaDte[]) {
    const salida = [];
    for (const l of lineas) {
      let productoId: string | null = null;
      let factor = 1;
      if (l.codigo) {
        const [aprendido] = await q<{ producto_id: string; factor: string }>(`SELECT producto_id, factor FROM proveedor_productos WHERE proveedor_id = $1 AND codigo = $2`, [proveedor.id, l.codigo]);
        if (aprendido) {
          productoId = aprendido.producto_id;
          factor = Number(aprendido.factor);
        } else {
          const [p] = await q<{ id: string }>(
            `SELECT p.id FROM productos p LEFT JOIN codigos_barra b ON b.producto_id = p.id
              WHERE p.tipo <> 'servicio' AND (b.codigo = $1 OR p.sku = $1) LIMIT 1`,
            [l.codigo],
          );
          productoId = p?.id ?? null;
        }
      }
      salida.push({
        descripcion: l.descripcion, codigo: l.codigo, productoId, categoriaGastoId: productoId ? null : (proveedor.categoria_gasto_id as string | null),
        cantidad: l.cantidad, factor, costoUnitario: l.precio, exento: l.exento, codigoImpuesto: l.codigoImpuesto,
      });
    }
    return salida;
  }
}

/** Líneas de mercadería de un documento. Si al producto se le quitó el control de lotes, los que se habían anotado no cuentan. */
const lineasDeMercaderia = (q: Q, compraId: string) =>
  q<{ producto_id: string; cantidad: string; factor: string; total: string; impuesto: string; lotes: LoteMovimiento[] }>(
    `SELECT l.producto_id, l.cantidad, l.factor, l.total, l.impuesto, CASE WHEN COALESCE(b.control_lotes, p.control_lotes) THEN l.lotes ELSE '[]'::jsonb END AS lotes
       FROM compra_lineas l JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de
      WHERE l.compra_id = $1 ORDER BY l.linea`,
    [compraId],
  );

/**
 * Ingresa al stock la mercadería de un documento aceptado. Una compra vinculada a una importación (hito C7.2) no mueve
 * stock: su mercadería entra al costear la importación.
 */
export async function ingresarStockCompra(q: Q, s: Sesion, c: Record<string, any>): Promise<number> {
  if (c.importacion_id) return 0;
  if (!c.ingresa_stock || c.tipo === 'nota_credito' || c.tipo === 'nota_debito' || c.tipo === 'boleta_honorarios') return 0;
  if (c.orden_compra_id) {
    const [{ n }] = await q<{ n: string }>(`SELECT count(*) AS n FROM recepciones WHERE orden_compra_id = $1`, [c.orden_compra_id]);
    if (Number(n) > 0) {
      await q(`UPDATE compras SET ingresa_stock = false WHERE id = $1`, [c.id]);
      return 0;
    }
  }
  const lineas = await lineasDeMercaderia(q, c.id);
  // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
  await bloquearProductos(q, lineas.map((l) => l.producto_id));
  for (const l of lineas) {
    const cantidad = Number(l.cantidad) * Number(l.factor);
    await registrarMovimiento(q, {
      tenantId: s.tenantId, productoId: l.producto_id, sucursalId: c.sucursal_id, tipo: 'ingreso', cantidad: Math.round(cantidad * 1000) / 1000,
      // El impuesto al costo (como el de las bebidas) no se recupera al vender al consumidor final.
      costoUnitario: (Number(l.total) + Number(l.impuesto)) / cantidad, motivo: `${etiquetaTipo(c.tipo)}${c.folio ? ` N° ${c.folio}` : ''}`, usuarioId: s.usuarioId,
      origen: { tipo: 'compra', id: c.id }, lotes: l.lotes,
    });
    if (c.orden_compra_id) {
      await q(`UPDATE orden_compra_lineas SET recibida = recibida + $3 WHERE orden_compra_id = $1 AND producto_id = $2`, [c.orden_compra_id, l.producto_id, cantidad]);
    }
  }
  if (c.orden_compra_id) {
    await actualizarEstadoOrden(q, c.orden_compra_id);
    await recibirDeOrden(q, s.tenantId, c.orden_compra_id, { tipo: 'compra', id: c.id }, lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad) * Number(l.factor) })));
    await ajustarOrden(q, s.tenantId, c.orden_compra_id);
  }
  return lineas.length;
}

/** Una orden queda recibida cuando todas sus líneas llegaron, o parcial si llegó algo. */
export async function actualizarEstadoOrden(q: Q, ordenId: string) {
  await q(
    `UPDATE ordenes_compra o SET estado = CASE
        WHEN NOT EXISTS (SELECT 1 FROM orden_compra_lineas l WHERE l.orden_compra_id = o.id AND l.recibida < l.cantidad) THEN 'recibida'
        WHEN EXISTS (SELECT 1 FROM orden_compra_lineas l WHERE l.orden_compra_id = o.id AND l.recibida > 0) THEN 'recibida_parcial'
        ELSE o.estado END
      WHERE o.id = $1 AND o.estado IN ('aprobada', 'recibida_parcial')`,
    [ordenId],
  );
}

/** Líneas con el costo unitario en pesos (total en pesos / cantidad) para guardar; el de origen va aparte. */
function conCostoEnPesos<T extends { cantidad: number; costoUnitario: number }>(lineas: T[], totales: number[]): T[] {
  return lineas.map((l, i) => ({ ...l, costoUnitario: Math.round(((totales[i] ?? 0) / l.cantidad) * 10_000) / 10_000 }));
}

export function etiquetaTipo(tipo: string): string {
  return (
    {
      factura: 'Factura', factura_exenta: 'Factura exenta', factura_compra: 'Factura de compra', nota_debito: 'Nota de débito',
      nota_credito: 'Nota de crédito', boleta_honorarios: 'Boleta de honorarios', boleta: 'Boleta', sin_documento: 'Gasto sin documento',
      factura_extranjera: 'Factura extranjera',
    } as Record<string, string>
  )[tipo] ?? tipo;
}
