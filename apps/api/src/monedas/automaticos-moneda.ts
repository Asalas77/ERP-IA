import type { Borrador, Contexto } from '../contabilidad/automaticos';
import { periodoTexto } from '../ajustes/calculo';
import { calcularDiferencias } from './diferencias';

/**
 * Ajuste mensual de diferencias de cambio (id = AAAA-MM), fechado el último día del mes, en los dos libros. Cada
 * partida ajusta su cuenta (con su auxiliar y monto de origen 0) contra diferencia de cambio, ganancia o pérdida; la UF,
 * contra el resultado por unidades de reajuste. El criterio del libro tributario (art. 41 de la LIR y Pro Pyme) debe
 * revisarlo el contador.
 */
export async function deDiferenciaCambio(ctx: Contexto, periodo: string): Promise<Borrador | null> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) return null;
  const c = await calcularDiferencias(ctx.q, periodo);
  const p = ctx.partida();
  for (const x of c.partidas) {
    if (!x.ajuste) continue;
    const origen = { moneda: x.moneda, monto: 0, tipoCambio: x.tipoCambio };
    const glosa = `Diferencia de cambio: ${x.nombre}`.slice(0, 300);
    const contra = x.moneda === 'CLF' ? 'resultado_unidades_reajuste' : x.resultado > 0 ? 'diferencia_cambio_ganancia' : 'diferencia_cambio_perdida';
    if (x.tipo === 'tesoreria') {
      // Activo: sube al debe.
      await p.debe({ cuentaId: x.cuentaId! }, x.ajuste, { origen, glosa });
    } else if (x.tipo === 'cliente') {
      // Hito C7.2: venta por cobrar (activo, auxiliar el cliente): sube al debe.
      await p.debe('clientes', x.ajuste, { origen, glosa, auxiliarTipo: 'cliente', auxiliarId: x.clienteId! });
    } else if (x.tipo === 'proveedor') {
      // Pasivo: sube al haber.
      await p.haber('proveedores', x.ajuste, { origen, glosa, auxiliarTipo: 'proveedor', auxiliarId: x.proveedorId! });
    } else {
      await p.haber('creditos_bancarios', x.ajuste, { origen, glosa });
    }
    // La contrapartida es el efecto en resultados: una ganancia al haber, una pérdida al debe.
    await p.haber(contra, x.resultado);
  }
  if (!p.resultado().length) return null;
  return { fecha: c.fecha, glosa: `Diferencias de cambio no realizadas de ${periodoTexto(periodo)}`, partida: p };
}
