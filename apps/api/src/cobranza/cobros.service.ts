import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { siguiente } from '../caja/lineas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { pesos, PROTESTO_PENDIENTE_SQL } from './credito';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Monto = z.number().int().positive().max(1e13);

export const CobroSchema = z.object({
  clienteId: z.string().uuid(),
  fecha: Fecha,
  medio: z.enum(['transferencia', 'cheque', 'efectivo', 'tarjeta', 'compensacion']),
  cuentaTesoreriaId: z.string().uuid().optional(),
  monto: Monto,
  referencia: z.string().trim().max(60).optional(),
  nota: z.string().trim().max(300).optional(),
  cheque: z
    .object({
      banco: z.string().trim().max(40).optional(),
      numero: z.string().trim().max(30).optional(),
      fechaCobro: Fecha.optional(),
    })
    .optional(),
  /** Sin aplicaciones, el cobro se aplica a las ventas más antiguas (FIFO). */
  aplicaciones: z
    .array(
      z
        .object({ ventaId: z.string().uuid().optional(), chequeId: z.string().uuid().optional(), monto: Monto })
        .refine((a) => Boolean(a.ventaId) !== Boolean(a.chequeId), 'Indica la venta o el cheque protestado'),
    )
    .max(200)
    .optional(),
});
export type NuevoCobro = z.infer<typeof CobroSchema>;

