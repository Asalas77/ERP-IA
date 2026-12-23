import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { expect } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { contarSinAsiento } from '../src/contabilidad/automaticos';
import { Contexto, registrarEmpresa } from './harness';

/** Fecha a tantos días de hoy, en Chile. */
export const dia = (n: number) => sumarDias(hoyEnChile(), n);

export interface LoteEntrada {
  codigo: string;
  vencimiento?: string | null;
  cantidad: number;
}

/** Una empresa con dos sucursales y las cajas abiertas, para las pruebas de lotes y traslados (hito M2). */
export async function empresaConBodegas(ctx: Contexto, nombre = 'Bodegas de Prueba SpA') {
  const e = await registrarEmpresa(ctx, { razonSocial: nombre });
  const t = e.tokens.accessToken;
  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;

  const [centro] = await ok('GET', '/sucursales');
  const norte = await ok('POST', '/sucursales', { nombre: 'Norte' });
  const a = centro.id as string;
  const b = norte.id as string;
  const cajas: Record<string, string> = { [a]: centro.cajas[0].id, [b]: (await ok('POST', `/sucursales/${b}/cajas`, { nombre: 'Caja Norte', modoPos: 'rapido' })).id };
  for (const caja of Object.values(cajas)) await ok('POST', `/cajas/${caja}/turnos`, { fondoInicial: 0 });

  const precios = new Map<string, number>();
  const producto = async (n: string, extra: Record<string, unknown> = {}) => {
    const cuerpo = { nombre: n, precio: 1000, controlLotes: true, ...extra };
    const { id } = await ok('POST', '/productos', cuerpo);
    precios.set(id, cuerpo.precio);
    return id as string;
  };
  const ingresar = (productoId: string, cantidad: number, lotes?: LoteEntrada[], o: { sucursalId?: string; costo?: number } = {}) =>
    ok('POST', '/stock/movimientos', { productoId, sucursalId: o.sucursalId ?? a, tipo: 'ingreso', cantidad, costoUnitario: o.costo ?? 500, lotes });
  const vender = (lineas: [productoId: string, cantidad: number][], o: { sucursalId?: string; clienteId?: string } = {}) => {
    const total = lineas.reduce((n, [p, c]) => n + Math.round(precios.get(p)! * c), 0);
    const { efectivoACobrar } = calcularCobro(total, 0);
    return ok('POST', '/ventas', {
      id: randomUUID(), cajaId: cajas[o.sucursalId ?? a], clienteId: o.clienteId, lineas: lineas.map(([productoId, cantidad]) => ({ productoId, cantidad })),
      pagos: efectivoACobrar ? [{ medio: 'efectivo', monto: efectivoACobrar }] : [],
    });
  };
  const devolver = (ventaId: string, cantidad: number, linea = 1) =>
    ok('POST', `/ventas/${ventaId}/devoluciones`, { id: randomUUID(), motivo: 'Cambio de opinión', medio: 'transferencia', lineas: [{ linea, cantidad }] });
  /** { stock, sinLote, lotes: { código: cantidad } } de un producto en una sucursal. */
  const estante = async (productoId: string, sucursalId = a) => {
    const s = (await ok('GET', `/inventario/lotes?productoId=${productoId}`)).sucursales.find((x: any) => x.id === sucursalId);
    return { stock: s.stock, sinLote: s.sinLote, lotes: Object.fromEntries(s.lotes.map((l: any) => [l.codigo, l.cantidad])) };
  };
  const sinAsiento = () => ctx.db.tx(e.tenantId, (q) => contarSinAsiento(q, dia(-1), dia(1)));
  /** Las reglas que valen siempre, para todos los productos de la empresa. */
  const revisarLibro = async (cuando = '') => {
    const lotes = await sql(
      `SELECT COALESCE(s.lote_id, m.lote_id) AS lote, s.cantidad AS existencia, m.cantidad AS libro
         FROM (SELECT * FROM stock_lotes WHERE tenant_id = $1) s
         FULL JOIN (SELECT lote_id, sucursal_id, sum(cantidad) AS cantidad FROM movimientos_lote WHERE tenant_id = $1 GROUP BY 1, 2) m USING (lote_id, sucursal_id)
        WHERE s.cantidad IS DISTINCT FROM m.cantidad OR s.cantidad < 0`,
      [e.tenantId],
    );
    expect(lotes, `existencia y libro de cada lote ${cuando}`).toEqual([]);
    const estantes = await sql(
      `SELECT st.producto_id, st.sucursal_id, st.cantidad AS stock, l.cantidad AS lotes, k.cantidad AS kardex
         FROM stock st
         JOIN (SELECT producto_id, sucursal_id, sum(cantidad) AS cantidad FROM movimientos_stock GROUP BY 1, 2) k USING (producto_id, sucursal_id)
         LEFT JOIN (SELECT producto_id, sucursal_id, sum(cantidad) AS cantidad FROM stock_lotes GROUP BY 1, 2) l USING (producto_id, sucursal_id)
        WHERE st.tenant_id = $1 AND (st.cantidad <> k.cantidad OR COALESCE(l.cantidad, 0) > GREATEST(st.cantidad, 0))`,
      [e.tenantId],
    );
    expect(estantes, `los lotes no superan el stock ${cuando}`).toEqual([]);
    const filas = await sql(
      `SELECT m.id, m.cantidad, sum(ml.cantidad) AS lotes FROM movimientos_lote ml JOIN movimientos_stock m ON m.id = ml.movimiento_id
        WHERE ml.tenant_id = $1 GROUP BY m.id HAVING abs(sum(ml.cantidad)) > abs(m.cantidad) OR bool_or(sign(ml.cantidad) <> sign(m.cantidad))`,
      [e.tenantId],
    );
    expect(filas, `cada fila del kardex cubre sus lotes ${cuando}`).toEqual([]);
  };
  return { ...e, t, a, b, cajas, llamar, ok, sql, producto, ingresar, vender, devolver, estante, sinAsiento, revisarLibro };
}
export type Bodegas = Awaited<ReturnType<typeof empresaConBodegas>>;
