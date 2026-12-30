import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { calcularIva, normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { aCliente, CreditoClienteSchema, rutCliente } from '../clientes/clientes';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { contabilizar } from '../contabilidad/automaticos';
import { FacturacionService } from '../facturacion/facturacion.service';
import { anotarEvento } from '../integracion/anotar';
import { cuentaOBanco } from '../tesoreria/cuentas';
import { CobrosService } from './cobros.service';
import { partidasPorCobrar, Tramo, TRAMOS, tramoDe } from './antiguedad';
import { cobrosConAnticipo } from './anticipos';
import { deudaCliente, PROTESTO_PENDIENTE_SQL, saldoAFavorCliente } from './credito';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';
import { pesos } from '../comun/pesos';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const AntiguedadSchema = z.object({ al: Fecha.optional() });
export const VentasCobranzaSchema = z.object({
  estado: z.enum(['pendiente', 'pagada', 'castigada', 'cedida']).optional(),
  clienteId: z.string().uuid().optional(),
  vencidas: z.enum(['1', 'true', '0', 'false']).optional(),
  limite: z.coerce.number().int().min(1).max(1000).default(500),
});
export const CalcularInteresesSchema = z.object({ hasta: Fecha.optional() });
export const EmitirInteresesSchema = z.object({
  clienteId: z.string().uuid(),
  ventaIds: z.array(z.string().uuid()).min(1).max(200),
  /** Interés neto: la nota de débito suma el IVA. */
  monto: z.number().int().positive().max(1e12),
});
export const CastigarSchema = z.object({ motivo: z.string().trim().min(3).max(300), fecha: Fecha.optional() });
export const CederSchema = z.object({
  factoringNombre: z.string().trim().min(2).max(100),
  factoringRut: z.string().trim().max(12),
  fecha: Fecha,
  montoAnticipado: z.number().int().min(0).max(1e13),
  costo: z.number().int().min(0).max(1e13),
  conResponsabilidad: z.boolean(),
  archivoNombre: z.string().trim().max(200).optional(),
  /** Banco donde se recibe el anticipo; si no se indica, el banco por defecto. */
  cuentaTesoreriaId: z.string().uuid().optional(),
});
export const PagadaPorDeudorSchema = z.object({ fecha: Fecha.optional() });

export { TRAMOS };
const vacio = () => Object.fromEntries(TRAMOS.map((t) => [t, 0])) as Record<Tramo, number>;


@Injectable()
export class CobranzaService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly cobros: CobrosService,
    private readonly facturacion: FacturacionService,
  ) {}

  /**
   * Antigüedad de las cuentas por cobrar por cliente, en tramos según los días desde el vencimiento. Incluye los cheques
   * protestados sin regularizar (desde la fecha del protesto). El saldo a favor va aparte, sin restarlo: un cliente que solo
   * tiene eso también aparece.
   */
  antiguedad(s: Sesion, f: z.infer<typeof AntiguedadSchema>) {
    const al = f.al ?? hoyEnChile();
    return this.db.tx(s.tenantId, async (q) => {
      // La misma lógica de antigüedad que usa el deterioro de deudores IFRS (cobranza/antiguedad.ts).
      const partidas = await partidasPorCobrar(q);
      const favor = new Map<string, number>();
      for (const c of await cobrosConAnticipo(q, {})) if (c.disponible > 0) favor.set(c.clienteId, (favor.get(c.clienteId) ?? 0) + c.disponible);
      const ids = [...new Set([...partidas.map((p) => p.clienteId), ...favor.keys()])];
      const clientes = ids.length ? await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = ANY($1::uuid[])`, [ids]) : [];
      const porCliente = new Map<string, { cliente: Record<string, unknown>; tramos: Record<Tramo, number>; total: number; saldoAFavor: number }>();
      const totales = { ...vacio(), total: 0, saldoAFavor: 0 };
      for (const c of clientes) {
        porCliente.set(c.id, {
          cliente: { id: c.id, rut: rutCliente(c.rut, c.dv), razonSocial: c.razon_social, bloqueado: c.bloqueado, limiteCredito: Number(c.limite_credito) },
          tramos: vacio(),
          total: 0,
          saldoAFavor: favor.get(c.id) ?? 0,
        });
        totales.saldoAFavor += favor.get(c.id) ?? 0;
      }
      for (const p of partidas) {
        const saldo = p.saldo;
        const fila = porCliente.get(p.clienteId);
        if (!fila || saldo <= 0) continue;
        const tramo = tramoDe(diasEntre(p.desde ?? al, al));
        fila.tramos[tramo] += saldo;
        fila.total += saldo;
        totales[tramo] += saldo;
        totales.total += saldo;
      }
      const lista = [...porCliente.values()].sort((a, b) => b.tramos.mas_90 - a.tramos.mas_90 || b.total - a.total);
      return { al, tramos: TRAMOS, clientes: lista, totales };
    });
  }

  /** Ficha de cobranza de un cliente: deuda, disponible, ventas a crédito, cobros y cheques. */
  ficha(s: Sesion, clienteId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1`, [clienteId]);
      if (!c) throw new NotFoundException('El cliente no existe');
      const deuda = await deudaCliente(q, clienteId);
      const saldoAFavor = await saldoAFavorCliente(q, clienteId);
      const ventas = await this.ventasEn(q, { clienteId, limite: 500 });
      const ids = await q<{ id: string }>(`SELECT id FROM cobros WHERE cliente_id = $1 ORDER BY fecha DESC, numero DESC LIMIT 100`, [clienteId]);
      const cheques = await q<Record<string, any>>(
        `SELECT ch.*, ch.fecha_emision::text AS emision, ch.fecha_cobro::text AS cobro, ch.fecha_deposito::text AS deposito, ch.fecha_protesto::text AS protesto,
                ${PROTESTO_PENDIENTE_SQL} AS pendiente
           FROM cheques ch WHERE ch.cliente_id = $1 AND ch.tipo = 'recibido' ORDER BY ch.fecha_emision DESC`,
        [clienteId],
      );
      return {
        cliente: { ...aCliente(c, deuda, saldoAFavor), correoCobranza: (c.correo_cobranza ?? null) as string | null, sinAvisos: c.sin_avisos as boolean },
        deuda,
        saldoAFavor,
        disponible: Math.max(0, Number(c.limite_credito) - deuda + saldoAFavor),
        ventas,
        cobros: await this.cobros.varios(q, ids.map((x) => x.id)),
        cheques: cheques.map((ch) => ({
          id: ch.id as string, banco: ch.banco as string | null, numero: ch.numero as string | null, monto: Number(ch.monto), estado: ch.estado as string,
          fechaEmision: ch.emision as string, fechaCobro: ch.cobro as string, fechaDeposito: (ch.deposito ?? null) as string | null,
          fechaProtesto: (ch.protesto ?? null) as string | null, motivoProtesto: (ch.motivo_protesto ?? null) as string | null,
          pendiente: ch.estado === 'protestado' ? Number(ch.pendiente) : 0, cobroId: (ch.cobro_id ?? null) as string | null,
        })),
      };
    });
  }

  /** Condiciones de crédito de un cliente (credito.autorizar). */
  credito(s: Sesion, clienteId: string, d: z.infer<typeof CreditoClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1 FOR UPDATE`, [clienteId]);
      if (!antes) throw new NotFoundException('El cliente no existe');
      if (d.bloqueado && !d.motivoBloqueo) throw new BadRequestException('Indica el motivo del bloqueo');
      const [despues] = await q<Record<string, any>>(
        `UPDATE clientes SET limite_credito = $2, dias_credito = $3, bloqueado = $4, motivo_bloqueo = $5, actualizado_en = now() WHERE id = $1 RETURNING *`,
        [clienteId, d.limiteCredito, d.diasCredito, d.bloqueado, d.bloqueado ? d.motivoBloqueo : null],
      );
      const cambios = this.auditoria.diferencias(aCliente(antes), { ...d, motivoBloqueo: d.bloqueado ? d.motivoBloqueo : null });
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: clienteId, accion: 'credito', cambios, ip: s.ip });
        anotarEvento(q, 'cliente.guardado', clienteId);
      }
      return aCliente(despues, await deudaCliente(q, clienteId), await saldoAFavorCliente(q, clienteId));
    });
  }

  ventas(s: Sesion, f: z.infer<typeof VentasCobranzaSchema>) {
    return this.db.tx(s.tenantId, async (q) => ({ datos: await this.ventasEn(q, f) }));
  }

  /** Ventas a crédito (y notas de débito) con su saldo y días de atraso. */
  private async ventasEn(q: Q, f: { estado?: string; clienteId?: string; vencidas?: string; limite: number }) {
    const hoy = hoyEnChile();
    const vencidas = f.vencidas === '1' || f.vencidas === 'true';
    const filas = await q<Record<string, any>>(
      `SELECT v.id, v.numero, v.tipo_documento, v.total, v.saldo, v.estado_cobro, v.vencimiento::text AS vencimiento, v.moneda, v.tipo_cambio, v.total_origen, v.saldo_origen,
              (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, d.folio, d.tipo_dte, c.id AS cliente_id, c.rut, c.dv, c.razon_social,
              ce.id AS cesion_id, ce.factoring_nombre, ce.con_responsabilidad, ce.estado AS cesion_estado
         FROM ventas v JOIN clientes c ON c.id = v.cliente_id LEFT JOIN documentos d ON d.venta_id = v.id
         LEFT JOIN LATERAL (SELECT * FROM cesiones x WHERE x.venta_id = v.id ORDER BY x.creada_en DESC LIMIT 1) ce ON true
        WHERE v.condicion = 'credito' AND v.estado = 'pagada'
          AND ($1::text IS NULL OR v.estado_cobro = $1) AND ($2::uuid IS NULL OR v.cliente_id = $2)
          AND (NOT $3 OR (v.estado_cobro = 'pendiente' AND v.vencimiento < $4::date))
        ORDER BY v.vencimiento, v.numero LIMIT $5`,
      [f.estado ?? null, f.clienteId ?? null, vencidas, hoy, f.limite],
    );
    return filas.map((v) => ({
      id: v.id as string,
      numero: Number(v.numero),
      tipoDocumento: v.tipo_documento as string,
      folio: v.folio === null ? null : Number(v.folio),
      tipoDte: v.tipo_dte === null ? null : Number(v.tipo_dte),
      fecha: v.fecha as string,
      vencimiento: v.vencimiento as string,
      total: Number(v.total),
      saldo: Number(v.saldo),
      // Hito C7.2: las facturas de exportación se cobran en su moneda.
      moneda: v.moneda as 'CLP' | 'USD' | 'EUR',
      tipoCambio: v.tipo_cambio === null ? null : Number(v.tipo_cambio),
      totalOrigen: v.total_origen === null ? null : Number(v.total_origen),
      saldoOrigen: v.saldo_origen === null ? null : Number(v.saldo_origen),
      estadoCobro: v.estado_cobro as string,
      diasAtraso: v.estado_cobro === 'pendiente' ? Math.max(0, diasEntre(v.vencimiento, hoy)) : 0,
      cliente: { id: v.cliente_id as string, rut: rutCliente(v.rut, v.dv), razonSocial: v.razon_social as string },
      cesion: v.cesion_id
        ? { id: v.cesion_id as string, factoringNombre: v.factoring_nombre as string, conResponsabilidad: v.con_responsabilidad as boolean, estado: v.cesion_estado as string }
        : null,
    }));
  }

  /**
   * Propuesta de intereses por mora al día `hasta`: por cliente, tasa mensual de la empresa × días de atraso / 30 ×
   * saldo de cada factura vencida. No tiene efectos.
   */
  calcularIntereses(s: Sesion, f: z.infer<typeof CalcularInteresesSchema>) {
    const hasta = f.hasta ?? hoyEnChile();
    return this.db.tx(s.tenantId, async (q) => {
      const [t] = await q<{ tasa_interes_mora: string }>(`SELECT tasa_interes_mora FROM tenants WHERE id = $1`, [s.tenantId]);
      const tasa = Number(t.tasa_interes_mora);
      const filas = await q<Record<string, any>>(
        `SELECT v.id, v.numero, v.saldo, v.vencimiento::text AS vencimiento, d.folio, c.id AS cliente_id, c.rut, c.dv, c.razon_social
           FROM ventas v JOIN clientes c ON c.id = v.cliente_id LEFT JOIN documentos d ON d.venta_id = v.id
          WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND v.estado_cobro = 'pendiente' AND v.tipo_documento = 'factura'
            AND v.saldo > 0 AND v.vencimiento < $1::date
          ORDER BY c.razon_social, v.vencimiento, v.numero`,
        [hasta],
      );
      const porCliente = new Map<string, { cliente: Record<string, unknown>; ventas: Record<string, unknown>[]; monto: number }>();
      let total = 0;
      for (const v of filas) {
        const dias = diasEntre(v.vencimiento, hasta);
        const interes = Math.round(((tasa / 100) * dias * Number(v.saldo)) / 30);
        if (interes <= 0) continue;
        let c = porCliente.get(v.cliente_id);
        if (!c) {
          c = { cliente: { id: v.cliente_id, rut: rutCliente(v.rut, v.dv), razonSocial: v.razon_social }, ventas: [], monto: 0 };
          porCliente.set(v.cliente_id, c);
        }
        c.ventas.push({ id: v.id, numero: Number(v.numero), folio: v.folio === null ? null : Number(v.folio), vencimiento: v.vencimiento, saldo: Number(v.saldo), diasAtraso: dias, interes });
        c.monto += interes;
        total += interes;
      }
      return { hasta, tasaMensual: tasa, datos: [...porCliente.values()], total };
    });
  }

  /**
   * Emite la nota de débito electrónica (56) por los intereses: crea una venta a crédito del cliente por el neto más
   * IVA, la contabiliza (Debe Clientes / Haber intereses ganados e IVA débito) y deja el documento en la cola de
   * emisión con referencia a la factura más antigua.
   */
  async emitirIntereses(s: Sesion, d: z.infer<typeof EmitirInteresesSchema>) {
    const resultado = await this.db.tx(s.tenantId, async (q) => {
      if (!(await this.facturacion.activa(q, s.tenantId))) {
        throw new ConflictException('La facturación electrónica no está activa: conéctala para emitir notas de débito por intereses');
      }
      const [cliente] = await q<{ dias_credito: number; giro: string | null; direccion: string | null; comuna: string | null }>(
        `SELECT dias_credito, giro, direccion, comuna FROM clientes WHERE id = $1`,
        [d.clienteId],
      );
      if (!cliente) throw new NotFoundException('El cliente no existe');
      const ventas = await q<{ id: string; numero: string; cliente_id: string; tipo_documento: string; sucursal_id: string; documento_id: string | null; folio: string | null }>(
        `SELECT v.id, v.numero, v.cliente_id, v.tipo_documento, v.sucursal_id, d.id AS documento_id, d.folio
           FROM ventas v LEFT JOIN documentos d ON d.venta_id = v.id WHERE v.id = ANY($1::uuid[]) ORDER BY v.creada_en, v.numero`,
        [d.ventaIds],
      );
      if (ventas.length !== new Set(d.ventaIds).size) throw new BadRequestException('Una de las ventas no existe');
      if (ventas.some((v) => v.cliente_id !== d.clienteId)) throw new BadRequestException('Una de las ventas es de otro cliente');
      if (ventas.some((v) => v.tipo_documento !== 'factura')) throw new BadRequestException('Los intereses por mora se cobran sobre facturas');
      const original = ventas[0];
      if (!original.documento_id || original.folio === null) {
        throw new ConflictException(`La factura de la venta N° ${original.numero} no tiene folio: no se puede referenciar en la nota de débito`);
      }
      const neto = d.monto;
      const iva = calcularIva(neto, await tasaIva(q));
      const total = neto + iva;
      const id = randomUUID();
      const numero = await siguiente(q, s.tenantId, 'venta');
      const vencimiento = sumarDias(hoyEnChile(), Number(cliente.dias_credito));
      await q(
        `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, vendedor_id, tipo_documento, neto, exento, iva, total, cliente_id, condicion, vencimiento, saldo,
                             estado_cobro, venta_referencia_id)
         VALUES ($1,$2,$3,$4,$5,'nota_debito',$6,0,$7,$8,$9,'credito',$10,$8,'pendiente',$11)`,
        [id, s.tenantId, numero, original.sucursal_id, s.usuarioId, neto, iva, total, d.clienteId, vencimiento, original.id],
      );
      anotarEvento(q, 'venta.registrada', id);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'nota_debito', id }, s.usuarioId);
      const documentoId = await this.facturacion.prepararDocumento(q, s.tenantId, { ventaId: id, tipoDte: 56, total, referenciaId: original.documento_id });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: id, accion: 'intereses_mora',
        cambios: { clienteId: d.clienteId, ventas: d.ventaIds, neto, iva, total }, ip: s.ip,
      });
      return { id, numero, neto, iva, total, vencimiento, asientoId, documentoId };
    });
    const documento = await this.facturacion.emitirSiSePuede(s.tenantId, resultado.documentoId);
    return {
      venta: { id: resultado.id, numero: resultado.numero, neto: resultado.neto, iva: resultado.iva, total: resultado.total, saldo: resultado.total, vencimiento: resultado.vencimiento },
      documento,
      asientoId: resultado.asientoId,
    };
  }

  /** Castigo de una deuda incobrable: solo con saldo y vencida hace más de los días que fija la empresa. */
  castigar(s: Sesion, ventaId: string, d: z.infer<typeof CastigarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const v = await this.ventaACredito(q, ventaId);
      const fecha = d.fecha ?? hoyEnChile();
      const dias = diasEntre(v.vencimiento, fecha);
      const { castigoDias } = await parametros(q);
      if (dias <= castigoDias) {
        throw new ConflictException(`Solo se castiga una deuda vencida hace más de ${castigoDias} días: la venta N° ${v.numero} lleva ${Math.max(0, dias)} días vencida`);
      }
      const monto = Number(v.saldo);
      const [k] = await q<{ id: string }>(
        `INSERT INTO castigos (tenant_id, venta_id, fecha, monto, motivo, creado_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [s.tenantId, ventaId, fecha, monto, d.motivo, s.usuarioId],
      );
      await q(`UPDATE ventas SET saldo = 0, estado_cobro = 'castigada' WHERE id = $1`, [ventaId]);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'castigo', id: k.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'castigar', cambios: { monto, motivo: d.motivo, diasVencida: dias }, ip: s.ip,
      });
      return { id: k.id, ventaId, fecha, monto, motivo: d.motivo, asientoId };
    });
  }

  private async ventaACredito(q: Q, ventaId: string) {
    const [v] = await q<{ numero: string; saldo: string; estado_cobro: string | null; condicion: string; estado: string; vencimiento: string; tipo_documento: string }>(
      `SELECT numero, saldo, estado_cobro, condicion, estado, vencimiento::text AS vencimiento, tipo_documento FROM ventas WHERE id = $1 FOR UPDATE`,
      [ventaId],
    );
    if (!v) throw new NotFoundException('La venta no existe');
    if (v.condicion !== 'credito') throw new ConflictException(`La venta N° ${v.numero} es al contado`);
    if (v.estado !== 'pagada' || v.estado_cobro !== 'pendiente' || Number(v.saldo) <= 0) {
      throw new ConflictException(`La venta N° ${v.numero} no tiene saldo por cobrar`);
    }
    return v;
  }

  /**
   * Cesión de una factura a un factoring. La cesión electrónica (AEC) aún no existe en API_SII: aquí solo se registra,
   * con el nombre del archivo como referencia.
   */
  ceder(s: Sesion, ventaId: string, d: z.infer<typeof CederSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const v = await this.ventaACredito(q, ventaId);
      if (v.tipo_documento !== 'factura') throw new BadRequestException('Solo se ceden facturas');
      const rut = parsearRut(d.factoringRut);
      if (!rut) throw new BadRequestException('El RUT del factoring no es válido');
      const [previa] = await q(`SELECT 1 FROM cesiones WHERE venta_id = $1 AND estado = 'vigente'`, [ventaId]);
      if (previa) throw new ConflictException(`La venta N° ${v.numero} ya está cedida`);
      const saldo = Number(v.saldo);
      if (d.montoAnticipado + d.costo > saldo) {
        throw new BadRequestException(`El anticipo más el costo (${pesos(d.montoAnticipado + d.costo)}) supera el saldo cedido de ${pesos(saldo)}`);
      }
      const cuenta = await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
      const [c] = await q<{ id: string }>(
        `INSERT INTO cesiones (tenant_id, venta_id, factoring_nombre, factoring_rut, fecha, monto_cedido, monto_anticipado, costo, con_responsabilidad,
                               archivo_nombre, cuenta_tesoreria_id, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          s.tenantId, ventaId, d.factoringNombre, normalizarRut(rut), d.fecha, saldo, d.montoAnticipado, d.costo, d.conResponsabilidad,
          d.archivoNombre ?? null, cuenta.id, s.usuarioId,
        ],
      );
      // Sin responsabilidad la deuda deja de ser nuestra; con responsabilidad la venta sigue pendiente hasta que el deudor pague.
      if (!d.conResponsabilidad) await q(`UPDATE ventas SET saldo = 0, estado_cobro = 'cedida' WHERE id = $1`, [ventaId]);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'cesion', id: c.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'ceder',
        cambios: { cesionId: c.id, factoring: d.factoringNombre, montoCedido: saldo, anticipado: d.montoAnticipado, costo: d.costo, conResponsabilidad: d.conResponsabilidad }, ip: s.ip,
      });
      return this.cesionEn(q, c.id, asientoId);
    });
  }

  /** El deudor pagó al factoring una factura cedida con responsabilidad: se salda la obligación y la venta queda pagada. */
  pagadaPorDeudor(s: Sesion, cesionId: string, d: z.infer<typeof PagadaPorDeudorSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ estado: string; con_responsabilidad: boolean; venta_id: string }>(`SELECT estado, con_responsabilidad, venta_id FROM cesiones WHERE id = $1 FOR UPDATE`, [cesionId]);
      if (!c) throw new NotFoundException('La cesión no existe');
      if (!c.con_responsabilidad) throw new ConflictException('Una cesión sin responsabilidad ya salió de la cuenta del cliente');
      if (c.estado !== 'vigente') throw new ConflictException('La cesión ya está cerrada');
      const fecha = d.fecha ?? hoyEnChile();
      await q(`UPDATE cesiones SET estado = 'pagada_por_deudor', fecha_pago_deudor = $2 WHERE id = $1`, [cesionId, fecha]);
      await q(`UPDATE ventas SET saldo = 0, estado_cobro = 'pagada' WHERE id = $1`, [c.venta_id]);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'cesion_pagada', id: cesionId }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cesion', entidadId: cesionId, accion: 'pagada_por_deudor', cambios: { fecha }, ip: s.ip });
      return this.cesionEn(q, cesionId, asientoId);
    });
  }

  private async cesionEn(q: Q, id: string, asientoId: string | null) {
    const [c] = await q<Record<string, any>>(`SELECT *, fecha::text AS fecha_texto, fecha_pago_deudor::text AS pago_texto FROM cesiones WHERE id = $1`, [id]);
    return {
      id: c.id as string,
      ventaId: c.venta_id as string,
      factoringNombre: c.factoring_nombre as string,
      factoringRut: c.factoring_rut as string,
      fecha: c.fecha_texto as string,
      montoCedido: Number(c.monto_cedido),
      montoAnticipado: Number(c.monto_anticipado),
      costo: Number(c.costo),
      conResponsabilidad: c.con_responsabilidad as boolean,
      archivoNombre: c.archivo_nombre as string | null,
      estado: c.estado as string,
      fechaPagoDeudor: (c.pago_texto ?? null) as string | null,
      asientoId,
    };
  }
}
