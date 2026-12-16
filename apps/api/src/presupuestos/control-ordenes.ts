import { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';
import { Celda, controlarOrden } from './calculo';
import { baseControl, presupuestoVigente } from './datos';

/**
 * Control de las órdenes de compra contra el presupuesto vigente (hito C8.1). Solo actúa con un presupuesto vigente del
 * año de la orden y control distinto de 'ninguno': sin presupuesto, las órdenes siguen exactamente como antes.
 */

export interface CuentaCorta {
  id: string;
  codigo: string;
  nombre: string;
}
export interface CentroCorto {
  id: string;
  codigo: string;
  nombre: string;
}

export interface DetalleExceso {
  cuenta: CuentaCorta;
  centroCosto: CentroCorto | null;
  ambito: 'centro' | 'empresa';
  anio: number;
  mes: number;
  presupuesto: number;
  presupuestoConTolerancia: number;
  real: number;
  compromisos: number;
  disponible: number;
  monto: number;
  exceso: number;
  excede: boolean;
}

/** El control de una orden (respuesta de la API y lo que se guarda en ordenes_compra.presupuesto_control). */
export interface PresupuestoOrden {
  presupuestoId: string;
  version: number;
  nombre: string;
  control: 'advertir' | 'bloquear';
  toleranciaPct: number;
  excede: boolean;
  detalle: DetalleExceso[];
  sinPresupuesto: CuentaCorta[];
  calculadoEn: string;
}

export interface OrdenAControlar {
  sucursalId: string;
  /** Fecha de entrega (AAAA-MM-DD) o null: entonces cuenta el mes de creación (hoy, o `creadaEn`). */
  fechaEntrega: string | null;
  /** Fecha de creación (AAAA-MM-DD) de una orden ya creada; por defecto, hoy. */
  creadaEl?: string;
  lineas: { productoId: string; cantidad: number; costoUnitario: number }[];
}

export const MOTIVO_EXCESO = 'Excede el presupuesto';

/** Centro de costo (activo) de una sucursal, o null si no tiene. */
export async function centroDeSucursal(q: Q, sucursalId: string): Promise<CentroCorto | null> {
  const [cc] = await q<CentroCorto>(`SELECT id, codigo, nombre FROM centros_costo WHERE sucursal_id = $1 AND activo`, [sucursalId]);
  return cc ?? null;
}

/** Cuenta de inventario de cada producto según la determinación (la de su categoría, o la por defecto). */
export async function cuentaInventarioDe(q: Q, productoIds: string[]): Promise<Map<string, string>> {
  if (!productoIds.length) return new Map();
  const filas = await q<{ producto_id: string; cuenta_id: string }>(
    `SELECT p.id AS producto_id, d.cuenta_id
       FROM productos p
       CROSS JOIN LATERAL (
         SELECT dc.cuenta_id FROM determinacion_cuentas dc
          WHERE dc.clave = 'inventario' AND (dc.referencia_id IS NULL OR dc.referencia_id = p.categoria_id)
          ORDER BY dc.referencia_id NULLS LAST LIMIT 1
       ) d
      WHERE p.id = ANY($1::uuid[])`,
    [productoIds],
  );
  return new Map(filas.map((f) => [f.producto_id, f.cuenta_id]));
}

/**
 * Calcula si la orden excede lo disponible en alguna combinación de cuenta, centro y mes. Devuelve null si no hay
 * control (sin presupuesto vigente del año o con control 'ninguno'). Los compromisos no incluyen a la propia orden.
 */
export async function evaluarOrden(q: Q, o: OrdenAControlar, excluirOrdenId: string | null = null): Promise<PresupuestoOrden | null> {
  const fecha = o.fechaEntrega ?? o.creadaEl ?? hoyEnChile();
  const anio = Number(fecha.slice(0, 4)), mes = Number(fecha.slice(5, 7));
  const p = await presupuestoVigente(q, anio);
  if (!p || p.control === 'ninguno') return null;
  const cuentaDe = await cuentaInventarioDe(q, [...new Set(o.lineas.map((l) => l.productoId))]);
  const centro = await centroDeSucursal(q, o.sucursalId);
  const montos: Celda[] = o.lineas
    .filter((l) => cuentaDe.has(l.productoId))
    .map((l) => ({ cuentaId: cuentaDe.get(l.productoId)!, centroCostoId: centro?.id ?? null, mes, monto: l.cantidad * l.costoUnitario }));
  const cuentaIds = [...new Set(montos.map((m) => m.cuentaId))];
  const base = await baseControl(q, p, cuentaIds, excluirOrdenId);
  const r = controlarOrden(base, montos);
  const cuentas = new Map(
    (await q<CuentaCorta>(`SELECT id, codigo, nombre FROM cuentas WHERE id = ANY($1::uuid[])`, [cuentaIds])).map((c) => [c.id, c]),
  );
  return {
    presupuestoId: p.id, version: p.version, nombre: p.nombre, control: p.control, toleranciaPct: p.toleranciaPct, excede: r.excede,
    detalle: r.detalle.map((d) => ({
      cuenta: cuentas.get(d.cuentaId)!, centroCosto: d.ambito === 'centro' ? centro : null, ambito: d.ambito, anio, mes: d.mes,
      presupuesto: d.presupuesto, presupuestoConTolerancia: d.presupuestoConTolerancia, real: d.real, compromisos: d.compromisos,
      disponible: d.disponible, monto: d.monto, exceso: d.exceso, excede: d.excede,
    })),
    sinPresupuesto: r.sinPresupuesto.map((id) => cuentas.get(id)!).filter(Boolean),
    calculadoEn: new Date().toISOString(),
  };
}

/** Texto del exceso para los mensajes: «5.1.01.001 Mercaderías, 03-2027: excede en $12.000». */
export function textoExceso(p: PresupuestoOrden): string {
  return p.detalle
    .filter((d) => d.excede)
    .map((d) => `${d.cuenta.codigo} ${d.cuenta.nombre}${d.centroCosto ? ` (${d.centroCosto.nombre})` : ''}, ${String(d.mes).padStart(2, '0')}-${d.anio}: excede en $${d.exceso.toLocaleString('es-CL')}`)
    .join('; ');
}
