import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { finDeMes } from '../activos/depreciacion';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { pesos } from '../comun/pesos';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';

const Fecha = z.iso.date();
const Monto = z.number().int().max(10_000_000_000);
export const ListaSueldosSchema = z.object({ anio: z.coerce.number().int().min(2000).max(2100).optional() });
export const SueldosSchema = z
  .object({
    /** Lo genera la web: repetir el envío no lo anota dos veces. */
    id: z.string().uuid(),
    /** Mes trabajado, AAAA-MM. */
    periodo: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'El mes va como AAAA-MM'),
    /** Día con que se contabiliza; sin él, el último del mes (o hoy, si el mes no termina). */
    fecha: Fecha.optional(),
    detalle: z.string().trim().min(1).max(120).optional(),
    /** Total de haberes de las liquidaciones, antes de los descuentos. */
    haberes: Monto.positive(),
    /** Lo que recibe el personal. */
    liquido: Monto.positive(),
    /** Impuesto único retenido: va al código 48 del F29. */
    impuestoUnico: Monto.nonnegative().default(0),
    /** Lo que aporta la empresa además del sueldo: seguros y mutual. */
    aportes: Monto.nonnegative().default(0),
  })
  .refine((d) => d.liquido + d.impuestoUnico <= d.haberes, { message: 'El líquido más el impuesto único no puede superar los haberes', path: ['liquido'] });
export const PagoSueldosSchema = z.object({
  id: z.string().uuid(),
  tipo: z.enum(['liquido', 'imposiciones']),
  /** Si se paga persona por persona, a quién. */
  aQuien: z.string().trim().min(1).max(80).optional(),
  fecha: Fecha,
  monto: Monto.positive(),
  /** Cuenta desde donde se paga; sin ella, el banco principal. */
  cuentaTesoreriaId: z.string().uuid().optional(),
});
export const AnularSueldosSchema = z.object({ motivo: z.string().trim().min(3).max(200) });

type Tipo = z.infer<typeof PagoSueldosSchema>['tipo'];
interface Fila {
  id: string; periodo: string; fecha: string; detalle: string | null; haberes: string; liquido: string; impuesto_unico: string; aportes: string;
  estado: string; motivo_anulacion: string | null; creado_por: string;
}
const COLUMNAS = `s.id, s.periodo, s.fecha::text AS fecha, s.detalle, s.haberes, s.liquido, s.impuesto_unico, s.aportes, s.estado, s.motivo_anulacion, u.nombre AS creado_por`;

/** Lo que se debe al anotar los sueldos: el líquido, o las imposiciones (lo descontado sin el impuesto, más el aporte). */
const debido = (f: Fila, tipo: Tipo) =>
  tipo === 'liquido' ? Number(f.liquido) : Number(f.haberes) - Number(f.liquido) - Number(f.impuesto_unico) + Number(f.aportes);

/**
 * Sueldos: se anotan los totales de las liquidaciones del mes y lo que se paga de ellos. No calcula liquidaciones ni declara en
 * Previred: lleva el gasto al resultado, deja la deuda a la vista y reconoce sus pagos en el banco.
 */
