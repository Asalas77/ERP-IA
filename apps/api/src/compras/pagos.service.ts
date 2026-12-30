import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { aPesos, CODIGOS_MONEDA, Moneda, normalizarRut, redondearMoneda } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { anotarEvento } from '../integracion/anotar';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { MontoSchema } from '../comun/anticipos';
import { DISPONIBLE_PAGO_SQL, pagosConAnticipo, type UsoAnticipoProveedor, usosDePagos } from './anticipos';
import { aCompra, SALDOS_SQL } from './compras.service';
import { partePesos, valoresDocumentos } from '../monedas/saldos';
import { nombreCorto, tipoCambioDe } from '../monedas/tipos-cambio';
import { rutProveedor } from './proveedores';
import { claveDe, conControl, type Solicitud } from '../aprobaciones/control';
import { pesos } from '../comun/pesos';

const CamposPago = z.object({
  proveedorId: z.string().uuid(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  medio: z.enum(['transferencia', 'cheque', 'efectivo', 'tarjeta']),
  referencia: z.string().trim().max(60).optional(),
  nota: z.string().trim().max(300).optional(),
  /**
   * En pesos, `monto`. En moneda extranjera (hito C7.1), `montoOrigen` en la moneda del documento, que debe ser la del
   * pago. Pueden faltar si todo es un anticipo.
   */
  aplicaciones: z
    .array(z.object({ compraId: z.string().uuid(), monto: z.number().int().positive().max(1e13).optional(), montoOrigen: z.number().positive().max(1e12).optional() }))
    .max(200)
    .default([]),
  /** Pesos que se pagan por adelantado, sin documento: quedan a favor de la empresa. */
  anticipo: MontoSchema.optional(),
  /** La orden de compra por la que se paga el anticipo. */
  ordenCompraId: z.string().uuid().optional(),
  /** Moneda del pago: la de los documentos que paga. */
  moneda: z.enum(CODIGOS_MONEDA).default('CLP'),
  /** Tipo de cambio del pago; por defecto, el vigente a la fecha. */
  tipoCambio: z.number().positive().max(1e11).optional(),
  /** Banco desde donde sale el pago; si no se indica, el banco por defecto de tesorería. */
  cuentaTesoreriaId: z.string().uuid().optional(),
  /** Pago con cheque: el cheque girado, con su número (opcional). */
  cheque: z
    .object({
      numero: z.string().trim().max(30).optional(),
      fechaCobro: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .optional(),
});
export const PagoSchema = CamposPago
  .refine((d) => d.aplicaciones.length || d.anticipo, { message: 'Elige qué se paga o indica un anticipo', path: ['aplicaciones'] })
  .refine((d) => !d.ordenCompraId || d.anticipo, { message: 'La orden de compra solo se indica en un anticipo', path: ['ordenCompraId'] });

export const ListarPagosSchema = z.object({
  proveedorId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

/** Tramos de antigüedad de la deuda, en días desde el vencimiento. */
const TRAMOS = [
  { clave: 'porVencer', hasta: 0 },
  { clave: 'd1a30', hasta: 30 },
  { clave: 'd31a60', hasta: 60 },
  { clave: 'd61a90', hasta: 90 },
  { clave: 'mas90', hasta: Infinity },
] as const;
type Tramo = (typeof TRAMOS)[number]['clave'];

@Injectable()
export class PagosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Cuentas por pagar por proveedor, con la antigüedad de la deuda. Las notas de crédito sin factura asociada
   * rebajan el total del proveedor. Los anticipos sin usar van aparte, en `saldoAFavor`, sin restarlos: un proveedor que
   * solo tiene anticipos también aparece.
   */
  async resumen(s: Sesion) {
    const hoy = hoyEnChile();
    const { filas, anticipos, conAnticipos } = await this.db.tx(s.tenantId, async (q) => {
      const anticipos = (await pagosConAnticipo(q, {})).filter((p) => p.disponible > 0);
      const conAnticipos = await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM proveedores WHERE id = ANY($1::uuid[])`, [[...new Set(anticipos.map((p) => p.proveedorId))]]);
      const filas = await q<{ proveedor_id: string; rut: number | null; dv: string | null; razon_social: string; saldo: string; dias: number; fecha_vencimiento: Date | string; moneda: Moneda; saldo_origen: string | null }>(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT c.proveedor_id, p.rut, p.dv, p.razon_social, sa.saldo, c.fecha_vencimiento, ($1::date - c.fecha_vencimiento) AS dias, c.moneda, sa.saldo_origen
           FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id
          WHERE sa.saldo <> 0`,
        [hoy],
      );
      return { filas, anticipos, conAnticipos };
    });
    const vacio = () => ({ porVencer: 0, d1a30: 0, d31a60: 0, d61a90: 0, mas90: 0 }) as Record<Tramo, number>;
    const porProveedor = new Map<
      string,
      {
        proveedor: { id: string; rut: string | null; razonSocial: string }; saldo: number; vencido: number; proximoVencimiento: string | null; tramos: Record<Tramo, number>;
        saldosOrigen: { moneda: Moneda; saldo: number }[]; saldoAFavor: number;
      }
    >();
    const delProveedor = (p: { id: string; rut: number | null; dv: string | null; razon_social: string }) => {
      let fila = porProveedor.get(p.id);
      if (!fila) {
        fila = { proveedor: { id: p.id, rut: rutProveedor(p.rut, p.dv), razonSocial: p.razon_social }, saldo: 0, vencido: 0, proximoVencimiento: null, tramos: vacio(), saldosOrigen: [], saldoAFavor: 0 };
        porProveedor.set(p.id, fila);
      }
      return fila;
    };
    const totales = { saldo: 0, vencido: 0, tramos: vacio(), venceEstaSemana: 0, saldoAFavor: 0 };
    for (const f of filas) {
      const saldo = Number(f.saldo);
      const dias = Number(f.dias);
      const p = delProveedor({ ...f, id: f.proveedor_id });
      if (f.moneda !== 'CLP' && f.saldo_origen !== null) {
        const enMoneda = p.saldosOrigen.find((x) => x.moneda === f.moneda);
        if (enMoneda) enMoneda.saldo = redondearMoneda(enMoneda.saldo + Number(f.saldo_origen), f.moneda);
        else p.saldosOrigen.push({ moneda: f.moneda, saldo: Number(f.saldo_origen) });
      }
      const tramo = saldo < 0 ? 'porVencer' : TRAMOS.find((t) => dias <= t.hasta)!.clave;
      p.saldo += saldo;
      p.tramos[tramo] += saldo;
      totales.saldo += saldo;
      totales.tramos[tramo] += saldo;
      if (saldo > 0 && dias > 0) {
        p.vencido += saldo;
        totales.vencido += saldo;
      }
      if (saldo > 0 && dias <= 0) {
        const venc = fechaIso(f.fecha_vencimiento)!;
        if (!p.proximoVencimiento || venc < p.proximoVencimiento) p.proximoVencimiento = venc;
        if (dias >= -7) totales.venceEstaSemana += saldo;
      }
    }
    for (const a of anticipos) {
      delProveedor(conAnticipos.find((p) => p.id === a.proveedorId)!).saldoAFavor += a.disponible;
      totales.saldoAFavor += a.disponible;
    }
    return { totales, proveedores: [...porProveedor.values()].sort((a, b) => b.vencido - a.vencido || b.saldo - a.saldo) };
  }

  /** Documentos con saldo de un proveedor, del más antiguo al más nuevo: lo que se puede pagar. */
  async pendientes(s: Sesion, proveedorId: string) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT c.*, sa.saldo, sa.saldo_origen FROM compras c JOIN saldos sa ON sa.id = c.id
          WHERE c.proveedor_id = $1 AND (sa.saldo <> 0 OR COALESCE(sa.saldo_origen, 0) <> 0)
          ORDER BY c.fecha_vencimiento, c.fecha_emision`,
        [proveedorId],
      ),
    );
    return filas.map(aCompra);
  }

  /** Con una regla de aprobación que calza no se registra: queda la solicitud. */
  crear(s: Sesion, d: z.infer<typeof PagoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await conControl(q, s, 'pago_proveedor', () => this.crearEn(q, s, d), (id) => this.solicitud(q, s, d, id));
      return r.porAprobar ? { porAprobar: r.porAprobar } : this.obtenerEn(q, r.hecho);
    });
  }

  private async solicitud(q: Q, s: Sesion, d: z.infer<typeof PagoSchema>, pagoId: string): Promise<Solicitud> {
    const [p] = await q(`SELECT p.monto, pr.razon_social FROM pagos_proveedores p JOIN proveedores pr ON pr.id = p.proveedor_id WHERE p.id = $1`, [pagoId]);
    const docs = await q<{ tipo: string; folio: string | null; sucursal_id: string | null; monto: string }>(
      `SELECT c.tipo, c.folio, c.sucursal_id, a.monto FROM pago_aplicaciones a JOIN compras c ON c.id = a.compra_id WHERE a.pago_id = $1 ORDER BY c.fecha_emision`,
      [pagoId],
    );
    const [orden] = d.ordenCompraId ? await q<{ sucursal_id: string }>(`SELECT sucursal_id FROM ordenes_compra WHERE id = $1`, [d.ordenCompraId]) : [];
    return {
      titulo: `Pago a ${p.razon_social}`, monto: Number(p.monto), sucursalIds: [...new Set([...docs.map((x) => x.sucursal_id), orden?.sucursal_id].filter((x): x is string => !!x))],
      documento: { tipo: 'proveedor', id: d.proveedorId }, payload: d, clave: claveDe(q, s, 'pago_proveedor', d),
      detalle: [
        { etiqueta: 'Proveedor', valor: p.razon_social }, { etiqueta: 'Fecha', valor: d.fecha }, { etiqueta: 'Medio', valor: d.medio },
        ...docs.slice(0, 20).map((x) => ({ etiqueta: `${x.tipo.replace('_', ' ')} ${x.folio ?? 's/n'}`, valor: pesos(Number(x.monto)) })),
        ...(d.anticipo ? [{ etiqueta: 'Anticipo', valor: pesos(d.anticipo) }] : []),
        ...(d.referencia ? [{ etiqueta: 'Referencia', valor: d.referencia }] : []),
      ],
    };
  }

  /** Registra el pago dentro de una transacción (la usan también las nóminas de pago). Devuelve su id. */
  async crearEn(q: Q, s: Sesion, d: z.infer<typeof PagoSchema>): Promise<string> {
    const anticipo = d.anticipo ?? 0;
    const [proveedor] = await q<{ rut: number | null; dv: string | null; razon_social: string; identificador_fiscal: string | null }>(
      `SELECT id, rut, dv, razon_social, identificador_fiscal FROM proveedores WHERE id = $1`,
      [d.proveedorId],
    );
    if (!proveedor) throw new NotFoundException('El proveedor no existe');
    const ids = d.aplicaciones.map((a) => a.compraId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Un documento aparece dos veces en el pago');
    const moneda = d.moneda ?? 'CLP';
    const enMoneda = moneda !== 'CLP';
    // Bloquea los documentos para que dos pagos simultáneos no paguen dos veces el mismo saldo.
    await q(`SELECT id FROM compras WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
    const saldos = await q<{ id: string; proveedor_id: string; estado: string; tipo: string; folio: string | null; saldo: string; moneda: Moneda }>(
      `WITH saldos AS (${SALDOS_SQL}) SELECT c.id, c.proveedor_id, c.estado, c.tipo, c.folio, c.moneda, sa.saldo FROM compras c JOIN saldos sa ON sa.id = c.id WHERE c.id = ANY($1::uuid[])`,
      [ids],
    );
    const porId = new Map(saldos.map((c) => [c.id, c]));
    for (const a of d.aplicaciones) {
      const c = porId.get(a.compraId);
      if (!c) throw new BadRequestException('Uno de los documentos no existe');
      if (c.proveedor_id !== d.proveedorId) throw new BadRequestException('Uno de los documentos es de otro proveedor');
      if (c.estado !== 'aceptada') throw new BadRequestException(`El documento ${c.folio ?? ''} no está aceptado`.replace('  ', ' '));
      if (c.tipo === 'nota_credito') throw new BadRequestException('Una nota de crédito no se paga: rebaja la factura que corrige');
      // Hito C7.1: un pago en una moneda solo se aplica a documentos de esa misma moneda.
      if (c.moneda !== moneda) {
        throw new BadRequestException(
          `El documento ${c.folio ?? ''} está en ${nombreCorto(c.moneda)} y el pago en ${nombreCorto(moneda)}: un pago se registra en la moneda del documento`.replace('  ', ' '),
        );
      }
      if (enMoneda) {
        if (a.montoOrigen === undefined) throw new BadRequestException(`Indica el monto en ${nombreCorto(moneda)} de cada documento (montoOrigen)`);
      } else {
        if (a.monto === undefined) throw new BadRequestException('Indica el monto de cada documento');
        if (a.monto > Number(c.saldo)) throw new BadRequestException(`El monto supera el saldo del documento ${c.folio ?? ''}`.trim());
      }
    }
    if (!enMoneda && d.tipoCambio !== undefined) throw new BadRequestException('Un pago en pesos no lleva tipo de cambio');
    if (enMoneda && anticipo) throw new BadRequestException('Los anticipos a proveedores se pagan en pesos: registra aparte el pago en moneda extranjera');
    if (d.ordenCompraId) {
      const [o] = await q<{ numero: string; proveedor_id: string; estado: string }>(`SELECT numero, proveedor_id, estado FROM ordenes_compra WHERE id = $1`, [d.ordenCompraId]);
      if (!o || o.proveedor_id !== d.proveedorId) throw new BadRequestException('La orden de compra no existe o es de otro proveedor');
      if (o.estado === 'anulada') throw new BadRequestException(`La orden de compra N° ${o.numero} está anulada`);
    }

    // En moneda extranjera: lo que se rebaja de cada documento en pesos (a su valor registrado) y lo pagado al día.
    let tipoCambio: number | null = null;
    let montoOrigen: number | null = null;
    const aplicaciones: { compraId: string; monto: number; montoOrigen: number | null }[] = [];
    if (enMoneda) {
      tipoCambio = await tipoCambioDe(q, moneda, d.fecha, d.tipoCambio);
      const valores = await valoresDocumentos(q, ids, d.fecha);
      for (const a of d.aplicaciones) {
        const v = valores.get(a.compraId)!;
        const origen = redondearMoneda(a.montoOrigen!, moneda);
        if (origen > v.saldoOrigen + 0.00005) {
          const c = porId.get(a.compraId)!;
          throw new BadRequestException(`El monto supera el saldo del documento ${c.folio ?? ''}`.trim());
        }
        const pesos = partePesos(v.saldoPesos, v.saldoOrigen, origen);
        if (pesos <= 0) throw new BadRequestException('El monto es demasiado pequeño para registrarlo en pesos');
        aplicaciones.push({ compraId: a.compraId, monto: pesos, montoOrigen: origen });
      }
      montoOrigen = redondearMoneda(aplicaciones.reduce((t, a) => t + a.montoOrigen!, 0), moneda);
    } else {
      for (const a of d.aplicaciones) aplicaciones.push({ compraId: a.compraId, monto: a.monto!, montoOrigen: null });
    }
    const monto = enMoneda ? aPesos(montoOrigen!, tipoCambio!) : aplicaciones.reduce((t, a) => t + a.monto, 0) + anticipo;
    // Todo pago que no es en efectivo sale de una cuenta de tesorería: la indicada o el banco por defecto.
    const cuenta = d.medio === 'efectivo' ? null : await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
    if (cuenta && cuenta.moneda !== 'CLP' && cuenta.moneda !== moneda) {
      throw new BadRequestException(`La cuenta ${cuenta.nombre} es en ${nombreCorto(cuenta.moneda)}: solo paga documentos en esa moneda`);
    }
    const numero = await siguiente(q, s.tenantId, 'pago_proveedor');
    const [p] = await q(
      `INSERT INTO pagos_proveedores (tenant_id, numero, proveedor_id, fecha, medio, monto, referencia, nota, creado_por, cuenta_tesoreria_id, moneda, monto_origen, tipo_cambio,
                                      anticipo, orden_compra_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [
        s.tenantId, numero, d.proveedorId, d.fecha, d.medio, monto, d.referencia ?? d.cheque?.numero ?? null, d.nota ?? null, s.usuarioId, cuenta?.id ?? null,
        moneda, montoOrigen, tipoCambio, anticipo, d.ordenCompraId ?? null,
      ],
    );
    if (d.medio === 'cheque') {
      // El cheque girado: su asiento es el del pago (Haber banco); pasa a cobrado al conciliar el cargo.
      await q(
        `INSERT INTO cheques (tenant_id, tipo, numero, librador_rut, librador_nombre, fecha_emision, fecha_cobro, monto, pago_proveedor_id, cuenta_tesoreria_id)
         VALUES ($1, 'girado', $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          s.tenantId, d.cheque?.numero ?? null, proveedor.rut === null ? (proveedor.identificador_fiscal ?? '').slice(0, 12) || null : normalizarRut({ cuerpo: proveedor.rut, dv: proveedor.dv! }),
          proveedor.razon_social.slice(0, 100), d.fecha,
          d.cheque?.fechaCobro ?? d.fecha, monto, p.id, cuenta?.id ?? null,
        ],
      );
    }
    await q(
      `INSERT INTO pago_aplicaciones (tenant_id, pago_id, compra_id, monto, monto_origen)
       SELECT $1, $2, x.compra_id, x.monto, x.monto_origen FROM jsonb_to_recordset($3::jsonb) AS x(compra_id uuid, monto bigint, monto_origen numeric)`,
      [s.tenantId, p.id, JSON.stringify(aplicaciones.map((a) => ({ compra_id: a.compraId, monto: a.monto, monto_origen: a.montoOrigen })))],
    );
    anotarEvento(q, 'pago_proveedor.registrado', p.id);
    await contabilizar(q, s.tenantId, { tipo: 'pago_proveedor', id: p.id }, s.usuarioId);
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pago_proveedor', entidadId: p.id, accion: 'crear',
      cambios: { numero, monto, medio: d.medio, documentos: d.aplicaciones.length, ...(anticipo ? { anticipo, ...(d.ordenCompraId ? { ordenCompraId: d.ordenCompraId } : {}) } : {}), ...(enMoneda ? { moneda, montoOrigen, tipoCambio } : {}) }, ip: s.ip,
    });
    return p.id as string;
  }

  anular(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q(`SELECT estado, numero FROM pagos_proveedores WHERE id = $1 FOR UPDATE`, [id]);
      if (!p) throw new NotFoundException('El pago no existe');
      if (p.estado === 'anulado') throw new ConflictException('El pago ya está anulado');
      const [conciliado] = await q(
        `SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'pago_proveedor' AND referencia_id = $1 AND estado = 'confirmada'`,
        [id],
      );
      if (conciliado) throw new ConflictException('El pago ya está conciliado con la cartola: deshaz la conciliación antes de anularlo');
      const usos = await q<{ id: string; numero: string }>(
        `SELECT DISTINCT u.id, u.numero FROM usos_anticipo_proveedor_lineas l JOIN usos_anticipo_proveedor u ON u.id = l.uso_id WHERE l.pago_id = $1 AND u.estado = 'vigente' ORDER BY u.numero`,
        [id],
      );
      if (usos.length) {
        throw new ConflictException({
          message: `El anticipo de este pago ya se usó: anula primero ${usos.length === 1 ? 'el uso' : 'los usos'} N° ${usos.map((u) => u.numero).join(', ')}`,
          codigo: 'anticipo_usado', usos: usos.map((u) => ({ id: u.id, numero: Number(u.numero) })),
        });
      }
      await q(`UPDATE cheques SET estado = 'anulado', actualizado_en = now() WHERE pago_proveedor_id = $1`, [id]);
      anotarEvento(q, 'pago_proveedor.anulado', id);
      await descartarPropuestas(q, 'pago_proveedor', id);
      await q(`UPDATE pagos_proveedores SET estado = 'anulado', anulado_por = $2, anulado_en = now(), nota = left(coalesce(nota || ' · ', '') || 'Anulado: ' || $3, 300) WHERE id = $1`, [id, s.usuarioId, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'pago_proveedor', id }, { glosa: `Anulación del pago N° ${p.numero}: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pago_proveedor', entidadId: id, accion: 'anular', cambios: { motivo }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  async listar(s: Sesion, f: z.infer<typeof ListarPagosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q(`${SELECT_PAGO} WHERE ($1::uuid IS NULL OR px.proveedor_id = $1) ORDER BY px.fecha DESC, px.numero DESC LIMIT $2`, [f.proveedorId ?? null, f.limite]);
      const usos = await usosDePagos(q, filas.filter((p) => Number(p.anticipo) > 0).map((p) => p.id));
      return filas.map((p) => aPago(p, usos.get(p.id)));
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  private async obtenerEn(q: Q, id: string) {
    const [p] = await q(`${SELECT_PAGO} WHERE px.id = $1`, [id]);
    if (!p) throw new NotFoundException('El pago no existe');
    const aplicaciones = await q(
      `SELECT a.monto, a.monto_origen, c.id, c.tipo, c.folio, c.fecha_emision, c.total, c.moneda FROM pago_aplicaciones a JOIN compras c ON c.id = a.compra_id WHERE a.pago_id = $1 ORDER BY c.fecha_emision`,
      [id],
    );
    return {
      ...aPago(p, (await usosDePagos(q, [id])).get(id)),
      creadoPor: p.creado_por_nombre as string,
      aplicaciones: aplicaciones.map((a) => ({
        compraId: a.id as string, tipo: a.tipo as string, folio: a.folio === null ? null : Number(a.folio), fechaEmision: fechaIso(a.fecha_emision), total: Number(a.total), monto: Number(a.monto),
        montoOrigen: a.monto_origen === null ? null : Number(a.monto_origen), moneda: a.moneda as Moneda,
      })),
    };
  }
}

const SELECT_PAGO = `
  SELECT px.*, pr.rut, pr.dv, pr.razon_social, us.nombre AS creado_por_nombre, o.numero AS orden_numero, ${DISPONIBLE_PAGO_SQL} AS disponible,
         COALESCE((SELECT sum(a.monto) FROM pago_aplicaciones a WHERE a.pago_id = px.id), 0) AS rebajado
    FROM pagos_proveedores px JOIN proveedores pr ON pr.id = px.proveedor_id JOIN usuarios us ON us.id = px.creado_por LEFT JOIN ordenes_compra o ON o.id = px.orden_compra_id`;

function aPago(p: Record<string, any>, usosAnticipo: UsoAnticipoProveedor[] = []) {
  const anticipo = Number(p.anticipo);
  return {
    id: p.id as string,
    numero: Number(p.numero),
    fecha: fechaIso(p.fecha),
    medio: p.medio as string,
    monto: Number(p.monto),
    referencia: p.referencia as string | null,
    nota: p.nota as string | null,
    estado: p.estado as string,
    proveedor: { id: p.proveedor_id as string, rut: rutProveedor(p.rut, p.dv), razonSocial: p.razon_social as string },
    moneda: (p.moneda ?? 'CLP') as Moneda,
    montoOrigen: p.monto_origen === null || p.monto_origen === undefined ? null : Number(p.monto_origen),
    tipoCambio: p.tipo_cambio === null || p.tipo_cambio === undefined ? null : Number(p.tipo_cambio),
    montoRebajado: Number(p.rebajado),
    diferenciaCambio: Number(p.monto) - anticipo - Number(p.rebajado),
    /** Lo pagado por adelantado, y lo que queda de eso por usar. */
    anticipo,
    anticipoDisponible: Number(p.disponible),
    ordenCompra: p.orden_compra_id ? { id: p.orden_compra_id as string, numero: Number(p.orden_numero) } : null,
    usosAnticipo,
  };
}
