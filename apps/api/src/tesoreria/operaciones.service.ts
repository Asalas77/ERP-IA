import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { contabilizar } from '../contabilidad/automaticos';
import { Determinacion } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { bancoPorDefecto, cuentaOBanco, cuentaTesoreria } from './cuentas';
import { aPesos, datosMoneda, Moneda } from '@erpia/dominio';
import { partePesos, valoresCreditos } from '../monedas/saldos';
import { nombreCorto, tipoCambioDe } from '../monedas/tipos-cambio';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Monto = z.number().int().positive().max(1e13);

export const ListarChequesSchema = z.object({
  tipo: z.enum(['recibido', 'girado']).optional(),
  estado: z.enum(['en_cartera', 'depositado', 'cobrado', 'protestado', 'anulado']).optional(),
  limite: z.coerce.number().int().min(1).max(1000).default(300),
});
export const DepositarSchema = z.object({ cuentaTesoreriaId: z.string().uuid().optional(), fecha: Fecha.optional() });
export const ProtestarSchema = z.object({ fecha: Fecha.optional(), motivo: z.string().trim().min(3).max(200) });

export const RendicionSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('fondo_por_rendir'), responsableNombre: z.string().trim().min(2).max(100), cuentaTesoreriaId: z.string().uuid(), monto: Monto, fecha: Fecha.optional() }),
  z.object({ tipo: z.literal('caja_chica'), cuentaTesoreriaId: z.string().uuid(), responsableNombre: z.string().trim().max(100).optional() }),
]);
export const GastoSchema = z
  .object({
    fecha: Fecha,
    descripcion: z.string().trim().min(2).max(200),
    categoriaGastoId: z.string().uuid(),
    tipoDocumento: z.enum(['boleta', 'factura', 'sin_documento']),
    folio: z.number().int().positive().nullish().transform((v) => v ?? null),
    rutEmisor: z.string().trim().max(12).nullish().transform((v) => v || null),
    neto: z.number().int().min(0).max(1e12),
    iva: z.number().int().min(0).max(1e12).default(0),
    centroCostoId: z.string().uuid().nullish().transform((v) => v ?? null),
  })
  .refine((g) => g.tipoDocumento === 'factura' || g.iva === 0, { message: 'Solo una factura lleva IVA: en boletas y gastos sin documento, el neto es el total', path: ['iva'] })
  .refine((g) => g.neto + g.iva > 0, { message: 'El gasto debe tener monto', path: ['neto'] });
export const RendirSchema = z.object({ fecha: Fecha.optional() });
export const CerrarRendicionSchema = z.object({ cuentaTesoreriaId: z.string().uuid().optional(), fecha: Fecha.optional() });

export const CreditoSchema = z.object({
  cuentaTesoreriaId: z.string().uuid(),
  banco: z.string().trim().min(2).max(60),
  numero: z.string().trim().max(30).nullish().transform((v) => v || null),
  /** En la moneda del crédito (en pesos, sin decimales). */
  capital: z.number().positive().max(1e13),
  /** Hito C7.1: crédito en pesos, en UF (CLF) o en dólares. */
  moneda: z.enum(['CLP', 'CLF', 'USD']).default('CLP'),
  /** Valor de la UF o del dólar al desembolso; por defecto, el vigente a la fecha de inicio. */
  tipoCambio: z.number().positive().max(1e11).optional(),
  tasaMensual: z.number().min(0).max(100),
  cuotas: z.number().int().min(1).max(480),
  fechaInicio: Fecha,
  diaPago: z.number().int().min(1).max(28),
});
export const PagarCuotaSchema = z.object({
  fecha: Fecha.optional(),
  /** Créditos en UF o dólares: valor del día del pago; por defecto, el vigente. */
  tipoCambio: z.number().positive().max(1e11).optional(),
});

export const InversionSchema = z.object({
  cuentaTesoreriaId: z.string().uuid(),
  tipo: z.enum(['deposito_plazo', 'fondo_mutuo']),
  institucion: z.string().trim().min(2).max(80),
  monto: Monto,
  tasaPeriodo: z.number().min(0).max(100).default(0),
  fechaInicio: Fecha,
  fechaVencimiento: Fecha.nullish().transform((v) => v ?? null),
});
export const RescatarSchema = z.object({ fecha: Fecha.optional(), montoRecibido: z.number().int().min(0).max(1e13) });

const asientoDe = async (q: Q, origen: string, origenId: string): Promise<string | null> =>
  (await q<{ id: string }>(`SELECT id FROM asientos WHERE origen = $1 AND origen_id = $2 AND vigente AND tipo <> 'reversa' LIMIT 1`, [origen, origenId]))[0]?.id ?? null;

/**
 * Tabla de amortización francesa (cuota fija). La última cuota absorbe el redondeo. Con `decimales` (hito C7.1: 4 en
 * UF, 2 en dólares) se calcula en la moneda de origen; en pesos (0 decimales) es la de siempre.
 */
