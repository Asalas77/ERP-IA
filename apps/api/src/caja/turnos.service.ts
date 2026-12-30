import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MEDIOS_PAGO, MedioPago } from '@erpia/dominio';
import { z } from 'zod';
import { exigirPermiso } from '../autorizaciones/exigir';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { contabilizar } from '../contabilidad/automaticos';
import { garantiasActivas, recibeEnvases } from './envases';
import { anotarEvento } from '../integracion/anotar';
import { tienePermiso } from '../permisos/catalogo';

const Monto = z.number().int().min(0).max(1_000_000_000);

export const AbrirTurnoSchema = z.object({ fondoInicial: Monto });
export const MovimientoCajaSchema = z.object({
  tipo: z.enum(['ingreso', 'retiro']),
  monto: Monto.refine((m) => m > 0, 'Debe ser mayor que cero'),
  motivo: z.string().trim().min(2).max(200),
});
export const CerrarTurnoSchema = z.object({
  declarado: z.object({ efectivo: Monto, debito: Monto, credito: Monto, transferencia: Monto }),
});

interface FilaTurno {
  id: string;
  caja_id: string;
  estado: 'abierto' | 'cerrado';
  fondo_inicial: string;
  abierto_por: string;
  abierto_en: Date;
  cerrado_por: string | null;
  cerrado_en: Date | null;
  declarado: Record<MedioPago, number> | null;
  esperado: Record<MedioPago, number> | null;
  diferencia: string | null;
}

const MEDIOS = MEDIOS_PAGO.map((m) => m.codigo);

/** Lo que el sistema espera en la caja: fondo + efectivo cobrado + ingresos - retiros, y lo cobrado con cada medio. */
export async function calcularEsperado(q: Q, turno: Pick<FilaTurno, 'id' | 'fondo_inicial'>) {
  const porMedio = await q<{ medio: MedioPago; total: string }>(
    `SELECT p.medio, sum(p.monto) AS total FROM pagos p JOIN ventas v ON v.id = p.venta_id
      WHERE v.turno_id = $1 AND v.estado = 'pagada' GROUP BY p.medio`,
    [turno.id],
  );
  const [mov] = await q<{ ingresos: string; retiros: string }>(
    `SELECT COALESCE(sum(monto) FILTER (WHERE tipo = 'ingreso'), 0) AS ingresos,
            COALESCE(sum(monto) FILTER (WHERE tipo = 'retiro'), 0) AS retiros
       FROM movimientos_caja WHERE turno_id = $1`,
    [turno.id],
  );
  const [ventas] = await q<{ cantidad: number; total: string; redondeo: string; propinas: string; garantias: string }>(
    `SELECT count(*)::int AS cantidad, COALESCE(sum(total), 0) AS total, COALESCE(sum(redondeo), 0) AS redondeo, COALESCE(sum(propina), 0) AS propinas, COALESCE(sum(garantias), 0) AS garantias
       FROM ventas WHERE turno_id = $1 AND estado = 'pagada'`,
    [turno.id],
  );
  const cobrado = Object.fromEntries(MEDIOS.map((m) => [m, Number(porMedio.find((x) => x.medio === m)?.total ?? 0)])) as Record<MedioPago, number>;
  const esperado = { ...cobrado, efectivo: Number(turno.fondo_inicial) + cobrado.efectivo + Number(mov.ingresos) - Number(mov.retiros) };
  return {
    esperado,
    ingresos: Number(mov.ingresos),
    retiros: Number(mov.retiros),
    ventas: { cantidad: ventas.cantidad, total: Number(ventas.total), redondeo: Number(ventas.redondeo) },
    /** Ya están en los pagos (y en el efectivo esperado), pero no en el total vendido: son del personal. */
    propinas: Number(ventas.propinas),
    /** Garantías de envases cobradas: tampoco son venta, se le deben al cliente. */
    garantias: Number(ventas.garantias),
  };
}

