import { Q } from '../comun/db.service';
import { BaseControl, Celda, CuentaInfo, realContraPresupuesto, TipoPresupuestable } from './calculo';
import { parametros } from '../parametros/parametros';

/**
 * Consultas del hito C8.1: la versión vigente, sus líneas, el real y los compromisos por cuenta, centro y mes. Las
 * reglas que deciden con estos datos están en presupuestos/calculo.ts.
 */

export type LibroReal = 'ifrs' | 'tributario';

export interface PresupuestoVigente {
  id: string;
  anio: number;
  version: number;
  nombre: string;
  control: 'ninguno' | 'advertir' | 'bloquear';
  toleranciaPct: number;
}

/**
 * Orígenes de asiento que no cuentan como real de una cuenta de activo (en esas cuentas el real son solo los cargos del
 * mes, para presupuestar compras de inventario o de activo fijo):
 * - venta, turno y devolucion: el costo de ventas (la salida del inventario y su reverso al devolver);
 * - despacho y traslado: mercadería propia que cambia de cuenta (por facturar) o de lugar;
 * - movimiento_stock: mermas, ajustes y conteos, que no son compras;
 * - devolucion_proveedor y uso_anticipo_proveedor: mercadería que vuelve al proveedor y anticipos que devuelve;
 * - diferencia_cambio y ajuste_ifrs: ajustes de valorización, no compras;
 * - cierre_anual y apertura_anual: el cierre y la apertura del ejercicio.
 * Tampoco cuentan los asientos de tipo apertura (saldos iniciales), cierre ni reversa, ni los asientos reversados (una
 * compra anulada deja de ser real en su mes).
 */
export const ORIGENES_EXCLUIDOS_ACTIVO = ['venta', 'turno', 'devolucion', 'despacho', 'traslado', 'movimiento_stock', 'devolucion_proveedor', 'uso_anticipo_proveedor', 'diferencia_cambio', 'ajuste_ifrs', 'cierre_anual', 'apertura_anual'];

const aCelda = (f: { cuenta_id: string; centro_costo_id: string | null; mes: number | string; monto: number | string }): Celda => ({
  cuentaId: f.cuenta_id, centroCostoId: f.centro_costo_id, mes: Number(f.mes), monto: Number(f.monto),
});

export async function presupuestoVigente(q: Q, anio: number): Promise<PresupuestoVigente | null> {
  const [p] = await q(`SELECT id, anio, version, nombre, control, tolerancia_pct FROM presupuestos WHERE anio = $1 AND estado = 'vigente'`, [anio]);
  return p ? { id: p.id, anio: Number(p.anio), version: Number(p.version), nombre: p.nombre, control: p.control, toleranciaPct: Number(p.tolerancia_pct) } : null;
}

/** Líneas de una versión, como celdas. Con `cuentaIds`, solo esas cuentas. */
export async function lineasPresupuesto(q: Q, presupuestoId: string, cuentaIds?: string[]): Promise<Celda[]> {
  const filas = await q(
    `SELECT cuenta_id, centro_costo_id, mes, monto FROM presupuesto_lineas WHERE presupuesto_id = $1 AND ($2::uuid[] IS NULL OR cuenta_id = ANY($2::uuid[]))`,
    [presupuestoId, cuentaIds ?? null],
  );
  return filas.map(aCelda);
}

/**
 * Real por cuenta, centro de costo y mes de un año en un libro.
 * - Cuentas de resultados: movimiento neto del mes en el sentido natural de la cuenta (gasto y costo: debe − haber;
 *   ingreso: haber − debe), sin los asientos de cierre anual. Las reversas restan, como en los estados.
 * - Cuentas de activo (solo las de `activos`): los cargos del mes, sin los orígenes de ORIGENES_EXCLUIDOS_ACTIVO.
 * Con `cuentaIds`, solo esas cuentas. Con `centroCostoId`, solo las líneas de asiento con ese centro.
 */