export function tablaFrancesa(capital: number, tasaMensual: number, cuotas: number, decimales = 0): { numero: number; capital: number; interes: number; cuota: number }[] {
  const f = 10 ** decimales;
  const r = (n: number) => Math.round(n * f) / f;
  const i = tasaMensual / 100;
  const fija = i === 0 ? capital / cuotas : (capital * i) / (1 - Math.pow(1 + i, -cuotas));
  let saldo = capital;
  const tabla = [];
  for (let n = 1; n <= cuotas; n++) {
    const interes = r(saldo * i);
    const amortiza = n === cuotas ? saldo : Math.min(saldo, Math.max(0, r(r(fija) - interes)));
    saldo = r(saldo - amortiza);
    tabla.push({ numero: n, capital: amortiza, interes, cuota: r(amortiza + interes) });
  }
  return tabla;
}

/** Vencimiento de la cuota n: el día de pago del n-ésimo mes después del inicio. */
export function vencimientoCuota(fechaInicio: string, diaPago: number, n: number): string {
  const [a, m] = fechaInicio.split('-').map(Number);
  const total = a * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-${String(diaPago).padStart(2, '0')}`;
}

@Injectable()
export class OperacionesTesoreriaService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------------------------------- cheques */

  cheques(s: Sesion, f: z.infer<typeof ListarChequesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(
        `SELECT id FROM cheques WHERE ($1::text IS NULL OR tipo = $1) AND ($2::text IS NULL OR estado = $2) ORDER BY fecha_cobro DESC, fecha_emision DESC LIMIT $3`,
        [f.tipo ?? null, f.estado ?? null, f.limite],
      );
      return { datos: await this.variosCheques(q, filas.map((x) => x.id)) };
    });
  }

  private async variosCheques(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT ch.*, ch.fecha_emision::text AS emision, ch.fecha_cobro::text AS cobro, ch.fecha_deposito::text AS deposito, ch.fecha_protesto::text AS protesto,
              cl.razon_social AS cliente_nombre, pr.razon_social AS proveedor_nombre, pr.id AS proveedor_id, ct.nombre AS cuenta_nombre
         FROM cheques ch LEFT JOIN clientes cl ON cl.id = ch.cliente_id
         LEFT JOIN pagos_proveedores pp ON pp.id = ch.pago_proveedor_id LEFT JOIN proveedores pr ON pr.id = pp.proveedor_id
         LEFT JOIN cuentas_tesoreria ct ON ct.id = ch.cuenta_tesoreria_id
        WHERE ch.id = ANY($1::uuid[])`,
      [ids],
    );
    const porId = new Map(filas.map((c) => [c.id as string, c]));
    return ids
      .map((id) => porId.get(id))
      .filter((c): c is Record<string, any> => Boolean(c))
      .map((c) => ({
        id: c.id as string,
        tipo: c.tipo as string,
        banco: c.banco as string | null,
        numero: c.numero as string | null,
        libradorRut: c.librador_rut as string | null,
        libradorNombre: c.librador_nombre as string | null,
        fechaEmision: c.emision as string,
        fechaCobro: c.cobro as string,
        monto: Number(c.monto),
        estado: c.estado as string,
        cobroId: (c.cobro_id ?? null) as string | null,
        pagoProveedorId: (c.pago_proveedor_id ?? null) as string | null,
        cliente: c.cliente_id ? { id: c.cliente_id as string, razonSocial: c.cliente_nombre as string } : null,
        proveedor: c.proveedor_id ? { id: c.proveedor_id as string, razonSocial: c.proveedor_nombre as string } : null,
        contraparte: (c.cliente_nombre ?? c.proveedor_nombre ?? c.librador_nombre ?? null) as string | null,
        cuentaTesoreria: c.cuenta_tesoreria_id ? { id: c.cuenta_tesoreria_id as string, nombre: c.cuenta_nombre as string } : null,
        fechaDeposito: (c.deposito ?? null) as string | null,
        fechaProtesto: (c.protesto ?? null) as string | null,
        motivoProtesto: (c.motivo_protesto ?? null) as string | null,
      }));
  }

  private async chequeRecibido(q: Q, id: string) {
    const [ch] = await q<{ id: string; tipo: string; estado: string; numero: string | null }>(`SELECT id, tipo, estado, numero FROM cheques WHERE id = $1 FOR UPDATE`, [id]);
    if (!ch) throw new NotFoundException('El cheque no existe');
    if (ch.tipo !== 'recibido') throw new BadRequestException('Solo se depositan o protestan cheques recibidos');
    return ch;
  }

  depositar(s: Sesion, id: string, d: z.infer<typeof DepositarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const ch = await this.chequeRecibido(q, id);
      if (ch.estado !== 'en_cartera') throw new ConflictException(`El cheque N° ${ch.numero ?? 's/n'} no está en cartera (está ${ch.estado.replace('_', ' ')})`);
      const cuenta = await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
      const fecha = d.fecha ?? hoyEnChile();
      await q(`UPDATE cheques SET estado = 'depositado', fecha_deposito = $2, cuenta_tesoreria_id = $3, actualizado_en = now() WHERE id = $1`, [id, fecha, cuenta.id]);
      await contabilizar(q, s.tenantId, { tipo: 'deposito_cheque', id }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cheque', entidadId: id, accion: 'depositar', cambios: { fecha, cuenta: cuenta.nombre }, ip: s.ip });
      return (await this.variosCheques(q, [id]))[0];
    });
  }

  protestar(s: Sesion, id: string, d: z.infer<typeof ProtestarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const ch = await this.chequeRecibido(q, id);
      if (!['en_cartera', 'depositado', 'cobrado'].includes(ch.estado)) throw new ConflictException(`El cheque N° ${ch.numero ?? 's/n'} está ${ch.estado}: no se puede protestar`);
      const fecha = d.fecha ?? hoyEnChile();
      await q(`UPDATE cheques SET estado = 'protestado', fecha_protesto = $2, motivo_protesto = $3, actualizado_en = now() WHERE id = $1`, [id, fecha, d.motivo]);
      await contabilizar(q, s.tenantId, { tipo: 'protesto_cheque', id }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cheque', entidadId: id, accion: 'protestar', cambios: { fecha, motivo: d.motivo }, ip: s.ip });
      return (await this.variosCheques(q, [id]))[0];
    });
  }

  /* ------------------------------------------------------------------------------------------- rendiciones */

  rendiciones(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(`SELECT id FROM rendiciones ORDER BY creada_en DESC LIMIT 300`);
      return { datos: await this.variasRendiciones(q, filas.map((f) => f.id)) };
    });
  }

  rendicion(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.rendicionEn(q, id));
  }

  private async rendicionEn(q: Q, id: string) {
    const [r] = await this.variasRendiciones(q, [id]);
    if (!r) throw new NotFoundException('La rendición no existe');
    return r;
  }

  private async variasRendiciones(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT r.*, r.rendida_en::text AS rendida, ct.nombre AS cuenta_nombre FROM rendiciones r JOIN cuentas_tesoreria ct ON ct.id = r.cuenta_tesoreria_id
        WHERE r.id = ANY($1::uuid[])`,
      [ids],
    );
    const gastos = await q<Record<string, any>>(
      `SELECT g.*, g.fecha::text AS fecha_texto, cg.nombre AS categoria_nombre, cc.nombre AS centro_nombre
         FROM rendicion_gastos g JOIN categorias_gasto cg ON cg.id = g.categoria_gasto_id LEFT JOIN centros_costo cc ON cc.id = g.centro_costo_id
        WHERE g.rendicion_id = ANY($1::uuid[]) ORDER BY g.fecha, g.id`,
      [ids],
    );
    const asientos = await q<{ origen_id: string; id: string }>(
      `SELECT origen_id, id FROM asientos WHERE origen = 'rendicion' AND origen_id = ANY($1::text[]) AND vigente AND tipo <> 'reversa'`,
      [ids],
    );
    const porId = new Map(filas.map((r) => [r.id as string, r]));
    return ids
      .map((id) => porId.get(id))
      .filter((r): r is Record<string, any> => Boolean(r))
      .map((r) => {
        const propios = gastos.filter((g) => g.rendicion_id === r.id);
        const totalGastos = propios.reduce((t, g) => t + Number(g.total), 0);
        const montoEntregado = Number(r.monto_entregado);
        return {
          id: r.id as string,
          numero: Number(r.numero),
          tipo: r.tipo as string,
          responsableNombre: r.responsable_nombre as string | null,
          cuentaTesoreria: { id: r.cuenta_tesoreria_id as string, nombre: r.cuenta_nombre as string },
          montoEntregado,
          estado: r.estado as string,
          rendidaEn: (r.rendida ?? null) as string | null,
          totalGastos,
          /** Fondo por rendir: lo entregado menos lo gastado (positivo = debe devolver; negativo = hay que reembolsarle). */
          saldo: r.tipo === 'fondo_por_rendir' ? montoEntregado - totalGastos : 0,
          gastos: propios.map((g) => ({
            id: g.id as string,
            fecha: g.fecha_texto as string,
            descripcion: g.descripcion as string,
            categoria: { id: g.categoria_gasto_id as string, nombre: g.categoria_nombre as string },
            tipoDocumento: g.tipo_documento as string,
            folio: g.folio === null ? null : Number(g.folio),
            rutEmisor: g.rut_emisor as string | null,
            neto: Number(g.neto),
            iva: Number(g.iva),
            total: Number(g.total),
            centroCosto: g.centro_costo_id ? { id: g.centro_costo_id as string, nombre: g.centro_nombre as string } : null,
          })),
          asientoId: asientos.find((a) => a.origen_id === r.id)?.id ?? null,
          creadaEn: r.creada_en,
          cerradaEn: r.cerrada_en ?? null,
        };
      });
  }

  crearRendicion(s: Sesion, d: z.infer<typeof RendicionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const numero = await siguiente(q, s.tenantId, 'rendicion');
      if (d.tipo === 'caja_chica') {
        const caja = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['caja_chica']);
        const [abierta] = await q(`SELECT 1 FROM rendiciones WHERE cuenta_tesoreria_id = $1 AND estado = 'abierta'`, [caja.id]);
        if (abierta) throw new ConflictException(`${caja.nombre} ya tiene una rendición abierta`);
        const [r] = await q<{ id: string }>(
          `INSERT INTO rendiciones (tenant_id, numero, tipo, responsable_nombre, cuenta_tesoreria_id, creada_por) VALUES ($1,$2,'caja_chica',$3,$4,$5) RETURNING id`,
          [s.tenantId, numero, d.responsableNombre || null, caja.id, s.usuarioId],
        );
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rendicion', entidadId: r.id, accion: 'crear', cambios: { tipo: d.tipo, numero }, ip: s.ip });
        return this.rendicionEn(q, r.id);
      }
      const origen = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco', 'caja_chica']);
      const [r] = await q<{ id: string }>(
        `INSERT INTO rendiciones (tenant_id, numero, tipo, responsable_nombre, cuenta_tesoreria_id, monto_entregado, creada_por)
         VALUES ($1,$2,'fondo_por_rendir',$3,$4,$5,$6) RETURNING id`,
        [s.tenantId, numero, d.responsableNombre, origen.id, d.monto, s.usuarioId],
      );
      await asegurarPlan(q, s.tenantId);
      const fondos = await new Determinacion(q).cuenta('fondos_por_rendir');
      await this.traspaso(q, s, {
        tipo: 'entrega_fondo', fecha: d.fecha ?? hoyEnChile(), debe: fondos, haber: origen.cuenta_id, cuentaTesoreriaId: origen.id, rendicionId: r.id, monto: d.monto,
        glosa: `Entrega de fondos por rendir a ${d.responsableNombre} (rendición N° ${numero})`,
      });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rendicion', entidadId: r.id, accion: 'crear', cambios: { tipo: d.tipo, numero, monto: d.monto, responsable: d.responsableNombre }, ip: s.ip,
      });
      return this.rendicionEn(q, r.id);
    });
  }

  private async traspaso(
    q: Q,
    s: Sesion,
    t: { tipo: string; fecha: string; debe: string; haber: string; cuentaTesoreriaId: string | null; rendicionId: string | null; monto: number; glosa: string },
  ) {
    const [fila] = await q<{ id: string }>(
      `INSERT INTO traspasos_tesoreria (tenant_id, tipo, fecha, cuenta_debe_id, cuenta_haber_id, cuenta_tesoreria_id, rendicion_id, monto, glosa, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [s.tenantId, t.tipo, t.fecha, t.debe, t.haber, t.cuentaTesoreriaId, t.rendicionId, t.monto, t.glosa.slice(0, 300), s.usuarioId],
    );
    return contabilizar(q, s.tenantId, { tipo: 'traspaso', id: fila.id }, s.usuarioId);
  }

  private async rendicionAbierta(q: Q, id: string) {
    const [r] = await q<{ estado: string; numero: string }>(`SELECT estado, numero FROM rendiciones WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('La rendición no existe');
    if (r.estado !== 'abierta') throw new ConflictException(`La rendición N° ${r.numero} ya está ${r.estado}: no se pueden cambiar sus gastos`);
  }

  agregarGasto(s: Sesion, id: string, d: z.infer<typeof GastoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.rendicionAbierta(q, id);
      const [cat] = await q(`SELECT 1 FROM categorias_gasto WHERE id = $1`, [d.categoriaGastoId]);
      if (!cat) throw new BadRequestException('La categoría de gasto no existe');
      if (d.centroCostoId) {
        const [cc] = await q(`SELECT 1 FROM centros_costo WHERE id = $1`, [d.centroCostoId]);
        if (!cc) throw new BadRequestException('El centro de costo no existe');
      }
      await q(
        `INSERT INTO rendicion_gastos (tenant_id, rendicion_id, fecha, descripcion, categoria_gasto_id, tipo_documento, folio, rut_emisor, neto, iva, total, centro_costo_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [s.tenantId, id, d.fecha, d.descripcion, d.categoriaGastoId, d.tipoDocumento, d.folio, d.rutEmisor, d.neto, d.iva, d.neto + d.iva, d.centroCostoId],
      );
      return this.rendicionEn(q, id);
    });
  }

  quitarGasto(s: Sesion, id: string, gastoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.rendicionAbierta(q, id);
      const filas = await q(`DELETE FROM rendicion_gastos WHERE id = $1 AND rendicion_id = $2 RETURNING id`, [gastoId, id]);
      if (!filas.length) throw new NotFoundException('El gasto no existe en esta rendición');
      return this.rendicionEn(q, id);
    });
  }

  /** Rinde los gastos: genera el asiento (Debe gastos e IVA crédito / Haber caja chica o fondos por rendir). */
  rendir(s: Sesion, id: string, d: z.infer<typeof RendirSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.rendicionAbierta(q, id);
      const r = await this.rendicionEn(q, id);
      if (!r.gastos.length) throw new BadRequestException('La rendición no tiene gastos');
      if (r.tipo === 'caja_chica') {
        const [caja] = await q<{ monto_fondo: string; nombre: string }>(`SELECT monto_fondo, nombre FROM cuentas_tesoreria WHERE id = $1`, [r.cuentaTesoreria.id]);
        const [{ pendiente }] = await q<{ pendiente: string }>(
          `SELECT COALESCE(sum(g.total), 0) AS pendiente FROM rendiciones x JOIN rendicion_gastos g ON g.rendicion_id = x.id
            WHERE x.cuenta_tesoreria_id = $1 AND x.tipo = 'caja_chica' AND x.estado = 'rendida'`,
          [r.cuentaTesoreria.id],
        );
        const disponible = Number(caja.monto_fondo) - Number(pendiente);
        if (r.totalGastos > disponible) {
          throw new ConflictException(`Los gastos ($${r.totalGastos.toLocaleString('es-CL')}) superan lo disponible en ${caja.nombre} ($${disponible.toLocaleString('es-CL')})`);
        }
      }
      const fecha = d.fecha ?? hoyEnChile();
      await q(`UPDATE rendiciones SET estado = 'rendida', rendida_en = $2 WHERE id = $1`, [id, fecha]);
      await contabilizar(q, s.tenantId, { tipo: 'rendicion', id }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rendicion', entidadId: id, accion: 'rendir', cambios: { total: r.totalGastos, fecha }, ip: s.ip });
      return this.rendicionEn(q, id);
    });
  }

  /**
   * Cierre. Fondo por rendir: devolución (sobró) o reembolso (faltó) contra la cuenta indicada, y el saldo queda en 0.
   * Caja chica: reposición del total rendido desde el banco.
   */
  cerrar(s: Sesion, id: string, d: z.infer<typeof CerrarRendicionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [fila] = await q<{ estado: string }>(`SELECT estado FROM rendiciones WHERE id = $1 FOR UPDATE`, [id]);
      if (!fila) throw new NotFoundException('La rendición no existe');
      const r = await this.rendicionEn(q, id);
      if (r.estado === 'cerrada') throw new ConflictException(`La rendición N° ${r.numero} ya está cerrada`);
      const fecha = d.fecha ?? hoyEnChile();
      if (r.tipo === 'caja_chica') {
        if (r.estado !== 'rendida') throw new ConflictException('Primero rinde los gastos de la caja chica');
        const [caja] = await q<{ cuenta_id: string; nombre: string }>(`SELECT cuenta_id, nombre FROM cuentas_tesoreria WHERE id = $1`, [r.cuentaTesoreria.id]);
        const banco = d.cuentaTesoreriaId ? await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco']) : await bancoPorDefecto(q, s.tenantId);
        await this.traspaso(q, s, {
          tipo: 'reposicion_caja_chica', fecha, debe: caja.cuenta_id, haber: banco.cuenta_id, cuentaTesoreriaId: banco.id, rendicionId: id, monto: r.totalGastos,
          glosa: `Reposición de ${caja.nombre} (rendición N° ${r.numero})`,
        });
      } else {
        if (r.estado === 'abierta' && r.gastos.length) throw new ConflictException('Primero rinde los gastos del fondo');
        const diferencia = r.montoEntregado - r.totalGastos;
        if (diferencia !== 0) {
          const cuenta = d.cuentaTesoreriaId ? await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco', 'caja_chica']) : await cuentaTesoreria(q, r.cuentaTesoreria.id);
          const fondos = await new Determinacion(q).cuenta('fondos_por_rendir');
          const quien = r.responsableNombre ? ` de ${r.responsableNombre}` : '';
          await this.traspaso(q, s, diferencia > 0
            ? { tipo: 'devolucion_fondo', fecha, debe: cuenta.cuenta_id, haber: fondos, cuentaTesoreriaId: cuenta.id, rendicionId: id, monto: diferencia, glosa: `Devolución de fondos por rendir${quien} (rendición N° ${r.numero})` }
            : { tipo: 'reembolso_fondo', fecha, debe: fondos, haber: cuenta.cuenta_id, cuentaTesoreriaId: cuenta.id, rendicionId: id, monto: -diferencia, glosa: `Reembolso de fondos por rendir${quien} (rendición N° ${r.numero})` });
        }
      }
      await q(`UPDATE rendiciones SET estado = 'cerrada', cerrada_en = now() WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rendicion', entidadId: id, accion: 'cerrar', cambios: { total: r.totalGastos }, ip: s.ip });
      return this.rendicionEn(q, id);
    });
  }

  /* ------------------------------------------------------------------------------------------- créditos */

  creditos(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(`SELECT id FROM creditos_bancarios ORDER BY estado = 'vigente' DESC, fecha_inicio DESC`);
      return { datos: (await this.variosCreditos(q, filas.map((f) => f.id))).map(({ cuotas: _c, ...resto }) => resto) };
    });
  }

  credito(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.creditoEn(q, id));
  }

  private async creditoEn(q: Q, id: string) {
    const [c] = await this.variosCreditos(q, [id]);
    if (!c) throw new NotFoundException('El crédito no existe');
    return c;
  }

  private async variosCreditos(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT cb.*, cb.fecha_inicio::text AS inicio, ct.nombre AS cuenta_nombre FROM creditos_bancarios cb JOIN cuentas_tesoreria ct ON ct.id = cb.cuenta_tesoreria_id
        WHERE cb.id = ANY($1::uuid[])`,
      [ids],
    );
    const cuotas = await q<Record<string, any>>(
      `SELECT *, vencimiento::text AS venc, pagada_en::text AS pagada FROM credito_cuotas WHERE credito_id = ANY($1::uuid[]) ORDER BY numero`,
      [ids],
    );
    const desembolsos = await q<{ origen_id: string; id: string }>(
      `SELECT origen_id, id FROM asientos WHERE origen = 'credito_bancario' AND origen_id = ANY($1::text[]) AND vigente AND tipo <> 'reversa'`,
      [ids],
    );
    const porId = new Map(filas.map((c) => [c.id as string, c]));
    const valores = await valoresCreditos(q, filas.filter((c) => c.moneda !== 'CLP').map((c) => c.id as string), '9999-12-31');
    return ids
      .map((id) => porId.get(id))
      .filter((c): c is Record<string, any> => Boolean(c))
      .map((c) => {
        const propias = cuotas.filter((x) => x.credito_id === c.id);
        const pagadas = propias.filter((x) => x.pagada);
        const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        const enMoneda = c.moneda && c.moneda !== 'CLP';
        const valor = valores.get(c.id as string);
        return {
          id: c.id as string,
          cuentaTesoreria: { id: c.cuenta_tesoreria_id as string, nombre: c.cuenta_nombre as string },
          banco: c.banco as string,
          numero: c.numero as string | null,
          capital: Number(c.capital),
          tasaMensual: Number(c.tasa_mensual),
          numeroCuotas: Number(c.cuotas),
          fechaInicio: c.inicio as string,
          diaPago: Number(c.dia_pago),
          estado: c.estado as string,
          cuotasPagadas: pagadas.length,
          // En UF o dólares, el valor registrado del capital (con los ajustes mensuales registrados).
          saldoCapital: valor ? valor.saldoPesos : Number(c.capital) - pagadas.reduce((t, x) => t + Number(x.capital), 0),
          moneda: (c.moneda ?? 'CLP') as Moneda,
          capitalOrigen: num(c.capital_origen),
          tipoCambio: num(c.tipo_cambio),
          saldoCapitalOrigen: enMoneda ? (valor?.saldoOrigen ?? null) : null,
          proximoVencimiento: (propias.find((x) => !x.pagada)?.venc ?? null) as string | null,
          asientoId: desembolsos.find((a) => a.origen_id === c.id)?.id ?? null,
          cuotas: propias.map((x) => ({
            numero: Number(x.numero),
            vencimiento: x.venc as string,
            capital: Number(x.capital),
            interes: Number(x.interes),
            cuota: Number(x.cuota),
            pagadaEn: (x.pagada ?? null) as string | null,
            asientoId: (x.pago_asiento_id ?? null) as string | null,
            capitalOrigen: num(x.capital_origen),
            interesOrigen: num(x.interes_origen),
            cuotaOrigen: num(x.cuota_origen),
            tipoCambio: num(x.tipo_cambio),
            reajuste: Number(x.reajuste ?? 0),
          })),
        };
      });
  }

  crearCredito(s: Sesion, d: z.infer<typeof CreditoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco']);
      const moneda = d.moneda ?? 'CLP';
      const enMoneda = moneda !== 'CLP';
      if (!enMoneda && !Number.isInteger(d.capital)) throw new BadRequestException('El capital en pesos va sin decimales');
      if (!enMoneda && d.tipoCambio !== undefined) throw new BadRequestException('Un crédito en pesos no lleva tipo de cambio');
      // Hito C7.1: se desembolsa en pesos o en la cuenta de su misma moneda.
      if (cuenta.moneda !== 'CLP' && cuenta.moneda !== moneda) {
        throw new BadRequestException(`La cuenta ${cuenta.nombre} es en ${nombreCorto(cuenta.moneda)}: el crédito debe ser en esa moneda o desembolsarse en una cuenta en pesos`);
      }
      const decimales = enMoneda ? datosMoneda(moneda).decimales : 0;
      const capitalOrigen = enMoneda ? Math.round(d.capital * 10 ** decimales) / 10 ** decimales : null;
      const tc = enMoneda ? await tipoCambioDe(q, moneda, d.fechaInicio, d.tipoCambio) : null;
      const capital = enMoneda ? aPesos(capitalOrigen!, tc!) : d.capital;
      const [c] = await q<{ id: string }>(
        `INSERT INTO creditos_bancarios (tenant_id, cuenta_tesoreria_id, banco, numero, capital, tasa_mensual, cuotas, fecha_inicio, dia_pago, creado_por, moneda, capital_origen, tipo_cambio)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [s.tenantId, cuenta.id, d.banco, d.numero, capital, d.tasaMensual, d.cuotas, d.fechaInicio, d.diaPago, s.usuarioId, moneda, capitalOrigen, tc],
      );
      const tabla = tablaFrancesa(enMoneda ? capitalOrigen! : d.capital, d.tasaMensual, d.cuotas, decimales);
      // En moneda de origen, los pesos de cada cuota son una estimación al tipo de cambio del desembolso hasta pagarla.
      const filasCuotas = tabla.map((t) => {
        const base = { numero: t.numero, vencimiento: vencimientoCuota(d.fechaInicio, d.diaPago, t.numero) };
        if (!enMoneda) return { ...base, capital: t.capital, interes: t.interes, cuota: t.cuota };
        const capitalP = aPesos(t.capital, tc!);
        const interesP = aPesos(t.interes, tc!);
        return { ...base, capital: capitalP, interes: interesP, cuota: capitalP + interesP, capital_origen: t.capital, interes_origen: t.interes, cuota_origen: t.cuota };
      });
      await q(
        `INSERT INTO credito_cuotas (tenant_id, credito_id, numero, vencimiento, capital, interes, cuota, capital_origen, interes_origen, cuota_origen)
         SELECT $1, $2, x.numero, x.vencimiento, x.capital, x.interes, x.cuota, x.capital_origen, x.interes_origen, x.cuota_origen
           FROM jsonb_to_recordset($3::jsonb)
             AS x(numero int, vencimiento date, capital bigint, interes bigint, cuota bigint, capital_origen numeric, interes_origen numeric, cuota_origen numeric)`,
        [s.tenantId, c.id, JSON.stringify(filasCuotas)],
      );
      await contabilizar(q, s.tenantId, { tipo: 'credito_bancario', id: c.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'credito_bancario', entidadId: c.id, accion: 'crear',
        cambios: { banco: d.banco, capital, tasaMensual: d.tasaMensual, cuotas: d.cuotas, ...(enMoneda ? { moneda, capitalOrigen, tipoCambio: tc } : {}) }, ip: s.ip,
      });
      return this.creditoEn(q, c.id);
    });
  }

  pagarCuota(s: Sesion, id: string, numero: number, d: z.infer<typeof PagarCuotaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ estado: string; moneda: Moneda }>(`SELECT estado, moneda FROM creditos_bancarios WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El crédito no existe');
      if (c.estado !== 'vigente') throw new ConflictException(`El crédito está ${c.estado}`);
      const [cuota] = await q<{ pagada_en: string | null; capital_origen: string | null; interes_origen: string | null; cuota_origen: string | null }>(
        `SELECT pagada_en, capital_origen, interes_origen, cuota_origen FROM credito_cuotas WHERE credito_id = $1 AND numero = $2`,
        [id, numero],
      );
      if (!cuota) throw new NotFoundException(`El crédito no tiene la cuota ${numero}`);
      if (cuota.pagada_en) throw new ConflictException(`La cuota ${numero} ya está pagada`);
      const fecha = d.fecha ?? hoyEnChile();
      if (c.moneda === 'CLP') {
        if (d.tipoCambio !== undefined) throw new BadRequestException('Un crédito en pesos no lleva tipo de cambio');
        await q(`UPDATE credito_cuotas SET pagada_en = $3 WHERE credito_id = $1 AND numero = $2`, [id, numero, fecha]);
      } else {
        // Hito C7.1: se paga al valor del día. El capital se rebaja a su valor registrado y la diferencia es reajuste.
        const tc = await tipoCambioDe(q, c.moneda, fecha, d.tipoCambio);
        const v = (await valoresCreditos(q, [id], fecha)).get(id)!;
        const capitalOrigen = Number(cuota.capital_origen);
        const pagado = aPesos(Number(cuota.cuota_origen), tc);
        const interes = aPesos(Number(cuota.interes_origen), tc);
        const registrado = partePesos(v.saldoPesos, v.saldoOrigen, capitalOrigen);
        const reajuste = pagado - interes - registrado;
        await q(
          `UPDATE credito_cuotas SET pagada_en = $3, capital = $4, interes = $5, reajuste = $6, cuota = $7, tipo_cambio = $8 WHERE credito_id = $1 AND numero = $2`,
          [id, numero, fecha, registrado, interes, reajuste, pagado, tc],
        );
      }
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'cuota_credito', id: `${id}:${numero}` }, s.usuarioId);
      await q(`UPDATE credito_cuotas SET pago_asiento_id = $3 WHERE credito_id = $1 AND numero = $2`, [id, numero, asientoId]);
      const [{ quedan }] = await q<{ quedan: string }>(`SELECT count(*) AS quedan FROM credito_cuotas WHERE credito_id = $1 AND pagada_en IS NULL`, [id]);
      if (Number(quedan) === 0) await q(`UPDATE creditos_bancarios SET estado = 'pagado' WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'credito_bancario', entidadId: id, accion: 'pagar_cuota', cambios: { numero, fecha }, ip: s.ip });
      return this.creditoEn(q, id);
    });
  }

  /* ------------------------------------------------------------------------------------------- inversiones */

  inversiones(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(`SELECT id FROM inversiones ORDER BY estado = 'vigente' DESC, fecha_inicio DESC`);
      return { datos: await this.variasInversiones(q, filas.map((f) => f.id)) };
    });
  }

  private async variasInversiones(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT i.*, i.fecha_inicio::text AS inicio, i.fecha_vencimiento::text AS venc, i.fecha_rescate::text AS rescate, ct.nombre AS cuenta_nombre
         FROM inversiones i JOIN cuentas_tesoreria ct ON ct.id = i.cuenta_tesoreria_id WHERE i.id = ANY($1::uuid[])`,
      [ids],
    );
    const porId = new Map(filas.map((i) => [i.id as string, i]));
    const salida = [];
    for (const id of ids) {
      const i = porId.get(id);
      if (!i) continue;
      salida.push({
        id: i.id as string,
        cuentaTesoreria: { id: i.cuenta_tesoreria_id as string, nombre: i.cuenta_nombre as string },
        tipo: i.tipo as string,
        institucion: i.institucion as string,
        monto: Number(i.monto),
        tasaPeriodo: Number(i.tasa_periodo),
        fechaInicio: i.inicio as string,
        fechaVencimiento: (i.venc ?? null) as string | null,
        montoAlVencer: Number(i.monto_al_vencer),
        estado: i.estado as string,
        fechaRescate: (i.rescate ?? null) as string | null,
        montoRecibido: i.monto_recibido === null ? null : Number(i.monto_recibido),
        asientoId: await asientoDe(q, 'inversion', i.id),
        asientoRescateId: await asientoDe(q, 'rescate_inversion', i.id),
      });
    }
    return salida;
  }

  crearInversion(s: Sesion, d: z.infer<typeof InversionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco']);
      if (d.fechaVencimiento && d.fechaVencimiento < d.fechaInicio) throw new BadRequestException('El vencimiento no puede ser anterior al inicio');
      const alVencer = Math.round(d.monto * (1 + d.tasaPeriodo / 100));
      const [i] = await q<{ id: string }>(
        `INSERT INTO inversiones (tenant_id, cuenta_tesoreria_id, tipo, institucion, monto, tasa_periodo, fecha_inicio, fecha_vencimiento, monto_al_vencer, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [s.tenantId, cuenta.id, d.tipo, d.institucion, d.monto, d.tasaPeriodo, d.fechaInicio, d.fechaVencimiento, alVencer, s.usuarioId],
      );
      await contabilizar(q, s.tenantId, { tipo: 'inversion', id: i.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion', entidadId: i.id, accion: 'crear', cambios: { tipo: d.tipo, institucion: d.institucion, monto: d.monto }, ip: s.ip,
      });
      return (await this.variasInversiones(q, [i.id]))[0];
    });
  }

  rescatar(s: Sesion, id: string, d: z.infer<typeof RescatarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [i] = await q<{ estado: string; fecha_inicio: string }>(`SELECT estado, fecha_inicio::text AS fecha_inicio FROM inversiones WHERE id = $1 FOR UPDATE`, [id]);
      if (!i) throw new NotFoundException('La inversión no existe');
      if (i.estado !== 'vigente') throw new ConflictException(`La inversión ya está ${i.estado}`);
      const fecha = d.fecha ?? hoyEnChile();
      if (fecha < i.fecha_inicio) throw new BadRequestException('El rescate no puede ser anterior al inicio de la inversión');
      await q(`UPDATE inversiones SET estado = 'rescatada', fecha_rescate = $2, monto_recibido = $3 WHERE id = $1`, [id, fecha, d.montoRecibido]);
      await contabilizar(q, s.tenantId, { tipo: 'rescate_inversion', id }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion', entidadId: id, accion: 'rescatar', cambios: { fecha, montoRecibido: d.montoRecibido }, ip: s.ip });
      return (await this.variasInversiones(q, [id]))[0];
    });
  }
}
