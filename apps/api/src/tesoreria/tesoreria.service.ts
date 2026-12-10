import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { parsearCartola, huellas } from './cartola';
import { ConciliacionService, movimientosCompletos, SELECT_MOVIMIENTO } from './conciliacion.service';
import { asegurarCuentasTesoreria, BANCOS, bancoPorDefecto, cuentaContablePara, cuentaTesoreria, TIPOS_CUENTA_TESORERIA } from './cuentas';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const CuentaTesoreriaSchema = z.object({
  tipo: z.enum(TIPOS_CUENTA_TESORERIA),
  nombre: z.string().trim().min(2).max(80),
  banco: z.enum(BANCOS).nullish().transform((v) => v ?? null),
  numero: z.string().trim().max(30).nullish().transform((v) => v || null),
  cuentaId: z.string().uuid().nullish().transform((v) => v ?? null),
  sucursalId: z.string().uuid().nullish().transform((v) => v ?? null),
  montoFondo: z.number().int().min(0).max(1e12).default(0),
  /** Caja chica: banco desde donde sale el fondo (por defecto, el banco principal). */
  cuentaOrigenId: z.string().uuid().optional(),
  activa: z.boolean().optional(),
});
export const ActualizarCuentaSchema = CuentaTesoreriaSchema.omit({ tipo: true }).partial().extend({ montoFondo: z.number().int().min(0).max(1e12).optional() });

export const ListarMovimientosSchema = z.object({
  estado: z.enum(['pendiente', 'propuesto', 'conciliado', 'ignorado']).optional(),
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  cursor: z.string().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});
export const CartolaSchema = z.object({
  nombreArchivo: z.string().trim().min(1).max(200),
  filas: z.array(z.array(z.coerce.string().max(500)).max(60)).min(1).max(20000),
});
export const MovimientoManualSchema = z.object({
  fecha: Fecha,
  glosa: z.string().trim().min(1).max(300),
  monto: z.number().int().refine((n) => n !== 0, 'El monto no puede ser 0').refine((n) => Math.abs(n) <= 1e13),
  documento: z.string().trim().max(60).optional(),
});
export const ConciliacionInformeSchema = z.object({ hasta: Fecha.optional() });
export const FlujoSchema = z.object({ dias: z.coerce.number().int().refine((n) => [30, 60, 90].includes(n), 'Los días deben ser 30, 60 o 90').default(30) });

/** Saldo contable de cada cuenta contable (libro IFRS: líneas «ambos» e «ifrs»). */
export async function saldosContables(q: Q, cuentaIds: string[], hasta?: string): Promise<Map<string, number>> {
  if (!cuentaIds.length) return new Map();
  const filas = await q<{ cuenta_id: string; saldo: string }>(
    `SELECT l.cuenta_id, sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = ANY($1::uuid[]) AND l.libro IN ('ambos', 'ifrs') AND ($2::date IS NULL OR a.fecha <= $2)
      GROUP BY l.cuenta_id`,
    [cuentaIds, hasta ?? null],
  );
  return new Map(filas.map((f) => [f.cuenta_id, Number(f.saldo)]));
}

/**
 * Saldo según la cartola al día `hasta`: el saldo del último movimiento que lo trae, más los movimientos posteriores
 * sin saldo (los manuales). Sin ningún saldo informado, la suma de los movimientos.
 */
export async function saldoCartola(q: Q, cuentaId: string, hasta?: string): Promise<number> {
  const [r] = await q<{ saldo: string | null }>(
    `WITH ultimo AS (
       SELECT fecha, orden, saldo FROM movimientos_banco
        WHERE cuenta_tesoreria_id = $1 AND ($2::date IS NULL OR fecha <= $2) AND saldo IS NOT NULL
        ORDER BY fecha DESC, orden DESC LIMIT 1)
     SELECT COALESCE((SELECT saldo FROM ultimo), 0)
          + COALESCE((SELECT sum(mb.monto) FROM movimientos_banco mb
                       WHERE mb.cuenta_tesoreria_id = $1 AND ($2::date IS NULL OR mb.fecha <= $2)
                         AND (NOT EXISTS (SELECT 1 FROM ultimo) OR (mb.fecha, mb.orden) > ((SELECT fecha FROM ultimo), (SELECT orden FROM ultimo)))), 0) AS saldo`,
    [cuentaId, hasta ?? null],
  );
  return Number(r?.saldo ?? 0);
}

