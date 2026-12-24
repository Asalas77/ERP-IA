import type { Parametros } from '@erpia/dominio';
import type { Q } from '../comun/db.service';
import type { Alerta } from '../reportes/alertas';
import { diaEnPalabras, mesEnPalabras, plazoFactura } from './plazos';
import { parametros } from '../parametros/parametros';

const cuantas = (n: number, una: string, varias: string) => `${n} ${n === 1 ? una : varias}`;
const pesos = (n: number) => `$${n.toLocaleString('es-CL')}`;

/** Avisos sobre las guías de meses ya terminados que siguen sin factura. Función pura: `meses` va del más antiguo al más nuevo. */
export function alertasGuias(
  meses: { mes: string; guias: number; total: number }[], hoy: string, p: Pick<Parametros, 'guiasDiaLimite' | 'avisoGuiasDia'>,
): Alerta[] {
  const conPlazo = meses.map((m) => ({ ...m, plazo: plazoFactura(m.mes, hoy, p.guiasDiaLimite) }));
  const vencidas = conPlazo.filter((m) => m.plazo.estado === 'vencido');
  const alertas: Alerta[] = [];
  if (vencidas.length) {
    const guias = vencidas.reduce((t, m) => t + m.guias, 0);
    alertas.push({
      clave: 'guias_fuera_de_plazo', gravedad: 'alta', enlace: '/despachos/por-facturar',
      texto: `${cuantas(guias, 'guía de despacho sigue', 'guías de despacho siguen')} sin factura y su plazo ya venció (${pesos(vencidas.reduce((t, m) => t + m.total, 0))})`,
    });
  }
  for (const m of conPlazo.filter((x) => x.plazo.estado === 'mes_anterior')) {
    alertas.push({
      clave: 'guias_por_facturar', gravedad: Number(hoy.slice(8, 10)) >= p.avisoGuiasDia ? 'alta' : 'media', enlace: '/despachos/por-facturar',
      texto: `Tienes hasta el ${diaEnPalabras(m.plazo.limite)} para facturar ${cuantas(m.guias, 'guía', 'guías')} de ${mesEnPalabras(m.mes)} (${pesos(m.total)})`,
    });
  }
  return alertas;
}

/** Alertas del panel sobre guías por facturar y pedidos atrasados (hito M3). */
export async function alertasPedidos(q: Q, hoy: string): Promise<Alerta[]> {
  const meses = await q<{ mes: string; guias: number; total: string }>(
    `SELECT to_char(fecha, 'YYYY-MM') AS mes, count(*)::int AS guias, sum(total) AS total FROM despachos
      WHERE tipo = 'venta' AND estado = 'emitido' AND fecha < date_trunc('month', $1::date) GROUP BY 1 ORDER BY 1`,
    [hoy],
  );
  const [{ atrasados }] = await q<{ atrasados: number }>(
    `SELECT count(*)::int AS atrasados FROM pedidos p WHERE p.estado = 'confirmado' AND p.fecha_entrega < $1::date
        AND EXISTS (SELECT 1 FROM pedido_lineas l WHERE l.pedido_id = p.id AND l.despachada < l.cantidad)`,
    [hoy],
  );
  return [
    ...alertasGuias(meses.map((m) => ({ mes: m.mes, guias: m.guias, total: Number(m.total) })), hoy, await parametros(q)),
    ...(atrasados
      ? [{ clave: 'pedidos_atrasados', gravedad: 'media' as const, texto: `${cuantas(atrasados, 'pedido tiene', 'pedidos tienen')} la entrega atrasada`, enlace: '/pedidos?atrasados=true' }]
      : []),
  ];
}
