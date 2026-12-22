import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { finDeMes } from '../activos/depreciacion';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { periodoCerrado } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import {
  asientosAjuste, basesVacaciones, calcularAjustes, calcularTipo, ingresosDiferidos, parametrosAjustes, periodoTexto, TIPOS_AJUSTE, TipoAjuste, tasasDeterioro,
} from './calculo';
import { NOMBRE_TRAMO, TRAMOS_DETERIORO, TramoCalculado, TramoDeterioro } from './deterioro-deudores';
import type { ContratoAjuste } from '../arrendamientos/datos';
import { Reconocimiento } from './ingresos-diferidos';
import { calcularVacaciones, elegirBase } from './vacaciones';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Periodo = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM');

export const RegistrarAjustesSchema = z.object({ tipos: z.array(z.enum(TIPOS_AJUSTE)).min(1).max(TIPOS_AJUSTE.length).optional() });
export const MatrizSchema = z.object({ tramo: z.enum(TRAMOS_DETERIORO), tasaPct: z.number().min(0).max(100).nullable() });
export const ParametrosSchema = z.object({ gastoVentaPct: z.number().min(0).max(99.99), diasSinRotacion: z.number().int().min(1).max(3650) });
export const VnrManualSchema = z.object({ monto: z.number().int().min(0).max(1e13), motivo: z.string().trim().max(300).optional() });
const Trabajador = z.object({
  nombre: z.string().trim().min(1).max(100),
  diasPendientes: z.number().min(0).max(1000),
  remuneracionDiaria: z.number().int().min(0).max(1e9),
});
export const VacacionesSchema = z
  .object({
    trabajadores: z.array(Trabajador).min(1).max(2000).optional(),
    montoTotal: z.number().int().min(0).max(1e13).optional(),
    nota: z.string().trim().max(300).nullable().optional(),
  })
  .refine((d) => (d.trabajadores === undefined) !== (d.montoTotal === undefined), 'Indica los trabajadores o un monto total, uno de los dos');
export const IngresoDiferidoSchema = z.object({
  descripcion: z.string().trim().min(2).max(200),
  tipo: z.enum(['anticipo_cliente', 'tarjeta_regalo', 'otro']),
  clienteId: z.string().uuid().optional(),
  monto: z.number().int().positive().max(1e13),
  fecha: Fecha,
  /** Cuenta que recibe el dinero (banco, caja): el Debe del asiento. */
  cuentaCobroId: z.string().uuid(),
  /** Cuenta de ingreso donde se reconocerá. */
  cuentaIngresoId: z.string().uuid(),
  reconocimiento: z.discriminatedUnion('tipo', [
    z.object({ tipo: z.literal('fecha'), fecha: Fecha }),
    z.object({ tipo: z.literal('lineal'), desde: Periodo, meses: z.number().int().min(1).max(120) }),
  ]),
});

/** Período de la ruta (AAAA-MM). */
export function periodoDeRuta(periodo: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) throw new BadRequestException('El período no es válido: usa AAAA-MM');
  return periodo;
}

/**
 * Ajustes IFRS del mes (deterioro de deudores, valor neto realizable, vacaciones, ingresos diferidos e impuestos
 * diferidos): cálculo, registro como asientos automáticos solo del libro IFRS, y sus parámetros y bases.
 */
