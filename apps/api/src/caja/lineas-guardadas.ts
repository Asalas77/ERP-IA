import type { LineaVenta } from '@erpia/dominio';

/** Lo que `calcularTotales` necesita de una línea ya guardada, con los nombres de columna de la base. */
export interface FilaLineaGuardada {
  cantidad: string | number;
  precio_unitario: string | number;
  descuento_porcentaje: string | number;
  /** Descuento de la promoción en pesos: el de `venta_lineas` (línea completa) o el de `devolucion_lineas` (lo devuelto). */
  descuento_promocion: string | number;
  exento: boolean;
  /** Impuesto adicional con que se vendió. */
  codigo_impuesto?: number | null;
  tasa_impuesto?: string | number | null;
}

/**
 * Línea vendida o devuelta lista para volver a calcular sus totales. Con promoción, el descuento es un monto en pesos; si
 * no, un porcentaje. La devolución, su asiento, su nota de crédito y el margen pasan todos por aquí, para dar lo mismo.
 */
export function lineaGuardada(l: FilaLineaGuardada): LineaVenta {
  const monto = Number(l.descuento_promocion);
  return {
    cantidad: Number(l.cantidad),
    precioUnitario: Number(l.precio_unitario),
    ...(monto > 0 ? { descuentoMonto: monto } : { descuentoPorcentaje: Number(l.descuento_porcentaje) }),
    exento: l.exento,
    impuesto: l.codigo_impuesto ? { codigo: Number(l.codigo_impuesto), tasa: Number(l.tasa_impuesto) } : null,
  };
}
