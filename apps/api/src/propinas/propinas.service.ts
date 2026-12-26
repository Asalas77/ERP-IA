import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { calcularEsperado } from '../caja/turnos.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';

export const ReporteSchema = z.object({ sucursalId: z.string().uuid() });
export const ConfiguracionPropinasSchema = z.object({ reparto: z.enum(['por_persona', 'en_partes']) });
export const EntregarSchema = z
  .object({
    /** Lo genera la web: repetir el envío no entrega dos veces. */
    id: z.string().uuid(),
    sucursalId: z.string().uuid(),
    medio: z.enum(['efectivo', 'transferencia']),
    /** Turno abierto de donde sale el efectivo. */
    turnoId: z.string().uuid().optional(),
    /** Banco desde donde se transfiere; sin él, el principal. */
    cuentaTesoreriaId: z.string().uuid().optional(),
    lineas: z
      .array(z.object({ usuarioId: z.string().uuid().optional(), nombre: z.string().trim().min(1).max(80).optional(), monto: z.number().int().positive().max(100_000_000) }))
      .min(1)
      .max(100),
  })
  .refine((d) => d.medio !== 'efectivo' || d.turnoId, { message: 'Elige la caja de donde sale el efectivo', path: ['turnoId'] })
  .refine((d) => d.lineas.every((l) => l.usuarioId || l.nombre), { message: 'Falta a quién se le entrega', path: ['lineas'] });
export const AnularEntregaSchema = z.object({ motivo: z.string().trim().min(3).max(200) });

type Reparto = z.infer<typeof ConfiguracionPropinasSchema>['reparto'];

/** Propinas que cuentan: las de ventas vigentes, desde el día en que la empresa empezó a repartirlas con la app. */
const COBRADAS = `FROM ventas v WHERE v.propina > 0 AND v.estado = 'pagada' AND ($1::uuid IS NULL OR v.sucursal_id = $1)
   AND ($2::date IS NULL OR (v.creada_en AT TIME ZONE 'America/Santiago')::date >= $2)`;

/**
 * Reparto de propinas. Son del personal: la caja las cobra aparte de la venta y aquí se ve cuánto le toca a cada uno y se
 * anota lo que se le entrega. Cada propina es de quien atendió la mesa o, en el mostrador, de quien vendió.
 */
