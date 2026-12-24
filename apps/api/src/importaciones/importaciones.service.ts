import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { tasaEn, Moneda } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { etiquetaTipo } from '../compras/compras.service';
import { rutProveedor } from '../compras/proveedores';
import { contabilizar } from '../contabilidad/automaticos';
import { Determinacion, exigirPeriodoAbierto, prorratear } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { LotesEntradaSchema, validarLotesDeLineas } from '../stock/lotes';
import { bloquearProductos, registrarMovimiento } from '../stock/movimientos';
import { cuentaOBanco } from '../tesoreria/cuentas';
import { calcularDin, CriterioProrrateo, CRITERIOS, LineaAProrratear, prorratearImportacion } from './prorrateo';
import { desvincularCompra, vincularCompra } from './vinculos';
import { parametrosTributarios, tasaIva } from '../impuestos/parametros';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
const MontoOrigen = z.number().min(0).max(1e12);
const Pesos = z.number().int().min(0).max(1e13);

const DinSchema = z.object({
  numero: z.string().trim().max(30).nullish(),
  fechaAceptacion: Fecha.nullish(),
  /** Tipo de cambio de Aduana: pesos por unidad de la moneda de la importación. */
  tipoCambio: z.number().positive().max(1e11).nullish(),
  fob: MontoOrigen.optional(),
  flete: MontoOrigen.optional(),
  seguro: MontoOrigen.optional(),
  /** Derechos ad valorem: 6 % por defecto, 0 % con tratado de libre comercio. */
  derechosPorcentaje: z.number().min(0).max(100).optional(),
  /** Si no se indican, se calculan: derechos = CIF en pesos × %; IVA = su tasa sobre (CIF en pesos + derechos). */
  derechos: Pesos.optional(),
  iva: Pesos.optional(),
  otrosImpuestos: Pesos.optional(),
});

export const ImportacionSchema = z.object({
  proveedorId: z.string().uuid(),
  /** Por defecto, la moneda del proveedor. */
  moneda: z.enum(['USD', 'EUR', 'CLF']).optional(),
  referencia: z.string().trim().min(3).max(120),
  /** Sucursal donde entra la mercadería al costear. */
  sucursalId: z.string().uuid(),
  criterio: z.enum(CRITERIOS as [CriterioProrrateo, ...CriterioProrrateo[]]).default('valor'),
  din: DinSchema.optional(),
});

export const CambiosImportacionSchema = z.object({
  referencia: z.string().trim().min(3).max(120).optional(),
  sucursalId: z.string().uuid().optional(),
  criterio: z.enum(CRITERIOS as [CriterioProrrateo, ...CriterioProrrateo[]]).optional(),
  din: DinSchema.optional(),
  /** Peso (kg) de las líneas de producto de las facturas vinculadas, para prorratear por peso. */
  pesos: z
    .array(z.object({ compraId: z.string().uuid(), linea: z.number().int().positive(), peso: z.number().min(0).max(1e9).nullable() }))
    .max(1000)
    .optional(),
  /** Lotes que llegaron en esas líneas (hito M2), en unidades del producto: entran al stock al costear. */
  lotes: z.array(z.object({ compraId: z.string().uuid(), linea: z.number().int().positive(), lotes: LotesEntradaSchema })).max(1000).optional(),
});

