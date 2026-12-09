import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { aCompra, SALDOS_SQL } from './compras.service';

export const PagoSchema = z.object({
  proveedorId: z.string().uuid(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  medio: z.enum(['transferencia', 'cheque', 'efectivo', 'tarjeta']),
  referencia: z.string().trim().max(60).optional(),
  nota: z.string().trim().max(300).optional(),
  aplicaciones: z.array(z.object({ compraId: z.string().uuid(), monto: z.number().int().positive().max(1e13) })).min(1).max(200),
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
   * aparecen como saldo a favor y rebajan el total del proveedor.
   */
  async resumen(s: Sesion) {
    const hoy = hoyEnChile();
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ proveedor_id: string; rut: number; dv: string; razon_social: string; saldo: string; dias: number; fecha_vencimiento: Date | string }>(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT c.proveedor_id, p.rut, p.dv, p.razon_social, sa.saldo, c.fecha_vencimiento, ($1::date - c.fecha_vencimiento) AS dias
           FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id
          WHERE sa.saldo <> 0`,
        [hoy],
      ),
    );
    const vacio = () => ({ porVencer: 0, d1a30: 0, d31a60: 0, d61a90: 0, mas90: 0 }) as Record<Tramo, number>;
    const porProveedor = new Map<string, { proveedor: { id: string; rut: string; razonSocial: string }; saldo: number; vencido: number; proximoVencimiento: string | null; tramos: Record<Tramo, number> }>();
    const totales = { saldo: 0, vencido: 0, tramos: vacio(), venceEstaSemana: 0 };
    for (const f of filas) {
      const saldo = Number(f.saldo);
      const dias = Number(f.dias);
      let p = porProveedor.get(f.proveedor_id);
      if (!p) {
        p = { proveedor: { id: f.proveedor_id, rut: normalizarRut({ cuerpo: f.rut, dv: f.dv }), razonSocial: f.razon_social }, saldo: 0, vencido: 0, proximoVencimiento: null, tramos: vacio() };
        porProveedor.set(f.proveedor_id, p);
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
    return { totales, proveedores: [...porProveedor.values()].sort((a, b) => b.vencido - a.vencido || b.saldo - a.saldo) };
  }

  /** Documentos con saldo de un proveedor, del más antiguo al más nuevo: lo que se puede pagar. */
  async pendientes(s: Sesion, proveedorId: string) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT c.*, sa.saldo FROM compras c JOIN saldos sa ON sa.id = c.id
          WHERE c.proveedor_id = $1 AND sa.saldo <> 0
          ORDER BY c.fecha_vencimiento, c.fecha_emision`,
        [proveedorId],
      ),
    );
    return filas.map(aCompra);
  }

  crear(s: Sesion, d: z.infer<typeof PagoSchema>) {
    return this.db.tx(s.tenantId, async (q) => this.obtenerEn(q, await this.crearEn(q, s, d)));
  }

  /** Registra el pago dentro de una transacción (la usan también las nóminas de pago). Devuelve su id. */
  async crearEn(q: Q, s: Sesion, d: z.infer<typeof PagoSchema>): Promise<string> {
    const [proveedor] = await q<{ rut: number; dv: string; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM proveedores WHERE id = $1`, [d.proveedorId]);
    if (!proveedor) throw new NotFoundException('El proveedor no existe');
    const ids = d.aplicaciones.map((a) => a.compraId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Un documento aparece dos veces en el pago');
    // Bloquea los documentos para que dos pagos simultáneos no paguen dos veces el mismo saldo.
    await q(`SELECT id FROM compras WHERE id = ANY($1::uuid[]) FOR UPDATE`, [ids]);
    const saldos = await q<{ id: string; proveedor_id: string; estado: string; tipo: string; folio: string | null; saldo: string }>(
      `WITH saldos AS (${SALDOS_SQL}) SELECT c.id, c.proveedor_id, c.estado, c.tipo, c.folio, sa.saldo FROM compras c JOIN saldos sa ON sa.id = c.id WHERE c.id = ANY($1::uuid[])`,
      [ids],
    );
    const porId = new Map(saldos.map((c) => [c.id, c]));
    for (const a of d.aplicaciones) {
      const c = porId.get(a.compraId);
      if (!c) throw new BadRequestException('Uno de los documentos no existe');
      if (c.proveedor_id !== d.proveedorId) throw new BadRequestException('Uno de los documentos es de otro proveedor');
      if (c.estado !== 'aceptada') throw new BadRequestException(`El documento ${c.folio ?? ''} no está aceptado`.replace('  ', ' '));
      if (c.tipo === 'nota_credito') throw new BadRequestException('Una nota de crédito no se paga: rebaja la factura que corrige');
      if (a.monto > Number(c.saldo)) throw new BadRequestException(`El monto supera el saldo del documento ${c.folio ?? ''}`.trim());
    }
    const monto = d.aplicaciones.reduce((t, a) => t + a.monto, 0);
    // Todo pago que no es en efectivo sale de una cuenta de tesorería: la indicada o el banco por defecto.
    const cuenta = d.medio === 'efectivo' ? null : await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
    const numero = await siguiente(q, s.tenantId, 'pago_proveedor');
    const [p] = await q(
      `INSERT INTO pagos_proveedores (tenant_id, numero, proveedor_id, fecha, medio, monto, referencia, nota, creado_por, cuenta_tesoreria_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [s.tenantId, numero, d.proveedorId, d.fecha, d.medio, monto, d.referencia ?? d.cheque?.numero ?? null, d.nota ?? null, s.usuarioId, cuenta?.id ?? null],
    );
    if (d.medio === 'cheque') {
      // El cheque girado: su asiento es el del pago (Haber banco); pasa a cobrado al conciliar el cargo.
      await q(
        `INSERT INTO cheques (tenant_id, tipo, numero, librador_rut, librador_nombre, fecha_emision, fecha_cobro, monto, pago_proveedor_id, cuenta_tesoreria_id)
         VALUES ($1, 'girado', $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          s.tenantId, d.cheque?.numero ?? null, normalizarRut({ cuerpo: proveedor.rut, dv: proveedor.dv }), proveedor.razon_social.slice(0, 100), d.fecha,
          d.cheque?.fechaCobro ?? d.fecha, monto, p.id, cuenta?.id ?? null,
        ],
      );
    }
    await q(
      `INSERT INTO pago_aplicaciones (tenant_id, pago_id, compra_id, monto)
       SELECT $1, $2, x.compra_id, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(compra_id uuid, monto bigint)`,
      [s.tenantId, p.id, JSON.stringify(d.aplicaciones.map((a) => ({ compra_id: a.compraId, monto: a.monto })))],
    );
    await contabilizar(q, s.tenantId, { tipo: 'pago_proveedor', id: p.id }, s.usuarioId);
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pago_proveedor', entidadId: p.id, accion: 'crear',
      cambios: { numero, monto, medio: d.medio, documentos: d.aplicaciones.length }, ip: s.ip,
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
      await q(`UPDATE cheques SET estado = 'anulado', actualizado_en = now() WHERE pago_proveedor_id = $1`, [id]);
      await descartarPropuestas(q, 'pago_proveedor', id);
      await q(`UPDATE pagos_proveedores SET estado = 'anulado', anulado_por = $2, anulado_en = now(), nota = left(coalesce(nota || ' · ', '') || 'Anulado: ' || $3, 300) WHERE id = $1`, [id, s.usuarioId, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'pago_proveedor', id }, { glosa: `Anulación del pago N° ${p.numero}: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pago_proveedor', entidadId: id, accion: 'anular', cambios: { motivo }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  async listar(s: Sesion, f: z.infer<typeof ListarPagosSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `SELECT p.*, pr.rut, pr.dv, pr.razon_social FROM pagos_proveedores p JOIN proveedores pr ON pr.id = p.proveedor_id
          WHERE ($1::uuid IS NULL OR p.proveedor_id = $1) ORDER BY p.fecha DESC, p.numero DESC LIMIT $2`,
        [f.proveedorId ?? null, f.limite],
      ),
    );
    return filas.map(aPago);
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  private async obtenerEn(q: Q, id: string) {
    const [p] = await q(
      `SELECT p.*, pr.rut, pr.dv, pr.razon_social, u.nombre AS creado_por_nombre FROM pagos_proveedores p
         JOIN proveedores pr ON pr.id = p.proveedor_id JOIN usuarios u ON u.id = p.creado_por WHERE p.id = $1`,
      [id],
    );
    if (!p) throw new NotFoundException('El pago no existe');
    const aplicaciones = await q(
      `SELECT a.monto, c.id, c.tipo, c.folio, c.fecha_emision, c.total FROM pago_aplicaciones a JOIN compras c ON c.id = a.compra_id WHERE a.pago_id = $1 ORDER BY c.fecha_emision`,
      [id],
    );
    return {
      ...aPago(p),
      creadoPor: p.creado_por_nombre as string,
      aplicaciones: aplicaciones.map((a) => ({
        compraId: a.id as string, tipo: a.tipo as string, folio: a.folio === null ? null : Number(a.folio), fechaEmision: fechaIso(a.fecha_emision), total: Number(a.total), monto: Number(a.monto),
      })),
    };
  }
}

function aPago(p: Record<string, any>) {
  return {
    id: p.id as string,
    numero: Number(p.numero),
    fecha: fechaIso(p.fecha),
    medio: p.medio as string,
    monto: Number(p.monto),
    referencia: p.referencia as string | null,
    nota: p.nota as string | null,
    estado: p.estado as string,
    proveedor: { id: p.proveedor_id as string, rut: normalizarRut({ cuerpo: p.rut, dv: p.dv }), razonSocial: p.razon_social as string },
  };
}
