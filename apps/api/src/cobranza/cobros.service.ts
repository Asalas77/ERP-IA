import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { aPesos, normalizarRut, redondearMoneda } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { siguiente } from '../caja/lineas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { anotarEvento } from '../integracion/anotar';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { usosDeCobros } from './anticipos';
import { DISPONIBLE_COBRO_SQL, PROTESTO_PENDIENTE_SQL } from './credito';
import { rutCliente } from '../clientes/clientes';
import { partePesos, valoresVentas } from '../monedas/saldos';
import { tipoCambioDe } from '../monedas/tipos-cambio';
import { pesos } from '../comun/pesos';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Monto = z.number().int().positive().max(1e13);

export const CobroSchema = z.object({
  clienteId: z.string().uuid(),
  fecha: Fecha,
  medio: z.enum(['transferencia', 'cheque', 'efectivo', 'tarjeta', 'compensacion']),
  cuentaTesoreriaId: z.string().uuid().optional(),
  /** Pesos recibidos. Obligatorio en pesos; en moneda extranjera se calcula (montoOrigen × tipo de cambio). */
  monto: Monto.optional(),
  /** Hito C7.2: cobro en la moneda de las ventas (facturas de exportación). Por defecto, CLP. */
  moneda: z.enum(['CLP', 'USD', 'EUR']).optional(),
  /** Pesos por unidad de la moneda; por defecto, el vigente a la fecha. */
  tipoCambio: z.number().positive().max(1e11).optional(),
  /** En moneda extranjera y sin aplicaciones: lo cobrado en la moneda, que se aplica a las ventas más antiguas. */
  montoOrigen: z.number().positive().max(1e12).optional(),
  referencia: z.string().trim().max(60).optional(),
  nota: z.string().trim().max(300).optional(),
  cheque: z
    .object({
      banco: z.string().trim().max(40).optional(),
      numero: z.string().trim().max(30).optional(),
      fechaCobro: Fecha.optional(),
    })
    .optional(),
  /**
   * Sin aplicaciones, el cobro se aplica a las ventas más antiguas (FIFO). Una lista vacía con `saldoAFavor` no paga nada:
   * todo queda a favor, aunque el cliente deba (el abono de un pedido nuevo con otra factura aún sin vencer).
   */
  aplicaciones: z
    .array(
      z
        .object({
          ventaId: z.string().uuid().optional(),
          chequeId: z.string().uuid().optional(),
          /** En pesos. */
          monto: Monto.optional(),
          /** En moneda extranjera: lo cobrado de la venta en su moneda. */
          montoOrigen: z.number().positive().max(1e12).optional(),
        })
        .refine((a) => Boolean(a.ventaId) !== Boolean(a.chequeId), 'Indica la venta o el cheque protestado'),
    )
    .max(200)
    .optional(),
  /** Lo que sobra después de pagar queda como saldo a favor del cliente. Sin esto, cobrar de más se rechaza. */
  saldoAFavor: z.boolean().optional(),
  /** El pedido por el que se recibe el anticipo. */
  pedidoId: z.string().uuid().optional(),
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
    const [cliente] = await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM clientes WHERE id = $1`, [d.clienteId]);
    if (!cliente) throw new NotFoundException('El cliente no existe');
    if (d.moneda && d.moneda !== 'CLP' && (d.saldoAFavor || d.pedidoId)) throw new BadRequestException('Un cobro en moneda extranjera no deja saldo a favor: los anticipos se reciben en pesos');
    if (d.moneda && d.moneda !== 'CLP') return this.crearEnMoneda(q, s, d, d.moneda, cliente.razon_social);
    if (d.monto === undefined) throw new BadRequestException('Indica el monto del cobro');
    if (d.tipoCambio !== undefined || d.montoOrigen !== undefined) throw new BadRequestException('Un cobro en pesos no lleva tipo de cambio ni monto en moneda extranjera');
    if (d.aplicaciones?.some((a) => a.monto === undefined)) throw new BadRequestException('Indica el monto en pesos de cada aplicación');
    const monto = d.monto;
    if (d.medio === 'compensacion') {
      const [prov] = await q(`SELECT 1 FROM proveedores WHERE rut = $1`, [cliente.rut]);
      if (!prov) throw new BadRequestException(`${cliente.razon_social} no es proveedor: no hay una deuda con él contra la cual compensar`);
    }
    if (d.medio !== 'transferencia' && d.cuentaTesoreriaId) throw new BadRequestException('La cuenta de tesorería solo se indica en cobros por transferencia');
    const cuenta = d.medio === 'transferencia' ? await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId) : null;

    // Bloquea las ventas del cliente para que dos cobros simultáneos no rebajen dos veces el mismo saldo.
    const ventas = await q<{ id: string; numero: string; saldo: string; cliente_id: string; condicion: string; estado_cobro: string | null; estado: string }>(
      `SELECT id, numero, saldo, cliente_id, condicion, estado_cobro, estado FROM ventas
        WHERE cliente_id = $1 AND condicion = 'credito' AND moneda = 'CLP' ORDER BY vencimiento, creada_en, numero FOR UPDATE`,
      [d.clienteId],
    );
    const cheques = await q<{ id: string; numero: string | null; cliente_id: string; estado: string; pendiente: string }>(
      `SELECT ch.id, ch.numero, ch.cliente_id, ch.estado, ${PROTESTO_PENDIENTE_SQL} AS pendiente FROM cheques ch
        WHERE ch.cliente_id = $1 AND ch.tipo = 'recibido' AND ch.estado = 'protestado' ORDER BY ch.fecha_protesto, ch.id`,
      [d.clienteId],
    );
    const todoAFavor = d.aplicaciones?.length === 0 && d.saldoAFavor;
    const aplicaciones = d.aplicaciones?.length ? this.validarAplicaciones({ ...d, monto }, ventas, cheques) : todoAFavor ? [] : this.fifo(monto, ventas, cheques);
    const anticipo = monto - aplicaciones.reduce((t, a) => t + a.monto, 0);
    if (anticipo > 0) {
      if (!d.saldoAFavor) throw this.excede(monto, anticipo, Boolean(d.aplicaciones?.length), ventas, cheques);
      if (d.medio === 'compensacion') throw new BadRequestException('Un cobro por compensación no deja saldo a favor: compensa solo lo que el cliente debe');
    }
    if (d.pedidoId) await this.validarPedido(q, d.pedidoId, d.clienteId, anticipo);

    const numero = await siguiente(q, s.tenantId, 'cobro');
    const [c] = await q<{ id: string }>(
      `INSERT INTO cobros (tenant_id, numero, cliente_id, fecha, medio, cuenta_tesoreria_id, monto, referencia, nota, creado_por, anticipo, pedido_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [
        s.tenantId, numero, d.clienteId, d.fecha, d.medio, cuenta?.id ?? null, monto, d.referencia ?? d.cheque?.numero ?? null, d.nota ?? null, s.usuarioId, anticipo, d.pedidoId ?? null,
      ],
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
          s.tenantId, d.cheque?.banco ?? null, d.cheque?.numero ?? null, cliente.rut === null ? null : normalizarRut({ cuerpo: cliente.rut, dv: cliente.dv! }),
          cliente.razon_social.slice(0, 100), d.fecha, d.cheque?.fechaCobro ?? d.fecha, monto, c.id, d.clienteId,
        ],
      );
    }
    anotarEvento(q, 'cobro.registrado', c.id);
    await contabilizar(q, s.tenantId, { tipo: 'cobro', id: c.id }, s.usuarioId);
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cobro', entidadId: c.id, accion: 'crear',
      cambios: { numero, monto, medio: d.medio, aplicaciones: aplicaciones.length, ...(anticipo ? { anticipo, ...(d.pedidoId ? { pedidoId: d.pedidoId } : {}) } : {}) }, ip: s.ip,
    });
    return c.id;
  }

  /**
   * Hito C7.2: cobro en moneda extranjera, como el pago a proveedores de C7.1. Solo se aplica a ventas de esa moneda;
   * de cada venta se rebaja su valor registrado en pesos (al tipo del documento más los ajustes mensuales) y lo cobrado
   * entra al tipo de cambio del cobro: la diferencia es diferencia de cambio realizada (ver deCobro).
   */
  private async crearEnMoneda(q: Q, s: Sesion, d: NuevoCobro, moneda: 'USD' | 'EUR', razonSocial: string): Promise<string> {
    if (d.medio !== 'transferencia') throw new BadRequestException('Un cobro en moneda extranjera se registra por transferencia');
    if (d.cheque) throw new BadRequestException('Un cobro en moneda extranjera no lleva cheque');
    if (d.aplicaciones?.some((a) => a.chequeId)) throw new BadRequestException('Un cobro en moneda extranjera se aplica a ventas, no a cheques');
    const ventas = await q<{ id: string; numero: string; saldo_origen: string; estado_cobro: string | null; estado: string; moneda: string }>(
      `SELECT id, numero, saldo_origen, estado_cobro, estado, moneda FROM ventas
        WHERE cliente_id = $1 AND condicion = 'credito' AND moneda <> 'CLP' ORDER BY vencimiento, creada_en, numero FOR UPDATE`,
      [d.clienteId],
    );
    const pendiente = (v: (typeof ventas)[number]) => v.estado === 'pagada' && v.estado_cobro === 'pendiente' && Number(v.saldo_origen) > 0;
    let pedidas: { ventaId: string; origen: number }[];
    if (d.aplicaciones?.length) {
      const ids = d.aplicaciones.map((a) => a.ventaId!);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Una venta aparece dos veces en el cobro');
      pedidas = d.aplicaciones.map((a) => {
        const v = ventas.find((x) => x.id === a.ventaId);
        if (!v) throw new BadRequestException('Una de las ventas no es una venta en moneda extranjera de este cliente');
        if (v.moneda !== moneda) throw new BadRequestException(`La venta N° ${v.numero} está en ${v.moneda} y el cobro en ${moneda}: un cobro se registra en la moneda de la venta`);
        if (!pendiente(v)) throw new BadRequestException(`La venta N° ${v.numero} no tiene saldo por cobrar`);
        if (a.montoOrigen === undefined) throw new BadRequestException(`Indica el monto en ${moneda} de cada venta (montoOrigen)`);
        const origen = redondearMoneda(a.montoOrigen, moneda);
        if (origen > Number(v.saldo_origen) + 0.00005) throw new BadRequestException(`El monto supera el saldo de la venta N° ${v.numero} (${v.saldo_origen} ${moneda})`);
        return { ventaId: v.id, origen };
      });
    } else {
      if (d.montoOrigen === undefined) throw new BadRequestException(`Indica el monto cobrado en ${moneda} (montoOrigen)`);
      let resto = redondearMoneda(d.montoOrigen, moneda);
      pedidas = [];
      for (const v of ventas.filter((x) => x.moneda === moneda && pendiente(x))) {
        if (resto <= 0) break;
        const m = Math.min(resto, Number(v.saldo_origen));
        pedidas.push({ ventaId: v.id, origen: m });
        resto = redondearMoneda(resto - m, moneda);
      }
      if (resto > 0) throw new BadRequestException(`El cobro supera lo que el cliente debe en ${moneda}`);
    }
    const tipoCambio = await tipoCambioDe(q, moneda, d.fecha, d.tipoCambio);
    const valores = await valoresVentas(q, pedidas.map((x) => x.ventaId), d.fecha);
    const aplicaciones = pedidas.map((x) => {
      const v = valores.get(x.ventaId)!;
      return { ventaId: x.ventaId, origen: x.origen, monto: partePesos(v.saldoPesos, v.saldoOrigen, x.origen) };
    });
    const montoOrigen = redondearMoneda(aplicaciones.reduce((t, a) => t + a.origen, 0), moneda);
    const monto = aPesos(montoOrigen, tipoCambio);
    const cuenta = await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
    if (cuenta.moneda !== 'CLP' && cuenta.moneda !== moneda) throw new BadRequestException(`La cuenta ${cuenta.nombre} es en ${cuenta.moneda}: solo recibe cobros en esa moneda`);

    const numero = await siguiente(q, s.tenantId, 'cobro');
    const [c] = await q<{ id: string }>(
      `INSERT INTO cobros (tenant_id, numero, cliente_id, fecha, medio, cuenta_tesoreria_id, monto, referencia, nota, creado_por, moneda, monto_origen, tipo_cambio)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [s.tenantId, numero, d.clienteId, d.fecha, d.medio, cuenta.id, monto, d.referencia ?? null, d.nota ?? null, s.usuarioId, moneda, montoOrigen, tipoCambio],
    );
    await q(
      `INSERT INTO cobro_aplicaciones (tenant_id, cobro_id, linea, venta_id, monto, monto_origen)
       SELECT $1, $2, x.linea, x.venta_id, x.monto, x.monto_origen FROM jsonb_to_recordset($3::jsonb) AS x(linea int, venta_id uuid, monto bigint, monto_origen numeric)`,
      [s.tenantId, c.id, JSON.stringify(aplicaciones.map((a, i) => ({ linea: i + 1, venta_id: a.ventaId, monto: a.monto, monto_origen: a.origen })))],
    );
    for (const a of aplicaciones) await this.moverSaldoOrigen(q, a.ventaId, -a.origen);
    anotarEvento(q, 'cobro.registrado', c.id);
    await contabilizar(q, s.tenantId, { tipo: 'cobro', id: c.id }, s.usuarioId);
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cobro', entidadId: c.id, accion: 'crear',
      cambios: { numero, monto, medio: d.medio, aplicaciones: aplicaciones.length, moneda, montoOrigen, tipoCambio, cliente: razonSocial }, ip: s.ip,
    });
    return c.id;
  }

  /** Mueve el saldo en origen de una venta en moneda extranjera; su saldo en pesos queda al tipo del documento. */
  private async moverSaldoOrigen(q: Q, ventaId: string, delta: number) {
    await q(
      `UPDATE ventas SET saldo_origen = saldo_origen + $2,
              saldo = CASE WHEN saldo_origen + $2 <= 0 THEN 0 ELSE round((saldo_origen + $2) * tipo_cambio) END,
              estado_cobro = CASE WHEN saldo_origen + $2 <= 0 THEN 'pagada' WHEN estado_cobro = 'pagada' THEN 'pendiente' ELSE estado_cobro END
        WHERE id = $1`,
      [ventaId, delta],
    );
  }

  /** Se cobra más de lo que se paga y no se pidió dejarlo a favor: el rechazo trae los números para ofrecerlo. */
  private excede(
    monto: number, excedente: number, elegidas: boolean,
    ventas: { saldo: string; estado_cobro: string | null; estado: string }[], cheques: { pendiente: string }[],
  ) {
    const deuda = ventas.filter((v) => v.estado === 'pagada' && v.estado_cobro === 'pendiente').reduce((t, v) => t + Number(v.saldo), 0)
      + cheques.reduce((t, ch) => t + Math.max(0, Number(ch.pendiente)), 0);
    const message = elegidas
      ? `Las aplicaciones suman ${pesos(monto - excedente)} y el cobro es de ${pesos(monto)}`
      : `El cobro supera la deuda del cliente: debe ${pesos(deuda)} y se cobran ${pesos(monto)}`;
    return new BadRequestException({ message, codigo: 'cobro_excede_deuda', deuda, excedente });
  }

  private async validarPedido(q: Q, pedidoId: string, clienteId: string, anticipo: number) {
    const [p] = await q<{ numero: string; cliente_id: string; estado: string }>(`SELECT numero, cliente_id, estado FROM pedidos WHERE id = $1`, [pedidoId]);
    if (!p || p.cliente_id !== clienteId) throw new BadRequestException('El pedido no existe o es de otro cliente');
    if (p.estado === 'anulado') throw new BadRequestException(`El pedido N° ${p.numero} está anulado`);
    if (anticipo <= 0) throw new BadRequestException(`El cobro se usa completo en lo que el cliente debe: no queda saldo a favor para el pedido N° ${p.numero}`);
  }

  private validarAplicaciones(
    d: NuevoCobro,
    ventas: { id: string; numero: string; saldo: string; estado_cobro: string | null; estado: string }[],
    cheques: { id: string; numero: string | null; pendiente: string }[],
  ): Aplicacion[] {
    const aplicaciones = d.aplicaciones!;
    const claves = aplicaciones.map((a) => a.ventaId ?? a.chequeId);
    if (new Set(claves).size !== claves.length) throw new BadRequestException('Una venta o cheque aparece dos veces en el cobro');
    const suma = aplicaciones.reduce((t, a) => t + a.monto!, 0);
    // Si suman menos, lo que sobra puede quedar a favor del cliente.
    if (suma > d.monto!) throw new BadRequestException(`Las aplicaciones suman ${pesos(suma)} y el cobro es de ${pesos(d.monto!)}`);
    for (const a of aplicaciones) {
      if (a.ventaId) {
        const v = ventas.find((x) => x.id === a.ventaId);
        if (!v) throw new BadRequestException('Una de las ventas no es una venta a crédito de este cliente');
        if (v.estado !== 'pagada' || v.estado_cobro !== 'pendiente') throw new BadRequestException(`La venta N° ${v.numero} no tiene saldo por cobrar`);
        if (a.monto! > Number(v.saldo)) throw new BadRequestException(`El monto supera el saldo de la venta N° ${v.numero} (${pesos(Number(v.saldo))})`);
      } else {
        const ch = cheques.find((x) => x.id === a.chequeId);
        if (!ch) throw new BadRequestException('Uno de los cheques no es un cheque protestado de este cliente');
        if (a.monto! > Number(ch.pendiente)) throw new BadRequestException(`El monto supera lo pendiente del cheque N° ${ch.numero ?? 's/n'} (${pesos(Number(ch.pendiente))})`);
      }
    }
    return aplicaciones.map((a) => ({ ventaId: a.ventaId, chequeId: a.chequeId, monto: a.monto! }));
  }

  /** Sin aplicaciones: a las ventas más antiguas y después a los cheques protestados, hasta donde haya deuda. */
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
      const usos = await q<{ id: string; numero: string }>(
        `SELECT DISTINCT u.id, u.numero FROM usos_anticipo_cliente_lineas l JOIN usos_anticipo_cliente u ON u.id = l.uso_id WHERE l.cobro_id = $1 AND u.estado = 'vigente' ORDER BY u.numero`,
        [id],
      );
      if (usos.length) {
        throw new ConflictException({
          message: `El saldo a favor que dejó este cobro ya se usó: anula primero ${usos.length === 1 ? 'el uso' : 'los usos'} N° ${usos.map((u) => u.numero).join(', ')}`,
          codigo: 'anticipo_usado', usos: usos.map((u) => ({ id: u.id, numero: Number(u.numero) })),
        });
      }
      const aplicaciones = await q<{ venta_id: string | null; monto: string; monto_origen: string | null }>(`SELECT venta_id, monto, monto_origen FROM cobro_aplicaciones WHERE cobro_id = $1`, [id]);
      // Hito C7.2: en moneda extranjera se devuelve el saldo en origen.
      for (const a of aplicaciones.filter((x) => x.venta_id && x.monto_origen !== null)) await this.moverSaldoOrigen(q, a.venta_id!, Number(a.monto_origen));
      for (const a of aplicaciones.filter((x) => x.venta_id && x.monto_origen === null)) {
        await q(
          `UPDATE ventas SET saldo = saldo + $2, estado_cobro = CASE WHEN estado_cobro = 'pagada' THEN 'pendiente' ELSE estado_cobro END WHERE id = $1`,
          [a.venta_id, Number(a.monto)],
        );
      }
      await q(`UPDATE cheques SET estado = 'anulado', actualizado_en = now() WHERE cobro_id = $1 AND tipo = 'recibido'`, [id]);
      await q(`UPDATE cobros SET estado = 'anulado', anulado_por = $2, anulado_en = now(), nota = left(coalesce(nota || ' · ', '') || 'Anulado: ' || $3, 300) WHERE id = $1`, [
        id, s.usuarioId, motivo,
      ]);
      anotarEvento(q, 'cobro.anulado', id);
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
      `SELECT cx.*, cx.fecha::text AS fecha_texto, cl.rut, cl.dv, cl.razon_social, ct.nombre AS cuenta_nombre, p.numero AS pedido_numero, ${DISPONIBLE_COBRO_SQL} AS disponible,
              (SELECT a.id FROM asientos a WHERE a.origen = 'cobro' AND a.origen_id = cx.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
         FROM cobros cx JOIN clientes cl ON cl.id = cx.cliente_id LEFT JOIN cuentas_tesoreria ct ON ct.id = cx.cuenta_tesoreria_id LEFT JOIN pedidos p ON p.id = cx.pedido_id
        WHERE cx.id = ANY($1::uuid[])`,
      [ids],
    );
    const aplicaciones = await q<Record<string, any>>(
      `SELECT a.cobro_id, a.linea, a.venta_id, a.cheque_id, a.monto, a.monto_origen, v.numero, d.folio, ch.numero AS cheque_numero
         FROM cobro_aplicaciones a LEFT JOIN ventas v ON v.id = a.venta_id LEFT JOIN documentos d ON d.venta_id = a.venta_id
         LEFT JOIN cheques ch ON ch.id = a.cheque_id
        WHERE a.cobro_id = ANY($1::uuid[]) ORDER BY a.linea`,
      [ids],
    );
    const cheques = await q<Record<string, any>>(
      `SELECT id, cobro_id, banco, numero, estado, fecha_cobro::text AS fecha_cobro FROM cheques WHERE cobro_id = ANY($1::uuid[]) AND tipo = 'recibido'`,
      [ids],
    );
    const usos = await usosDeCobros(q, filas.filter((c) => Number(c.anticipo) > 0).map((c) => c.id));
    const porId = new Map(filas.map((c) => [c.id as string, c]));
    return ids
      .map((id) => porId.get(id))
      .filter((c): c is Record<string, any> => Boolean(c))
      .map((c) => {
        const ch = cheques.find((x) => x.cobro_id === c.id);
        const propias = aplicaciones.filter((a) => a.cobro_id === c.id);
        const moneda = (c.moneda ?? 'CLP') as 'CLP' | 'USD' | 'EUR';
        const anticipo = Number(c.anticipo);
        const rebajado = moneda === 'CLP' ? Number(c.monto) - anticipo : propias.reduce((t, a) => t + Number(a.monto), 0);
        return {
          id: c.id as string,
          numero: Number(c.numero),
          cliente: { id: c.cliente_id as string, rut: rutCliente(c.rut, c.dv), razonSocial: c.razon_social as string },
          fecha: c.fecha_texto as string,
          medio: c.medio as string,
          monto: Number(c.monto),
          moneda,
          montoOrigen: c.monto_origen === null || c.monto_origen === undefined ? null : Number(c.monto_origen),
          tipoCambio: c.tipo_cambio === null || c.tipo_cambio === undefined ? null : Number(c.tipo_cambio),
          montoRebajado: rebajado,
          diferenciaCambio: Number(c.monto) - anticipo - rebajado,
          estado: c.estado as string,
          referencia: c.referencia as string | null,
          nota: c.nota as string | null,
          cuentaTesoreria: c.cuenta_tesoreria_id ? { id: c.cuenta_tesoreria_id as string, nombre: c.cuenta_nombre as string } : null,
          cheque: ch ? { id: ch.id as string, banco: ch.banco as string | null, numero: ch.numero as string | null, estado: ch.estado as string, fechaCobro: ch.fecha_cobro as string } : null,
          aplicaciones: propias
            .map((a) => ({
              ventaId: (a.venta_id ?? null) as string | null,
              chequeId: (a.cheque_id ?? null) as string | null,
              numero: a.numero === null ? null : Number(a.numero),
              folio: a.folio === null ? null : Number(a.folio),
              chequeNumero: (a.cheque_numero ?? null) as string | null,
              monto: Number(a.monto),
              montoOrigen: a.monto_origen === null ? null : Number(a.monto_origen),
            })),
          /** Lo recibido que no pagó nada, y lo que queda de eso por usar. */
          anticipo,
          anticipoDisponible: Number(c.disponible),
          pedido: c.pedido_id ? { id: c.pedido_id as string, numero: Number(c.pedido_numero) } : null,
          usosAnticipo: usos.get(c.id) ?? [],
          asientoId: (c.asiento_id ?? null) as string | null,
          creadoEn: c.creado_en,
        };
      });
  }
}
