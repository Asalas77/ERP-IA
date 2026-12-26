import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService } from '../comun/db.service';
import { DemasiadosIntentos, LimitadorVentana } from '../comun/limitador';
import { parametros } from '../parametros/parametros';
import { cartaDe, configuracionMesas, type LineaPedida, LineasMesaSchema, validarPedido } from './comun';
import { avanceDe } from './mesas.service';

export const PedidoQrSchema = z.object({
  /** Lo genera el celular: si el envío se repite, no se duplica. */
  id: z.string().uuid(),
  /** Número al azar que guarda el celular, para mostrarle solo sus pedidos. */
  dispositivo: z.string().uuid(),
  /** Para que el mozo sepa a quién llevarle el plato. */
  nombre: z.string().trim().max(40).optional(),
  lineas: LineasMesaSchema,
});
export const DispositivoSchema = z.object({ dispositivo: z.string().uuid() });
export const LlamarSchema = z.object({ para: z.enum(['mozo', 'cuenta']) });

const MINUTO = 60_000;

/**
 * Lo que ve y puede hacer quien escanea el QR de una mesa. Es público: no hay sesión, y el código de la mesa solo permite leer la
 * carta, dejar pedidos por aprobar y llamar al mozo. Nada llega a la cocina sin que alguien del local lo apruebe.
 */
@Injectable()
export class QrService {
  /** En un local muchos celulares salen por la misma IP (el wifi): los límites por IP son amplios y el que aprieta es por mesa. */
  activo = process.env.LIMITES_AUTH !== 'off';
  lecturasPorIp = new LimitadorVentana(600, MINUTO);
  pedidosPorIp = new LimitadorVentana(120, 10 * MINUTO);
  pedidosPorMesa = new LimitadorVentana(20, 10 * MINUTO);

  constructor(private readonly db: DbService) {}

  limitar(tipo: 'leer' | 'pedir', ip: string, codigo: string) {
    if (!this.activo) return;
    const s = tipo === 'leer' ? this.lecturasPorIp.consumir(ip) : this.pedidosPorIp.consumir(ip) || this.pedidosPorMesa.consumir(codigo);
    if (s) throw new DemasiadosIntentos('Demasiados pedidos seguidos: espera un momento o llama al mozo', s);
  }

  /** La mesa del código, antes de saber de qué empresa es: la política buscar_por_codigo deja leer solo esa fila. */
  private async mesaDe(codigo: string) {
    const m = await this.db.transaccion(async (t) => {
      await t.q(`SELECT set_config('app.mesa_codigo', $1, true)`, [codigo]);
      const [f] = await t.q<{ id: string; tenant_id: string; sucursal_id: string; nombre: string; local: string }>(
        `SELECT m.id, m.tenant_id, m.sucursal_id, m.nombre, COALESCE(te.nombre_fantasia, te.razon_social) AS local
           FROM mesas m JOIN tenants te ON te.id = m.tenant_id WHERE m.codigo = $1 AND m.activa AND te.estado <> 'suspendida'`,
        [codigo],
      );
      return f;
    });
    if (!m) throw new NotFoundException('Este código ya no sirve: pide ayuda al personal del local');
    return m;
  }

  async carta(codigo: string) {
    const m = await this.mesaDe(codigo);
    return this.db.tx(m.tenant_id, async (q) => {
      const c = await configuracionMesas(q);
      const [abierta] = await q(`SELECT 1 FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta'`, [m.id]);
      return { local: m.local, mesa: m.nombre, pideDesdeAqui: c.pedidosQr, mesaAbierta: Boolean(abierta) || c.qrAbreMesa, pago: c.pago, carta: await cartaDe(q, m.sucursal_id) };
    });
  }

