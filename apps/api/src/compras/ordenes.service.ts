import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { impuestosAdicionales, normalizarRut, tasaAdicional } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { contabilizar } from '../contabilidad/automaticos';
import { ajustarOrden, recibirDeOrden } from '../contratos/consumo';
import { contratosDeLineas, lineasVigentes } from '../contratos/vigentes';
import { tienePermiso } from '../permisos/catalogo';
import { evaluarOrden, MOTIVO_EXCESO, PresupuestoOrden, textoExceso } from '../presupuestos/control-ordenes';
import { LotesEntradaSchema } from '../stock/lotes';
import { bloquearProductos, registrarMovimiento } from '../stock/movimientos';
import { parametrosTributarios } from '../impuestos/parametros';
import { pagosConAnticipo } from './anticipos';
import { aprobacionDe, cancelarDe, elegirFlujo, exigirSinAprobacionEnCurso, flujosDe, solicitar, type Solicitud } from '../aprobaciones/control';
import { actualizarEstadoOrden } from './compras.service';

export const OrdenSchema = z.object({
  proveedorId: z.string().uuid(),
  sucursalId: z.string().uuid(),
  fechaEntrega: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  nota: z.string().trim().max(500).optional(),
  lineas: z
    .array(z.object({ productoId: z.string().uuid(), cantidad: z.number().positive().max(1e9), costoUnitario: z.number().min(0).max(1e10) }))
    .min(1)
    .max(300),
});

/** Simulación del control del presupuesto de una orden (hito C8.1): las líneas, la sucursal y la fecha de entrega. */
export const EvaluarOrdenSchema = OrdenSchema.omit({ proveedorId: true, nota: true }).extend({ proveedorId: z.string().uuid().optional() });

export const RecepcionSchema = z.object({
  documento: z.string().trim().max(60).optional(),
  nota: z.string().trim().max(500).optional(),
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(), cantidad: z.number().positive().max(1e9), costoUnitario: z.number().min(0).max(1e10).optional(),
        /** Lotes que llegaron (hito M2), en unidades del producto. Lo que no se indique entra sin lote. */
        lotes: LotesEntradaSchema.optional(),
        ubicacionId: z.string().uuid().optional(),
      }),
    )
    .min(1)
    .max(300),
});

/** Aprobar: con el control «bloquear» y una orden que excede, hay que confirmar el exceso con un motivo (hito C8.1). */
export const AprobarOrdenSchema = z.object({
  confirmarExceso: z.boolean().optional(),
  motivo: z.string().trim().min(3).max(300).optional(),
});

