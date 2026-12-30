import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z, ZodError } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, esReintentable, Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { cargarSesion } from '../comun/sesion';
import { AprobarOrdenSchema, OrdenesService } from '../compras/ordenes.service';
import { PagoSchema, PagosService } from '../compras/pagos.service';
import { marcarPendientes } from '../integracion/anotar';
import { parametros } from '../parametros/parametros';
import { ConfirmarPedidoSchema, PedidosService } from '../pedidos/pedidos.service';
import { type Permiso, tienePermiso } from '../permisos/catalogo';
import { resumenDe } from '../comun/version';
import { contarEn, ContarSchema } from '../ubicaciones/conteo';
import { MovimientoSchema, StockService } from '../stock/stock.service';
import { bloquearProductos } from '../stock/movimientos';
import { NominasService } from '../tesoreria/nominas.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import {
  aFlujo, avisarAprobadores, avisarSolicitante, type Decision, DE_LA_EMPRESA, enEtapa, type Etapa, type Flujo, formar, leerAprobacion, personas, puedeDecidir, TIPOS, type TipoAprobacion,
  TRABAJO_RECORDAR,
} from './control';

const Ids = z.array(z.string().uuid()).max(200).default([]).transform((x) => [...new Set(x)]);

export const FlujoSchema = z.object({
  nombre: z.string().trim().min(2, 'Ponle un nombre').max(80),
  tipo: z.enum(TIPOS),
  activo: z.boolean().default(true),
  /** El dueño puede aprobar lo que él mismo pide. */
  duenoSeAprueba: z.boolean().default(false),
  condiciones: z
    .object({ montoDesde: z.number().int().min(0).max(1e13).optional(), sucursalIds: z.array(z.string().uuid()).max(200).optional(), descuentoDesde: z.number().gt(0).max(100).optional() })
    .prefault({}),
  etapas: z
    .array(z.object({ nombre: z.string().trim().min(1, 'Ponle un nombre a la etapa').max(60), roles: Ids, usuarios: Ids, minimo: z.number().int().min(1).max(50) }))
    .min(1, 'Agrega al menos una etapa')
    .max(5, 'Hasta 5 etapas'),
});
export const ListarAprobacionesSchema = z.object({
  vista: z.enum(['por_aprobar', 'mias', 'todas']).default('por_aprobar'),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'cancelada', 'con_error']).optional(),
  tipo: z.enum(TIPOS).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(30),
  desde: z.coerce.number().int().min(0).default(0),
});
export const AprobarSchema = z.object({ comentario: z.string().trim().max(500).optional() });
export const RechazarSchema = z.object({ motivo: z.string().trim().min(3, 'Indica el motivo').max(500) });

/** Lo que quien pidió debe seguir pudiendo hacer para que se ejecute (basta uno). */
const PERMISOS: Record<TipoAprobacion, Permiso[]> = {
  orden_compra: ['compras.editar', 'compras.aprobar'],
  pedido: ['pedidos.crear'],
  pago_proveedor: ['pagos.crear'],
  nomina_pago: ['nominas.aprobar'],
  movimiento_stock: ['stock.ajustar'],
  solicitud_compra: ['compras.solicitar'],
};

