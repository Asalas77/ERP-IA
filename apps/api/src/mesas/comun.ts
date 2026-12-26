import { randomInt } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { precioDeLista } from '@erpia/dominio';
import { z } from 'zod';
import { prepararLineas, siguiente, totalesDe } from '../caja/lineas';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { tasaIva } from '../impuestos/parametros';
import { cargarContextoPrecios } from '../precios/contexto';
import { crearComandas } from '../restaurante/comandas';
import { type OpcionElegida, resolverModificadores } from '../restaurante/restaurante';

/** Lo que comparten las mesas, el QR de los comensales y el cobro en la caja. Sin servicios, para que la venta lo pueda usar. */

export const LineaMesaSchema = z.object({
  productoId: z.string().uuid(),
  cantidad: z.number().int().min(1).max(50),
  modificadores: z.array(z.string().uuid()).max(20).default([]),
  nota: z.string().trim().max(140).optional(),
});
export const LineasMesaSchema = z.array(LineaMesaSchema).min(1).max(40);
export type LineaMesa = z.infer<typeof LineaMesaSchema>;

/** Como queda guardada en el pedido. El precio es el del momento: el que se cobra lo calcula la caja. */
export interface LineaPedida {
  productoId: string;
  descripcion: string;
  cantidad: number;
  modificadores: OpcionElegida[];
  nota: string | null;
  precio: number;
}

export interface ConfiguracionMesas {
  pago: 'al_final' | 'al_pedir';
  mozos: 'todas' | 'propias';
  pedidosQr: boolean;
  qrAbreMesa: boolean;
}

export async function configuracionMesas(q: Q): Promise<ConfiguracionMesas> {
  const [f] = await q<{ pago: ConfiguracionMesas['pago']; mozos: ConfiguracionMesas['mozos']; pedidos_qr: boolean; qr_abre_mesa: boolean }>(
    `SELECT pago, mozos, pedidos_qr, qr_abre_mesa FROM mesas_configuracion`,
  );
  return f ? { pago: f.pago, mozos: f.mozos, pedidosQr: f.pedidos_qr, qrAbreMesa: f.qr_abre_mesa } : { pago: 'al_final', mozos: 'todas', pedidosQr: true, qrAbreMesa: false };
}