@Injectable()
export class TurnosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** La caja y su turno abierto. En el cierre ciego, el cajero no ve cuánto efectivo espera el sistema. */
  actual(s: Sesion, cajaId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [caja] = await q<{ id: string; nombre: string; modo_pos: string; activa: boolean; sin_conexion: boolean; serie_pedido: string | null; sucursal_id: string; sucursal: string }>(
        `SELECT c.id, c.nombre, c.modo_pos, c.activa, c.sin_conexion, c.serie_pedido, c.sucursal_id, su.nombre AS sucursal
           FROM cajas c JOIN sucursales su ON su.id = c.sucursal_id WHERE c.id = $1`,
        [cajaId],
      );
      if (!caja) throw new NotFoundException('La caja no existe');
      const [turno] = await q<FilaTurno & { abierto_por_nombre: string }>(
        `SELECT t.*, u.nombre AS abierto_por_nombre FROM turnos_caja t JOIN usuarios u ON u.id = t.abierto_por
          WHERE t.caja_id = $1 AND t.estado = 'abierto'`,
        [cajaId],
      );
      const [empresa] = await q<{ tope_descuento: string; formato_balanza: string }>(`SELECT tope_descuento, formato_balanza FROM tenants WHERE id = $1`, [s.tenantId]);
      let resumen = null;
      if (turno) {
        const calculo = await calcularEsperado(q, turno);
        const movimientos = await q<{ tipo: string; monto: string; motivo: string; creado_en: Date }>(
          `SELECT tipo, monto, motivo, creado_en FROM movimientos_caja WHERE turno_id = $1 ORDER BY id`,
          [turno.id],
        );
        resumen = {
          id: turno.id,
          abiertoEn: turno.abierto_en,
          abiertoPor: turno.abierto_por_nombre,
          fondoInicial: Number(turno.fondo_inicial),
          ventas: calculo.ventas.cantidad,
          movimientos: movimientos.map((m) => ({ tipo: m.tipo, monto: Number(m.monto), motivo: m.motivo, creadoEn: m.creado_en })),
          ...(tienePermiso(s, 'reportes.ver') ? { esperado: calculo.esperado, totalVendido: calculo.ventas.total } : {}),
        };
      }
      return {
        caja: { id: caja.id, nombre: caja.nombre, modoPos: caja.modo_pos, activa: caja.activa, sinConexion: caja.sin_conexion, seriePedido: caja.serie_pedido, sucursal: { id: caja.sucursal_id, nombre: caja.sucursal } },
        configuracion: { topeDescuento: Number(empresa.tope_descuento), formatoBalanza: empresa.formato_balanza, garantiaEnvases: await garantiasActivas(q, s.tenantId), recibeEnvases: await recibeEnvases(q, s.tenantId) },
        turno: resumen,
      };
    });
  }

  abrir(s: Sesion, cajaId: string, d: z.infer<typeof AbrirTurnoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [caja] = await q<{ activa: boolean; sucursal_activa: boolean }>(
        `SELECT c.activa, su.activa AS sucursal_activa FROM cajas c JOIN sucursales su ON su.id = c.sucursal_id WHERE c.id = $1`,
        [cajaId],
      );
      if (!caja) throw new NotFoundException('La caja no existe');
      if (!caja.activa || !caja.sucursal_activa) throw new BadRequestException('La caja o su sucursal están inactivas');
      const [abierto] = await q(`SELECT 1 FROM turnos_caja WHERE caja_id = $1 AND estado = 'abierto'`, [cajaId]);
      if (abierto) throw new ConflictException('La caja ya tiene un turno abierto');
      const [turno] = await q<{ id: string }>(
        `INSERT INTO turnos_caja (tenant_id, caja_id, fondo_inicial, abierto_por) VALUES ($1,$2,$3,$4) RETURNING id`,
        [s.tenantId, cajaId, d.fondoInicial, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'turno', entidadId: turno.id, accion: 'abrir', cambios: { cajaId, fondoInicial: d.fondoInicial }, ip: s.ip });
      return { id: turno.id };
    });
  }

  movimiento(s: Sesion, turnoId: string, d: z.infer<typeof MovimientoCajaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const turno = await this.turnoAbierto(q, turnoId);
      let autorizadoPor: string | null = null;
      if (d.tipo === 'retiro') {
        const [regla] = await q<{ limite: string }>(`SELECT retiro_sin_autorizacion AS limite FROM tenants WHERE id = $1`, [s.tenantId]);
        autorizadoPor = await exigirPermiso(q, s, 'caja.retirar', {
          valor: d.monto, referencia: turnoId, mensaje: 'Este retiro debe autorizarlo un encargado',
          // El turno está bloqueado: dos retiros a la vez no pueden usar el mismo monto libre.
          libre: {
            limite: Number(regla.limite), por: 'en el turno',
            usado: async () => {
              const [r] = await q<{ total: string }>(
                `SELECT COALESCE(sum(monto), 0) AS total FROM movimientos_caja
                  WHERE turno_id = $1 AND usuario_id = $2 AND tipo = 'retiro' AND devolucion_id IS NULL AND garantia_id IS NULL AND propina_id IS NULL AND autorizado_por IS NULL`,
                [turnoId, s.usuarioId],
              );
              return Number(r.total);
            },
          },
        });
        const { esperado } = await calcularEsperado(q, turno);
        if (d.monto > esperado.efectivo) throw new BadRequestException('No hay tanto efectivo en la caja');
      }
      const [movimiento] = await q<{ id: string }>(
        `INSERT INTO movimientos_caja (tenant_id, turno_id, tipo, monto, motivo, usuario_id, autorizado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [s.tenantId, turnoId, d.tipo, d.monto, d.motivo, s.usuarioId, autorizadoPor],
      );
      await contabilizar(q, s.tenantId, { tipo: 'movimiento_caja', id: String(movimiento.id) }, s.usuarioId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'turno', entidadId: turnoId, accion: d.tipo, cambios: { ...d, ...(autorizadoPor ? { autorizadoPor } : {}) }, ip: s.ip });
      return { ok: true };
    });
  }

  /** Cierre ciego: el cajero declara lo que contó y recién entonces ve lo esperado y la diferencia. */
  cerrar(s: Sesion, turnoId: string, d: z.infer<typeof CerrarTurnoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const turno = await this.turnoAbierto(q, turnoId);
      const [{ sinFolio }] = await q<{ sinFolio: number }>(
        `SELECT count(*)::int AS "sinFolio" FROM documentos d JOIN ventas v ON v.id = d.venta_id WHERE v.turno_id = $1 AND d.estado = 'por_emitir'`,
        [turnoId],
      );
      if (sinFolio > 0) {
        throw new ConflictException(`Hay ${sinFolio} documento(s) del turno sin folio. Reintenta la emisión en Documentos antes de cerrar.`);
      }
      const { esperado } = await calcularEsperado(q, turno);
      const diferencia = MEDIOS.reduce((t, m) => t + d.declarado[m] - esperado[m], 0);
      await q(
        `UPDATE turnos_caja SET estado = 'cerrado', cerrado_por = $2, cerrado_en = now(), declarado = $3, esperado = $4, diferencia = $5 WHERE id = $1`,
        [turnoId, s.usuarioId, JSON.stringify(d.declarado), JSON.stringify(esperado), diferencia],
      );
      anotarEvento(q, 'turno.cerrado', turnoId);
      // Un asiento resumido con las boletas del turno, su costo y la diferencia de caja.
      await contabilizar(q, s.tenantId, { tipo: 'turno', id: turnoId }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'turno', entidadId: turnoId, accion: 'cerrar', cambios: { declarado: d.declarado, esperado, diferencia }, ip: s.ip,
      });
      return this.informeEn(q, turnoId);
    });
  }

  informe(s: Sesion, turnoId: string) {
    return this.db.tx(s.tenantId, (q) => this.informeEn(q, turnoId));
  }

  private async informeEn(q: Q, turnoId: string) {
    const [t] = await q<FilaTurno & { caja: string; sucursal: string; abre: string; cierra: string | null }>(
      `SELECT t.*, c.nombre AS caja, su.nombre AS sucursal, ua.nombre AS abre, uc.nombre AS cierra
         FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id JOIN sucursales su ON su.id = c.sucursal_id
         JOIN usuarios ua ON ua.id = t.abierto_por LEFT JOIN usuarios uc ON uc.id = t.cerrado_por
        WHERE t.id = $1`,
      [turnoId],
    );
    if (!t) throw new NotFoundException('El turno no existe');
    const calculo = await calcularEsperado(q, t);
    const esperado = t.esperado ?? calculo.esperado;
    return {
      id: t.id,
      estado: t.estado,
      caja: t.caja,
      sucursal: t.sucursal,
      abiertoPor: t.abre,
      abiertoEn: t.abierto_en,
      cerradoPor: t.cierra,
      cerradoEn: t.cerrado_en,
      fondoInicial: Number(t.fondo_inicial),
      ventas: calculo.ventas,
      propinas: calculo.propinas,
      garantias: calculo.garantias,
      ingresos: calculo.ingresos,
      retiros: calculo.retiros,
      porMedio: MEDIOS.map((m) => ({
        medio: m,
        esperado: esperado[m],
        declarado: t.declarado ? t.declarado[m] : null,
        diferencia: t.declarado ? t.declarado[m] - esperado[m] : null,
      })),
      diferencia: t.diferencia === null ? null : Number(t.diferencia),
    };
  }

  private async turnoAbierto(q: Q, turnoId: string): Promise<FilaTurno> {
    const [turno] = await q<FilaTurno>(`SELECT * FROM turnos_caja WHERE id = $1 FOR UPDATE`, [turnoId]);
    if (!turno) throw new NotFoundException('El turno no existe');
    if (turno.estado !== 'abierto') throw new ConflictException('El turno ya está cerrado');
    return turno;
  }
}