export const ListarCobrosSchema = z.object({
  clienteId: z.string().uuid().optional(),
  estado: z.enum(['vigente', 'anulado']).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

interface Aplicacion {
  ventaId?: string;
  chequeId?: string;
  monto: number;
}

/** Recibos de clientes: el espejo de los pagos a proveedores. */
@Injectable()
export class CobrosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  crear(s: Sesion, d: NuevoCobro) {
    return this.db.tx(s.tenantId, async (q) => this.obtenerEn(q, await this.crearEn(q, s, d)));
  }

  /** Registra el cobro dentro de una transacción (lo usa también la conciliación por RUT en la glosa). */
  async crearEn(q: Q, s: Sesion, d: NuevoCobro): Promise<string> {
    const [cliente] = await q<{ id: string; rut: number; dv: string; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM clientes WHERE id = $1`, [d.clienteId]);
    if (!cliente) throw new NotFoundException('El cliente no existe');
    if (d.medio === 'compensacion') {
      const [prov] = await q(`SELECT 1 FROM proveedores WHERE rut = $1`, [cliente.rut]);
      if (!prov) throw new BadRequestException(`${cliente.razon_social} no es proveedor: no hay una deuda con él contra la cual compensar`);
    }
    if (d.medio !== 'transferencia' && d.cuentaTesoreriaId) throw new BadRequestException('La cuenta de tesorería solo se indica en cobros por transferencia');
    const cuenta = d.medio === 'transferencia' ? await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId) : null;

    // Bloquea las ventas del cliente para que dos cobros simultáneos no rebajen dos veces el mismo saldo.
    const ventas = await q<{ id: string; numero: string; saldo: string; cliente_id: string; condicion: string; estado_cobro: string | null; estado: string }>(
      `SELECT id, numero, saldo, cliente_id, condicion, estado_cobro, estado FROM ventas
        WHERE cliente_id = $1 AND condicion = 'credito' ORDER BY vencimiento, creada_en, numero FOR UPDATE`,
      [d.clienteId],
    );
    const cheques = await q<{ id: string; numero: string | null; cliente_id: string; estado: string; pendiente: string }>(
      `SELECT ch.id, ch.numero, ch.cliente_id, ch.estado, ${PROTESTO_PENDIENTE_SQL} AS pendiente FROM cheques ch
        WHERE ch.cliente_id = $1 AND ch.tipo = 'recibido' AND ch.estado = 'protestado' ORDER BY ch.fecha_protesto, ch.id`,
      [d.clienteId],
    );
    const aplicaciones = d.aplicaciones?.length ? this.validarAplicaciones(d, ventas, cheques) : this.fifo(d.monto, ventas, cheques);

    const numero = await siguiente(q, s.tenantId, 'cobro');
    const [c] = await q<{ id: string }>(
      `INSERT INTO cobros (tenant_id, numero, cliente_id, fecha, medio, cuenta_tesoreria_id, monto, referencia, nota, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [s.tenantId, numero, d.clienteId, d.fecha, d.medio, cuenta?.id ?? null, d.monto, d.referencia ?? d.cheque?.numero ?? null, d.nota ?? null, s.usuarioId],
    );
    await q(
      `INSERT INTO cobro_aplicaciones (tenant_id, cobro_id, linea, venta_id, cheque_id, monto)
       SELECT $1, $2, x.linea, x.venta_id, x.cheque_id, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(linea int, venta_id uuid, cheque_id uuid, monto bigint)`,
      [s.tenantId, c.id, JSON.stringify(aplicaciones.map((a, i) => ({ linea: i + 1, venta_id: a.ventaId ?? null, cheque_id: a.chequeId ?? null, monto: a.monto })))],
    );
    for (const a of aplicaciones.filter((x) => x.ventaId)) {
      await q(
        `UPDATE ventas SET saldo = saldo - $2, estado_cobro = CASE WHEN saldo - $2 = 0 THEN 'pagada' ELSE estado_cobro END WHERE id = $1`,
        [a.ventaId, a.monto],
      );
    }
    if (d.medio === 'cheque') {
      await q(
        `INSERT INTO cheques (tenant_id, tipo, banco, numero, librador_rut, librador_nombre, fecha_emision, fecha_cobro, monto, cobro_id, cliente_id)
         VALUES ($1, 'recibido', $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          s.tenantId, d.cheque?.banco ?? null, d.cheque?.numero ?? null, normalizarRut({ cuerpo: cliente.rut, dv: cliente.dv }), cliente.razon_social.slice(0, 100),
          d.fecha, d.cheque?.fechaCobro ?? d.fecha, d.monto, c.id, d.clienteId,
        ],
      );
    }
    await contabilizar(q, s.tenantId, { tipo: 'cobro', id: c.id }, s.usuarioId);
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cobro', entidadId: c.id, accion: 'crear',
      cambios: { numero, monto: d.monto, medio: d.medio, aplicaciones: aplicaciones.length }, ip: s.ip,
    });
    return c.id;
  }

  private validarAplicaciones(
    d: NuevoCobro,
    ventas: { id: string; numero: string; saldo: string; estado_cobro: string | null; estado: string }[],
    cheques: { id: string; numero: string | null; pendiente: string }[],
  ): Aplicacion[] {
    const aplicaciones = d.aplicaciones!;
    const claves = aplicaciones.map((a) => a.ventaId ?? a.chequeId);
    if (new Set(claves).size !== claves.length) throw new BadRequestException('Una venta o cheque aparece dos veces en el cobro');
    const suma = aplicaciones.reduce((t, a) => t + a.monto, 0);
    if (suma !== d.monto) throw new BadRequestException(`Las aplicaciones suman ${pesos(suma)} y el cobro es de ${pesos(d.monto)}`);
    for (const a of aplicaciones) {
      if (a.ventaId) {
        const v = ventas.find((x) => x.id === a.ventaId);
        if (!v) throw new BadRequestException('Una de las ventas no es una venta a crédito de este cliente');
        if (v.estado !== 'pagada' || v.estado_cobro !== 'pendiente') throw new BadRequestException(`La venta N° ${v.numero} no tiene saldo por cobrar`);
        if (a.monto > Number(v.saldo)) throw new BadRequestException(`El monto supera el saldo de la venta N° ${v.numero} (${pesos(Number(v.saldo))})`);
      } else {
        const ch = cheques.find((x) => x.id === a.chequeId);
        if (!ch) throw new BadRequestException('Uno de los cheques no es un cheque protestado de este cliente');
        if (a.monto > Number(ch.pendiente)) throw new BadRequestException(`El monto supera lo pendiente del cheque N° ${ch.numero ?? 's/n'} (${pesos(Number(ch.pendiente))})`);
      }
    }
    return aplicaciones.map((a) => ({ ventaId: a.ventaId, chequeId: a.chequeId, monto: a.monto }));
  }

  /** Sin aplicaciones: a las ventas más antiguas y después a los cheques protestados. */
  private fifo(
    monto: number,
    ventas: { id: string; saldo: string; estado_cobro: string | null; estado: string }[],
    cheques: { id: string; pendiente: string }[],
  ): Aplicacion[] {
    let resto = monto;
    const aplicaciones: Aplicacion[] = [];
    for (const v of ventas) {
      if (resto <= 0) break;
      if (v.estado !== 'pagada' || v.estado_cobro !== 'pendiente' || Number(v.saldo) <= 0) continue;
      const m = Math.min(resto, Number(v.saldo));
      aplicaciones.push({ ventaId: v.id, monto: m });
      resto -= m;
    }
    for (const ch of cheques) {
      if (resto <= 0) break;
      if (Number(ch.pendiente) <= 0) continue;
      const m = Math.min(resto, Number(ch.pendiente));
      aplicaciones.push({ chequeId: ch.id, monto: m });
      resto -= m;
    }
    if (resto > 0) {
      const deuda = monto - resto;
      throw new BadRequestException(`El cobro supera la deuda del cliente: debe ${pesos(deuda)} y se cobran ${pesos(monto)}`);
    }
    return aplicaciones;
  }

  anular(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ estado: string; numero: string }>(`SELECT estado, numero FROM cobros WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El cobro no existe');
      if (c.estado === 'anulado') throw new ConflictException('El cobro ya está anulado');
      const [cheque] = await q<{ estado: string; numero: string | null }>(`SELECT estado, numero FROM cheques WHERE cobro_id = $1 AND tipo = 'recibido'`, [id]);
      if (cheque && cheque.estado !== 'en_cartera') {
        throw new ConflictException(`El cheque N° ${cheque.numero ?? 's/n'} del cobro ya está ${cheque.estado.replace('_', ' ')}: no se puede anular el cobro`);
      }
      const [conciliado] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'cobro' AND referencia_id = $1 AND estado = 'confirmada'`, [id]);
      if (conciliado) throw new ConflictException('El cobro ya está conciliado con la cartola: deshaz la conciliación antes de anularlo');
      const aplicaciones = await q<{ venta_id: string | null; monto: string }>(`SELECT venta_id, monto FROM cobro_aplicaciones WHERE cobro_id = $1`, [id]);
      for (const a of aplicaciones.filter((x) => x.venta_id)) {
        await q(
          `UPDATE ventas SET saldo = saldo + $2, estado_cobro = CASE WHEN estado_cobro = 'pagada' THEN 'pendiente' ELSE estado_cobro END WHERE id = $1`,
          [a.venta_id, Number(a.monto)],
        );
      }
      await q(`UPDATE cheques SET estado = 'anulado', actualizado_en = now() WHERE cobro_id = $1 AND tipo = 'recibido'`, [id]);
      await q(`UPDATE cobros SET estado = 'anulado', anulado_por = $2, anulado_en = now(), nota = left(coalesce(nota || ' · ', '') || 'Anulado: ' || $3, 300) WHERE id = $1`, [
        id, s.usuarioId, motivo,
      ]);
      await descartarPropuestas(q, 'cobro', id);
      await anularContabilizacion(q, s.tenantId, { tipo: 'cobro', id }, { glosa: `Anulación del cobro N° ${c.numero}: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cobro', entidadId: id, accion: 'anular', cambios: { motivo }, ip: s.ip });
      return this.obtenerEn(q, id);
    });
  }

  async listar(s: Sesion, f: z.infer<typeof ListarCobrosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(
        `SELECT id FROM cobros WHERE ($1::uuid IS NULL OR cliente_id = $1) AND ($2::text IS NULL OR estado = $2)
          ORDER BY fecha DESC, numero DESC LIMIT $3`,
        [f.clienteId ?? null, f.estado ?? null, f.limite],
      );
      return { datos: await this.varios(q, filas.map((x) => x.id)) };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id));
  }

  async obtenerEn(q: Q, id: string) {
    const [c] = await this.varios(q, [id]);
    if (!c) throw new NotFoundException('El cobro no existe');
    return c;
  }

  /** Cobros completos, en el orden de los ids. */
  async varios(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT c.*, c.fecha::text AS fecha_texto, cl.rut, cl.dv, cl.razon_social, ct.nombre AS cuenta_nombre,
              (SELECT a.id FROM asientos a WHERE a.origen = 'cobro' AND a.origen_id = c.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
         FROM cobros c JOIN clientes cl ON cl.id = c.cliente_id LEFT JOIN cuentas_tesoreria ct ON ct.id = c.cuenta_tesoreria_id
        WHERE c.id = ANY($1::uuid[])`,
      [ids],
    );
    const aplicaciones = await q<Record<string, any>>(
      `SELECT a.cobro_id, a.linea, a.venta_id, a.cheque_id, a.monto, v.numero, d.folio, ch.numero AS cheque_numero
         FROM cobro_aplicaciones a LEFT JOIN ventas v ON v.id = a.venta_id LEFT JOIN documentos d ON d.venta_id = a.venta_id
         LEFT JOIN cheques ch ON ch.id = a.cheque_id
        WHERE a.cobro_id = ANY($1::uuid[]) ORDER BY a.linea`,
      [ids],
    );
    const cheques = await q<Record<string, any>>(
      `SELECT id, cobro_id, banco, numero, estado, fecha_cobro::text AS fecha_cobro FROM cheques WHERE cobro_id = ANY($1::uuid[]) AND tipo = 'recibido'`,
      [ids],
    );
    const porId = new Map(filas.map((c) => [c.id as string, c]));
    return ids
      .map((id) => porId.get(id))
      .filter((c): c is Record<string, any> => Boolean(c))
      .map((c) => {
        const ch = cheques.find((x) => x.cobro_id === c.id);
        return {
          id: c.id as string,
          numero: Number(c.numero),
          cliente: { id: c.cliente_id as string, rut: normalizarRut({ cuerpo: c.rut, dv: c.dv }), razonSocial: c.razon_social as string },
          fecha: c.fecha_texto as string,
          medio: c.medio as string,
          monto: Number(c.monto),
          estado: c.estado as string,
          referencia: c.referencia as string | null,
          nota: c.nota as string | null,
          cuentaTesoreria: c.cuenta_tesoreria_id ? { id: c.cuenta_tesoreria_id as string, nombre: c.cuenta_nombre as string } : null,
          cheque: ch ? { id: ch.id as string, banco: ch.banco as string | null, numero: ch.numero as string | null, estado: ch.estado as string, fechaCobro: ch.fecha_cobro as string } : null,
          aplicaciones: aplicaciones
            .filter((a) => a.cobro_id === c.id)
            .map((a) => ({
              ventaId: (a.venta_id ?? null) as string | null,
              chequeId: (a.cheque_id ?? null) as string | null,
              numero: a.numero === null ? null : Number(a.numero),
              folio: a.folio === null ? null : Number(a.folio),
              chequeNumero: (a.cheque_numero ?? null) as string | null,
              monto: Number(a.monto),
            })),
          asientoId: (c.asiento_id ?? null) as string | null,
          creadoEn: c.creado_en,
        };
      });
  }
}