@Injectable()
export class PropinasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  reporte(s: Sesion, sucursalId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await configuracion(q);
      const saldos = await this.saldos(q, sucursalId, c.desde);
      const turnos = await q<{ id: string; caja: string }>(
        `SELECT t.id, c.nombre AS caja FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.estado = 'abierto' AND c.sucursal_id = $1 ORDER BY c.nombre`,
        [sucursalId],
      );
      const entregas = await q<Record<string, any>>(
        `SELECT e.id, e.medio, e.total, e.estado, e.motivo_anulacion, e.creada_en, u.nombre AS entregada_por, ca.nombre AS caja, ct.nombre AS banco,
                (SELECT json_agg(json_build_object('nombre', l.nombre, 'monto', l.monto) ORDER BY l.nombre) FROM propinas_entrega_lineas l WHERE l.entrega_id = e.id) AS lineas
           FROM propinas_entregas e JOIN usuarios u ON u.id = e.entregada_por LEFT JOIN turnos_caja t ON t.id = e.turno_id LEFT JOIN cajas ca ON ca.id = t.caja_id
           LEFT JOIN cuentas_tesoreria ct ON ct.id = e.cuenta_tesoreria_id
          WHERE e.sucursal_id = $1 ORDER BY e.creada_en DESC LIMIT 50`,
        [sucursalId],
      );
      return {
        ...c, ...saldos, turnos,
        entregas: entregas.map((e) => ({
          id: e.id, medio: e.medio, total: Number(e.total), anulada: e.estado === 'anulada', motivo: e.motivo_anulacion, creadaEn: e.creada_en, entregadaPor: e.entregada_por,
          de: e.caja ?? e.banco, lineas: e.lineas.map((l: { nombre: string; monto: number }) => ({ nombre: l.nombre, monto: Number(l.monto) })),
        })),
      };
    });
  }

  /** Lo de quien pregunta, en todas las sucursales. En un fondo común no hay un monto propio hasta que se reparte. */
  mias(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await configuracion(q);
      const [f] = await q<{ hoy: string; total: string }>(
        `SELECT COALESCE(sum(v.propina), 0) AS total,
                COALESCE(sum(v.propina) FILTER (WHERE (v.creada_en AT TIME ZONE 'America/Santiago')::date = (now() AT TIME ZONE 'America/Santiago')::date), 0) AS hoy
           ${COBRADAS} AND COALESCE(v.mozo_id, v.vendedor_id) = $3`,
        [null, c.desde, s.usuarioId],
      );
      const [e] = await q<{ total: string }>(
        `SELECT COALESCE(sum(l.monto), 0) AS total FROM propinas_entrega_lineas l JOIN propinas_entregas e ON e.id = l.entrega_id WHERE e.estado = 'vigente' AND l.usuario_id = $1`,
        [s.usuarioId],
      );
      return { reparto: c.reparto, hoy: Number(f.hoy), pendiente: c.reparto === 'por_persona' ? Math.max(0, Number(f.total) - Number(e.total)) : null };
    });
  }

  configurar(s: Sesion, reparto: Reparto) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(`INSERT INTO propinas_configuracion (tenant_id, reparto) VALUES ($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET reparto = EXCLUDED.reparto`, [s.tenantId, reparto]);
      await this.auditar(q, s, null, 'configurar', { reparto });
      return configuracion(q);
    });
  }

  async entregar(s: Sesion, d: z.infer<typeof EntregarSchema>) {
    await this.db.tx(s.tenantId, async (q) => {
      // De a una por empresa: dos entregas a la vez no pueden gastar el mismo saldo.
      await q(`SELECT pg_advisory_xact_lock(hashtext('propinas:' || $1::text))`, [s.tenantId]);
      const [repetida] = await q(`SELECT 1 FROM propinas_entregas WHERE id = $1`, [d.id]);
      if (repetida) return;
      const total = d.lineas.reduce((t, l) => t + l.monto, 0);
      const c = await configuracion(q);
      const { pendiente, personas } = await this.saldos(q, d.sucursalId, c.desde);
      if (total > pendiente) throw new ConflictException(`Quedan ${pesos(pendiente)} de propinas por entregar en esta sucursal, y esta entrega suma ${pesos(total)}`);
      const ids = d.lineas.flatMap((l) => l.usuarioId ?? []);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay una persona repetida');
      const lineas = d.lineas.map((l) => {
        if (!l.usuarioId) {
          if (c.reparto === 'por_persona') throw new BadRequestException('Cada propina es de quien atendió: para incluir a otras personas, cambia el reparto a un fondo común');
          return { usuarioId: null, nombre: l.nombre!, monto: l.monto };
        }
        const p = personas.find((x) => x.id === l.usuarioId);
        if (!p) throw new BadRequestException('Una de las personas no es de esta empresa');
        if (c.reparto === 'por_persona' && l.monto > p.pendiente) throw new ConflictException(`A ${p.nombre} le quedan ${pesos(Math.max(0, p.pendiente))} por recibir`);
        return { usuarioId: p.id, nombre: p.nombre, monto: l.monto };
      });

      let cuentaId: string | null = null;
      if (d.medio === 'efectivo') {
        if (d.lineas.some((l) => l.monto % 10)) throw new BadRequestException('En efectivo, los montos deben terminar en 0');
        // El cierre del turno toma el mismo bloqueo: o la entrega entra en su cuadre, o ya no hay turno.
        const [turno] = await q<{ id: string; fondo_inicial: string }>(
          `SELECT t.id, t.fondo_inicial FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.id = $1 AND t.estado = 'abierto' AND c.sucursal_id = $2 FOR UPDATE OF t`,
          [d.turnoId, d.sucursalId],
        );
        if (!turno) throw new ConflictException('Esa caja ya no tiene un turno abierto');
        if (total > (await calcularEsperado(q, turno)).esperado.efectivo) throw new BadRequestException('No hay tanto efectivo en la caja: entrega una parte por transferencia');
      } else {
        cuentaId = (await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId)).id;
      }

      await q(`INSERT INTO propinas_entregas (id, tenant_id, sucursal_id, medio, turno_id, cuenta_tesoreria_id, total, entregada_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
        d.id, s.tenantId, d.sucursalId, d.medio, d.medio === 'efectivo' ? d.turnoId : null, cuentaId, total, s.usuarioId,
      ]);
      for (const l of lineas) await q(`INSERT INTO propinas_entrega_lineas (tenant_id, entrega_id, usuario_id, nombre, monto) VALUES ($1,$2,$3,$4,$5)`, [s.tenantId, d.id, l.usuarioId, l.nombre, l.monto]);
      if (d.medio === 'efectivo') {
        await q(`INSERT INTO movimientos_caja (tenant_id, turno_id, tipo, monto, motivo, usuario_id, propina_id) VALUES ($1,$2,'retiro',$3,'Entrega de propinas',$4,$5)`, [s.tenantId, d.turnoId, total, s.usuarioId, d.id]);
      }
      await contabilizar(q, s.tenantId, { tipo: 'propina_entregada', id: d.id }, s.usuarioId);
      await this.auditar(q, s, d.id, 'entregar', { medio: d.medio, total, lineas: lineas.map((l) => ({ nombre: l.nombre, monto: l.monto })) });
    });
    return this.reporte(s, d.sucursalId);
  }

  /** Deja sin efecto una entrega anotada por error. La de efectivo, solo mientras siga abierto el turno del que salió. */
  async anular(s: Sesion, id: string, motivo: string) {
    const sucursalId = await this.db.tx(s.tenantId, async (q) => {
      const [e] = await q<{ sucursal_id: string; medio: string; turno_id: string | null; total: string; estado: string }>(`SELECT * FROM propinas_entregas WHERE id = $1 FOR UPDATE`, [id]);
      if (!e) throw new NotFoundException('La entrega no existe');
      if (e.estado === 'anulada') throw new ConflictException('La entrega ya está anulada');
      if (e.medio === 'efectivo') {
        const [turno] = await q(`SELECT 1 FROM turnos_caja WHERE id = $1 AND estado = 'abierto' FOR UPDATE`, [e.turno_id]);
        if (!turno) throw new ConflictException('El turno de esa entrega ya se cerró con ese efectivo descontado: no se puede anular');
        await q(`INSERT INTO movimientos_caja (tenant_id, turno_id, tipo, monto, motivo, usuario_id, propina_id) VALUES ($1,$2,'ingreso',$3,'Anulación de una entrega de propinas',$4,$5)`, [s.tenantId, e.turno_id, e.total, s.usuarioId, id]);
      } else {
        const lineas = await q<{ id: string }>(`SELECT id FROM propinas_entrega_lineas WHERE entrega_id = $1`, [id]);
        const [conciliada] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'propina' AND referencia_id = ANY($1::text[]) AND estado = 'confirmada'`, [lineas.map((l) => l.id)]);
        if (conciliada) throw new ConflictException('Una de sus transferencias ya está conciliada con el banco: deshaz la conciliación primero');
        for (const l of lineas) await descartarPropuestas(q, 'propina', l.id);
      }
      await q(`UPDATE propinas_entregas SET estado = 'anulada', motivo_anulacion = $2 WHERE id = $1`, [id, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'propina_entregada', id }, { glosa: `Anulación de una entrega de propinas: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditar(q, s, id, 'anular', { motivo, total: Number(e.total) });
      return e.sucursal_id;
    });
    return this.reporte(s, sucursalId);
  }

  /** Cobrado, entregado y pendiente de la sucursal y de cada persona del equipo. */
  private async saldos(q: Q, sucursalId: string, desde: string | null) {
    const cobradas = await q<{ id: string; total: string; ventas: number }>(`SELECT COALESCE(v.mozo_id, v.vendedor_id) AS id, sum(v.propina) AS total, count(*)::int AS ventas ${COBRADAS} GROUP BY 1`, [sucursalId, desde]);
    const entregadas = await q<{ id: string | null; total: string }>(
      `SELECT l.usuario_id AS id, sum(l.monto) AS total FROM propinas_entrega_lineas l JOIN propinas_entregas e ON e.id = l.entrega_id WHERE e.estado = 'vigente' AND e.sucursal_id = $1 GROUP BY 1`,
      [sucursalId],
    );
    // El equipo de hoy, y quien ya no está pero tiene propinas: se le deben igual.
    const equipo = await q<{ id: string; nombre: string; activa: boolean }>(`SELECT u.id, u.nombre, m.activa FROM membresias m JOIN usuarios u ON u.id = m.usuario_id WHERE m.tenant_id = current_setting('app.tenant_id')::uuid ORDER BY lower(u.nombre)`);
    const personas = equipo
      .map((u) => {
        const suya = cobradas.find((x) => x.id === u.id);
        const cobrado = Number(suya?.total ?? 0);
        const entregado = Number(entregadas.find((x) => x.id === u.id)?.total ?? 0);
        return { id: u.id, nombre: u.nombre, activa: u.activa, ventas: suya?.ventas ?? 0, cobrado, entregado, pendiente: cobrado - entregado };
      })
      .filter((p) => p.activa || p.cobrado || p.entregado);
    const cobrado = cobradas.reduce((t, x) => t + Number(x.total), 0);
    const entregado = entregadas.reduce((t, x) => t + Number(x.total), 0);
    return { cobrado, entregado, pendiente: cobrado - entregado, personas };
  }

  private auditar(q: Q, s: Sesion, entidadId: string | null, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'propina', entidadId, accion, cambios, ip: s.ip });
  }
}

async function configuracion(q: Q): Promise<{ reparto: Reparto; desde: string | null }> {
  const [c] = await q<{ reparto: Reparto; desde: string | null }>(`SELECT reparto, desde::text AS desde FROM propinas_configuracion`);
  return c ?? { reparto: 'por_persona', desde: null };
}