const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Código del QR: 60 bits al azar, sin letras que se confundan si alguien lo escribe. */
export const nuevoCodigo = () => Array.from({ length: 12 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');

/** Lo que se ofrece en una mesa: productos activos, por unidad y con precio. Los insumos (a $0) y los envases quedan fuera. */
const EN_CARTA = `p.activo AND p.precio > 0 AND p.unidad = 'UN' AND NOT p.es_envase`;

export async function cartaDe(q: Q, sucursalId: string) {
  const productos = await q<{ id: string; nombre: string; descripcion: string | null; precio: string; foto_id: string | null; categoria_id: string | null; es_alcohol: boolean; agotado: boolean; grupos: string[] }>(
    `SELECT p.id, p.nombre, p.descripcion, p.precio, p.foto_id, p.categoria_id, p.es_alcohol,
            EXISTS (SELECT 1 FROM carta_agotados a WHERE a.sucursal_id = $1 AND a.producto_id = p.id) AS agotado,
            COALESCE((SELECT json_agg(pg.grupo_id ORDER BY pg.orden) FROM producto_grupos_modificadores pg JOIN grupos_modificadores g ON g.id = pg.grupo_id AND g.activo
                       WHERE pg.producto_id = p.id), '[]') AS grupos
       FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id
      WHERE ${EN_CARTA} AND COALESCE(c.activa, true) ORDER BY lower(p.nombre)`,
    [sucursalId],
  );
  const categorias = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM categorias WHERE activa ORDER BY orden, lower(nombre)`);
  const grupos = await q<{ id: string; nombre: string; obligatorio: boolean; maximo: number; opciones: { id: string; nombre: string; precioExtra: number }[] }>(
    `SELECT g.id, g.nombre, g.obligatorio, g.maximo,
            COALESCE((SELECT json_agg(json_build_object('id', m.id, 'nombre', m.nombre, 'precioExtra', m.precio_extra) ORDER BY m.orden, m.nombre)
                        FROM modificadores m WHERE m.grupo_id = g.id AND m.activo), '[]') AS opciones
       FROM grupos_modificadores g WHERE g.activo`,
  );
  const { lista } = await cargarContextoPrecios(q, { sucursalId });
  const usadas = new Set(productos.map((p) => p.categoria_id));
  return {
    categorias: categorias.filter((c) => usadas.has(c.id)),
    grupos: grupos.map((g) => ({ ...g, maximo: Number(g.maximo), opciones: g.opciones.map((o) => ({ ...o, precioExtra: Number(o.precioExtra) })) })),
    productos: productos.map((p) => ({
      id: p.id, nombre: p.nombre, descripcion: p.descripcion, foto: p.foto_id, categoriaId: p.categoria_id, esAlcohol: p.es_alcohol, agotado: p.agotado, grupos: p.grupos,
      precio: precioDeLista({ id: p.id, categoriaId: p.categoria_id, precio: Number(p.precio) }, lista),
    })),
  };
}

/** Revisa lo pedido contra la carta y sus opciones, y lo deja con sus nombres y precios. */
export async function validarPedido(q: Q, sucursalId: string, lineas: LineaMesa[]): Promise<LineaPedida[]> {
  const ids = [...new Set(lineas.map((l) => l.productoId))];
  const filas = await q<{ id: string; nombre: string; precio: string; categoria_id: string | null; agotado: boolean }>(
    `SELECT p.id, p.nombre, p.precio, p.categoria_id, EXISTS (SELECT 1 FROM carta_agotados a WHERE a.sucursal_id = $2 AND a.producto_id = p.id) AS agotado
       FROM productos p WHERE p.id = ANY($1::uuid[]) AND ${EN_CARTA}`,
    [ids, sucursalId],
  );
  const { lista } = await cargarContextoPrecios(q, { sucursalId, productoIds: ids });
  const salida: LineaPedida[] = [];
  for (const l of lineas) {
    const p = filas.find((x) => x.id === l.productoId);
    if (!p) throw new BadRequestException('Uno de los productos ya no está en la carta: actualízala');
    if (p.agotado) throw new ConflictException({ message: `${p.nombre} se acabó por hoy: quítalo del pedido`, codigo: 'agotado', productoId: p.id });
    const modificadores = await resolverModificadores(q, p, l.modificadores);
    salida.push({
      productoId: p.id, descripcion: p.nombre, cantidad: l.cantidad, modificadores, nota: l.nota || null,
      precio: precioDeLista({ id: p.id, categoriaId: p.categoria_id, precio: Number(p.precio) }, lista) + modificadores.reduce((t, m) => t + m.precioExtra, 0),
    });
  }
  return salida;
}

/** Cuánto suma una cuenta con los precios y promociones de ahora: lo mismo que calculará la caja. */
export async function totalDe(q: Q, tenantId: string, sucursalId: string, lineas: LineaPedida[]): Promise<number> {
  if (!lineas.length) return 0;
  try {
    // Sin descuentos manuales no se revisa ningún permiso: basta con la empresa.
    const sesion = { tenantId, permisos: [], esDueno: false } as unknown as Sesion;
    const preparadas = await prepararLineas(q, sesion, lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, descuentoPorcentaje: 0, modificadores: l.modificadores.map((m) => m.id) })), { sucursalId });
    return totalesDe(preparadas, 'boleta', await tasaIva(q)).total;
  } catch (e) {
    // Un producto u opción que se desactivó después de pedirse: vale lo que se le mostró a quien lo pidió.
    if (e instanceof BadRequestException) return lineas.reduce((t, l) => t + l.precio * l.cantidad, 0);
    throw e;
  }
}

/** Manda un pedido aprobado a la cocina y al bar, con su número y el nombre de la mesa. */
export async function enviarACocina(q: Q, p: { id: string; tenantId: string; sucursalId: string; mesa: string; lineas: LineaPedida[] }): Promise<void> {
  const numero = await siguiente(q, p.tenantId, `pedido:${p.sucursalId}:${hoyEnChile()}`);
  const estaciones = await estacionesDe(q, p.lineas.map((l) => l.productoId));
  await crearComandas(
    q, { tenantId: p.tenantId, mesaPedidoId: p.id, mesa: p.mesa, sucursalId: p.sucursalId, pedido: numero },
    p.lineas.map((l) => ({ estacion: estaciones.get(l.productoId) ?? null, descripcion: l.descripcion, cantidad: l.cantidad, modificadores: l.modificadores.map((m) => m.nombre), nota: l.nota })),
  );
  await q(`UPDATE mesas_pedidos SET numero = $2, enviado_en = now() WHERE id = $1`, [p.id, numero]);
}

async function estacionesDe(q: Q, ids: string[]) {
  const filas = await q<{ id: string; estacion: 'cocina' | 'bar' | null }>(`SELECT p.id, c.estacion FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`, [ids]);
  return new Map(filas.map((f) => [f.id, f.estacion]));
}

/* ------------------------------------------------------------------------------------------- cobro en la caja */

const claveLinea = (l: { productoId: string; modificadores: string[]; nota?: string | null }) => `${l.productoId}|${[...l.modificadores].sort().join(',')}|${l.nota ?? ''}`;

export interface CobroMesa {
  mesa: string;
  /** De quién es la propina. */
  mozoId: string | null;
  cerrar: boolean;
  pedidos: { id: string; enviado: boolean; lineas: LineaPedida[] }[];
}

/**
 * Bloquea la cuenta que se va a cobrar y revisa que la caja tenga a la vista todo lo pedido: si alguien pidió algo más
 * mientras se armaba el cobro, se rechaza para volver a cargarla.
 */
export async function bloquearCuenta(q: Q, d: { cuentaId: string; pedidoIds: string[]; sucursalId: string }): Promise<CobroMesa> {
  const [c] = await q<{ estado: string; sucursal_id: string; mesa_id: string; mozo_id: string | null }>(`SELECT estado, sucursal_id, mesa_id, mozo_id FROM mesas_cuentas WHERE id = $1 FOR UPDATE`, [d.cuentaId]);
  if (!c) throw new BadRequestException('La cuenta de la mesa no existe');
  if (c.sucursal_id !== d.sucursalId) throw new BadRequestException('Esa mesa es de otra sucursal');
  if (c.estado !== 'abierta') throw new ConflictException('La cuenta de esa mesa ya se cerró');
  const [mesa] = await q<{ nombre: string }>(`SELECT nombre FROM mesas WHERE id = $1`, [c.mesa_id]);
  const pedidos = await q<{ id: string; estado: string; enviado_en: Date | null; lineas: LineaPedida[] }>(
    `SELECT id, estado, enviado_en, lineas FROM mesas_pedidos WHERE cuenta_id = $1 AND venta_id IS NULL AND estado IN ('por_aprobar', 'aprobado') ORDER BY creado_en`,
    [d.cuentaId],
  );
  if (pedidos.some((p) => p.estado === 'por_aprobar')) throw new ConflictException({ message: `La mesa ${mesa.nombre} tiene un pedido por aprobar: resuélvelo antes de cobrar`, codigo: 'mesa_cambio' });
  const esperados = new Set(d.pedidoIds);
  if (pedidos.length !== esperados.size || pedidos.some((p) => !esperados.has(p.id))) {
    throw new ConflictException({ message: `La cuenta de la mesa ${mesa.nombre} cambió mientras la cobrabas: vuelve a cargarla`, codigo: 'mesa_cambio' });
  }
  return { mesa: mesa.nombre, mozoId: c.mozo_id, cerrar: (await configuracionMesas(q)).pago === 'al_final', pedidos: pedidos.map((p) => ({ id: p.id, enviado: p.enviado_en !== null, lineas: p.lineas })) };
}

/** Compara lo que se cobra con lo pedido: qué falta mandar a la cocina y qué se quitó de la cuenta. */
export function compararConPedido<L extends { productoId: string; cantidad: number; modificadores: string[]; nota?: string | null }>(vendidas: L[], cobro: CobroMesa) {
  const sumar = (pedidos: CobroMesa['pedidos']) => {
    const m = new Map<string, number>();
    for (const l of pedidos.flatMap((p) => p.lineas)) {
      const k = claveLinea({ ...l, modificadores: l.modificadores.map((x) => x.id) });
      m.set(k, (m.get(k) ?? 0) + l.cantidad);
    }
    return m;
  };
  const enviadas = sumar(cobro.pedidos.filter((p) => p.enviado));
  const porEnviar: L[] = [];
  const cobradas = new Map<string, number>();
  for (const l of vendidas) {
    const k = claveLinea(l);
    cobradas.set(k, (cobradas.get(k) ?? 0) + l.cantidad);
    const ya = Math.min(enviadas.get(k) ?? 0, l.cantidad);
    enviadas.set(k, (enviadas.get(k) ?? 0) - ya);
    if (l.cantidad > ya) porEnviar.push({ ...l, cantidad: l.cantidad - ya });
  }
  const quitadas: { descripcion: string; cantidad: number }[] = [];
  const vistas = new Set<string>();
  for (const l of cobro.pedidos.flatMap((p) => p.lineas)) {
    const k = claveLinea({ ...l, modificadores: l.modificadores.map((x) => x.id) });
    if (vistas.has(k)) continue;
    vistas.add(k);
    const falta = (sumar(cobro.pedidos).get(k) ?? 0) - (cobradas.get(k) ?? 0);
    if (falta > 0) quitadas.push({ descripcion: l.descripcion, cantidad: falta });
  }
  return { porEnviar, quitadas };
}

/** Deja los pedidos cobrados en la venta y, si se paga al final, cierra la cuenta. */
export async function cerrarCobro(q: Q, d: { cuentaId: string; ventaId: string; cobro: CobroMesa }) {
  await q(`UPDATE mesas_pedidos SET venta_id = $2, enviado_en = COALESCE(enviado_en, now()) WHERE id = ANY($1::uuid[])`, [d.cobro.pedidos.map((p) => p.id), d.ventaId]);
  await q(`UPDATE mesas_cuentas SET llamado = NULL, llamado_en = NULL, estado = CASE WHEN $2 THEN 'cerrada' ELSE estado END, cerrada_en = CASE WHEN $2 THEN now() END WHERE id = $1`, [d.cuentaId, d.cobro.cerrar]);
}