@Injectable()
export class SueldosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  lista(s: Sesion, anio = Number(hoyEnChile().slice(0, 4))) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<Fila>(`SELECT ${COLUMNAS} FROM sueldos s JOIN usuarios u ON u.id = s.creado_por WHERE s.periodo LIKE $1 ORDER BY s.periodo DESC, s.creado_en DESC`, [`${anio}-%`]);
      const pagos = await q<{ sueldo_id: string; id: string; tipo: Tipo; a_quien: string | null; fecha: string; monto: string; estado: string; motivo_anulacion: string | null; cuenta: string; conciliado: boolean }>(
        `SELECT p.sueldo_id, p.id, p.tipo, p.a_quien, p.fecha::text AS fecha, p.monto, p.estado, p.motivo_anulacion, ct.nombre AS cuenta,
                EXISTS (SELECT 1 FROM conciliaciones co WHERE co.referencia_tipo = 'pago_sueldos' AND co.referencia_id = p.id::text AND co.estado = 'confirmada') AS conciliado
           FROM sueldos_pagos p JOIN cuentas_tesoreria ct ON ct.id = p.cuenta_tesoreria_id WHERE p.sueldo_id = ANY($1::uuid[]) ORDER BY p.fecha, p.creado_en`,
        [filas.map((f) => f.id)],
      );
      const datos = filas.map((f) => {
        const suyos = pagos.filter((p) => p.sueldo_id === f.id);
        const pagado = (tipo: Tipo) => suyos.filter((p) => p.tipo === tipo && p.estado === 'vigente').reduce((t, p) => t + Number(p.monto), 0);
        const anulado = f.estado === 'anulado';
        const imposiciones = debido(f, 'imposiciones');
        return {
          id: f.id, periodo: f.periodo, fecha: f.fecha, detalle: f.detalle, haberes: Number(f.haberes), liquido: Number(f.liquido), impuestoUnico: Number(f.impuesto_unico),
          aportes: Number(f.aportes), imposiciones, costo: Number(f.haberes) + Number(f.aportes), anulado, motivo: f.motivo_anulacion, creadoPor: f.creado_por,
          porPagar: { liquido: anulado ? 0 : Number(f.liquido) - pagado('liquido'), imposiciones: anulado ? 0 : imposiciones - pagado('imposiciones') },
          pagos: suyos.map((p) => ({ id: p.id, tipo: p.tipo, aQuien: p.a_quien, fecha: p.fecha, monto: Number(p.monto), cuenta: p.cuenta, anulado: p.estado === 'anulado', motivo: p.motivo_anulacion, conciliado: p.conciliado })),
        };
      });
      const vigentes = datos.filter((d) => !d.anulado);
      return { anio, datos, costo: vigentes.reduce((t, d) => t + d.costo, 0), porPagar: vigentes.reduce((t, d) => t + d.porPagar.liquido + d.porPagar.imposiciones, 0) };
    });
  }

  async crear(s: Sesion, d: z.infer<typeof SueldosSchema>) {
    const hoy = hoyEnChile();
    if (d.periodo > hoy.slice(0, 7)) throw new BadRequestException('Ese mes todavía no empieza');
    const fin = finDeMes(d.periodo);
    const fecha = d.fecha ?? (fin < hoy ? fin : hoy);
    if (fecha > hoy) throw new BadRequestException('La fecha no puede ser futura');
    if (fecha < `${d.periodo}-01`) throw new BadRequestException('La fecha no puede ser anterior al mes de los sueldos');
    await this.db.tx(s.tenantId, async (q) => {
      const puesto = await q(
        `INSERT INTO sueldos (id, tenant_id, periodo, fecha, detalle, haberes, liquido, impuesto_unico, aportes, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [d.id, s.tenantId, d.periodo, fecha, d.detalle ?? null, d.haberes, d.liquido, d.impuestoUnico, d.aportes, s.usuarioId],
      );
      if (!puesto.length) return;
      await contabilizar(q, s.tenantId, { tipo: 'sueldos', id: d.id }, s.usuarioId);
      await this.auditar(q, s, d.id, 'crear', { periodo: d.periodo, fecha, haberes: d.haberes, liquido: d.liquido, impuestoUnico: d.impuestoUnico, aportes: d.aportes });
    });
    return this.lista(s, Number(d.periodo.slice(0, 4)));
  }

  async anular(s: Sesion, id: string, motivo: string) {
    const f = await this.db.tx(s.tenantId, async (q) => {
      const x = await this.bloquear(q, id);
      const [pago] = await q(`SELECT 1 FROM sueldos_pagos WHERE sueldo_id = $1 AND estado = 'vigente' LIMIT 1`, [id]);
      if (pago) throw new ConflictException('Estos sueldos tienen pagos anotados: anúlalos primero');
      await q(`UPDATE sueldos SET estado = 'anulado', motivo_anulacion = $2 WHERE id = $1`, [id, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'sueldos', id }, { glosa: `Anulación de sueldos: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditar(q, s, id, 'anular', { motivo, periodo: x.periodo });
      return x;
    });
    return this.lista(s, Number(f.periodo.slice(0, 4)));
  }

  async pagar(s: Sesion, id: string, d: z.infer<typeof PagoSueldosSchema>) {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de pago no puede ser futura');
    const f = await this.db.tx(s.tenantId, async (q) => {
      // Bloquea los sueldos: dos pagos a la vez no pasan juntos de lo que se debe.
      const x = await this.bloquear(q, id);
      const [previo] = await q<{ sueldo_id: string }>(`SELECT sueldo_id FROM sueldos_pagos WHERE id = $1`, [d.id]);
      if (previo && previo.sueldo_id !== id) throw new ConflictException('Ese identificador ya es de otro pago');
      if (previo) return x;
      const [{ pagado }] = await q<{ pagado: string }>(`SELECT COALESCE(sum(monto), 0) AS pagado FROM sueldos_pagos WHERE sueldo_id = $1 AND tipo = $2 AND estado = 'vigente'`, [id, d.tipo]);
      const pendiente = debido(x, d.tipo) - Number(pagado);
      const que = d.tipo === 'liquido' ? 'sueldos' : 'imposiciones';
      if (d.monto > pendiente) throw new ConflictException(pendiente > 0 ? `De ${que} quedan ${pesos(pendiente)} por pagar` : `No quedan ${que} por pagar de ese mes`);
      const cuenta = await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId);
      if (cuenta.moneda !== 'CLP') throw new BadRequestException(`La cuenta ${cuenta.nombre} no es en pesos`);
      await q(`INSERT INTO sueldos_pagos (id, tenant_id, sueldo_id, tipo, a_quien, fecha, monto, cuenta_tesoreria_id, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
        d.id, s.tenantId, id, d.tipo, d.aQuien ?? null, d.fecha, d.monto, cuenta.id, s.usuarioId,
      ]);
      await contabilizar(q, s.tenantId, { tipo: 'pago_sueldos', id: d.id }, s.usuarioId);
      await this.auditar(q, s, id, 'pagar', { pagoId: d.id, tipo: d.tipo, aQuien: d.aQuien, fecha: d.fecha, monto: d.monto, cuentaTesoreriaId: cuenta.id });
      return x;
    });
    return this.lista(s, Number(f.periodo.slice(0, 4)));
  }

  async anularPago(s: Sesion, pagoId: string, motivo: string) {
    const f = await this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ sueldo_id: string }>(`SELECT sueldo_id FROM sueldos_pagos WHERE id = $1`, [pagoId]);
      if (!p) throw new NotFoundException('El pago no existe');
      const x = await this.bloquear(q, p.sueldo_id);
      const [conciliado] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'pago_sueldos' AND referencia_id = $1 AND estado = 'confirmada'`, [pagoId]);
      if (conciliado) throw new ConflictException('El pago está conciliado con el banco: deshaz primero esa conciliación');
      const anulado = await q(`UPDATE sueldos_pagos SET estado = 'anulado', motivo_anulacion = $2 WHERE id = $1 AND estado = 'vigente' RETURNING id`, [pagoId, motivo]);
      if (!anulado.length) throw new ConflictException('El pago ya está anulado');
      await descartarPropuestas(q, 'pago_sueldos', pagoId);
      await anularContabilizacion(q, s.tenantId, { tipo: 'pago_sueldos', id: pagoId }, { glosa: `Anulación de un pago de sueldos: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditar(q, s, p.sueldo_id, 'anular_pago', { pagoId, motivo });
      return x;
    });
    return this.lista(s, Number(f.periodo.slice(0, 4)));
  }

  private async bloquear(q: Q, id: string): Promise<Fila> {
    const [f] = await q<Fila>(`SELECT ${COLUMNAS} FROM sueldos s JOIN usuarios u ON u.id = s.creado_por WHERE s.id = $1 FOR UPDATE OF s`, [id]);
    if (!f) throw new NotFoundException('Esos sueldos no existen');
    if (f.estado === 'anulado') throw new ConflictException('Esos sueldos están anulados');
    return f;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'sueldos', entidadId: id, accion, cambios, ip: s.ip });
  }
}