export const ListarOrdenesSchema = z.object({
  estado: z.enum(['por_aprobar', 'aprobada', 'recibida_parcial', 'recibida', 'cerrada', 'anulada', 'abiertas']).optional(),
  proveedorId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

@Injectable()
export class OrdenesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Quien tiene el permiso de aprobar deja la orden aprobada al crearla; si no, queda esperando aprobación, salvo que
   * quepa en el monto que la empresa deja pedir por día sin aprobación (`compra_sin_aprobacion`). Con un
   * presupuesto vigente y control (hito C8.1): «advertir» la marca si excede; «bloquear» la deja siempre por aprobar si
   * excede, aunque quien la crea pueda aprobar.
   */
  crear(s: Sesion, d: z.infer<typeof OrdenSchema>) {
    return this.db.tx(s.tenantId, (q) => this.crearEn(q, s, d));
  }

  /** Crea la orden en una transacción ya abierta (la usan también las compras sugeridas del hito C8.2). */
  /** `porAprobar`: queda esperando que alguien la revise, aunque quien la crea pueda aprobarla (compras recurrentes en borrador). */
  async crearEn(q: Q, s: Sesion, d: z.infer<typeof OrdenSchema>, opciones: { porAprobar?: boolean } = {}) {
    const [proveedor] = await q(`SELECT id, activo FROM proveedores WHERE id = $1`, [d.proveedorId]);
    if (!proveedor) throw new NotFoundException('El proveedor no existe');
    if (!proveedor.activo) throw new BadRequestException('El proveedor está inactivo');
    const [sucursal] = await q(`SELECT activa FROM sucursales WHERE id = $1`, [d.sucursalId]);
    if (!sucursal?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
    const productos = await q<{ id: string; nombre: string; tipo: string }>(`SELECT id, nombre, tipo FROM productos WHERE id = ANY($1::uuid[])`, [d.lineas.map((l) => l.productoId)]);
    const porId = new Map(productos.map((p) => [p.id, p]));
    for (const l of d.lineas) {
      const p = porId.get(l.productoId);
      if (!p) throw new BadRequestException('Uno de los productos no existe');
      if (p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} es un servicio: no se pide en una orden de compra`);
    }
    const contratos = await lineasVigentes(q, { tipo: 'compra', parteId: d.proveedorId, sucursalId: d.sucursalId, fecha: hoyEnChile(), productoIds: d.lineas.map((l) => l.productoId) });
    for (const [productoId, c] of Object.entries(contratos)) {
      const pedida = d.lineas.filter((l) => l.productoId === productoId).reduce((t, l) => t + l.cantidad, 0);
      if (c.alAgotar === 'bloquear' && c.disponible !== null && pedida > c.disponible) {
        throw new ConflictException({ message: `El contrato N° ${c.numero} no alcanza para ${porId.get(productoId)!.nombre}: quedan ${c.disponible.toLocaleString('es-CL')}`, codigo: 'contrato_agotado' });
      }
    }
    const presupuesto = await evaluarOrden(q, { sucursalId: d.sucursalId, fechaEntrega: d.fechaEntrega ?? null, lineas: d.lineas });
    const bloqueada = presupuesto?.control === 'bloquear' && presupuesto.excede;
    const neto = Math.round(d.lineas.reduce((a, l) => a + l.cantidad * l.costoUnitario, 0));
    // Con una regla de aprobación que calza manda la regla, también para quien tiene el permiso.
    const flujo = elegirFlujo(await flujosDe(q, 'orden_compra'), { monto: neto, sucursalIds: [d.sucursalId] });
    const puedeAprobar = !flujo && !opciones.porAprobar && tienePermiso(s, 'compras.aprobar');
    const fueraDeRegla = puedeAprobar || bloqueada || flujo ? null : opciones.porAprobar ? { espera: true, motivo: 'Para revisar antes de pedir' } : await this.fueraDeRegla(q, s, neto, d.lineas.some((l) => !l.costoUnitario));
    const porRegla = !flujo && !puedeAprobar && !bloqueada && !fueraDeRegla?.espera;
    const aprueba = !flujo && !bloqueada && (puedeAprobar || porRegla);
    const numero = await siguiente(q, s.tenantId, 'orden_compra');
    const [o] = await q(
      `INSERT INTO ordenes_compra (tenant_id, numero, proveedor_id, sucursal_id, estado, fecha_entrega, nota, neto, creada_por, aprobada_por, aprobada_en,
                                   excede_presupuesto, presupuesto_control, motivo_por_aprobar, aprobada_por_regla)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $11 THEN now() END, $12, $13, $14, $15) RETURNING id`,
      [
        s.tenantId, numero, d.proveedorId, d.sucursalId, aprueba ? 'aprobada' : 'por_aprobar', d.fechaEntrega ?? null, d.nota ?? null, neto, s.usuarioId,
        aprueba && !porRegla ? s.usuarioId : null, aprueba, presupuesto?.excede ?? false, presupuesto ? JSON.stringify(presupuesto) : null, bloqueada ? MOTIVO_EXCESO : flujo ? `Espera la aprobación de la regla «${flujo.nombre}»` : (fueraDeRegla?.motivo ?? null), porRegla,
      ],
    );
    await q(
      `INSERT INTO orden_compra_lineas (tenant_id, orden_compra_id, linea, producto_id, descripcion, cantidad, costo_unitario, contrato_linea_id)
       SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.costo, x.contrato_linea_id
         FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, costo numeric, contrato_linea_id uuid)`,
      [s.tenantId, o.id, JSON.stringify(d.lineas.map((l, i) => ({ linea: i + 1, producto_id: l.productoId, descripcion: porId.get(l.productoId)!.nombre, cantidad: l.cantidad, costo: l.costoUnitario, contrato_linea_id: contratos[l.productoId]?.lineaId ?? null })))],
    );
    await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_compra', entidadId: o.id, accion: 'crear', cambios: { numero, neto, aprobada: aprueba, ...(porRegla ? { aprobadaPorRegla: true } : {}), ...(presupuesto ? { excedePresupuesto: presupuesto.excede, control: presupuesto.control } : {}) }, ip: s.ip });
    if (aprueba) await ajustarOrden(q, s.tenantId, o.id, true);
    if (flujo) await solicitar(q, s, flujo, await this.solicitud(q, o.id));
    return this.obtenerEn(q, o.id, s);
  }

  /** Lo que se pide aprobar de una orden. */
  private async solicitud(q: Q, id: string): Promise<Solicitud> {
    const [o] = await q(
      `SELECT o.numero, o.neto, o.sucursal_id, o.creada_por, o.nota, p.razon_social, su.nombre AS sucursal
         FROM ordenes_compra o JOIN proveedores p ON p.id = o.proveedor_id JOIN sucursales su ON su.id = o.sucursal_id WHERE o.id = $1`,
      [id],
    );
    const lineas = await q<{ descripcion: string; cantidad: string }>(`SELECT descripcion, cantidad FROM orden_compra_lineas WHERE orden_compra_id = $1 ORDER BY linea`, [id]);
    return {
      titulo: `Orden de compra N° ${o.numero} · ${o.razon_social}`, monto: Number(o.neto), sucursalIds: [o.sucursal_id], solicitanteId: o.creada_por,
      documento: { tipo: 'orden_compra', id }, payload: { id },
      detalle: [
        { etiqueta: 'Proveedor', valor: o.razon_social }, { etiqueta: 'Sucursal', valor: o.sucursal },
        ...lineas.slice(0, 20).map((l, i) => ({ etiqueta: `Línea ${i + 1}`, valor: `${Number(l.cantidad).toLocaleString('es-CL')} × ${l.descripcion}` })),
        ...(o.nota ? [{ etiqueta: 'Nota', valor: o.nota as string }] : []),
      ],
    };
  }

  /**
   * Regla por monto: si la orden de quien no puede aprobar debe esperar aprobación, y por qué. Cuenta lo que ya pidió
   * hoy con la regla, para que no se esquive partiendo la compra; el candado evita que dos órdenes a la vez usen el
   * mismo monto. Lo anulado no cuenta. Sin costo no se sabe cuánto se compra: espera.
   */
  private async fueraDeRegla(q: Q, s: Sesion, neto: number, sinCosto: boolean): Promise<{ espera: boolean; motivo: string | null }> {
    const [regla] = await q<{ limite: string }>(`SELECT compra_sin_aprobacion AS limite FROM tenants WHERE id = $1`, [s.tenantId]);
    const limite = Number(regla.limite);
    if (!limite) return { espera: true, motivo: null };
    if (sinCosto) return { espera: true, motivo: 'Tiene productos sin costo' };
    await q(`SELECT pg_advisory_xact_lock(hashtext('ordenes_compra:' || $1::text || ':' || $2::text))`, [s.tenantId, s.usuarioId]);
    const [r] = await q<{ total: string }>(
      `SELECT COALESCE(sum(neto), 0) AS total FROM ordenes_compra
        WHERE creada_por = $1 AND aprobada_por_regla AND estado <> 'anulada'
          AND creada_en >= date_trunc('day', now() AT TIME ZONE 'America/Santiago') AT TIME ZONE 'America/Santiago'`,
      [s.usuarioId],
    );
    if (Number(r.total) + neto <= limite) return { espera: false, motivo: null };
    return { espera: true, motivo: `Lo pedido en el día sin aprobación pasaría de $${limite.toLocaleString('es-CL')} netos` };
  }

  /**
   * Aprueba una orden por aprobar. Con un presupuesto vigente y control (hito C8.1) se recalcula el exceso: con
   * «bloquear» y si excede, solo la aprueba quien tiene `presupuestos.aprobar_exceso`, confirmando el exceso con un
   * motivo que queda en la auditoría; si no, 409 con el detalle. Con «advertir», se aprueba y queda marcada.
   */
  aprobar(s: Sesion, id: string, d: z.infer<typeof AprobarOrdenSchema> = {}) {
    return this.db.tx(s.tenantId, async (q) => {
      const [o] = await q(`SELECT estado, neto, sucursal_id FROM ordenes_compra WHERE id = $1 FOR UPDATE`, [id]);
      if (o?.estado === 'por_aprobar') {
        await exigirSinAprobacionEnCurso(q, 'orden_compra', id, 'Esta orden se aprueba en Aprobaciones');
        // Una orden que esperaba desde antes de la regla (o que se rechazó) entra ahora a sus etapas.
        const flujo = elegirFlujo(await flujosDe(q, 'orden_compra'), { monto: Number(o.neto), sucursalIds: [o.sucursal_id] });
        if (flujo) {
          await solicitar(q, s, flujo, await this.solicitud(q, id));
          return this.obtenerEn(q, id, s);
        }
      }
      return this.aprobarEn(q, s, id, d);
    });
  }

  /**
   * La aprobación misma. `porFlujo`: ya pasó por sus etapas, así que no se exige el permiso de aprobar; el exceso de
   * presupuesto que bloquea sigue mandando y lo confirma `excesoPor`, alguien de la solicitud con ese permiso.
   */
  async aprobarEn(q: Q, s: Sesion, id: string, d: z.infer<typeof AprobarOrdenSchema>, porFlujo?: { excesoPor: string | null; motivo: string }) {
      const [o] = await q(`SELECT * FROM ordenes_compra WHERE id = $1 FOR UPDATE`, [id]);
      if (!o) throw new NotFoundException('La orden de compra no existe');
      if (o.estado !== 'por_aprobar') throw new ConflictException(`No se puede aprobar una orden ${o.estado.replace('_', ' ')}`);
      const presupuesto = await this.evaluarExistente(q, o);
      const bloqueada = presupuesto?.control === 'bloquear' && presupuesto.excede;
      if (bloqueada && porFlujo && !porFlujo.excesoPor) {
        throw new ConflictException(`La orden excede el presupuesto (${textoExceso(presupuesto)}): la debe aprobar o reintentar alguien con el permiso para aprobar órdenes que exceden el presupuesto`);
      }
      if (bloqueada && !porFlujo) {
        if (!tienePermiso(s, 'presupuestos.aprobar_exceso')) {
          throw new ConflictException({
            message: `La orden excede el presupuesto (${textoExceso(presupuesto)}): solo la aprueba quien tiene el permiso para aprobar órdenes que exceden el presupuesto`,
            presupuesto,
          });
        }
        if (!d.confirmarExceso || !d.motivo) {
          throw new ConflictException({ message: `La orden excede el presupuesto (${textoExceso(presupuesto)}): confirma el exceso e indica el motivo`, presupuesto });
        }
      }
      await q(
        `UPDATE ordenes_compra SET estado = 'aprobada', aprobada_por = $2, aprobada_en = now(), excede_presupuesto = $3, presupuesto_control = $4, motivo_por_aprobar = NULL,
                exceso_aprobado_por = $5, exceso_motivo = $6, exceso_aprobado_en = CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END
          WHERE id = $1`,
        [id, s.usuarioId, presupuesto?.excede ?? false, presupuesto ? JSON.stringify(presupuesto) : null, bloqueada ? (porFlujo?.excesoPor ?? s.usuarioId) : null, bloqueada ? (porFlujo?.motivo ?? d.motivo) : null],
      );
      await ajustarOrden(q, s.tenantId, id, true);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_compra', entidadId: id, accion: 'aprobar',
        cambios: {
          estadoAnterior: o.estado,
          ...(presupuesto?.excede
            ? { excesoPresupuesto: { control: presupuesto.control, motivo: bloqueada ? (porFlujo?.motivo ?? d.motivo) : null, detalle: presupuesto.detalle.filter((x) => x.excede) } }
            : {}),
        },
        ip: s.ip,
      });
      return this.obtenerEn(q, id, s);
  }

  /** Simula el control del presupuesto de una orden antes de crearla (para el formulario). */
  evaluar(s: Sesion, d: z.infer<typeof EvaluarOrdenSchema>) {
    return this.db.tx(s.tenantId, async (q) => ({
      presupuesto: await evaluarOrden(q, { sucursalId: d.sucursalId, fechaEntrega: d.fechaEntrega ?? null, lineas: d.lineas }),
    }));
  }

  /** Recalcula el control de una orden ya creada (sin contarla en los compromisos). */
  private async evaluarExistente(q: Q, o: Record<string, any>): Promise<PresupuestoOrden | null> {
    const lineas = await q<{ producto_id: string; cantidad: string; costo_unitario: string }>(
      `SELECT producto_id, cantidad, costo_unitario FROM orden_compra_lineas WHERE orden_compra_id = $1`,
      [o.id],
    );
    const [{ creada }] = await q<{ creada: string }>(`SELECT (creada_en AT TIME ZONE 'America/Santiago')::date::text AS creada FROM ordenes_compra WHERE id = $1`, [o.id]);
    return evaluarOrden(
      q,
      {
        sucursalId: o.sucursal_id, fechaEntrega: fechaIso(o.fecha_entrega), creadaEl: creada,
        lineas: lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad), costoUnitario: Number(l.costo_unitario) })),
      },
      o.id,
    );
  }

  anular(s: Sesion, id: string) {
    return this.cambiarEstado(s, id, 'anular', ['por_aprobar', 'aprobada'], `estado = 'anulada'`);
  }

  /** Cierra una orden recibida en parte: lo que falta ya no llegará. */
  cerrar(s: Sesion, id: string) {
    return this.cambiarEstado(s, id, 'cerrar', ['recibida_parcial', 'aprobada'], `estado = 'cerrada'`);
  }

  private cambiarEstado(s: Sesion, id: string, accion: string, desde: string[], set: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [o] = await q<{ estado: string }>(`SELECT estado FROM ordenes_compra WHERE id = $1 FOR UPDATE`, [id]);
      if (!o) throw new NotFoundException('La orden de compra no existe');
      if (!desde.includes(o.estado)) throw new ConflictException(`No se puede ${accion} una orden ${o.estado.replace('_', ' ')}`);
      if (accion === 'anular') {
        const [{ n }] = await q<{ n: string }>(`SELECT count(*) AS n FROM recepciones WHERE orden_compra_id = $1`, [id]);
        if (Number(n) > 0) throw new ConflictException('La orden ya tiene mercadería recibida: ciérrala en vez de anularla');
        await cancelarDe(q, s, 'orden_compra', id);
      }
      await q(`UPDATE ordenes_compra SET ${set} WHERE id = $1`, set.includes('$2') ? [id, s.usuarioId] : [id]);
      await ajustarOrden(q, s.tenantId, id);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_compra', entidadId: id, accion, cambios: { estadoAnterior: o.estado }, ip: s.ip });
      return this.obtenerEn(q, id, s);
    });
  }

  /**
   * Recibe mercadería contra la orden: entra al stock con el costo de la orden (o el indicado) y avanza su estado. Se le
   * suma el impuesto adicional que traerá la factura si no se recupera (como el de las bebidas), porque es parte del costo.
   */
  recibir(s: Sesion, id: string, d: z.infer<typeof RecepcionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [o] = await q(`SELECT * FROM ordenes_compra WHERE id = $1 FOR UPDATE`, [id]);
      if (!o) throw new NotFoundException('La orden de compra no existe');
      if (!['aprobada', 'recibida_parcial'].includes(o.estado)) {
        throw new ConflictException(o.estado === 'por_aprobar' ? 'La orden aún no está aprobada' : `La orden está ${o.estado.replace('_', ' ')}`);
      }
      const lineas = await q<{ producto_id: string; costo_unitario: string; codigo_impuesto: number | null }>(
        `SELECT l.producto_id, l.costo_unitario, COALESCE(p.codigo_impuesto_adicional, b.codigo_impuesto_adicional) AS codigo_impuesto
           FROM orden_compra_lineas l JOIN productos p ON p.id = l.producto_id LEFT JOIN productos b ON b.id = p.pack_de WHERE l.orden_compra_id = $1`,
        [id],
      );
      const [{ extranjero }] = await q<{ extranjero: boolean }>(`SELECT extranjero FROM proveedores WHERE id = $1`, [o.proveedor_id]);
      const porProducto = new Map(lineas.map((l) => [l.producto_id, l]));
      const numero = await siguiente(q, s.tenantId, 'recepcion');
      const [r] = await q(
        `INSERT INTO recepciones (tenant_id, numero, orden_compra_id, proveedor_id, sucursal_id, documento, nota, recibida_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.tenantId, numero, id, o.proveedor_id, o.sucursal_id, d.documento ?? null, d.nota ?? null, s.usuarioId],
      );
      const parametros = await parametrosTributarios(q);
      let i = 0;
      // Productos bloqueados en orden de id antes de mover el stock: evita deadlocks con otras operaciones simultáneas.
      await bloquearProductos(q, d.lineas.map((l) => l.productoId));
      for (const l of d.lineas) {
        const oc = porProducto.get(l.productoId);
        if (!oc) throw new BadRequestException('Se recibió un producto que no está en la orden: agrégalo en otra orden o como ingreso de stock');
        const neto = l.costoUnitario ?? Number(oc.costo_unitario);
        const impuesto = extranjero ? 0 : Math.round(neto * tasaAdicional(parametros, oc.codigo_impuesto, 'costo', hoyEnChile()) * 100) / 10_000;
        const costo = neto + impuesto;
        await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: o.sucursal_id, tipo: 'ingreso', cantidad: l.cantidad, costoUnitario: costo,
          motivo: `Recepción N° ${numero} (OC N° ${o.numero})`, usuarioId: s.usuarioId, origen: { tipo: 'recepcion', id: r.id }, lotes: l.lotes,
          ubicaciones: l.ubicacionId ? [l.ubicacionId] : undefined,
        });
        await q(`INSERT INTO recepcion_lineas (tenant_id, recepcion_id, linea, producto_id, cantidad, costo_unitario, impuesto_unitario) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          s.tenantId, r.id, ++i, l.productoId, l.cantidad, costo, impuesto,
        ]);
        await q(`UPDATE orden_compra_lineas SET recibida = recibida + $3 WHERE orden_compra_id = $1 AND producto_id = $2`, [id, l.productoId, l.cantidad]);
      }
      await actualizarEstadoOrden(q, id);
      await recibirDeOrden(q, s.tenantId, id, { tipo: 'recepcion', id: r.id }, d.lineas);
      await ajustarOrden(q, s.tenantId, id);
      // Debe inventario / Haber recepciones por facturar, hasta que llegue la factura.
      await contabilizar(q, s.tenantId, { tipo: 'recepcion', id: r.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'orden_compra', entidadId: id, accion: 'recibir',
        cambios: { recepcion: numero, lineas: d.lineas.length, documento: d.documento ?? null }, ip: s.ip,
      });
      return this.obtenerEn(q, id, s);
    });
  }

  async listar(s: Sesion, f: z.infer<typeof ListarOrdenesSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `SELECT o.*, p.rut, p.dv, p.razon_social, su.nombre AS sucursal, u.nombre AS creada_por_nombre
           FROM ordenes_compra o JOIN proveedores p ON p.id = o.proveedor_id JOIN sucursales su ON su.id = o.sucursal_id JOIN usuarios u ON u.id = o.creada_por
          WHERE ($1::text IS NULL OR o.estado = $1 OR ($1 = 'abiertas' AND o.estado IN ('por_aprobar', 'aprobada', 'recibida_parcial')))
            AND ($2::uuid IS NULL OR o.proveedor_id = $2)
          ORDER BY o.creada_en DESC LIMIT $3`,
        [f.estado ?? null, f.proveedorId ?? null, f.limite],
      ),
    );
    return filas.map((o) => aOrden(o));
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id, s));
  }

  async obtenerEn(q: Q, id: string, s?: Sesion) {
    const [o] = await q(
      `SELECT o.*, p.rut, p.dv, p.razon_social, p.extranjero, su.nombre AS sucursal, u.nombre AS creada_por_nombre, a.nombre AS aprobada_por_nombre,
              x.nombre AS exceso_aprobado_por_nombre
         FROM ordenes_compra o JOIN proveedores p ON p.id = o.proveedor_id JOIN sucursales su ON su.id = o.sucursal_id
         JOIN usuarios u ON u.id = o.creada_por LEFT JOIN usuarios a ON a.id = o.aprobada_por LEFT JOIN usuarios x ON x.id = o.exceso_aprobado_por
        WHERE o.id = $1`,
      [id],
    );
    if (!o) throw new NotFoundException('La orden de compra no existe');
    const lineas = await q(
      `SELECT l.*, pr.sku, pr.unidad, pr.pack_cantidad, COALESCE(pb.control_lotes, pr.control_lotes) AS control_lotes,
              COALESCE(pr.codigo_impuesto_adicional, pb.codigo_impuesto_adicional) AS codigo_impuesto
         FROM orden_compra_lineas l JOIN productos pr ON pr.id = l.producto_id LEFT JOIN productos pb ON pb.id = pr.pack_de WHERE l.orden_compra_id = $1 ORDER BY l.linea`,
      [id],
    );
    const recepciones = await q(
      `SELECT r.id, r.numero, r.recibida_en, r.documento, u.nombre AS recibida_por FROM recepciones r JOIN usuarios u ON u.id = r.recibida_por
        WHERE r.orden_compra_id = $1 ORDER BY r.recibida_en`,
      [id],
    );
    const documentos = await q(`SELECT id, tipo, folio, total, estado FROM compras WHERE orden_compra_id = $1 ORDER BY fecha_emision`, [id]);
    const anticipos = await pagosConAnticipo(q, { ordenCompraId: id });
    const contratos = await contratosDeLineas(q, lineas.map((l) => l.contrato_linea_id));
    // Hito C8.1: por aprobar, el control se recalcula; en los demás estados, el que se calculó al crearla o aprobarla.
    const presupuesto = o.estado === 'por_aprobar' ? await this.evaluarExistente(q, o) : ((o.presupuesto_control as PresupuestoOrden | null) ?? null);
    const adicionales = o.extranjero
      ? { costo: 0, anticipo: 0 }
      : impuestosAdicionales(await parametrosTributarios(q), lineas.map((l) => ({ neto: Math.round(Number(l.cantidad) * Number(l.costo_unitario)), codigo: l.codigo_impuesto })), hoyEnChile());
    return {
      ...aOrden(o),
      aprobacion: s ? await aprobacionDe(q, s, 'orden_compra', id) : null,
      aprobadaPor: o.aprobada_por_nombre as string | null,
      aprobadaEn: o.aprobada_en as Date | null,
      aprobadaPorRegla: o.aprobada_por_regla as boolean,
      excesoAprobado: o.exceso_aprobado_por ? { por: o.exceso_aprobado_por_nombre as string, en: new Date(o.exceso_aprobado_en).toISOString(), motivo: o.exceso_motivo as string } : null,
      presupuesto,
      /** Impuestos adicionales que traerá la factura según los productos: los que se suman al costo al recibir y el anticipo de IVA. */
      impuestoCosto: adicionales.costo,
      ivaAnticipado: adicionales.anticipo,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id as string, descripcion: l.descripcion as string, sku: l.sku as string, unidad: l.unidad as string,
        cantidad: Number(l.cantidad), costoUnitario: Number(l.costo_unitario), recibida: Number(l.recibida),
        /** El contrato de compra que propone su precio; `precioDistinto`: se cambió. */
        contrato: contratos.get(l.contrato_linea_id) ?? null, precioDistinto: contratos.has(l.contrato_linea_id) && contratos.get(l.contrato_linea_id)!.precio !== Number(l.costo_unitario),
        controlLotes: l.control_lotes as boolean, packCantidad: l.pack_cantidad === null ? null : Number(l.pack_cantidad),
      })),
      recepciones: recepciones.map((r) => ({ id: r.id as string, numero: Number(r.numero), recibidaEn: r.recibida_en as Date, documento: r.documento as string | null, recibidaPor: r.recibida_por as string })),
      documentos: documentos.map((c) => ({ id: c.id as string, tipo: c.tipo as string, folio: c.folio === null ? null : Number(c.folio), total: Number(c.total), estado: c.estado as string })),
      /** Lo que se pagó por adelantado al proveedor por esta orden. */
      anticipos: anticipos.map((p) => ({ pagoId: p.id, numero: p.numero, fecha: p.fecha, anticipo: p.anticipo, disponible: p.disponible })),
    };
  }
}

function aOrden(o: Record<string, any>) {
  return {
    id: o.id as string,
    numero: Number(o.numero),
    estado: o.estado as string,
    proveedor: { id: o.proveedor_id as string, rut: o.rut === null ? null : normalizarRut({ cuerpo: o.rut, dv: o.dv }), razonSocial: o.razon_social as string },
    sucursal: { id: o.sucursal_id as string, nombre: o.sucursal as string },
    fechaEntrega: fechaIso(o.fecha_entrega),
    nota: o.nota as string | null,
    neto: Number(o.neto),
    excedePresupuesto: Boolean(o.excede_presupuesto),
    motivoPorAprobar: (o.motivo_por_aprobar as string | null) ?? null,
    creadaPor: o.creada_por_nombre as string,
    creadaEn: o.creada_en as Date,
  };
}