@Injectable()
export class TesoreriaService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly conciliacion: ConciliacionService,
  ) {}

  /* ------------------------------------------------------------------------------------------- cuentas */

  cuentas(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarCuentasTesoreria(q, s.tenantId);
      const filas = await q<{ id: string }>(`SELECT id FROM cuentas_tesoreria ORDER BY activa DESC, tipo, creada_en`);
      return { datos: await this.variasCuentas(q, filas.map((f) => f.id)) };
    });
  }

  async variasCuentas(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT ct.*, c.codigo, c.nombre AS cuenta_nombre,
              (SELECT count(*) FROM movimientos_banco mb WHERE mb.cuenta_tesoreria_id = ct.id AND mb.estado IN ('pendiente', 'propuesto')) AS pendientes,
              (SELECT COALESCE(sum(g.total), 0) FROM rendiciones r JOIN rendicion_gastos g ON g.rendicion_id = r.id
                WHERE r.cuenta_tesoreria_id = ct.id AND r.tipo = 'caja_chica' AND r.estado = 'rendida') AS sin_reponer,
              (SELECT count(*) FROM movimientos_banco mb WHERE mb.cuenta_tesoreria_id = ct.id) AS movimientos
         FROM cuentas_tesoreria ct JOIN cuentas c ON c.id = ct.cuenta_id WHERE ct.id = ANY($1::uuid[])`,
      [ids],
    );
    const saldos = await saldosContables(q, [...new Set(filas.map((f) => f.cuenta_id as string))]);
    const porId = new Map(filas.map((f) => [f.id as string, f]));
    const cartolas = new Map<string, number | null>();
    for (const f of filas) cartolas.set(f.id, Number(f.movimientos) ? await saldoCartola(q, f.id) : null);
    return ids
      .map((id) => porId.get(id))
      .filter((f): f is Record<string, any> => Boolean(f))
      .map((f) => {
        const saldoContable = saldos.get(f.cuenta_id) ?? 0;
        const montoFondo = Number(f.monto_fondo);
        return {
          id: f.id as string,
          tipo: f.tipo as string,
          nombre: f.nombre as string,
          banco: f.banco as string | null,
          numero: f.numero as string | null,
          cuenta: { id: f.cuenta_id as string, codigo: f.codigo as string, nombre: f.cuenta_nombre as string },
          sucursalId: f.sucursal_id as string | null,
          montoFondo,
          disponible: f.tipo === 'caja_chica' ? montoFondo - Number(f.sin_reponer) : saldoContable,
          saldoContable,
          saldoCartola: cartolas.get(f.id) ?? null,
          pendientes: Number(f.pendientes),
          activa: f.activa as boolean,
        };
      });
  }

  private async validarCuentaContable(q: Q, id: string) {
    const [c] = await q<{ imputable: boolean; activa: boolean; codigo: string }>(`SELECT imputable, activa, codigo FROM cuentas WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('La cuenta contable no existe');
    if (!c.imputable || !c.activa) throw new BadRequestException(`La cuenta ${c.codigo} no es imputable o está inactiva`);
  }

  crearCuenta(s: Sesion, d: z.infer<typeof CuentaTesoreriaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarCuentasTesoreria(q, s.tenantId);
      if (d.tipo !== 'caja_chica' && d.montoFondo) throw new BadRequestException('Solo una caja chica tiene monto de fondo');
      if (d.cuentaId) await this.validarCuentaContable(q, d.cuentaId);
      const cuentaId = d.cuentaId ?? (await cuentaContablePara(q, s.tenantId, d.tipo, d.nombre));
      const [c] = await q<{ id: string }>(
        `INSERT INTO cuentas_tesoreria (tenant_id, tipo, nombre, banco, numero, cuenta_id, sucursal_id, monto_fondo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.tenantId, d.tipo, d.nombre, d.banco, d.numero, cuentaId, d.sucursalId, d.montoFondo],
      );
      if (d.montoFondo > 0) await this.moverFondo(q, s, c.id, cuentaId, d.montoFondo, d.cuentaOrigenId, `Constitución del fondo de ${d.nombre}`);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cuenta_tesoreria', entidadId: c.id, accion: 'crear',
        cambios: { tipo: d.tipo, nombre: d.nombre, montoFondo: d.montoFondo }, ip: s.ip,
      });
      return (await this.variasCuentas(q, [c.id]))[0];
    });
  }

  actualizarCuenta(s: Sesion, id: string, d: z.infer<typeof ActualizarCuentaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<Record<string, any>>(`SELECT * FROM cuentas_tesoreria WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La cuenta de tesorería no existe');
      if (d.montoFondo !== undefined && antes.tipo !== 'caja_chica' && d.montoFondo !== 0) throw new BadRequestException('Solo una caja chica tiene monto de fondo');
      if (d.cuentaId && d.cuentaId !== antes.cuenta_id) {
        await this.validarCuentaContable(q, d.cuentaId);
        const [usada] = await q(`SELECT 1 FROM asiento_lineas WHERE cuenta_id = $1 LIMIT 1`, [antes.cuenta_id]);
        if (usada && antes.tipo === 'caja_chica') throw new ConflictException('La caja chica ya tiene movimientos: no se puede cambiar su cuenta contable');
      }
      const nuevo = {
        nombre: d.nombre ?? antes.nombre, banco: d.banco === undefined ? antes.banco : d.banco, numero: d.numero === undefined ? antes.numero : d.numero,
        cuenta_id: d.cuentaId ?? antes.cuenta_id, sucursal_id: d.sucursalId === undefined ? antes.sucursal_id : d.sucursalId,
        monto_fondo: d.montoFondo ?? Number(antes.monto_fondo), activa: d.activa ?? antes.activa,
      };
      await q(
        `UPDATE cuentas_tesoreria SET nombre = $2, banco = $3, numero = $4, cuenta_id = $5, sucursal_id = $6, monto_fondo = $7, activa = $8 WHERE id = $1`,
        [id, nuevo.nombre, nuevo.banco, nuevo.numero, nuevo.cuenta_id, nuevo.sucursal_id, nuevo.monto_fondo, nuevo.activa],
      );
      const diferencia = nuevo.monto_fondo - Number(antes.monto_fondo);
      if (diferencia !== 0) {
        await this.moverFondo(q, s, id, nuevo.cuenta_id, diferencia, d.cuentaOrigenId, diferencia > 0 ? `Aumento del fondo de ${nuevo.nombre}` : `Disminución del fondo de ${nuevo.nombre}`);
      }
      const cambios = this.auditoria.diferencias(
        { nombre: antes.nombre, banco: antes.banco, numero: antes.numero, cuentaId: antes.cuenta_id, sucursalId: antes.sucursal_id, montoFondo: Number(antes.monto_fondo), activa: antes.activa },
        { nombre: nuevo.nombre, banco: nuevo.banco, numero: nuevo.numero, cuentaId: nuevo.cuenta_id, sucursalId: nuevo.sucursal_id, montoFondo: nuevo.monto_fondo, activa: nuevo.activa },
      );
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cuenta_tesoreria', entidadId: id, accion: 'actualizar', cambios, ip: s.ip });
      }
      return (await this.variasCuentas(q, [id]))[0];
    });
  }

  /** Constitución, aumento (monto > 0) o disminución (monto < 0) del fondo de una caja chica contra un banco. */
  private async moverFondo(q: Q, s: Sesion, cajaId: string, cajaCuentaId: string, monto: number, origenId: string | undefined, glosa: string) {
    const banco = origenId ? await cuentaTesoreria(q, origenId, ['banco']) : await bancoPorDefecto(q, s.tenantId);
    const [t] = await q<{ id: string }>(
      `INSERT INTO traspasos_tesoreria (tenant_id, tipo, fecha, cuenta_debe_id, cuenta_haber_id, cuenta_tesoreria_id, monto, glosa, creado_por)
       VALUES ($1, 'fondo_caja_chica', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [s.tenantId, hoyEnChile(), monto > 0 ? cajaCuentaId : banco.cuenta_id, monto > 0 ? banco.cuenta_id : cajaCuentaId, banco.id, Math.abs(monto), glosa, s.usuarioId],
    );
    void cajaId;
    await contabilizar(q, s.tenantId, { tipo: 'traspaso', id: t.id }, s.usuarioId);
  }

  /* ------------------------------------------------------------------------------------------- movimientos */

  movimientos(s: Sesion, cuentaId: string, f: z.infer<typeof ListarMovimientosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await cuentaTesoreria(q, cuentaId);
      let cursorFecha: string | null = null;
      let cursorOrden: string | null = null;
      if (f.cursor) {
        const [fecha, orden] = f.cursor.split('|');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha ?? '') || !/^\d+$/.test(orden ?? '')) throw new BadRequestException('El cursor no es válido');
        cursorFecha = fecha;
        cursorOrden = orden;
      }
      const filas = await q<Record<string, any>>(
        `${SELECT_MOVIMIENTO}
          WHERE mb.cuenta_tesoreria_id = $1 AND ($2::text IS NULL OR mb.estado = $2) AND ($3::date IS NULL OR mb.fecha >= $3) AND ($4::date IS NULL OR mb.fecha <= $4)
            AND ($5::date IS NULL OR (mb.fecha, mb.orden) < ($5::date, $6::bigint))
          ORDER BY mb.fecha DESC, mb.orden DESC LIMIT $7`,
        [cuentaId, f.estado ?? null, f.desde ?? null, f.hasta ?? null, cursorFecha, cursorOrden, f.limite + 1],
      );
      const hayMas = filas.length > f.limite;
      const pagina = filas.slice(0, f.limite);
      const ultima = pagina[pagina.length - 1];
      return { datos: await movimientosCompletos(q, pagina), siguiente: hayMas && ultima ? `${ultima.fecha_texto}|${ultima.orden}` : null };
    });
  }

  /** Importa una cartola ya leída por el navegador (todas las celdas como texto) y corre el calce automático. */
  importarCartola(s: Sesion, cuentaId: string, d: z.infer<typeof CartolaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, cuentaId, ['banco', 'transbank', 'inversion', 'credito']);
      let resultado;
      try {
        resultado = parsearCartola(d.filas, { anio: Number(hoyEnChile().slice(0, 4)) });
      } catch (e) {
        throw new BadRequestException(e instanceof Error ? e.message : 'No se pudo leer la cartola');
      }
      const movs = resultado.movimientos;
      const hs = huellas(cuenta.id, movs);
      const pares = movs.map((m, i) => ({ m, huella: hs[i] }));
      // Las cartolas que vienen de la más nueva a la más antigua se guardan en orden cronológico.
      if (movs.length > 1 && movs[0].fecha > movs[movs.length - 1].fecha) pares.reverse();
      const [imp] = await q<{ id: string }>(
        `INSERT INTO importaciones_cartola (tenant_id, cuenta_tesoreria_id, nombre_archivo, formato, filas, nuevas, repetidas, importada_por)
         VALUES ($1,$2,$3,$4,$5,0,0,$6) RETURNING id`,
        [s.tenantId, cuenta.id, d.nombreArchivo, resultado.formato, movs.length, s.usuarioId],
      );
      let nuevas = 0;
      for (const { m, huella } of pares) {
        const filas = await q(
          `INSERT INTO movimientos_banco (tenant_id, cuenta_tesoreria_id, fecha, glosa, documento, monto, saldo, origen, huella, importacion_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'cartola',$8,$9) ON CONFLICT (tenant_id, cuenta_tesoreria_id, huella) DO NOTHING RETURNING id`,
          [s.tenantId, cuenta.id, m.fecha, m.glosa.slice(0, 300), m.documento?.slice(0, 60) ?? null, m.monto, m.saldo, huella, imp.id],
        );
        nuevas += filas.length;
      }
      const repetidas = movs.length - nuevas;
      await q(`UPDATE importaciones_cartola SET nuevas = $2, repetidas = $3 WHERE id = $1`, [imp.id, nuevas, repetidas]);
      const propuestas = await this.conciliacion.calzarEn(q, cuenta.id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cuenta_tesoreria', entidadId: cuenta.id, accion: 'importar_cartola',
        cambios: { archivo: d.nombreArchivo, formato: resultado.formato, filas: movs.length, nuevas, repetidas }, ip: s.ip,
      });
      return { formato: resultado.formato, filas: movs.length, nuevas, repetidas, ignoradas: resultado.ignoradas, importacionId: imp.id, propuestas };
    });
  }

  movimientoManual(s: Sesion, cuentaId: string, d: z.infer<typeof MovimientoManualSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, cuentaId);
      const huella = createHash('sha256').update(`manual|${randomUUID()}`).digest('hex');
      const [m] = await q<{ id: string }>(
        `INSERT INTO movimientos_banco (tenant_id, cuenta_tesoreria_id, fecha, glosa, documento, monto, origen, huella)
         VALUES ($1,$2,$3,$4,$5,$6,'manual',$7) RETURNING id`,
        [s.tenantId, cuenta.id, d.fecha, d.glosa, d.documento ?? null, d.monto, huella],
      );
      await this.conciliacion.calzarEn(q, cuenta.id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'movimiento_banco', entidadId: m.id, accion: 'crear', cambios: { fecha: d.fecha, monto: d.monto, glosa: d.glosa }, ip: s.ip,
      });
      return (await movimientosCompletos(q, await q(`${SELECT_MOVIMIENTO} WHERE mb.id = $1`, [m.id])))[0];
    });
  }

  /* ------------------------------------------------------------------------------------------- informe */

  /**
   * Informe de conciliación al día `hasta`: saldo según cartola, saldo contable, movimientos del banco sin conciliar,
   * partidas contables de la cuenta sin movimiento y la diferencia sin explicar (0 cuando todo cuadra).
   */
  informeConciliacion(s: Sesion, cuentaId: string, f: z.infer<typeof ConciliacionInformeSchema>) {
    const hasta = f.hasta ?? hoyEnChile();
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, cuentaId);
      const saldoSegunCartola = await saldoCartola(q, cuenta.id, hasta);
      const saldoContable = (await saldosContables(q, [cuenta.cuenta_id], hasta)).get(cuenta.cuenta_id) ?? 0;

      // Movimientos sin conciliar a esa fecha (los conciliados después de `hasta` también cuentan como no conciliados).
      const banco = await q<Record<string, any>>(
        `${SELECT_MOVIMIENTO}
          WHERE mb.cuenta_tesoreria_id = $1 AND mb.fecha <= $2
            AND NOT EXISTS (SELECT 1 FROM conciliaciones co WHERE co.movimiento_id = mb.id AND co.estado = 'confirmada')
          ORDER BY mb.fecha, mb.orden`,
        [cuenta.id, hasta],
      );
      const libro = await q<{ id: string; origen: string | null; origen_id: string | null; fecha: string; glosa: string; monto: string }>(
        `SELECT a.id, a.origen, a.origen_id, a.fecha::text AS fecha, a.glosa, sum(l.debe - l.haber) AS monto
           FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id
          WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'ifrs') AND a.vigente AND a.tipo <> 'reversa' AND a.fecha <= $2
            AND NOT EXISTS (
              SELECT 1 FROM conciliaciones co JOIN movimientos_banco mb ON mb.id = co.movimiento_id
               WHERE co.estado = 'confirmada' AND mb.fecha <= $2
                 AND (co.asiento_id = a.id OR (a.origen = 'conciliacion' AND a.origen_id = co.id::text) OR (co.referencia_tipo = a.origen AND co.referencia_id = a.origen_id)
                      OR (co.referencia_tipo = 'pago_proveedor' AND a.origen = 'pago_proveedor' AND co.referencia_id = a.origen_id)))
          GROUP BY a.id HAVING sum(l.debe - l.haber) <> 0
          ORDER BY a.fecha, a.numero`,
        [cuenta.cuenta_id, hasta],
      );
      const bancoNoConciliado = await movimientosCompletos(q, banco);
      const libroNoConciliado = libro.map((a) => ({ tipo: a.origen ?? 'asiento', id: a.origen_id ?? a.id, asientoId: a.id, fecha: a.fecha, monto: Number(a.monto), texto: a.glosa }));
      const sumaBanco = bancoNoConciliado.reduce((t, m) => t + m.monto, 0);
      const sumaLibro = libroNoConciliado.reduce((t, a) => t + a.monto, 0);
      return {
        hasta,
        saldoCartola: saldoSegunCartola,
        saldoContable,
        bancoNoConciliado,
        libroNoConciliado,
        diferencia: saldoSegunCartola - sumaBanco - (saldoContable - sumaLibro),
      };
    });
  }

  /* ------------------------------------------------------------------------------------------- flujo */

  /**
   * Flujo de caja proyectado por semanas: cobros esperados (lo vencido va a la primera semana), pagos a proveedores,
   * cuotas de créditos y vencimientos de inversiones. `crm` queda en 0 hasta el hito del CRM.
   */
  flujo(s: Sesion, f: z.infer<typeof FlujoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const { saldoInicial, dias } = await flujoDiario(q, s.tenantId, f.dias);
      const semanas: (Omit<DiaFlujo, 'fecha'> & { desde: string; hasta: string })[] = [];
      for (let i = 0; i < dias.length; i += 7) {
        const grupo = dias.slice(i, i + 7);
        const suma = (k: keyof Omit<DiaFlujo, 'fecha' | 'saldo'>) => grupo.reduce((t, d) => t + d[k], 0);
        semanas.push({
          desde: grupo[0].fecha, hasta: grupo[grupo.length - 1].fecha, cobros: suma('cobros'), vencidoPorCobrar: suma('vencidoPorCobrar'), pagos: suma('pagos'),
          cuotas: suma('cuotas'), inversiones: suma('inversiones'), crm: suma('crm'), neto: suma('neto'), saldo: grupo[grupo.length - 1].saldo,
        });
      }
      return { saldoInicial, semanas };
    });
  }
}

/** Un día del flujo de caja proyectado. */
export interface DiaFlujo {
  fecha: string;
  cobros: number;
  vencidoPorCobrar: number;
  pagos: number;
  cuotas: number;
  inversiones: number;
  crm: number;
  neto: number;
  /** Saldo proyectado al final del día. */
  saldo: number;
}

/**
 * Flujo de caja proyectado día a día, desde hoy y por `dias` días: el saldo contable de las cuentas de banco, caja chica e
 * inversión, más los cobros esperados (lo vencido va a hoy), menos los pagos a proveedores y las cuotas de créditos
 * (lo vencido también va a hoy), más los vencimientos de inversiones. Lo usan el flujo semanal de tesorería y el panel
 * del dueño (hito C5.3).
 */
export async function flujoDiario(q: Q, tenantId: string, dias: number): Promise<{ saldoInicial: number; dias: DiaFlujo[] }> {
  const hoy = hoyEnChile();
  const fin = sumarDias(hoy, dias - 1);
  await asegurarCuentasTesoreria(q, tenantId);
  const cuentas = await q<{ cuenta_id: string }>(`SELECT DISTINCT cuenta_id FROM cuentas_tesoreria WHERE activa AND tipo IN ('banco', 'caja_chica', 'inversion')`);
  const saldos = await saldosContables(q, cuentas.map((c) => c.cuenta_id));
  const saldoInicial = [...saldos.values()].reduce((t, v) => t + v, 0);

  const cobros = await q<{ fecha: string; monto: string }>(
    `SELECT vencimiento::text AS fecha, sum(saldo) AS monto FROM ventas
      WHERE condicion = 'credito' AND estado = 'pagada' AND estado_cobro = 'pendiente' AND saldo > 0 AND vencimiento <= $1 GROUP BY 1`,
    [fin],
  );
  const pagos = await q<{ fecha: string; monto: string }>(
    `WITH saldos AS (SELECT c.id, c.fecha_vencimiento, c.tipo, c.estado,
                            c.total - c.retencion
                            - COALESCE((SELECT sum(a.monto) FROM pago_aplicaciones a JOIN pagos_proveedores p ON p.id = a.pago_id
                                         WHERE a.compra_id = c.id AND p.estado = 'vigente'), 0)
                            - COALESCE((SELECT sum(n.total) FROM compras n WHERE n.referencia_id = c.id AND n.tipo = 'nota_credito' AND n.estado = 'aceptada'), 0) AS saldo
                       FROM compras c)
     SELECT fecha_vencimiento::text AS fecha, sum(saldo) AS monto FROM saldos
      WHERE tipo <> 'nota_credito' AND estado = 'aceptada' AND saldo > 0 AND fecha_vencimiento <= $1 GROUP BY 1`,
    [fin],
  );
  const cuotas = await q<{ fecha: string; monto: string }>(
    `SELECT cc.vencimiento::text AS fecha, sum(cc.cuota) AS monto FROM credito_cuotas cc JOIN creditos_bancarios cb ON cb.id = cc.credito_id
      WHERE cb.estado = 'vigente' AND cc.pagada_en IS NULL AND cc.vencimiento <= $1 GROUP BY 1`,
    [fin],
  );
  const inversiones = await q<{ fecha: string; monto: string }>(
    `SELECT fecha_vencimiento::text AS fecha, sum(monto_al_vencer) AS monto FROM inversiones
      WHERE estado = 'vigente' AND fecha_vencimiento IS NOT NULL AND fecha_vencimiento <= $1 GROUP BY 1`,
    [fin],
  );
  const lista: DiaFlujo[] = [];
  for (let fecha = hoy; fecha <= fin; fecha = sumarDias(fecha, 1)) {
    lista.push({ fecha, cobros: 0, vencidoPorCobrar: 0, pagos: 0, cuotas: 0, inversiones: 0, crm: 0, neto: 0, saldo: 0 });
  }
  const dia = (fecha: string) => lista[Math.max(0, Math.min(lista.length - 1, diasEntre(hoy, fecha)))];
  for (const c of cobros) {
    if (c.fecha < hoy) lista[0].vencidoPorCobrar += Number(c.monto);
    else dia(c.fecha).cobros += Number(c.monto);
  }
  for (const p of pagos) dia(p.fecha).pagos += Number(p.monto);
  for (const c of cuotas) dia(c.fecha).cuotas += Number(c.monto);
  for (const i of inversiones) dia(i.fecha).inversiones += Number(i.monto);
  let saldo = saldoInicial;
  for (const d of lista) {
    d.neto = d.cobros + d.vencidoPorCobrar + d.inversiones + d.crm - d.pagos - d.cuotas;
    saldo += d.neto;
    d.saldo = saldo;
  }
  return { saldoInicial, dias: lista };
}
