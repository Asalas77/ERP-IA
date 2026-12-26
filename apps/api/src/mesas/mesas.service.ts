import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { urlWeb } from '../correo/correo.service';
import { tienePermiso } from '../permisos/catalogo';
import { cartaDe, type ConfiguracionMesas, configuracionMesas, enviarACocina, type LineaPedida, LineasMesaSchema, nuevoCodigo, totalDe, validarPedido } from './comun';

const Nombre = z.string().trim().min(1).max(30);
export const ConfiguracionMesasSchema = z.object({ pago: z.enum(['al_final', 'al_pedir']), mozos: z.enum(['todas', 'propias']), pedidosQr: z.boolean(), qrAbreMesa: z.boolean() });
export const CrearMesasSchema = z.object({ sucursalId: z.string().uuid(), nombres: z.array(Nombre).min(1).max(100) });
export const EditarMesaSchema = z.object({ nombre: Nombre.optional(), activa: z.boolean().optional(), nuevoCodigo: z.literal(true).optional() });
export const SucursalSchema = z.object({ sucursalId: z.string().uuid() });
export const AbrirMesaSchema = z.object({ comensales: z.number().int().min(1).max(100).optional() });
export const PedidoMozoSchema = z.object({ id: z.string().uuid(), lineas: LineasMesaSchema });
export const AprobarSchema = z.object({ lineas: LineasMesaSchema.optional() });
export const MotivoSchema = z.object({ motivo: z.string().trim().min(3).max(140) });
export const MoverSchema = z.object({ mesaId: z.string().uuid() });
export const AgotadoSchema = z.object({ sucursalId: z.string().uuid(), productoId: z.string().uuid(), agotado: z.boolean() });

interface FilaCuenta {
  id: string;
  mesa_id: string;
  mesa: string;
  sucursal_id: string;
  estado: string;
  mozo_id: string | null;
  mozo: string | null;
  comensales: number | null;
  llamado: 'mozo' | 'cuenta' | null;
  llamado_en: Date | null;
  abierta_en: Date;
}
interface FilaPedido {
  id: string;
  cuenta_id: string;
  origen: 'comensal' | 'mozo';
  estado: 'por_aprobar' | 'aprobado' | 'rechazado' | 'anulado';
  comensal: string | null;
  lineas: LineaPedida[];
  numero: number | null;
  motivo: string | null;
  resuelto_por: string | null;
  enviado_en: Date | null;
  venta_id: string | null;
  creado_en: Date;
  listas: number;
  comandas: number;
}

/** Con las comandas del pedido, vengan de su aprobación o de la venta que lo cobró: así se sabe si está listo. */
const SELECT_PEDIDOS = `SELECT p.id, p.cuenta_id, p.origen, p.estado, p.comensal, p.lineas, p.numero, p.motivo, u.nombre AS resuelto_por, p.enviado_en, p.venta_id, p.creado_en,
    k.comandas, k.listas
  FROM mesas_pedidos p LEFT JOIN usuarios u ON u.id = p.resuelto_por
  CROSS JOIN LATERAL (SELECT count(*)::int AS comandas, count(*) FILTER (WHERE co.estado = 'lista')::int AS listas FROM comandas co
                       WHERE co.estado <> 'anulada' AND (co.mesa_pedido_id = p.id OR (p.numero IS NULL AND co.venta_id = p.venta_id))) k`;

export const avanceDe = (p: Pick<FilaPedido, 'estado' | 'enviado_en' | 'comandas' | 'listas'>) =>
  p.estado !== 'aprobado' ? p.estado : !p.enviado_en ? ('por_pagar' as const) : p.comandas > 0 && p.listas < p.comandas ? ('en_preparacion' as const) : ('listo' as const);

/**
 * Mesas de un restaurante: cada una con una cuenta abierta a la que se suman pedidos, del mozo o de los comensales (por el QR,
 * que un mozo aprueba). Al cobrarla, la caja registra una sola venta (ver caja/ventas.service.ts).
 */