export async function realPorCelda(
  q: Q,
  o: { anio: number; libro: LibroReal; activos: string[]; cuentaIds?: string[]; centroCostoId?: string | null },
): Promise<Celda[]> {
  const filas = await q(
    `SELECT l.cuenta_id, l.centro_costo_id, extract(month FROM a.fecha)::int AS mes,
            sum(CASE c.tipo
                  WHEN 'ingreso' THEN l.haber - l.debe
                  WHEN 'activo' THEN CASE WHEN a.vigente AND a.tipo NOT IN ('reversa', 'apertura') AND NOT (COALESCE(a.origen, '') = ANY($6::text[])) THEN l.debe ELSE 0 END
                  ELSE l.debe - l.haber END) AS monto
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN cuentas c ON c.id = l.cuenta_id
      WHERE a.anio = $1 AND l.libro IN ('ambos', $2)
        AND a.tipo <> 'cierre' AND COALESCE(a.origen, '') NOT IN ('cierre_anual', 'apertura_anual')
        AND (c.tipo IN ('ingreso', 'costo', 'gasto') OR (c.tipo = 'activo' AND l.cuenta_id = ANY($3::uuid[])))
        AND ($4::uuid[] IS NULL OR l.cuenta_id = ANY($4::uuid[]))
        AND ($5::uuid IS NULL OR l.centro_costo_id = $5)
      GROUP BY 1, 2, 3
     HAVING sum(CASE c.tipo
                  WHEN 'ingreso' THEN l.haber - l.debe
                  WHEN 'activo' THEN CASE WHEN a.vigente AND a.tipo NOT IN ('reversa', 'apertura') AND NOT (COALESCE(a.origen, '') = ANY($6::text[])) THEN l.debe ELSE 0 END
                  ELSE l.debe - l.haber END) <> 0`,
    [o.anio, o.libro, o.activos, o.cuentaIds ?? null, o.centroCostoId ?? null, ORIGENES_EXCLUIDOS_ACTIVO],
  );
  return filas.map(aCelda);
}

/** Mes de una orden de compra: el de su fecha de entrega o, si no tiene, el de su creación (en Chile). */
const FECHA_ORDEN = `COALESCE(o.fecha_entrega, (o.creada_en AT TIME ZONE 'America/Santiago')::date)`;

/**
 * Compromisos de un año: lo que las órdenes aprobadas o recibidas en parte todavía no han convertido en real, por
 * cuenta, centro y mes.
 * - Monto: (cantidad − recibida) × costo unitario de cada línea. `recibida` sube con cada recepción en bodega y, si la
 *   orden no tuvo recepciones, al aceptar la factura vinculada (ingresarStockCompra): son justo los momentos en que el
 *   inventario recibe el cargo, así que lo que pasa a real deja de estar comprometido y no se cuenta dos veces.
 * - Cuenta: la de inventario de la categoría del producto según la determinación (la que usa la compra).
 * - Centro: el de la sucursal de la orden. Mes: el de la fecha de entrega o, si no hay, el de creación.
 * Una orden cerrada, anulada, recibida o por aprobar no compromete. `excluirOrdenId` deja fuera una orden (la que se controla).
 */
export async function compromisosPorCelda(q: Q, o: { anio: number; cuentaIds?: string[]; centroCostoId?: string | null; excluirOrdenId?: string | null }): Promise<Celda[]> {
  const filas = await q(
    `SELECT d.cuenta_id, cc.id AS centro_costo_id, extract(month FROM ${FECHA_ORDEN})::int AS mes,
            round(sum(GREATEST(l.cantidad - l.recibida, 0) * l.costo_unitario)) AS monto
       FROM ordenes_compra o
       JOIN orden_compra_lineas l ON l.orden_compra_id = o.id
       JOIN productos p ON p.id = l.producto_id
       LEFT JOIN centros_costo cc ON cc.sucursal_id = o.sucursal_id AND cc.activo
       CROSS JOIN LATERAL (
         SELECT dc.cuenta_id FROM determinacion_cuentas dc
          WHERE dc.clave = 'inventario' AND (dc.referencia_id IS NULL OR dc.referencia_id = p.categoria_id)
          ORDER BY dc.referencia_id NULLS LAST LIMIT 1
       ) d
      WHERE o.estado IN ('aprobada', 'recibida_parcial') AND extract(year FROM ${FECHA_ORDEN}) = $1
        AND ($2::uuid[] IS NULL OR d.cuenta_id = ANY($2::uuid[]))
        AND ($3::uuid IS NULL OR cc.id = $3)
        AND ($4::uuid IS NULL OR o.id <> $4)
      GROUP BY 1, 2, 3
     HAVING round(sum(GREATEST(l.cantidad - l.recibida, 0) * l.costo_unitario)) > 0`,
    [o.anio, o.cuentaIds ?? null, o.centroCostoId ?? null, o.excluirOrdenId ?? null],
  );
  return filas.map(aCelda);
}