@Injectable()
export class AjustesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  private async respuesta(q: Q, tenantId: string, periodo: string) {
    const { calculados: _, ...r } = await calcularAjustes(q, tenantId, periodo, { simular: true });
    return { ...r, periodoCerrado: await periodoCerrado(q, r.fecha) };
  }

  obtener(s: Sesion, periodo: string) {
    return this.tx(s, (q) => this.respuesta(q, s.tenantId, periodoDeRuta(periodo)));
  }

  /**
   * Registra los ajustes pedidos (por defecto, los pendientes) en orden, con impuestos diferidos al final. Los ya
   * registrados en el período se omiten: para rehacer uno, se reversa su asiento y se registra de nuevo.
   */
  registrar(s: Sesion, periodoRuta: string, d: z.infer<typeof RegistrarAjustesSchema>) {
    return this.tx(s, async (q) => {
      const periodo = periodoDeRuta(periodoRuta);
      if (periodo > hoyEnChile().slice(0, 7)) throw new BadRequestException(`El período ${periodoTexto(periodo)} aún no empieza`);
      const fecha = finDeMes(periodo);
      if (await periodoCerrado(q, fecha)) throw new ConflictException(`El período ${periodoTexto(periodo)} está cerrado: reábrelo para registrar los ajustes`);
      const previos = await asientosAjuste(q, periodo);
      let pedidos: TipoAjuste[];
      if (d.tipos) pedidos = d.tipos;
      else pedidos = (await calcularAjustes(q, s.tenantId, periodo, { simular: true })).ajustes.filter((a) => a.estado === 'pendiente').map((a) => a.tipo);
      const registrados: TipoAjuste[] = [];
      const omitidos: TipoAjuste[] = [];
      for (const tipo of TIPOS_AJUSTE) {
        if (!pedidos.includes(tipo)) continue;
        if (previos.has(tipo)) {
          omitidos.push(tipo);
          continue;
        }
        // El cálculo antes de registrar es el mismo que hace el asiento automático (nada cambia entre medio).
        const calculo = await calcularTipo(q, s.tenantId, tipo, fecha);
        const asientoId = await contabilizar(q, s.tenantId, { tipo: 'ajuste_ifrs', id: `${tipo}:${periodo}` }, s.usuarioId);
        if (!asientoId) continue;
        registrados.push(tipo);
        await this.despuesDeRegistrar(q, s, tipo, periodo, calculo.detalle, asientoId);
      }
      if (registrados.length) {
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ajustes_ifrs', entidadId: null, accion: 'registrar', cambios: { periodo, registrados, omitidos }, ip: s.ip,
        });
      }
      return { ...(await this.respuesta(q, s.tenantId, periodo)), registrados };
    });
  }

  /** Fotos y saldos que deja cada ajuste registrado. */
  private async despuesDeRegistrar(q: Q, s: Sesion, tipo: TipoAjuste, periodo: string, detalle: Record<string, any>, asientoId: string) {
    if (tipo === 'deterioro_deudores') {
      // La tasa histórica usada queda guardada (las manuales no se tocan).
      for (const t of detalle.tramos as TramoCalculado[]) {
        if (t.origen !== 'historica') continue;
        await q(
          `INSERT INTO matriz_deterioro (tenant_id, tramo, tasa_pct, origen, actualizada_por) VALUES ($1,$2,$3,'historica',$4)
           ON CONFLICT (tenant_id, tramo) DO UPDATE SET tasa_pct = EXCLUDED.tasa_pct, actualizada_por = EXCLUDED.actualizada_por, actualizada_en = now()
            WHERE matriz_deterioro.origen = 'historica'`,
          [s.tenantId, t.tramo, t.tasaPct, s.usuarioId],
        );
      }
    }
    if (tipo === 'ingresos_diferidos') {
      for (const i of detalle.ingresos as { id: string; monto: number; reconocido: number; reconocerEnPeriodo: number }[]) {
        if (!i.reconocerEnPeriodo) continue;
        const reconocido = i.reconocido + i.reconocerEnPeriodo;
        await q(
          `UPDATE ingresos_diferidos SET reconocimientos = reconocimientos || $2::jsonb, reconocido = $3,
                  estado = CASE WHEN $3::bigint >= monto THEN 'reconocido' ELSE 'vigente' END
            WHERE id = $1`,
          [i.id, JSON.stringify([{ periodo, monto: i.reconocerEnPeriodo, asientoId }]), reconocido],
        );
      }
    }
    if (tipo === 'arrendamientos') {
      // Hito C9.3: lo que registró el asiento por contrato (lo ya registrado es la suma de los asientos vigentes).
      for (const x of detalle.contratos as ContratoAjuste[]) {
        const montos = [x.inicio, x.pasivoInicial, x.depreciacion, x.interes, x.reajuste, x.cuota, x.bajaDerechoUso, x.bajaDepreciacion, x.bajaPasivo, x.termino, x.reclasificacion];
        if (montos.every((m) => !m)) continue;
        await q(
          `INSERT INTO arrendamiento_ajustes (tenant_id, arrendamiento_id, periodo, asiento_id, derecho_uso, pasivo_inicial, depreciacion, interes, reajuste, cuota,
                                              baja_derecho_uso, baja_depreciacion, baja_pasivo, termino, reclasificacion)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [s.tenantId, x.id, periodo, asientoId, ...montos],
        );
      }
    }
    if (tipo === 'indemnizacion') {
      const t = detalle.trabajadores as { id: string; retirado: boolean }[];
      await q(`INSERT INTO indemnizacion_ajustes (tenant_id, periodo, asiento_id, trabajadores, detalle) VALUES ($1,$2,$3,$4,$5)`, [
        s.tenantId, periodo, asientoId, t.map((x) => x.id), JSON.stringify(detalle),
      ]);
    }
    if (tipo === 'impuestos_diferidos') {
      for (const x of detalle.diferencias as { cuenta: { id: string }; baseIfrs: number; baseTributaria: number; diferencia: number; tasa: number; activoPasivo: string; monto: number }[]) {
        await q(
          `INSERT INTO diferencias_temporarias (tenant_id, periodo, cuenta_id, base_ifrs, base_tributaria, diferencia, tasa, activo_pasivo, monto, asiento_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [s.tenantId, periodo, x.cuenta.id, x.baseIfrs, x.baseTributaria, x.diferencia, x.tasa, x.activoPasivo, x.monto, asientoId],
        );
      }
    }
  }

  /* ------------------------------------------------------------------ matriz de deterioro */

  private async matrizEn(q: Q) {
    const { historiaMeses, tasas, advertencias } = await tasasDeterioro(q, hoyEnChile());
    const filas = await q<{ tramo: TramoDeterioro; actualizada_en: Date | string }>(`SELECT tramo, actualizada_en FROM matriz_deterioro`);
    const fecha = new Map(filas.map((f) => [f.tramo, new Date(f.actualizada_en).toISOString()]));
    return {
      historiaMeses,
      tramos: tasas.map((t) => ({ ...t, nombre: NOMBRE_TRAMO[t.tramo], actualizadaEn: t.origen === 'defecto' ? null : (fecha.get(t.tramo) ?? null) })),
      advertencias,
    };
  }

  matriz(s: Sesion) {
    return this.tx(s, (q) => this.matrizEn(q));
  }

  /** Fija la tasa de un tramo a mano (el cálculo no la reemplaza), o con null vuelve a la histórica o por defecto. */
  guardarMatriz(s: Sesion, d: z.infer<typeof MatrizSchema>) {
    return this.tx(s, async (q) => {
      const [antes] = await q<{ tasa_pct: string; origen: string }>(`SELECT tasa_pct, origen FROM matriz_deterioro WHERE tramo = $1`, [d.tramo]);
      if (d.tasaPct === null) {
        await q(`DELETE FROM matriz_deterioro WHERE tramo = $1 AND origen = 'manual'`, [d.tramo]);
      } else {
        await q(
          `INSERT INTO matriz_deterioro (tenant_id, tramo, tasa_pct, origen, actualizada_por) VALUES ($1,$2,$3,'manual',$4)
           ON CONFLICT (tenant_id, tramo) DO UPDATE SET tasa_pct = EXCLUDED.tasa_pct, origen = 'manual', actualizada_por = EXCLUDED.actualizada_por, actualizada_en = now()`,
          [s.tenantId, d.tramo, d.tasaPct, s.usuarioId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'matriz_deterioro', entidadId: null, accion: 'editar',
        cambios: { tramo: d.tramo, antes: antes ? { tasaPct: Number(antes.tasa_pct), origen: antes.origen } : null, tasaPct: d.tasaPct }, ip: s.ip,
      });
      return this.matrizEn(q);
    });
  }

  /* ------------------------------------------------------------------ parámetros y VNR manual */

  parametros(s: Sesion) {
    return this.tx(s, (q) => parametrosAjustes(q));
  }

  guardarParametros(s: Sesion, d: z.infer<typeof ParametrosSchema>) {
    return this.tx(s, async (q) => {
      const antes = await parametrosAjustes(q);
      await q(
        `INSERT INTO ajustes_parametros (tenant_id, gasto_venta_pct, dias_sin_rotacion, actualizado_por) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id) DO UPDATE SET gasto_venta_pct = EXCLUDED.gasto_venta_pct, dias_sin_rotacion = EXCLUDED.dias_sin_rotacion,
           actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [s.tenantId, d.gastoVentaPct, d.diasSinRotacion, s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ajustes_parametros', entidadId: null, accion: 'editar',
        cambios: { antes: { gastoVentaPct: antes.gastoVentaPct, diasSinRotacion: antes.diasSinRotacion }, despues: d }, ip: s.ip,
      });
      return parametrosAjustes(q);
    });
  }

  /** Ajuste manual al VNR de un producto; monto 0 lo elimina. */
  guardarVnrManual(s: Sesion, productoId: string, d: z.infer<typeof VnrManualSchema>) {
    return this.tx(s, async (q) => {
      const [p] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE id = $1`, [productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      const [antes] = await q<{ monto: string; motivo: string }>(`SELECT monto, motivo FROM vnr_manual WHERE producto_id = $1`, [productoId]);
      if (d.monto === 0) {
        await q(`DELETE FROM vnr_manual WHERE producto_id = $1`, [productoId]);
      } else {
        if (!d.motivo || d.motivo.length < 3) throw new BadRequestException('Indica el motivo del ajuste manual (al menos 3 caracteres)');
        await q(
          `INSERT INTO vnr_manual (tenant_id, producto_id, monto, motivo, actualizado_por) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (tenant_id, producto_id) DO UPDATE SET monto = EXCLUDED.monto, motivo = EXCLUDED.motivo, actualizado_por = EXCLUDED.actualizado_por,
             actualizado_en = now()`,
          [s.tenantId, productoId, d.monto, d.motivo, s.usuarioId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'vnr_manual', entidadId: productoId, accion: d.monto ? 'editar' : 'eliminar',
        cambios: { producto: p.nombre, antes: antes ? { monto: Number(antes.monto), motivo: antes.motivo } : null, monto: d.monto, motivo: d.motivo ?? null }, ip: s.ip,
      });
      return { productoId, monto: d.monto, motivo: d.monto ? d.motivo! : null };
    });
  }

  /* ------------------------------------------------------------------ base de vacaciones */

  private async vacacionesEn(q: Q, periodo: string) {
    const bases = await basesVacaciones(q);
    const { base, advertencias } = elegirBase(bases, periodo);
    const aBase = (b: (typeof bases)[number] | null | undefined) =>
      b ? { periodo: b.periodo, trabajadores: b.trabajadores, montoTotal: b.montoTotal, nota: b.nota, actualizadaEn: b.actualizadaEn } : null;
    return { periodo, base: aBase(bases.find((b) => b.periodo === periodo)), usada: aBase(bases.find((b) => b.periodo === base?.periodo)), objetivo: calcularVacaciones(base).objetivo, advertencias };
  }

  vacaciones(s: Sesion, periodo: string) {
    return this.tx(s, (q) => this.vacacionesEn(q, periodoDeRuta(periodo)));
  }

  guardarVacaciones(s: Sesion, periodoRuta: string, d: z.infer<typeof VacacionesSchema>) {
    return this.tx(s, async (q) => {
      const periodo = periodoDeRuta(periodoRuta);
      await q(
        `INSERT INTO vacaciones_base (tenant_id, periodo, trabajadores, monto_total, nota, actualizado_por) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (tenant_id, periodo) DO UPDATE SET trabajadores = EXCLUDED.trabajadores, monto_total = EXCLUDED.monto_total, nota = EXCLUDED.nota,
           actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [s.tenantId, periodo, d.trabajadores ? JSON.stringify(d.trabajadores) : null, d.montoTotal ?? null, d.nota ?? null, s.usuarioId],
      );
      const r = await this.vacacionesEn(q, periodo);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'vacaciones_base', entidadId: null, accion: 'editar',
        cambios: { periodo, trabajadores: d.trabajadores?.length ?? null, montoTotal: d.montoTotal ?? null, objetivo: r.objetivo }, ip: s.ip,
      });
      return r;
    });
  }

  /* ------------------------------------------------------------------ ingresos diferidos */

  listarIngresos(s: Sesion) {
    return this.tx(s, (q) => ingresosDiferidos(q));
  }

  /**
   * Registra un cobro anticipado con su asiento (Debe la cuenta que recibe el dinero / Haber ingresos diferidos, en los
   * dos libros). Aún no es venta: la emisión del documento tributario queda fuera de este hito.
   */
  crearIngreso(s: Sesion, d: z.infer<typeof IngresoDiferidoSchema>) {
    return this.tx(s, async (q) => {
      const cuentas = await q<{ id: string; codigo: string; nombre: string; tipo: string; imputable: boolean; activa: boolean }>(
        `SELECT id, codigo, nombre, tipo, imputable, activa FROM cuentas WHERE id = ANY($1::uuid[])`,
        [[d.cuentaCobroId, d.cuentaIngresoId]],
      );
      const cobro = cuentas.find((c) => c.id === d.cuentaCobroId);
      const ingreso = cuentas.find((c) => c.id === d.cuentaIngresoId);
      if (!cobro) throw new BadRequestException('La cuenta que recibe el cobro no existe');
      if (!ingreso) throw new BadRequestException('La cuenta de ingreso no existe');
      for (const c of [cobro, ingreso]) {
        if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} ${c.nombre} agrupa otras cuentas y no recibe movimientos`);
        if (!c.activa) throw new BadRequestException(`La cuenta ${c.codigo} ${c.nombre} está inactiva`);
      }
      if (cobro.tipo !== 'activo') throw new BadRequestException('El cobro se recibe en una cuenta de activo (banco o caja)');
      if (ingreso.tipo !== 'ingreso') throw new BadRequestException(`La cuenta ${ingreso.codigo} ${ingreso.nombre} no es de ingresos`);
      if (d.clienteId) {
        const [c] = await q(`SELECT 1 FROM clientes WHERE id = $1`, [d.clienteId]);
        if (!c) throw new BadRequestException('El cliente no existe');
      }
      const r = d.reconocimiento as Reconocimiento;
      if (r.tipo === 'fecha' && r.fecha < d.fecha) throw new BadRequestException('El ingreso no se puede reconocer antes de cobrarlo');
      if (r.tipo === 'lineal' && r.desde < d.fecha.slice(0, 7)) throw new BadRequestException('El reconocimiento no puede empezar antes del mes del cobro');
      const [i] = await q<{ id: string }>(
        `INSERT INTO ingresos_diferidos (tenant_id, descripcion, tipo, cliente_id, monto, fecha, cuenta_cobro_id, cuenta_ingreso_id, reconocimiento, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [s.tenantId, d.descripcion, d.tipo, d.clienteId ?? null, d.monto, d.fecha, d.cuentaCobroId, d.cuentaIngresoId, JSON.stringify(r), s.usuarioId],
      );
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'ingreso_diferido', id: i.id }, s.usuarioId);
      await q(`UPDATE ingresos_diferidos SET asiento_id = $2 WHERE id = $1`, [i.id, asientoId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ingreso_diferido', entidadId: i.id, accion: 'crear', cambios: { ...d, asientoId }, ip: s.ip });
      return (await ingresosDiferidos(q, { id: i.id }))[0];
    });
  }

  /** Anula un ingreso diferido del que aún no se reconoce nada: reversa su asiento. */
  anularIngreso(s: Sesion, id: string) {
    return this.tx(s, async (q) => {
      const [i] = await ingresosDiferidos(q, { id });
      if (!i) throw new NotFoundException('El ingreso diferido no existe');
      if (i.estado === 'anulado') throw new ConflictException('El ingreso diferido ya está anulado');
      if (i.reconocido > 0) {
        throw new ConflictException(`Ya se reconocieron ${i.reconocido.toLocaleString('es-CL')} pesos de este ingreso: reversa primero los ajustes de ingresos diferidos`);
      }
      await q(`SELECT 1 FROM ingresos_diferidos WHERE id = $1 FOR UPDATE`, [id]);
      const reversa = await anularContabilizacion(q, s.tenantId, { tipo: 'ingreso_diferido', id }, { glosa: `Anulación del ingreso diferido: ${i.descripcion}`, usuarioId: s.usuarioId });
      await q(`UPDATE ingresos_diferidos SET estado = 'anulado', reconocido = 0 WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ingreso_diferido', entidadId: id, accion: 'anular', cambios: { reversa }, ip: s.ip });
      return (await ingresosDiferidos(q, { id }))[0];
    });
  }
}