@Injectable()
export class MesasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------ configuración */

  configuracion(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => ({
      ...(await configuracionMesas(q)),
      /** Dirección pública de la instalación, para los QR; sin ella, la web usa la suya. */
      direccion: urlWeb() || null,
      mesas: await q(`SELECT id, sucursal_id AS "sucursalId", nombre, codigo, activa FROM mesas ORDER BY activa DESC, length(nombre), lower(nombre)`),
    }));
  }

  configurar(s: Sesion, d: ConfiguracionMesas) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO mesas_configuracion (tenant_id, pago, mozos, pedidos_qr, qr_abre_mesa) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id) DO UPDATE SET pago = EXCLUDED.pago, mozos = EXCLUDED.mozos, pedidos_qr = EXCLUDED.pedidos_qr, qr_abre_mesa = EXCLUDED.qr_abre_mesa`,
        [s.tenantId, d.pago, d.mozos, d.pedidosQr, d.qrAbreMesa],
      );
      await this.auditar(q, s, null, 'configurar_mesas', { ...d });
      return d;
    });
  }

  crear(s: Sesion, d: z.infer<typeof CrearMesasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [su] = await q(`SELECT 1 FROM sucursales WHERE id = $1 AND activa`, [d.sucursalId]);
      if (!su) throw new BadRequestException('La sucursal no existe o está inactiva');
      const repetidas = await q<{ nombre: string }>(`SELECT nombre FROM mesas WHERE sucursal_id = $1 AND lower(nombre) = ANY($2::text[])`, [d.sucursalId, d.nombres.map((n) => n.toLowerCase())]);
      if (repetidas.length || new Set(d.nombres.map((n) => n.toLowerCase())).size !== d.nombres.length) {
        throw new ConflictException(repetidas.length ? `Ya existe la mesa ${repetidas[0].nombre}` : 'Hay nombres de mesa repetidos');
      }
      for (const nombre of d.nombres) await q(`INSERT INTO mesas (tenant_id, sucursal_id, nombre, codigo) VALUES ($1,$2,$3,$4)`, [s.tenantId, d.sucursalId, nombre, nuevoCodigo()]);
      await this.auditar(q, s, null, 'crear_mesas', { nombres: d.nombres });
      return { creadas: d.nombres.length };
    });
  }

  editar(s: Sesion, id: string, d: z.infer<typeof EditarMesaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [m] = await q<{ sucursal_id: string; nombre: string }>(`SELECT sucursal_id, nombre FROM mesas WHERE id = $1 FOR UPDATE`, [id]);
      if (!m) throw new NotFoundException('La mesa no existe');
      if (d.nombre && (await q(`SELECT 1 FROM mesas WHERE sucursal_id = $1 AND lower(nombre) = lower($2) AND id <> $3`, [m.sucursal_id, d.nombre, id])).length) throw new ConflictException(`Ya existe la mesa ${d.nombre}`);
      if (d.activa === false && (await q(`SELECT 1 FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta'`, [id])).length) throw new ConflictException('La mesa tiene una cuenta abierta: ciérrala antes de desactivarla');
      await q(`UPDATE mesas SET nombre = COALESCE($2, nombre), activa = COALESCE($3, activa), codigo = COALESCE($4, codigo) WHERE id = $1`, [id, d.nombre ?? null, d.activa ?? null, d.nuevoCodigo ? nuevoCodigo() : null]);
      await this.auditar(q, s, id, d.nuevoCodigo ? 'renovar_qr' : 'editar_mesa', d.nuevoCodigo ? {} : d);
      return { ok: true };
    });
  }

  /* ------------------------------------------------------------------ atención */

  /** Las mesas de la sucursal, con lo que espera respuesta. */
  listar(s: Sesion, sucursalId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await configuracionMesas(q);
      const mesas = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM mesas WHERE sucursal_id = $1 AND activa ORDER BY length(nombre), lower(nombre)`, [sucursalId]);
      const cuentas = await this.cuentas(q, `cu.sucursal_id = $1 AND cu.estado = 'abierta'`, [sucursalId]);
      const pedidos = cuentas.length ? await q<FilaPedido>(`${SELECT_PEDIDOS} WHERE p.cuenta_id = ANY($1::uuid[]) AND p.estado IN ('por_aprobar', 'aprobado')`, [cuentas.map((x) => x.id)]) : [];
      const salida = [];
      for (const m of mesas) {
        const cu = cuentas.find((x) => x.mesa_id === m.id);
        const suyos = pedidos.filter((p) => p.cuenta_id === cu?.id);
        salida.push({
          id: m.id, nombre: m.nombre,
          cuenta: cu
            ? {
                id: cu.id, abiertaEn: cu.abierta_en, comensales: cu.comensales, mozo: cu.mozo_id ? { id: cu.mozo_id, nombre: cu.mozo! } : null, puedoAtender: this.atiende(s, c, cu),
                llamado: cu.llamado, llamadoEn: cu.llamado_en, porAprobar: suyos.filter((p) => p.estado === 'por_aprobar').length,
                listos: suyos.filter((p) => p.comandas > 0 && avanceDe(p) === 'listo' && !p.venta_id).length,
                total: await totalDe(q, s.tenantId, sucursalId, suyos.filter((p) => p.estado === 'aprobado' && !p.venta_id).flatMap((p) => p.lineas)),
              }
            : null,
        });
      }
      return { configuracion: c, mesas: salida };
    });
  }

  obtener(s: Sesion, cuentaId: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, s, cuentaId));
  }

  private async obtenerEn(q: Q, s: Sesion, cuentaId: string) {
    const c = await configuracionMesas(q);
    const [cu] = await this.cuentas(q, `cu.id = $1`, [cuentaId]);
    if (!cu) throw new NotFoundException('La cuenta no existe');
    const pedidos = await q<FilaPedido>(`${SELECT_PEDIDOS} WHERE p.cuenta_id = $1 ORDER BY p.creado_en`, [cuentaId]);
    const alcohol = new Set((await q<{ id: string }>(`SELECT id FROM productos WHERE es_alcohol AND id = ANY($1::uuid[])`, [pedidos.flatMap((p) => p.lineas.map((l) => l.productoId))])).map((x) => x.id));
    const porCobrar = pedidos.filter((p) => p.estado === 'aprobado' && !p.venta_id);
    return {
      id: cu.id, estado: cu.estado, mesa: { id: cu.mesa_id, nombre: cu.mesa }, sucursalId: cu.sucursal_id, abiertaEn: cu.abierta_en, comensales: cu.comensales,
      mozo: cu.mozo_id ? { id: cu.mozo_id, nombre: cu.mozo! } : null, puedoAtender: this.atiende(s, c, cu), llamado: cu.llamado, llamadoEn: cu.llamado_en, pago: c.pago,
      total: await totalDe(q, s.tenantId, cu.sucursal_id, porCobrar.flatMap((p) => p.lineas)),
      pedidos: pedidos.map((p) => ({
        id: p.id, origen: p.origen, avance: avanceDe(p), comensal: p.comensal, numero: p.numero, motivo: p.motivo, resueltoPor: p.resuelto_por, creadoEn: p.creado_en, cobrado: p.venta_id !== null,
        conAlcohol: p.lineas.some((l) => alcohol.has(l.productoId)), lineas: p.lineas,
      })),
    };
  }

  carta(s: Sesion, sucursalId: string) {
    return this.db.tx(s.tenantId, (q) => cartaDe(q, sucursalId));
  }

  marcarAgotado(s: Sesion, d: z.infer<typeof AgotadoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE id = $1`, [d.productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      if (d.agotado) await q(`INSERT INTO carta_agotados (tenant_id, sucursal_id, producto_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.tenantId, d.sucursalId, d.productoId]);
      else await q(`DELETE FROM carta_agotados WHERE sucursal_id = $1 AND producto_id = $2`, [d.sucursalId, d.productoId]);
      await this.auditar(q, s, d.productoId, d.agotado ? 'marcar_agotado' : 'reponer_en_carta', { producto: p.nombre });
      return { ok: true };
    });
  }

  abrir(s: Sesion, mesaId: string, d: z.infer<typeof AbrirMesaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [m] = await q<{ sucursal_id: string; activa: boolean }>(`SELECT sucursal_id, activa FROM mesas WHERE id = $1 FOR UPDATE`, [mesaId]);
      if (!m?.activa) throw new NotFoundException('La mesa no existe o está inactiva');
      const [ya] = await q<{ id: string }>(`SELECT id FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta'`, [mesaId]);
      if (ya) throw new ConflictException('La mesa ya está abierta');
      const [cu] = await q<{ id: string }>(`INSERT INTO mesas_cuentas (tenant_id, mesa_id, sucursal_id, mozo_id, comensales) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [s.tenantId, mesaId, m.sucursal_id, s.usuarioId, d.comensales ?? null]);
      await this.auditar(q, s, cu.id, 'abrir_mesa', {});
      return this.obtenerEn(q, s, cu.id);
    });
  }

  /** Pedido que toma el mozo: queda aprobado de inmediato. */
  pedir(s: Sesion, cuentaId: string, d: z.infer<typeof PedidoMozoSchema>) {
    return this.enCuenta(s, cuentaId, async (q, cu, c) => {
      const [repetido] = await q(`SELECT 1 FROM mesas_pedidos WHERE id = $1`, [d.id]);
      if (repetido) return;
      const lineas = await validarPedido(q, cu.sucursal_id, d.lineas);
      await q(
        `INSERT INTO mesas_pedidos (id, tenant_id, cuenta_id, origen, estado, lineas, resuelto_por, resuelto_en) VALUES ($1,$2,$3,'mozo','aprobado',$4,$5,now())`,
        [d.id, s.tenantId, cuentaId, JSON.stringify(lineas), s.usuarioId],
      );
      if (c.pago === 'al_final') await enviarACocina(q, { id: d.id, tenantId: s.tenantId, sucursalId: cu.sucursal_id, mesa: cu.mesa, lineas });
    });
  }

  /** Aprueba lo que pidió un comensal, tal cual o corregido, y lo manda a la cocina (si se paga al pedir, eso lo hace el cobro). */
  aprobar(s: Sesion, pedidoId: string, d: z.infer<typeof AprobarSchema>) {
    return this.enPedido(s, pedidoId, 'por_aprobar', async (q, cu, c, p) => {
      // Se revisa de nuevo aunque no se corrija: algo pudo agotarse mientras esperaba.
      const lineas = await validarPedido(q, cu.sucursal_id, d.lineas ?? p.lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, modificadores: l.modificadores.map((m) => m.id), nota: l.nota ?? undefined })));
      await q(`UPDATE mesas_pedidos SET estado = 'aprobado', lineas = $2, resuelto_por = $3, resuelto_en = now() WHERE id = $1`, [pedidoId, JSON.stringify(lineas), s.usuarioId]);
      if (c.pago === 'al_final') await enviarACocina(q, { id: pedidoId, tenantId: s.tenantId, sucursalId: cu.sucursal_id, mesa: cu.mesa, lineas });
    });
  }

  rechazar(s: Sesion, pedidoId: string, motivo: string) {
    return this.enPedido(s, pedidoId, 'por_aprobar', async (q) => {
      await q(`UPDATE mesas_pedidos SET estado = 'rechazado', motivo = $2, resuelto_por = $3, resuelto_en = now() WHERE id = $1`, [pedidoId, motivo, s.usuarioId]);
    });
  }

  /** Quita de la cuenta un pedido ya aprobado. Si la cocina ya lo tiene, solo quien puede anular ventas. */
  anular(s: Sesion, pedidoId: string, motivo: string) {
    return this.enPedido(s, pedidoId, 'aprobado', async (q, cu, _c, p) => {
      if (p.venta_id) throw new ConflictException('Ese pedido ya se cobró: haz una devolución en la caja');
      if (p.enviado_en && !tienePermiso(s, 'ventas.anular')) throw new ForbiddenException('La cocina ya tiene este pedido: pide a un encargado que lo anule');
      await q(`UPDATE mesas_pedidos SET estado = 'anulado', motivo = $2, resuelto_por = $3, resuelto_en = now() WHERE id = $1`, [pedidoId, motivo, s.usuarioId]);
      await q(`UPDATE comandas SET estado = 'anulada' WHERE mesa_pedido_id = $1`, [pedidoId]);
      await this.auditar(q, s, pedidoId, 'anular_pedido_mesa', { mesa: cu.mesa, motivo, lineas: p.lineas.map((l) => ({ descripcion: l.descripcion, cantidad: l.cantidad })) });
    });
  }

  /** El mozo toma la mesa (la abrió un comensal o la deja otro) y da por atendido el llamado. */
  atender(s: Sesion, cuentaId: string) {
    return this.enCuenta(s, cuentaId, async (q) => {
      await q(`UPDATE mesas_cuentas SET llamado = NULL, llamado_en = NULL WHERE id = $1`, [cuentaId]);
    });
  }

  tomar(s: Sesion, cuentaId: string) {
    return this.enCuenta(s, cuentaId, async (q, cu) => {
      if (cu.mozo_id === s.usuarioId) return;
      await q(`UPDATE mesas_cuentas SET mozo_id = $2 WHERE id = $1`, [cuentaId, s.usuarioId]);
      await this.auditar(q, s, cuentaId, 'tomar_mesa', { mesa: cu.mesa, antes: cu.mozo });
    });
  }

  mover(s: Sesion, cuentaId: string, mesaId: string) {
    return this.enCuenta(s, cuentaId, async (q, cu) => {
      const [m] = await q<{ nombre: string }>(`SELECT nombre FROM mesas WHERE id = $1 AND sucursal_id = $2 AND activa FOR UPDATE`, [mesaId, cu.sucursal_id]);
      if (!m) throw new BadRequestException('Esa mesa no existe en esta sucursal');
      if ((await q(`SELECT 1 FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta'`, [mesaId])).length) throw new ConflictException(`La mesa ${m.nombre} está ocupada`);
      await q(`UPDATE mesas_cuentas SET mesa_id = $2 WHERE id = $1`, [cuentaId, mesaId]);
      await q(`UPDATE comandas SET mesa = $2 WHERE estado = 'pendiente' AND mesa_pedido_id IN (SELECT id FROM mesas_pedidos WHERE cuenta_id = $1)`, [cuentaId, m.nombre]);
      await this.auditar(q, s, cuentaId, 'mover_mesa', { de: cu.mesa, a: m.nombre });
    });
  }

  /** Cierra una mesa sin nada por cobrar: se fueron sin pedir, o ya pagaron cada pedido. */
  liberar(s: Sesion, cuentaId: string) {
    return this.enCuenta(s, cuentaId, async (q, cu) => {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM mesas_pedidos WHERE cuenta_id = $1 AND venta_id IS NULL AND estado IN ('por_aprobar', 'aprobado')`, [cuentaId]);
      if (n) throw new ConflictException('La mesa tiene pedidos sin cobrar: cóbralos en la caja o anúlalos antes de liberarla');
      await q(`UPDATE mesas_cuentas SET estado = 'cerrada', cerrada_en = now(), llamado = NULL, llamado_en = NULL WHERE id = $1`, [cuentaId]);
      await this.auditar(q, s, cuentaId, 'liberar_mesa', { mesa: cu.mesa });
    });
  }

  /* ------------------------------------------------------------------ internos */

  private cuentas(q: Q, donde: string, valores: unknown[]) {
    return q<FilaCuenta>(
      `SELECT cu.id, cu.mesa_id, m.nombre AS mesa, cu.sucursal_id, cu.estado, cu.mozo_id, u.nombre AS mozo, cu.comensales, cu.llamado, cu.llamado_en, cu.abierta_en
         FROM mesas_cuentas cu JOIN mesas m ON m.id = cu.mesa_id LEFT JOIN usuarios u ON u.id = cu.mozo_id WHERE ${donde}`,
      valores,
    );
  }

  private atiende(s: Sesion, c: ConfiguracionMesas, cu: Pick<FilaCuenta, 'mozo_id'>): boolean {
    return c.mozos === 'todas' || !cu.mozo_id || cu.mozo_id === s.usuarioId || tienePermiso(s, 'mesas.todas');
  }

  /** Bloquea la cuenta abierta, revisa que esta persona la atienda, hace el cambio y la devuelve como quedó. */
  private enCuenta(s: Sesion, cuentaId: string, fn: (q: Q, cu: FilaCuenta, c: ConfiguracionMesas) => Promise<void>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.bloquear(q, s, cuentaId, fn);
      return this.obtenerEn(q, s, cuentaId);
    });
  }

  private async bloquear(q: Q, s: Sesion, cuentaId: string, fn: (q: Q, cu: FilaCuenta, c: ConfiguracionMesas) => Promise<void>) {
    // Siempre primero la cuenta: el cobro la bloquea igual, y así un pedido no se aprueba mientras se cobra.
    await q(`SELECT 1 FROM mesas_cuentas WHERE id = $1 FOR UPDATE`, [cuentaId]);
    const [cu] = await this.cuentas(q, `cu.id = $1`, [cuentaId]);
    if (!cu) throw new NotFoundException('La cuenta no existe');
    if (cu.estado !== 'abierta') throw new ConflictException('La cuenta de esa mesa ya se cerró');
    const c = await configuracionMesas(q);
    if (!this.atiende(s, c, cu)) throw new ForbiddenException(`La mesa ${cu.mesa} la atiende ${cu.mozo}`);
    // Con mesas propias, quien atiende una sin mozo se queda con ella.
    if (!cu.mozo_id) await q(`UPDATE mesas_cuentas SET mozo_id = $2 WHERE id = $1`, [cuentaId, s.usuarioId]);
    await fn(q, cu, c);
  }

  private enPedido(s: Sesion, pedidoId: string, estado: FilaPedido['estado'], fn: (q: Q, cu: FilaCuenta, c: ConfiguracionMesas, p: FilaPedido) => Promise<void>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [x] = await q<{ cuenta_id: string }>(`SELECT cuenta_id FROM mesas_pedidos WHERE id = $1`, [pedidoId]);
      if (!x) throw new NotFoundException('El pedido no existe');
      await this.bloquear(q, s, x.cuenta_id, async (_q, cu, c) => {
        const [p] = await q<FilaPedido>(`${SELECT_PEDIDOS} WHERE p.id = $1`, [pedidoId]);
        if (p.estado !== estado) throw new ConflictException(p.estado === 'por_aprobar' ? 'El pedido todavía no se aprueba' : `Ese pedido ya está ${p.estado}`);
        await fn(q, cu, c, p);
      });
      return this.obtenerEn(q, s, x.cuenta_id);
    });
  }

  private auditar(q: Q, s: Sesion, entidadId: string | null, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'mesa', entidadId, accion, cambios, ip: s.ip });
  }
}