export const ListarImportacionesSchema = z.object({
  estado: z.enum(['abierta', 'costeada', 'anulada']).optional(),
  proveedorId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

export const VincularSchema = z.object({ compraId: z.string().uuid() });
export const PagoDinSchema = z.object({
  fecha: Fecha,
  /** Cuenta de tesorería en pesos; por defecto, el banco por defecto. */
  cuentaTesoreriaId: z.string().uuid().optional(),
});
export const AnularImportacionSchema = z.object({ motivo: z.string().trim().min(3).max(200) });

const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Documento vinculado, con lo que carga a mercaderías en tránsito. */
interface Documento {
  compraId: string;
  clase: 'mercaderia' | 'gasto';
  tipo: string;
  etiqueta: string;
  folio: number | null;
  fechaEmision: string;
  estado: string;
  proveedor: { id: string; rut: string | null; razonSocial: string };
  moneda: Moneda;
  tipoCambio: number | null;
  totalOrigen: number | null;
  neto: number;
  exento: number;
  iva: number;
  total: number;
  transito: number;
}

/**
 * Importaciones (hito C7.2): la factura del proveedor extranjero, los gastos de internación y la DIN se acumulan en
 * mercaderías en tránsito; al costear, el total se prorratea entre los productos y entra al inventario.
 */
@Injectable()
export class ImportacionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarImportacionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(
        `SELECT id FROM importaciones WHERE ($1::text IS NULL OR estado = $1) AND ($2::uuid IS NULL OR proveedor_id = $2)
          ORDER BY creada_en DESC, numero DESC LIMIT $3`,
        [f.estado ?? null, f.proveedorId ?? null, f.limite],
      );
      const datos = [];
      for (const { id } of filas) {
        const d = await this.detalleEn(q, s.tenantId, id);
        datos.push({
          id: d.id, numero: d.numero, referencia: d.referencia, estado: d.estado, proveedor: d.proveedor, moneda: d.moneda, sucursal: d.sucursal, criterio: d.criterio,
          dinNumero: d.din.numero, dinPagada: Boolean(d.din.pago), documentos: d.documentos.filter((x) => x.estado !== 'anulada').length,
          costoTotal: d.costeo?.total ?? d.resumen.total, creadaEn: d.creadaEn, fechaCosteo: d.costeo?.fecha ?? null,
        });
      }
      return { datos };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalleEn(q, s.tenantId, id));
  }

  crear(s: Sesion, d: z.infer<typeof ImportacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ extranjero: boolean; moneda: Moneda; razon_social: string }>(`SELECT extranjero, moneda, razon_social FROM proveedores WHERE id = $1`, [d.proveedorId]);
      if (!p) throw new NotFoundException('El proveedor no existe');
      if (!p.extranjero) throw new BadRequestException(`${p.razon_social} no es un proveedor extranjero: una importación es de un proveedor extranjero`);
      const moneda = d.moneda ?? p.moneda;
      if (moneda === 'CLP') throw new BadRequestException('Indica la moneda de la importación (USD, EUR o UF): el proveedor está en pesos');
      await this.validarSucursal(q, d.sucursalId);
      const numero = await siguiente(q, s.tenantId, 'importacion');
      const tributarios = await parametrosTributarios(q);
      const hoy = d.din?.fechaAceptacion ?? hoyEnChile();
      const din = this.armarDin({ fob: 0, flete: 0, seguro: 0, tipoCambio: null, derechosPorcentaje: tasaEn(tributarios.derechosAduana, hoy), derechos: 0, iva: 0, otrosImpuestos: 0, numero: null, fecha: null }, d.din, tasaEn(tributarios.iva, hoy));
      const [im] = await q<{ id: string }>(
        `INSERT INTO importaciones (tenant_id, numero, proveedor_id, moneda, referencia, sucursal_id, criterio, din_numero, din_fecha, din_tipo_cambio,
                                    fob, flete, seguro, cif, cif_pesos, derechos_porcentaje, derechos, iva, otros_impuestos, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [
          s.tenantId, numero, d.proveedorId, moneda, d.referencia, d.sucursalId, d.criterio, din.numero, din.fecha, din.tipoCambio,
          din.fob, din.flete, din.seguro, din.cif, din.cifPesos, din.derechosPorcentaje, din.derechos, din.iva, din.otrosImpuestos, s.usuarioId,
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: im.id, accion: 'crear',
        cambios: { numero, proveedorId: d.proveedorId, moneda, referencia: d.referencia }, ip: s.ip,
      });
      return this.detalleEn(q, s.tenantId, im.id);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof CambiosImportacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const im = await this.bloquear(q, id);
      if (im.estado !== 'abierta') throw new ConflictException(`La importación N° ${im.numero} está ${im.estado}: ya no se modifica`);
      if (d.din && im.pago_fecha) throw new ConflictException('La DIN ya está pagada: sus datos no se cambian');
      if (d.sucursalId) await this.validarSucursal(q, d.sucursalId);
      const din = this.armarDin(
        {
          fob: Number(im.fob), flete: Number(im.flete), seguro: Number(im.seguro), tipoCambio: num(im.din_tipo_cambio), derechosPorcentaje: Number(im.derechos_porcentaje),
          derechos: Number(im.derechos), iva: Number(im.iva), otrosImpuestos: Number(im.otros_impuestos), numero: im.din_numero, fecha: fechaIso(im.din_fecha),
        },
        d.din,
        await tasaIva(q, d.din?.fechaAceptacion ?? fechaIso(im.din_fecha) ?? hoyEnChile()),
      );
      await q(
        `UPDATE importaciones SET referencia = COALESCE($2, referencia), sucursal_id = COALESCE($3::uuid, sucursal_id), criterio = COALESCE($4, criterio),
                din_numero = $5, din_fecha = $6, din_tipo_cambio = $7, fob = $8, flete = $9, seguro = $10, cif = $11, cif_pesos = $12,
                derechos_porcentaje = $13, derechos = $14, iva = $15, otros_impuestos = $16
          WHERE id = $1`,
        [
          id, d.referencia ?? null, d.sucursalId ?? null, d.criterio ?? null, din.numero, din.fecha, din.tipoCambio, din.fob, din.flete, din.seguro, din.cif,
          din.cifPesos, din.derechosPorcentaje, din.derechos, din.iva, din.otrosImpuestos,
        ],
      );
      for (const p of d.pesos ?? []) {
        const [l] = await q(
          `UPDATE compra_lineas l SET peso = $3 FROM compras c
            WHERE l.compra_id = $1 AND l.linea = $2 AND c.id = l.compra_id AND c.importacion_id = $4 RETURNING l.linea`,
          [p.compraId, p.linea, p.peso, id],
        );
        if (!l) throw new BadRequestException(`La línea ${p.linea} no es de un documento de esta importación`);
      }
      const conLotes = [];
      for (const x of d.lotes ?? []) {
        const [l] = await q<{ producto_id: string | null; cantidad: string; factor: string }>(
          `UPDATE compra_lineas l SET lotes = $3::jsonb FROM compras c
            WHERE l.compra_id = $1 AND l.linea = $2 AND c.id = l.compra_id AND c.importacion_id = $4 RETURNING l.producto_id, l.cantidad, l.factor`,
          [x.compraId, x.linea, JSON.stringify(x.lotes), id],
        );
        if (!l) throw new BadRequestException(`La línea ${x.linea} no es de un documento de esta importación`);
        conLotes.push({ productoId: l.producto_id, unidades: Number(l.cantidad) * Number(l.factor), lotes: x.lotes });
      }
      await validarLotesDeLineas(q, conLotes);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'editar', cambios: d, ip: s.ip });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  vincular(s: Sesion, id: string, compraId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await vincularCompra(q, s, id, compraId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'vincular', cambios: { compraId }, ip: s.ip });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  desvincular(s: Sesion, id: string, compraId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await desvincularCompra(q, s, id, compraId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'desvincular', cambios: { compraId }, ip: s.ip });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  /** Pago de la DIN: derechos y otros impuestos a tránsito, IVA de importación a crédito fiscal, contra la tesorería. */
  pagarDin(s: Sesion, id: string, d: z.infer<typeof PagoDinSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const im = await this.bloquear(q, id);
      if (im.estado !== 'abierta') throw new ConflictException(`La importación N° ${im.numero} está ${im.estado}`);
      if (im.pago_fecha) throw new ConflictException(`La DIN de la importación N° ${im.numero} ya está pagada`);
      const faltan = [
        !im.din_numero && 'el número', !im.din_fecha && 'la fecha de aceptación', !im.din_tipo_cambio && 'el tipo de cambio de Aduana', !(Number(im.cif) > 0) && 'el CIF',
      ].filter(Boolean);
      if (faltan.length) throw new BadRequestException(`Completa los datos de la DIN antes de pagarla: falta ${faltan.join(', ')}`);
      const total = Number(im.derechos) + Number(im.iva) + Number(im.otros_impuestos);
      if (total <= 0) throw new BadRequestException('La DIN no tiene derechos, IVA ni otros impuestos que pagar');
      const cuenta = await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
      if (cuenta.moneda !== 'CLP') {
        throw new BadRequestException(`La cuenta ${cuenta.nombre} es en moneda extranjera: la DIN se paga en pesos`);
      }
      await exigirPeriodoAbierto(q, d.fecha);
      await q(`UPDATE importaciones SET pago_fecha = $2, pago_cuenta_tesoreria_id = $3 WHERE id = $1`, [id, d.fecha, cuenta.id]);
      await contabilizar(q, s.tenantId, { tipo: 'pago_din', id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'pago_din',
        cambios: { fecha: d.fecha, cuentaTesoreriaId: cuenta.id, derechos: Number(im.derechos), iva: Number(im.iva), otrosImpuestos: Number(im.otros_impuestos) }, ip: s.ip,
      });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  /**
   * Costea la importación: con la DIN pagada y todos los documentos aceptados, el costo total (lo acumulado en tránsito)
   * se prorratea entre las líneas de producto, la mercadería entra al stock de la sucursal de destino con su costo
   * unitario final y el tránsito pasa al inventario.
   */
  costear(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const im = await this.bloquear(q, id);
      if (im.estado !== 'abierta') throw new ConflictException(`La importación N° ${im.numero} está ${im.estado}`);
      const d = await this.detalleEn(q, s.tenantId, id);
      if (d.pendientes.length) throw new ConflictException(`No se puede costear la importación N° ${im.numero}: ${d.pendientes.join('; ')}`);
      if (d.resumen.total !== d.resumen.transitoContabilizado) {
        throw new ConflictException(
          `El costo calculado (${pesos(d.resumen.total)}) no cuadra con lo contabilizado en mercaderías en tránsito (${pesos(d.resumen.transitoContabilizado)}): revisa los asientos de sus documentos`,
        );
      }
      const hoy = hoyEnChile();
      const pago = fechaIso(im.pago_fecha)!;
      const fecha = pago > hoy ? pago : hoy;
      await exigirPeriodoAbierto(q, fecha);
      // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
      await bloquearProductos(q, d.prorrateo.lineas.map((l) => l.productoId));
      for (const l of d.prorrateo.lineas) {
        await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: im.sucursal_id, tipo: 'ingreso', cantidad: l.cantidad,
          costoUnitario: l.costoTotal / l.cantidad, motivo: `Importación N° ${im.numero}`, usuarioId: s.usuarioId, origen: { tipo: 'importacion', id },
          lotes: l.lotes,
        });
      }
      await q(`UPDATE importaciones SET estado = 'costeada', costeada_en = $2, costo_total = $3 WHERE id = $1`, [id, fecha, d.resumen.total]);
      await contabilizar(q, s.tenantId, { tipo: 'costeo_importacion', id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'costear',
        cambios: { fecha, total: d.resumen.total, criterio: d.criterio, lineas: d.prorrateo.lineas.length }, ip: s.ip,
      });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  /** Anula una importación abierta sin la DIN pagada: sus documentos se desvinculan y vuelven a ser compras normales. */
  anular(s: Sesion, id: string, d: z.infer<typeof AnularImportacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const im = await this.bloquear(q, id);
      if (im.estado !== 'abierta') throw new ConflictException(`La importación N° ${im.numero} ya está ${im.estado}`);
      if (im.pago_fecha) throw new ConflictException(`La DIN de la importación N° ${im.numero} ya está pagada: no se puede anular`);
      const docs = await q<{ id: string }>(`SELECT id FROM compras WHERE importacion_id = $1 ORDER BY fecha_emision, creada_en`, [id]);
      for (const c of docs) await desvincularCompra(q, s, id, c.id, 'anularla');
      await q(`UPDATE importaciones SET estado = 'anulada', anulada_en = $2, motivo_anulacion = $3 WHERE id = $1`, [id, hoyEnChile(), d.motivo]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'importacion', entidadId: id, accion: 'anular', cambios: { motivo: d.motivo, documentos: docs.length }, ip: s.ip,
      });
      return this.detalleEn(q, s.tenantId, id);
    });
  }

  /* ------------------------------------------------------------------------------------------- apoyo */

  private async bloquear(q: Q, id: string) {
    const [im] = await q<Record<string, any>>(`SELECT * FROM importaciones WHERE id = $1 FOR UPDATE`, [id]);
    if (!im) throw new NotFoundException('La importación no existe');
    return im;
  }

  private async validarSucursal(q: Q, id: string) {
    const [su] = await q<{ activa: boolean; nombre: string }>(`SELECT activa, nombre FROM sucursales WHERE id = $1`, [id]);
    if (!su) throw new BadRequestException('La sucursal no existe');
    if (!su.activa) throw new BadRequestException(`La sucursal ${su.nombre} está inactiva`);
  }

  /** Datos de la DIN con los cambios: CIF, CIF en pesos, derechos e IVA se recalculan salvo que vengan indicados. */
  private armarDin(
    a: { fob: number; flete: number; seguro: number; tipoCambio: number | null; derechosPorcentaje: number; derechos: number; iva: number; otrosImpuestos: number; numero: string | null; fecha: string | null },
    d: z.infer<typeof DinSchema> | undefined,
    tasaIva: number,
  ) {
    const fob = d?.fob ?? a.fob;
    const flete = d?.flete ?? a.flete;
    const seguro = d?.seguro ?? a.seguro;
    const tipoCambio = d?.tipoCambio === undefined ? a.tipoCambio : d.tipoCambio;
    const derechosPorcentaje = d?.derechosPorcentaje ?? a.derechosPorcentaje;
    const calculado = calcularDin({ fob, flete, seguro, tipoCambio, derechosPorcentaje, tasaIva });
    const recalcular = Boolean(d) && ['fob', 'flete', 'seguro', 'tipoCambio', 'derechosPorcentaje'].some((k) => d![k as keyof typeof d] !== undefined);
    const derechos = d?.derechos ?? (recalcular ? calculado.derechos : a.derechos);
    const iva = d?.iva ?? (recalcular || d?.derechos !== undefined ? Math.round(((calculado.cifPesos + derechos) * tasaIva) / 100) : a.iva);
    return {
      numero: d?.numero === undefined ? a.numero : d.numero || null,
      fecha: d?.fechaAceptacion === undefined ? a.fecha : d.fechaAceptacion,
      tipoCambio, fob, flete, seguro, cif: calculado.cif, cifPesos: calculado.cifPesos, derechosPorcentaje, derechos, iva,
      otrosImpuestos: d?.otrosImpuestos ?? a.otrosImpuestos,
    };
  }

  /** Detalle con los documentos, el resumen de costo y la vista previa del prorrateo. */
  async detalleEn(q: Q, tenantId: string, id: string) {
    const [im] = await q<Record<string, any>>(
      `SELECT im.*, p.razon_social, p.pais, su.nombre AS sucursal, u.nombre AS creador, ct.nombre AS cuenta_nombre,
              (SELECT a.id FROM asientos a WHERE a.origen = 'pago_din' AND a.origen_id = im.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_pago,
              (SELECT a.id FROM asientos a WHERE a.origen = 'costeo_importacion' AND a.origen_id = im.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_costeo
         FROM importaciones im JOIN proveedores p ON p.id = im.proveedor_id JOIN sucursales su ON su.id = im.sucursal_id
         JOIN usuarios u ON u.id = im.creada_por LEFT JOIN cuentas_tesoreria ct ON ct.id = im.pago_cuenta_tesoreria_id
        WHERE im.id = $1`,
      [id],
    );
    if (!im) throw new NotFoundException('La importación no existe');
    await asegurarPlan(q, tenantId);
    const transitoId = await new Determinacion(q).cuenta('mercaderias_transito');

    const filas = await q<Record<string, any>>(
      `SELECT c.*, p.rut, p.dv, p.razon_social,
              (SELECT COALESCE(sum(l.debe - l.haber), 0) FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
                WHERE a.origen = 'compra' AND a.origen_id = c.id::text AND a.vigente AND a.tipo <> 'reversa' AND l.cuenta_id = $2) AS transito_contable
         FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
        WHERE c.importacion_id = $1 ORDER BY (c.proveedor_id <> $3), c.fecha_emision, c.creada_en`,
      [id, transitoId, im.proveedor_id],
    );
    const lineas = filas.length
      ? await q<Record<string, any>>(
          `SELECT l.*, pr.nombre AS producto, pr.sku, pr.unidad, pr.costo_promedio, pr.pack_cantidad, COALESCE(pb.control_lotes, pr.control_lotes) AS control_lotes
             FROM compra_lineas l LEFT JOIN productos pr ON pr.id = l.producto_id LEFT JOIN productos pb ON pb.id = pr.pack_de
            WHERE l.compra_id = ANY($1::uuid[]) ORDER BY l.compra_id, l.linea`,
          [filas.map((f) => f.id)],
        )
      : [];
    const documentos: Documento[] = filas.map((c) => {
      const propias = lineas.filter((l) => l.compra_id === c.id);
      const base = Number(c.neto) + Number(c.exento);
      // Antes de aceptarse, lo que cargará a tránsito: su neto y exento sin las líneas de activo fijo (estimado).
      let transito = 0;
      if (c.estado === 'aceptada') transito = Number(c.transito_contable);
      else if (c.estado === 'por_revisar') {
        const montos = propias.length ? prorratear(base, propias.map((l) => Number(l.total))) : [base];
        transito = montos.reduce((t, m, i) => t + (propias[i]?.clase_activo_id ? 0 : m), 0);
      }
      return {
        compraId: c.id, clase: c.proveedor_id === im.proveedor_id ? 'mercaderia' : 'gasto', tipo: c.tipo, etiqueta: etiquetaTipo(c.tipo),
        folio: num(c.folio), fechaEmision: fechaIso(c.fecha_emision)!, estado: c.estado,
        proveedor: { id: c.proveedor_id, rut: rutProveedor(c.rut, c.dv), razonSocial: c.razon_social },
        moneda: c.moneda, tipoCambio: num(c.tipo_cambio), totalOrigen: num(c.total_origen),
        neto: Number(c.neto), exento: Number(c.exento), iva: Number(c.iva), total: Number(c.total), transito,
      };
    });

    // Líneas de producto de las facturas del proveedor (las que reciben el costo).
    const vigentes = documentos.filter((x) => x.estado !== 'anulada' && x.estado !== 'reclamada');
    const mercaderia = vigentes.filter((x) => x.clase === 'mercaderia');
    const deProducto = lineas.filter((l) => l.producto_id && mercaderia.some((x) => x.compraId === l.compra_id));
    const aProrratear: LineaAProrratear[] = deProducto.map((l) => ({
      valorOrigen: l.total_origen === null ? Number(l.total) : Number(l.total_origen),
      valorPesos: Number(l.total),
      cantidad: Math.round(Number(l.cantidad) * Number(l.factor) * 1000) / 1000,
      peso: num(l.peso),
    }));
    const valorMercaderia = aProrratear.reduce((t, l) => t + l.valorPesos, 0);
    const transitoMercaderia = mercaderia.reduce((t, x) => t + x.transito, 0);
    const gastos = vigentes.filter((x) => x.clase === 'gasto').reduce((t, x) => t + x.transito, 0);
    const derechos = Number(im.derechos);
    const otrosImpuestos = Number(im.otros_impuestos);
    const otrosCargos = transitoMercaderia - valorMercaderia;
    const total = valorMercaderia + otrosCargos + gastos + derechos + otrosImpuestos;

    const [{ saldo }] = await q<{ saldo: string }>(
      `SELECT COALESCE(sum(l.debe - l.haber), 0) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
        WHERE l.cuenta_id = $2 AND a.vigente AND a.tipo <> 'reversa'
          AND ((a.origen = 'compra' AND a.origen_id = ANY($3::text[])) OR (a.origen IN ('pago_din', 'costeo_importacion') AND a.origen_id = $1::text))`,
      [id, transitoId, filas.map((f) => String(f.id))],
    );

    const pendientes: string[] = [];
    const advertencias: string[] = [];
    if (im.estado === 'abierta') {
      if (!im.pago_fecha) pendientes.push('Falta registrar el pago de la DIN');
      for (const x of vigentes.filter((v) => v.estado !== 'aceptada')) {
        pendientes.push(`${x.etiqueta}${x.folio ? ` N° ${x.folio}` : ''} de ${x.proveedor.razonSocial} no está aceptada`);
      }
      if (!deProducto.length) pendientes.push('Las facturas del proveedor no tienen líneas de producto');
    }
    let costeadas: ReturnType<typeof prorratearImportacion> = [];
    try {
      costeadas = prorratearImportacion(im.criterio, aProrratear, { otrosCargos, derechos: derechos + otrosImpuestos, gastos });
    } catch (e) {
      if (im.estado === 'abierta') pendientes.push((e as Error).message);
      costeadas = prorratearImportacion('valor', aProrratear, { otrosCargos, derechos: derechos + otrosImpuestos, gastos });
    }
    if (otrosCargos < 0) advertencias.push('Las líneas de producto suman más que lo cargado a tránsito por las facturas del proveedor: revisa sus asientos');
    if (im.estado === 'abierta' && !mercaderia.length) advertencias.push('Vincula la factura del proveedor extranjero');

    // Costo unitario anterior: el costo promedio actual del producto (ya costeada, incluye esta importación).
    const lineasProrrateo = deProducto.map((l, i) => {
      const c = costeadas[i];
      const anterior = Number(l.costo_promedio) > 0 ? Number(l.costo_promedio) : null;
      return {
        compraId: l.compra_id as string,
        linea: Number(l.linea),
        productoId: l.producto_id as string,
        producto: { nombre: l.producto as string, sku: l.sku as string, unidad: l.unidad as string, controlLotes: l.control_lotes as boolean, packCantidad: num(l.pack_cantidad) },
        // Si al producto se le quitó el control de lotes, los que se habían anotado no cuentan.
        lotes: (l.control_lotes ? l.lotes : []) as { codigo: string; vencimiento: string | null; cantidad: number }[],
        cantidad: aProrratear[i].cantidad,
        peso: aProrratear[i].peso,
        valorOrigen: aProrratear[i].valorOrigen,
        ...c,
        costoUnitarioAnterior: anterior,
        variacion: anterior ? Math.round(((c.costoUnitario - anterior) / anterior) * 1000) / 10 : null,
      };
    });

    return {
      id: im.id as string,
      numero: Number(im.numero),
      referencia: im.referencia as string,
      estado: im.estado as 'abierta' | 'costeada' | 'anulada',
      proveedor: { id: im.proveedor_id as string, razonSocial: im.razon_social as string, pais: (im.pais ?? null) as string | null },
      moneda: im.moneda as Exclude<Moneda, 'CLP'>,
      sucursal: { id: im.sucursal_id as string, nombre: im.sucursal as string },
      criterio: im.criterio as CriterioProrrateo,
      creadaEn: im.creada_en,
      creadaPor: im.creador as string,
      fechaCosteo: fechaIso(im.costeada_en),
      din: {
        numero: (im.din_numero ?? null) as string | null,
        fechaAceptacion: fechaIso(im.din_fecha),
        tipoCambio: num(im.din_tipo_cambio),
        fob: Number(im.fob), flete: Number(im.flete), seguro: Number(im.seguro), cif: Number(im.cif), cifPesos: Number(im.cif_pesos),
        derechosPorcentaje: Number(im.derechos_porcentaje), derechos, iva: Number(im.iva), otrosImpuestos,
        pago: im.pago_fecha
          ? {
              fecha: fechaIso(im.pago_fecha)!, cuentaTesoreria: { id: im.pago_cuenta_tesoreria_id as string, nombre: im.cuenta_nombre as string },
              total: derechos + Number(im.iva) + otrosImpuestos, asientoId: (im.asiento_pago ?? null) as string | null,
            }
          : null,
      },
      documentos,
      resumen: {
        mercaderia: valorMercaderia, otrosCargos, gastos, derechos, otrosImpuestos, total, ivaImportacion: Number(im.iva), transitoContabilizado: Number(saldo),
      },
      prorrateo: { criterio: im.criterio as CriterioProrrateo, lineas: lineasProrrateo, total: lineasProrrateo.reduce((t, l) => t + l.costoTotal, 0) },
      pendientes,
      advertencias,
      costeo: im.estado === 'costeada' ? { fecha: fechaIso(im.costeada_en)!, asientoId: (im.asiento_costeo ?? null) as string | null, total: Number(im.costo_total) } : null,
      anulacion: im.estado === 'anulada' ? { fecha: fechaIso(im.anulada_en)!, motivo: im.motivo_anulacion as string } : null,
    };
  }
}
