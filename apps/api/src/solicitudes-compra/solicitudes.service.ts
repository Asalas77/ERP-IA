import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { elegirFlujo, flujosDe, solicitar, aprobacionDe, cancelarDe } from '../aprobaciones/control';
import { siguiente } from '../caja/lineas';
import { OrdenSchema, OrdenesService } from '../compras/ordenes.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { anotarEvento } from '../integracion/anotar';
import { Cantidad, Fecha, Motivo, textoOpcional } from '../pedidos/comun';
import { tienePermiso } from '../permisos/catalogo';
import { notificar } from '../reportes-medida/notificaciones.service';
import { productoDe, UNIDAD_LINEA } from './comun';

const LineaPedida = z
  .object({ productoId: z.string().uuid().nullish(), descripcion: z.string().trim().max(200).nullish(), cantidad: Cantidad })
  .refine((l) => l.productoId || l.descripcion, { path: ['descripcion'], message: 'Elige un producto o descríbelo' });
export const SolicitudSchema = z.object({
  sucursalId: z.string().uuid(),
  para: Fecha.nullish(),
  motivo: textoOpcional(500),
  lineas: z.array(LineaPedida).min(1, 'Agrega al menos un producto').max(100),
});
export const RechazarSolicitudSchema = z.object({ motivo: Motivo });
export const ListarSolicitudesSchema = z.object({
  estado: z.enum(['enviada', 'en_cotizacion', 'atendida', 'rechazada', 'anulada']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const OrdenDeSolicitudSchema = OrdenSchema.omit({ sucursalId: true });

export const ENLACE_SOLICITUD = (id: string) => `/solicitudes-compra/${id}`;

/** Avisa a quien pidió, salvo que sea quien lo hizo. */
export async function avisarSolicitantes(q: Q, s: Sesion, ids: string[], resultado: string): Promise<void> {
  const filas = await q<{ id: string; numero: string; solicitante_id: string }>(`SELECT id, numero, solicitante_id FROM solicitudes_compra WHERE id = ANY($1::uuid[])`, [ids]);
  for (const x of filas.filter((f) => f.solicitante_id !== s.usuarioId)) {
    await notificar(q, s.tenantId, [x.solicitante_id], {
      titulo: `Tu solicitud de compra N° ${x.numero}`, cuerpo: `Tu solicitud de compra N° ${x.numero} ${resultado}.`, enlace: ENLACE_SOLICITUD(x.id), origen: { tipo: 'solicitud_compra', id: x.id },
    });
  }
}

/** Una solicitud con regla de aprobación solo se atiende cuando la regla dijo que sí. */
export async function exigirAtendible(q: Q, id: string, numero: number | string): Promise<void> {
  const [a] = await q<{ estado: string; numero: string }>(`SELECT estado, numero FROM aprobaciones WHERE tipo = 'solicitud_compra' AND documento_id = $1 ORDER BY numero DESC LIMIT 1`, [id]);
  if (a && a.estado !== 'aprobada') {
    throw new ConflictException(`La solicitud N° ${numero} ${a.estado === 'pendiente' || a.estado === 'con_error' ? 'espera su aprobación' : 'no fue aprobada'} (aprobación N° ${a.numero})`);
  }
}

@Injectable()
export class SolicitudesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly ordenes: OrdenesService,
  ) {}

  private exigirAcceso(s: Sesion) {
    if (!tienePermiso(s, 'compras.solicitar') && !tienePermiso(s, 'compras.ver')) throw new ForbiddenException('No tienes permiso para ver solicitudes de compra');
  }

  /** Quien no ve las compras solo ve las que pidió. */
  listar(s: Sesion, f: z.infer<typeof ListarSolicitudesSchema>) {
    this.exigirAcceso(s);
    const solo = tienePermiso(s, 'compras.ver') ? null : s.usuarioId;
    return this.db.tx(s.tenantId, async (q) => {
      const condicion = `($1::text IS NULL OR estado = $1) AND ($2::uuid IS NULL OR solicitante_id = $2)`;
      const params = [f.estado ?? null, solo];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM solicitudes_compra WHERE ${condicion}`, params);
      const filas = await q<{ id: string }>(`SELECT id FROM solicitudes_compra WHERE ${condicion} ORDER BY numero DESC LIMIT $3 OFFSET $4`, [...params, f.limite, f.desde]);
      const datos = [];
      for (const x of filas) datos.push(await this.leer(q, x.id));
      return { datos, total };
    });
  }

  obtener(s: Sesion, id: string) {
    this.exigirAcceso(s);
    return this.db.tx(s.tenantId, async (q) => {
      const x = await this.leer(q, id);
      if (!tienePermiso(s, 'compras.ver') && x.solicitante.id !== s.usuarioId) throw new NotFoundException('La solicitud no existe');
      return { ...x, aprobacion: await aprobacionDe(q, s, 'solicitud_compra', id) };
    });
  }

  async leer(q: Q, id: string) {
    const [x] = await q<Record<string, any>>(
      `SELECT x.*, x.para::text AS para_texto, su.nombre AS sucursal, u.nombre AS solicitante
         FROM solicitudes_compra x JOIN sucursales su ON su.id = x.sucursal_id JOIN usuarios u ON u.id = x.solicitante_id WHERE x.id = $1`,
      [id],
    );
    if (!x) throw new NotFoundException('La solicitud no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT ${UNIDAD_LINEA} FROM solicitud_compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id WHERE l.solicitud_id = $1 ORDER BY l.linea`,
      [id],
    );
    const [cotizacion] = await q<{ id: string; numero: string }>(
      `SELECT c.id, c.numero FROM cotizacion_compra_lineas l JOIN cotizaciones_compra c ON c.id = l.cotizacion_id
        WHERE l.solicitud_id = $1 AND c.estado <> 'anulada' ORDER BY c.numero DESC LIMIT 1`,
      [id],
    );
    const ordenes = await q<{ id: string; numero: string }>(
      `SELECT DISTINCT o.id, o.numero FROM ordenes_compra o WHERE o.id IN (
         SELECT orden_compra_id FROM solicitud_compra_ordenes WHERE solicitud_id = $1) ORDER BY o.numero`,
      [id],
    );
    return {
      id: x.id as string, numero: Number(x.numero), estado: x.estado as string, sucursal: { id: x.sucursal_id as string, nombre: x.sucursal as string },
      para: x.para_texto as string | null, motivo: x.motivo as string | null, solicitante: { id: x.solicitante_id as string, nombre: x.solicitante as string },
      creadaEn: new Date(x.creada_en).toISOString(), motivoRechazo: x.motivo_rechazo as string | null,
      lineas: lineas.map((l) => ({ linea: Number(l.linea), producto: productoDe(l), descripcion: l.descripcion as string, cantidad: Number(l.cantidad) })),
      cotizacion: cotizacion ? { id: cotizacion.id, numero: Number(cotizacion.numero) } : null,
      ordenes: ordenes.map((o) => ({ id: o.id, numero: Number(o.numero) })),
    };
  }

  crear(s: Sesion, d: z.infer<typeof SolicitudSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [su] = await q<{ activa: boolean; nombre: string }>(`SELECT activa, nombre FROM sucursales WHERE id = $1`, [d.sucursalId]);
      if (!su?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
      const ids = d.lineas.flatMap((l) => l.productoId ?? []);
      const productos = new Map(
        (await q<{ id: string; nombre: string; costo_promedio: string }>(`SELECT id, nombre, costo_promedio FROM productos WHERE id = ANY($1::uuid[])`, [ids])).map((p) => [p.id, p]),
      );
      if (ids.some((id) => !productos.has(id))) throw new BadRequestException('Uno de los productos no existe');
      const numero = await siguiente(q, s.tenantId, 'solicitud_compra');
      const [x] = await q<{ id: string }>(
        `INSERT INTO solicitudes_compra (tenant_id, numero, sucursal_id, para, motivo, solicitante_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [s.tenantId, numero, d.sucursalId, d.para ?? null, d.motivo, s.usuarioId],
      );
      const lineas = d.lineas.map((l) => ({ productoId: l.productoId ?? null, descripcion: l.productoId ? productos.get(l.productoId)!.nombre : l.descripcion!, cantidad: l.cantidad }));
      for (const [i, l] of lineas.entries()) {
        await q(`INSERT INTO solicitud_compra_lineas (tenant_id, solicitud_id, linea, producto_id, descripcion, cantidad) VALUES ($1,$2,$3,$4,$5,$6)`, [
          s.tenantId, x.id, i + 1, l.productoId, l.descripcion.slice(0, 200), l.cantidad,
        ]);
      }
      await this.auditar(q, s, x.id, 'crear', { numero, lineas: lineas.length });
      anotarEvento(q, 'solicitud_compra.creada', x.id);
      const monto = Math.round(lineas.reduce((t, l) => t + l.cantidad * Number(l.productoId ? productos.get(l.productoId)!.costo_promedio : 0), 0));
      const flujo = elegirFlujo(await flujosDe(q, 'solicitud_compra'), { monto, sucursalIds: [d.sucursalId] });
      if (flujo) {
        await solicitar(q, s, flujo, {
          titulo: `Solicitud de compra N° ${numero}`, monto, sucursalIds: [d.sucursalId], documento: { tipo: 'solicitud_compra', id: x.id }, payload: { id: x.id },
          detalle: [
            { etiqueta: 'Sucursal', valor: su.nombre }, { etiqueta: 'Monto estimado', valor: pesos(monto) },
            ...lineas.slice(0, 20).map((l, i) => ({ etiqueta: `Línea ${i + 1}`, valor: `${l.cantidad.toLocaleString('es-CL')} × ${l.descripcion}` })),
            ...(d.motivo ? [{ etiqueta: 'Motivo', valor: d.motivo }] : []),
          ],
        });
      }
      return this.leer(q, x.id);
    });
  }

  private async bloquear(q: Q, id: string) {
    const [x] = await q<Record<string, any>>(`SELECT * FROM solicitudes_compra WHERE id = $1 FOR UPDATE`, [id]);
    if (!x) throw new NotFoundException('La solicitud no existe');
    return x;
  }

  rechazar(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const x = await this.bloquear(q, id);
      if (x.estado !== 'enviada') throw new ConflictException('Solo se rechaza una solicitud que todavía no se atiende');
      await q(`UPDATE solicitudes_compra SET estado = 'rechazada', motivo_rechazo = $2 WHERE id = $1`, [id, motivo]);
      await cancelarDe(q, s, 'solicitud_compra', id);
      await this.auditar(q, s, id, 'rechazar', { motivo });
      await avisarSolicitantes(q, s, [id], `fue rechazada: ${motivo}`);
      return this.leer(q, id);
    });
  }

  anular(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const x = await this.bloquear(q, id);
      if (x.solicitante_id !== s.usuarioId && !tienePermiso(s, 'compras.editar')) throw new ForbiddenException('Solo la anula quien la pidió o quien compra');
      if (x.estado !== 'enviada') throw new ConflictException('Solo se anula una solicitud que todavía no se atiende');
      await q(`UPDATE solicitudes_compra SET estado = 'anulada' WHERE id = $1`, [id]);
      await cancelarDe(q, s, 'solicitud_compra', id);
      await this.auditar(q, s, id, 'anular', {});
      return this.leer(q, id);
    });
  }

  /** Atiende la solicitud con una orden de compra directa, sin cotizar. */
  ordenar(s: Sesion, id: string, d: z.infer<typeof OrdenDeSolicitudSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const x = await this.bloquear(q, id);
      if (x.estado !== 'enviada') throw new ConflictException('La solicitud ya se está atendiendo o se cerró');
      await exigirAtendible(q, id, x.numero);
      const orden = await this.ordenes.crearEn(q, s, { ...d, sucursalId: x.sucursal_id });
      await q(`INSERT INTO solicitud_compra_ordenes (tenant_id, solicitud_id, orden_compra_id) VALUES ($1,$2,$3)`, [s.tenantId, id, orden.id]);
      await q(`UPDATE solicitudes_compra SET estado = 'atendida' WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'atender', { orden: orden.id });
      await avisarSolicitantes(q, s, [id], `se atendió con la orden de compra N° ${orden.numero}`);
      return this.leer(q, id);
    });
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'solicitud_compra', entidadId: id, accion, cambios, ip: s.ip });
  }
}