/** Cuentas de activo entre unas cuentas (para pedir su real solo a ellas). */
export async function cuentasDeActivo(q: Q, cuentaIds: string[]): Promise<string[]> {
  if (!cuentaIds.length) return [];
  return (await q<{ id: string }>(`SELECT id FROM cuentas WHERE id = ANY($1::uuid[]) AND tipo = 'activo'`, [cuentaIds])).map((c) => c.id);
}

/** La base para controlar unas cuentas contra la versión vigente (real del libro tributario). */
export async function baseControl(q: Q, p: PresupuestoVigente, cuentaIds: string[], excluirOrdenId: string | null = null): Promise<BaseControl> {
  // En serie: todas usan el mismo cliente de la transacción (pg no admite consultas simultáneas en un cliente).
  const presupuesto = await lineasPresupuesto(q, p.id, cuentaIds);
  const activos = await cuentasDeActivo(q, cuentaIds);
  const real = await realPorCelda(q, { anio: p.anio, libro: 'tributario', activos, cuentaIds });
  const compromisos = await compromisosPorCelda(q, { anio: p.anio, cuentaIds, excluirOrdenId });
  return { toleranciaPct: p.toleranciaPct, presupuesto, real, compromisos };
}

/** Cuentas imputables presupuestables (ingreso, costo, gasto y activo), por id. */
export async function cuentasPresupuestables(q: Q, ids?: string[]): Promise<Map<string, CuentaInfo>> {
  const filas = await q<{ id: string; codigo: string; nombre: string; tipo: TipoPresupuestable }>(
    `SELECT id, codigo, nombre, tipo FROM cuentas WHERE imputable AND tipo IN ('ingreso', 'costo', 'gasto', 'activo') AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))`,
    [ids ?? null],
  );
  return new Map(filas.map((c) => [c.id, c]));
}

/**
 * Para la alerta del panel: cuántas filas del presupuesto vigente del año (que no son de ingreso) tienen el real del
 * mes sobre su presupuesto del mes con la tolerancia. null si no hay presupuesto vigente.
 */
export async function cuentasSobrePresupuesto(q: Q, hoy: string): Promise<number | null> {
  const anio = Number(hoy.slice(0, 4)), mes = Number(hoy.slice(5, 7));
  const p = await presupuestoVigente(q, anio);
  if (!p) return null;
  const presupuesto = await lineasPresupuesto(q, p.id);
  const ids = [...new Set(presupuesto.map((c) => c.cuentaId))];
  if (!ids.length) return 0;
  const cuentas = await cuentasPresupuestables(q, ids);
  const activos = [...cuentas.values()].filter((c) => c.tipo === 'activo').map((c) => c.id);
  const real = await realPorCelda(q, { anio, libro: 'tributario', activos, cuentaIds: ids });
  return realContraPresupuesto({ presupuesto, real, compromisos: [], cuentas, mes, toleranciaPct: p.toleranciaPct, atencionPct: (await parametros(q)).presupuestoAtencion, centroCostoId: null }).resumen.cuentasSobrePresupuesto;
}

/**
 * Presupuesto acumulado de enero al mes `hastaMes` por cuenta (todas las filas, de centros y de toda la empresa), de la
 * versión vigente del año, para el estado de resultados contra el presupuesto. null si no hay vigente.
 */
export async function presupuestoAcumuladoPorCuenta(q: Q, anio: number, hastaMes: number): Promise<{ presupuesto: PresupuestoVigente; porCuenta: Map<string, number> } | null> {
  const p = await presupuestoVigente(q, anio);
  if (!p) return null;
  const filas = await q<{ cuenta_id: string; monto: string }>(
    `SELECT cuenta_id, sum(monto) AS monto FROM presupuesto_lineas WHERE presupuesto_id = $1 AND mes <= $2 GROUP BY cuenta_id`,
    [p.id, hastaMes],
  );
  return { presupuesto: p, porCuenta: new Map(filas.map((f) => [f.cuenta_id, Number(f.monto)])) };
}
