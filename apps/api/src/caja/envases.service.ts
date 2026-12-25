import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { redondearEfectivo } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { exigirPermiso } from '../autorizaciones/exigir';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { contabilizar } from '../contabilidad/automaticos';
import { devueltoHoy, exigirAcceso } from './devoluciones.service';
import { buscarEnvases, Garantia, guardarGarantias, recibeEnvases, totalGarantias } from './envases';

export const DevolverEnvasesSchema = z.object({
  /** UUID del POS: reintentar no devuelve dos veces. */
  id: z.string().uuid(),
  /** Caja de donde sale el efectivo; debe tener un turno abierto. */
  cajaId: z.string().uuid(),
  lineas: z.array(z.object({ productoId: z.string().uuid(), cantidad: z.number().int().positive().max(10_000) })).min(1).max(50),
});

@Injectable()
export class EnvasesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * El cliente trae envases y recibe su garantía en efectivo, al precio de hoy y sin buscar la venta: puede venir sin el
   * comprobante. Pide la misma autorización que una devolución y suma a su mismo límite del día.
   */
  devolver(s: Sesion, d: z.infer<typeof DevolverEnvasesSchema>) {
    exigirAcceso(s);
    return this.db.tx(s.tenantId, async (q) => {
      const [repetida] = await q(`SELECT 1 FROM garantias_envases WHERE id = $1`, [d.id]);
      if (repetida) return this.obtenerEn(q, d.id);
      if (!(await recibeEnvases(q, s.tenantId))) throw new ConflictException('Los envases se venden como un producto: devuélvelos desde su venta');
      if (new Set(d.lineas.map((l) => l.productoId)).size < d.lineas.length) throw new BadRequestException('Hay envases repetidos');
      const envases = new Map((await buscarEnvases(q, d.lineas.map((l) => l.productoId))).map((e) => [e.id, e]));
      const lineas = d.lineas.map((l): Garantia => {
        const e = envases.get(l.productoId);
        if (!e) throw new BadRequestException('Uno de los productos no es un envase retornable');
        return { productoId: e.id, descripcion: e.nombre, cantidad: l.cantidad, precio: Number(e.precio) };
      });
      const total = totalGarantias(lineas);
      // FOR SHARE: no deja cerrar el turno hasta que la devolución termine.
      const [turno] = await q<{ id: string; sucursal_id: string }>(
        `SELECT t.id, c.sucursal_id FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.caja_id = $1 AND t.estado = 'abierto' FOR SHARE OF t`,
        [d.cajaId],
      );
      if (!turno) throw new ConflictException('La caja no tiene un turno abierto para devolver el efectivo');
      const [regla] = await q<{ limite: string }>(`SELECT devolucion_sin_autorizacion AS limite FROM tenants WHERE id = $1`, [s.tenantId]);
      const autorizadoPor = await exigirPermiso(q, s, 'devoluciones.crear', {
        valor: total, referencia: d.id, mensaje: 'Este monto a devolver debe autorizarlo un encargado',
        libre: { limite: Number(regla.limite), por: 'en el día', usado: () => devueltoHoy(q, s) },
      });
      await guardarGarantias(q, { id: d.id, tenantId: s.tenantId, tipo: 'devolucion', sucursalId: turno.sucursal_id, ventaId: null, turnoId: turno.id, usuarioId: s.usuarioId, autorizadoPor, motivo: 'Envases devueltos por un cliente' }, lineas);
      if (redondearEfectivo(total) > 0) {
        await q(`INSERT INTO movimientos_caja (tenant_id, turno_id, tipo, monto, motivo, usuario_id, garantia_id) VALUES ($1,$2,'retiro',$3,'Garantía de envases devuelta',$4,$5)`, [
          s.tenantId, turno.id, redondearEfectivo(total), s.usuarioId, d.id,
        ]);
      }
      await contabilizar(q, s.tenantId, { tipo: 'garantia_devuelta', id: d.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'garantia_envase', entidadId: d.id, accion: 'devolver',
        cambios: { total, lineas: lineas.map((l) => ({ envase: l.descripcion, cantidad: l.cantidad })), ...(autorizadoPor ? { autorizadoPor } : {}) }, ip: s.ip,
      });
      return this.obtenerEn(q, d.id);
    });
  }

  private async obtenerEn(q: Q, id: string) {
    const [g] = await q<{ tipo: string; total: string }>(`SELECT tipo, total FROM garantias_envases WHERE id = $1`, [id]);
    if (g?.tipo !== 'devolucion') throw new NotFoundException('La devolución de envases no existe');
    return { id, total: Number(g.total), efectivoDevuelto: redondearEfectivo(Number(g.total)) };
  }

  /** Garantías cobradas y devueltas de cada envase, y lo que aún tienen los clientes. */
  pendientes(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string; nombre: string; cobrados: string; devueltos: string; monto: string }>(
        `SELECT p.id, p.nombre, COALESCE(sum(l.cantidad) FILTER (WHERE g.tipo = 'cobro'), 0) AS cobrados, COALESCE(sum(l.cantidad) FILTER (WHERE g.tipo = 'devolucion'), 0) AS devueltos,
                sum(CASE g.tipo WHEN 'cobro' THEN l.total ELSE -l.total END) AS monto
           FROM garantia_envase_lineas l JOIN garantias_envases g ON g.id = l.garantia_id JOIN productos p ON p.id = l.producto_id
          GROUP BY p.id, p.nombre ORDER BY p.nombre`,
      );
      const datos = filas.map((f) => ({
        productoId: f.id, nombre: f.nombre, cobrados: Number(f.cobrados), devueltos: Number(f.devueltos), pendientes: Number(f.cobrados) - Number(f.devueltos), monto: Number(f.monto),
      }));
      return { datos, monto: datos.reduce((t, x) => t + x.monto, 0) };
    });
  }
}