  /** Los pedidos de este celular en la cuenta abierta. Los de otros comensales no se muestran. */
  async misPedidos(codigo: string, dispositivo: string) {
    const m = await this.mesaDe(codigo);
    return this.db.tx(m.tenant_id, async (q) => {
      const c = await configuracionMesas(q);
      const [cu] = await q<{ id: string; llamado: string | null }>(`SELECT id, llamado FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta'`, [m.id]);
      if (!cu) return { mesaAbierta: c.qrAbreMesa, llamado: null, pedidos: [] };
      const pedidos = await q<{ id: string; estado: 'por_aprobar' | 'aprobado' | 'rechazado' | 'anulado'; lineas: LineaPedida[]; motivo: string | null; enviado_en: Date | null; creado_en: Date; comandas: number; listas: number }>(
        `SELECT p.id, p.estado, p.lineas, p.motivo, p.enviado_en, p.creado_en, k.comandas, k.listas FROM mesas_pedidos p
          CROSS JOIN LATERAL (SELECT count(*)::int AS comandas, count(*) FILTER (WHERE co.estado = 'lista')::int AS listas FROM comandas co
                               WHERE co.estado <> 'anulada' AND (co.mesa_pedido_id = p.id OR (p.numero IS NULL AND co.venta_id = p.venta_id))) k
          WHERE p.cuenta_id = $1 AND p.dispositivo = $2 ORDER BY p.creado_en DESC LIMIT 50`,
        [cu.id, dispositivo],
      );
      return {
        mesaAbierta: true, llamado: cu.llamado,
        pedidos: pedidos.map((p) => ({
          id: p.id, avance: avanceDe(p), motivo: p.motivo, creadoEn: p.creado_en, total: p.lineas.reduce((t, l) => t + l.precio * l.cantidad, 0),
          lineas: p.lineas.map((l) => ({ descripcion: l.descripcion, cantidad: l.cantidad, modificadores: l.modificadores.map((x) => x.nombre), nota: l.nota })),
        })),
      };
    });
  }

  async pedir(codigo: string, d: z.infer<typeof PedidoQrSchema>) {
    const m = await this.mesaDe(codigo);
    await this.db.tx(m.tenant_id, async (q) => {
      const c = await configuracionMesas(q);
      if (!c.pedidosQr) throw new ConflictException('Aquí los pedidos los toma el mozo');
      // La mesa primero: dos celulares que piden a la vez en una mesa cerrada abren una sola cuenta.
      await q(`SELECT 1 FROM mesas WHERE id = $1 FOR UPDATE`, [m.id]);
      const [repetido] = await q(`SELECT 1 FROM mesas_pedidos WHERE id = $1`, [d.id]);
      if (repetido) return;
      let [cu] = await q<{ id: string }>(`SELECT id FROM mesas_cuentas WHERE mesa_id = $1 AND estado = 'abierta' FOR UPDATE`, [m.id]);
      if (!cu) {
        if (!c.qrAbreMesa) throw new ConflictException({ message: 'Tu mesa todavía no está abierta: avísale al mozo para poder pedir', codigo: 'mesa_cerrada' });
        [cu] = await q<{ id: string }>(`INSERT INTO mesas_cuentas (tenant_id, mesa_id, sucursal_id) VALUES ($1,$2,$3) RETURNING id`, [m.tenant_id, m.id, m.sucursal_id]);
      }
      const { mesaPedidosPendientes } = await parametros(q);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM mesas_pedidos WHERE cuenta_id = $1 AND estado = 'por_aprobar'`, [cu.id]);
      if (n >= mesaPedidosPendientes) throw new ConflictException('Tu mesa ya tiene varios pedidos esperando al mozo: aguarda a que los revise');
      const lineas = await validarPedido(q, m.sucursal_id, d.lineas);
      await q(
        `INSERT INTO mesas_pedidos (id, tenant_id, cuenta_id, origen, estado, dispositivo, comensal, lineas) VALUES ($1,$2,$3,'comensal','por_aprobar',$4,$5,$6)`,
        [d.id, m.tenant_id, cu.id, d.dispositivo, d.nombre || null, JSON.stringify(lineas)],
      );
    });
    return this.misPedidos(codigo, d.dispositivo);
  }

  async llamar(codigo: string, para: 'mozo' | 'cuenta') {
    const m = await this.mesaDe(codigo);
    return this.db.tx(m.tenant_id, async (q) => {
      // Pedir la cuenta pesa más que llamar al mozo: un llamado posterior no la borra.
      const filas = await q(
        `UPDATE mesas_cuentas SET llamado = CASE WHEN llamado = 'cuenta' THEN 'cuenta' ELSE $2 END, llamado_en = COALESCE(llamado_en, now()) WHERE mesa_id = $1 AND estado = 'abierta' RETURNING id`,
        [m.id, para],
      );
      if (!filas.length) throw new ConflictException({ message: 'Tu mesa todavía no está abierta: avísale al mozo', codigo: 'mesa_cerrada' });
      return { ok: true };
    });
  }
}