/** Las reglas de aprobación, las decisiones y la ejecución de lo aprobado. Pedirlas está en control.ts. */
@Injectable()
export class AprobacionesService implements OnModuleInit {
  private readonly log = new Logger('Aprobaciones');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly worker: TrabajosWorker,
    private readonly ordenes: OrdenesService,
    private readonly pedidos: PedidosService,
    private readonly pagos: PagosService,
    private readonly nominas: NominasService,
    private readonly stock: StockService,
  ) {}

  onModuleInit() {
    this.worker.registrarExterno(TRABAJO_RECORDAR, ({ tenantId, payload }) => this.recordar(tenantId, payload.aprobacionId));
  }

  /* ------------------------------------------------------------------ reglas */

  flujos(s: Sesion): Promise<Flujo[]> {
    return this.db.tx(s.tenantId, async (q) => (await q(`SELECT * FROM flujos_aprobacion ORDER BY tipo, creado_en, id`)).map(aFlujo));
  }

  guardar(s: Sesion, d: z.infer<typeof FlujoSchema>, id?: string): Promise<Flujo> {
    return this.db.tx(s.tenantId, async (q) => {
      await this.validar(q, s, d);
      const datos = [d.nombre, d.tipo, d.activo, d.duenoSeAprueba, JSON.stringify(d.condiciones), JSON.stringify(d.etapas)];
      const [f] = id
        ? await q(`UPDATE flujos_aprobacion SET nombre = $2, tipo = $3, activo = $4, dueno_se_aprueba = $5, condiciones = $6, etapas = $7 WHERE id = $1 RETURNING *`, [id, ...datos])
        : await q(`INSERT INTO flujos_aprobacion (tenant_id, nombre, tipo, activo, dueno_se_aprueba, condiciones, etapas) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [s.tenantId, ...datos]);
      if (!f) throw new NotFoundException('La regla no existe');
      await this.anotar(q, s, 'flujo_aprobacion', f.id, id ? 'editar' : 'crear', { ...d });
      return aFlujo(f);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [f] = await q(`DELETE FROM flujos_aprobacion WHERE id = $1 RETURNING nombre`, [id]);
      if (!f) throw new NotFoundException('La regla no existe');
      await this.anotar(q, s, 'flujo_aprobacion', id, 'eliminar', { nombre: f.nombre });
      return { ok: true };
    });
  }

  /** Los roles, personas y sucursales son de la empresa, y cada etapa tiene hoy gente suficiente. Pausada no se exige. */
  private async validar(q: Q, s: Sesion, d: z.infer<typeof FlujoSchema>) {
    const activas = await personas(q, s.tenantId);
    const roles = new Set((await q<{ id: string }>(`SELECT id FROM roles`)).map((r) => r.id));
    const sucursales = new Set((await q<{ id: string }>(`SELECT id FROM sucursales`)).map((r) => r.id));
    const usuarios = new Set((await q<{ usuario_id: string }>(`SELECT usuario_id FROM membresias WHERE tenant_id = $1`, [s.tenantId])).map((u) => u.usuario_id));
    const errores: Record<string, string[]> = {};
    if (d.condiciones.sucursalIds?.some((x) => !sucursales.has(x))) errores['condiciones.sucursalIds'] = ['Una de las sucursales no existe'];
    if (d.condiciones.descuentoDesde && d.tipo !== 'pedido') errores['condiciones.descuentoDesde'] = ['El descuento solo vale para pedidos'];
    const donde = d.condiciones.sucursalIds ?? [];
    d.etapas.forEach((e, i) => {
      if (e.roles.some((x) => !roles.has(x)) || e.usuarios.some((x) => !usuarios.has(x))) errores[`etapas.${i}.usuarios`] = ['Hay un rol o una persona que no existe'];
      else if (!e.roles.length && !e.usuarios.length) errores[`etapas.${i}.usuarios`] = ['Elige al menos un rol o una persona'];
      else if (d.activo) {
        const pueden = activas.filter((p) => enEtapa(p, e) && (!p.sucursales || (!DE_LA_EMPRESA.includes(d.tipo) && (!donde.length || donde.some((x) => p.sucursales!.includes(x)))))).length;
        if (e.minimo > pueden) errores[`etapas.${i}.minimo`] = [`«${e.nombre}» pide ${e.minimo} y hoy pueden aprobar ${pueden}`];
      }
    });
    const [primero] = Object.values(errores);
    if (primero) throw new BadRequestException({ message: primero[0], errores });
  }

  /* ------------------------------------------------------------------ solicitudes */

  listar(s: Sesion, f: z.infer<typeof ListarAprobacionesSchema>) {
    if (f.vista === 'todas' && !tienePermiso(s, 'configuracion.editar')) throw new ForbiddenException('No tienes permiso para ver todas las solicitudes');
    return this.db.tx(s.tenantId, async (q) => {
      let filas = await q(
        `SELECT * FROM aprobaciones WHERE ($1::text IS NULL OR estado = $1) AND ($2::text IS NULL OR tipo = $2) AND ($3::uuid IS NULL OR solicitante_id = $3) ORDER BY numero DESC`,
        [f.vista === 'por_aprobar' ? 'pendiente' : (f.estado ?? null), f.tipo ?? null, f.vista === 'mias' ? s.usuarioId : null],
      );
      if (f.vista === 'por_aprobar') filas = await this.mias(q, s, filas);
      return { datos: await formar(q, s, filas.slice(f.desde, f.desde + f.limite)), total: filas.length };
    });
  }

  pendientes(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => ({ cantidad: (await this.mias(q, s, await q(`SELECT * FROM aprobaciones WHERE estado = 'pendiente'`))).length }));
  }

  private async mias(q: Q, s: Sesion, filas: Record<string, any>[]) {
    if (!filas.length) return filas;
    const yo = (await personas(q, s.tenantId)).find((p) => p.id === s.usuarioId);
    return filas.filter((a) => puedeDecidir(a, yo));
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [a] = await q(`SELECT * FROM aprobaciones WHERE id = $1`, [id]);
      const yo = (await personas(q, s.tenantId)).find((p) => p.id === s.usuarioId);
      if (!a || !(a.solicitante_id === s.usuarioId || tienePermiso(s, 'configuracion.editar') || (yo && (a.etapas as Etapa[]).some((e) => enEtapa(yo, e))))) {
        throw new NotFoundException('La solicitud no existe');
      }
      return (await formar(q, s, [a], true))[0];
    });
  }

  /* ------------------------------------------------------------------ decisiones */

  /** La solicitud queda tomada hasta el fin de la transacción: dos decisiones a la vez se hacen una tras otra. */
  private async tomar(q: Q, id: string) {
    const [a] = await q(`SELECT * FROM aprobaciones WHERE id = $1 FOR UPDATE`, [id]);
    if (!a) throw new NotFoundException('La solicitud no existe');
    return a;
  }

  decidir(s: Sesion, id: string, decision: Decision['decision'], comentario: string | null) {
    // Una sola transacción para la decisión y la operación: los servicios que se llamen van dentro de ella.
    return this.db.txUnida(s.tenantId, async (q) => {
      const a = await this.tomar(q, id);
      if (a.estado !== 'pendiente') throw new ConflictException('La solicitud ya no está pendiente');
      const yo = (await personas(q, s.tenantId)).find((p) => p.id === s.usuarioId);
      if (yo?.sucursales && !yo.sucursales.includes(a.sucursal_id)) throw new NotFoundException('La solicitud no existe');
      if (!puedeDecidir(a, yo)) {
        throw new ForbiddenException(a.solicitante_id === s.usuarioId ? 'No puedes aprobar ni rechazar lo que tú pediste' : 'No te toca decidir esta solicitud');
      }
      const decisiones: Decision[] = [...a.decisiones, { etapa: a.etapa_actual, usuarioId: s.usuarioId, decision, comentario, en: new Date().toISOString() }];
      a.decisiones = decisiones;
      await q(`UPDATE aprobaciones SET decisiones = $2 WHERE id = $1`, [id, JSON.stringify(decisiones)]);
      await this.anotar(q, s, 'aprobacion', id, decision === 'aprobada' ? 'aprobar' : 'rechazar', { etapa: a.etapa_actual, comentario });
      const etapas = a.etapas as Etapa[];
      if (decision === 'rechazada') {
        await q(`UPDATE aprobaciones SET estado = 'rechazada', resuelta_en = now() WHERE id = $1`, [id]);
        if (a.tipo === 'solicitud_compra') {
          await q(`UPDATE solicitudes_compra SET estado = 'rechazada', motivo_rechazo = left($2, 500) WHERE id = $1 AND estado = 'enviada'`, [a.documento_id, comentario]);
        }
        await avisarSolicitante(q, s.tenantId, a, `fue rechazada: ${comentario}`);
      } else if (decisiones.filter((d) => d.etapa === a.etapa_actual && d.decision === 'aprobada').length >= etapas[a.etapa_actual - 1].minimo) {
        if (a.etapa_actual < etapas.length) {
          await q(`UPDATE aprobaciones SET etapa_actual = etapa_actual + 1 WHERE id = $1`, [id]);
          await avisarAprobadores(q, s.tenantId, id);
        } else await this.ejecutar(q, s, a);
      }
      return (await leerAprobacion(q, s, id))!;
    });
  }

  reintentar(s: Sesion, id: string) {
    return this.db.txUnida(s.tenantId, async (q) => {
      const a = await this.tomar(q, id);
      this.exigirDueno(s, a);
      if (a.estado !== 'con_error') throw new ConflictException('Solo se reintenta una solicitud que no se pudo completar');
      await this.anotar(q, s, 'aprobacion', id, 'reintentar', {});
      await this.ejecutar(q, s, a);
      return (await leerAprobacion(q, s, id))!;
    });
  }

  cancelar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const a = await this.tomar(q, id);
      this.exigirDueno(s, a);
      if (a.estado !== 'pendiente' && a.estado !== 'con_error') throw new ConflictException('La solicitud ya se cerró');
      await q(`UPDATE aprobaciones SET estado = 'cancelada', resuelta_en = now() WHERE id = $1`, [id]);
      await this.anotar(q, s, 'aprobacion', id, 'cancelar', {});
      return (await leerAprobacion(q, s, id))!;
    });
  }

  private exigirDueno(s: Sesion, a: Record<string, any>) {
    if (a.solicitante_id !== s.usuarioId && !tienePermiso(s, 'configuracion.editar')) throw new ForbiddenException('Solo quien la pidió o quien configura la empresa puede hacer esto');
  }

  /* ------------------------------------------------------------------ ejecución */

  /**
   * Hace lo aprobado a nombre de quien lo pidió, con sus permisos y sucursales de ahora, en la transacción de la última
   * aprobación. Si ya no se puede, se deshace solo la operación y la solicitud queda con el motivo.
   */
  private async ejecutar(q: Q, actor: Sesion, a: Record<string, any>) {
    const restaurar = marcarPendientes(q);
    await q('SAVEPOINT aprobacion_ejecutar');
    let error: string | null = null;
    try {
      await this.operar(q, actor, a);
      await q('RELEASE SAVEPOINT aprobacion_ejecutar');
    } catch (e) {
      if (esReintentable(e)) throw e;
      await q('ROLLBACK TO SAVEPOINT aprobacion_ejecutar');
      await q('RELEASE SAVEPOINT aprobacion_ejecutar');
      restaurar();
      error = e instanceof ZodError ? e.issues[0].message : e instanceof HttpException ? e.message : 'Ocurrió un error inesperado';
      if (!(e instanceof HttpException || e instanceof ZodError)) this.log.error(`La solicitud ${a.id} falló: ${e instanceof Error ? e.stack : String(e)}`);
    }
    await q(`UPDATE aprobaciones SET estado = $2, error = left($3, 500), resuelta_en = CASE WHEN $3::text IS NULL THEN now() END WHERE id = $1`, [a.id, error ? 'con_error' : 'aprobada', error]);
    await this.anotar(q, actor, 'aprobacion', a.id, error ? 'fallar' : 'ejecutar', error ? { error } : {});
    await avisarSolicitante(q, actor.tenantId, a, error ? `se aprobó, pero no se pudo completar: ${error}` : 'fue aprobada y quedó hecha');
  }

  private async operar(q: Q, actor: Sesion, a: Record<string, any>) {
    const tipo = a.tipo as TipoAprobacion;
    // La misma función del inicio de sesión: rol, permisos y sucursales vigentes.
    const vigente = await cargarSesion(this.db, a.solicitante_id, actor.tenantId);
    if (!vigente) throw new ForbiddenException('Quien la pidió ya no tiene acceso a la empresa');
    const { versionToken: _v, debeCambiarClave: _c, ...datos } = vigente;
    const s: Sesion = { ...datos, ip: actor.ip };
    if (!PERMISOS[tipo].some((p) => tienePermiso(s, p))) throw new ForbiddenException('Quien la pidió ya no tiene permiso para hacer esto');
    const { sucursales } = s;
    if (sucursales && !(a.sucursal_id && sucursales.includes(a.sucursal_id))) throw new ForbiddenException('Quien la pidió ya no tiene acceso a la sucursal');

    const p = a.payload;
    if (tipo === 'orden_compra') {
      await this.ordenes.aprobarEn(q, s, p.id, AprobarOrdenSchema.parse({}), { excesoPor: await this.conExceso(actor, a), motivo: `Aprobada en la solicitud N° ${a.numero}` });
    } else if (tipo === 'pedido') {
      await this.pedidos.confirmarEn(q, s, p.id, ConfirmarPedidoSchema.parse(p), undefined, p.autorizadoPor);
    } else if (tipo === 'pago_proveedor') {
      await this.pagos.crearEn(q, s, PagoSchema.parse(p));
    } else if (tipo === 'nomina_pago') {
      await this.nominas.aprobarEn(q, s, p.id);
    } else if (tipo === 'solicitud_compra') {
      // Aprobada queda como estaba, lista para quien compra.
      const [x] = await q<{ estado: string }>(`SELECT estado FROM solicitudes_compra WHERE id = $1`, [p.id]);
      if (x?.estado !== 'enviada') throw new ConflictException('La solicitud de compra ya se cerró');
    } else if (p.conteo) {
      const { ubicacionId, datos } = p.conteo;
      const r = await contarEn(q, s, this.stock, this.auditoria, ubicacionId, ContarSchema.parse(datos));
      // `esperado` es lo que quedó antes de ajustar: si no es lo de cuando se contó, la diferencia ya no vale.
      if (resumenDe(r.esperado) !== resumenDe(p.esperado)) throw new ConflictException('La ubicación cambió desde que se contó: cancela la solicitud y cuenta de nuevo');
    } else {
      const d = MovimientoSchema.parse(p.movimiento);
      if (p.stockAlPedir !== undefined) {
        await bloquearProductos(q, [d.productoId]);
        const [hay] = await q<{ cantidad: string }>(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [d.productoId, d.sucursalId]);
        if (Number(hay?.cantidad ?? 0) !== p.stockAlPedir) throw new ConflictException('El stock cambió desde que se contó: cancela la solicitud y cuenta de nuevo');
      }
      await this.stock.moverEn(q, s, d);
    }
  }

  /** Alguien de la solicitud (quien reintenta, quien pidió o quien aprobó) con permiso para pasarse del presupuesto. */
  private async conExceso(actor: Sesion, a: Record<string, any>): Promise<string | null> {
    for (const id of new Set([actor.usuarioId, a.solicitante_id as string, ...(a.decisiones as Decision[]).map((d) => d.usuarioId)])) {
      const s = await cargarSesion(this.db, id, actor.tenantId);
      if (s && tienePermiso(s, 'presupuestos.aprobar_exceso')) return id;
    }
    return null;
  }

  /* ------------------------------------------------------------------ recordatorio */

  private recordar(tenantId: string, id: string) {
    return this.db.tx(tenantId, async (q) => {
      const [a] = await q(`SELECT estado, avisada_en FROM aprobaciones WHERE id = $1 FOR UPDATE`, [id]);
      if (a?.estado !== 'pendiente') return;
      const { aprobacionRecordatorioHoras: horas } = await parametros(q);
      let falta = new Date(a.avisada_en).getTime() + horas * 3_600_000 - Date.now();
      if (falta <= 60_000) {
        await avisarAprobadores(q, tenantId, id, true);
        falta = horas * 3_600_000;
      }
      return { repetirEnSegundos: Math.ceil(falta / 1000) };
    });
  }

  private anotar(q: Q, s: Sesion, entidad: string, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad, entidadId: id, accion, cambios, ip: s.ip });
  }
}
