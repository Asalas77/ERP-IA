import { unidadAdmiteDecimales } from '@erpia/dominio';
import { redondear3, sugerirCompra } from '../produccion/calculo';

/** Días de historia con que se mide cuánto sale de cada producto, contando hoy. */
export const DIAS_HISTORIA = 28;

/**
 * De cada lote, cuánto quedará sin vender al vencer si la sucursal sigue vendiendo `salidaDiaria`. La venta se descuenta
 * en el mismo orden que el stock: primero lo que está sin lote y después el lote que vence antes, así que a cada uno le
 * queda la venta que no ocuparon los anteriores. `lotes` viene por vencimiento; de uno vencido (`dias` negativo) queda todo.
 */
export function estimarSobrantes(lotes: { cantidad: number; dias: number }[], sinLote: number, salidaDiaria: number, unidad: string): number[] {
  let antes = sinLote;
  return lotes.map(({ cantidad, dias }) => {
    const vendido = Math.min(cantidad, Math.max(0, salidaDiaria * dias - antes));
    antes += vendido;
    return unidadAdmiteDecimales(unidad) ? redondear3(cantidad - vendido) : Math.round(cantidad - vendido);
  });
}

export interface ExistenciaSucursal {
  sucursalId: string;
  stock: number;
  /** Pedidos confirmados por entregar. */
  comprometido: number;
  /** Lo que ya viene de otra sucursal. */
  enCamino: number;
  /** Lo que salió en los últimos DIAS_HISTORIA días. */
  salidas: number;
}

/**
 * Cuánto conviene traer de un producto, y de qué sucursales, para que al destino le alcance `dias`. Las dos puntas se miden
 * con la regla de las compras sugeridas: a un origen solo se le saca lo que le sobra después de cubrir su propia venta de
 * esos días y sus pedidos, partiendo por el que más tiene. El stock mínimo no entra: es de la empresa completa y un
 * traslado no lo cambia.
 */
export function sugerirTraslado(unidad: string, destino: ExistenciaSucursal, origenes: ExistenciaSucursal[], dias: number): { sucursalId: string; cantidad: number }[] {
  const medir = (e: ExistenciaSucursal) => sugerirCompra({ ...e, unidad, stockMinimo: 0, costoUnitario: 0 }, dias, DIAS_HISTORIA);
  let falta = medir(destino).sugerido;
  return origenes
    .map((o) => {
      const sobra = -medir({ ...o, enCamino: 0 }).necesidad;
      return { sucursalId: o.sucursalId, sobra: unidadAdmiteDecimales(unidad) ? sobra : Math.floor(sobra) };
    })
    .sort((a, b) => b.sobra - a.sobra)
    .flatMap(({ sucursalId, sobra }) => {
      const cantidad = Math.min(falta, sobra);
      if (cantidad <= 0) return [];
      falta = redondear3(falta - cantidad);
      return [{ sucursalId, cantidad }];
    });
}
