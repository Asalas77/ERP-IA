import type { Q } from '../comun/db.service';
import type { Alerta } from '../reportes/alertas';
import { lotesConVencimiento } from './vencimientos';
import { parametros } from '../parametros/parametros';

/** Alertas del panel sobre lotes por vencer y traslados que no se reciben (hito M2). Una por tema, con la cuenta. */
export async function alertasInventario(q: Q, hoy: string): Promise<Alerta[]> {
  const { trasladoDias } = await parametros(q);
  const lotes = await lotesConVencimiento(q, hoy);
  const contar = (cumple: (l: (typeof lotes)[number]) => boolean) => new Set(lotes.filter(cumple).map((l) => l.id)).size;
  const vencidos = contar((l) => l.dias < 0);
  const sinVender = contar((l) => l.dias >= 0 && l.dias <= l.diasAviso && l.sobrante > 0);
  const [{ n: atrasados }] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM traslados WHERE estado = 'en_transito' AND enviado_en < now() - make_interval(days => $1)`,
    [trasladoDias],
  );
  const alertas: Alerta[] = [];
  if (vencidos) {
    alertas.push({
      clave: 'lotes_vencidos', gravedad: 'alta', enlace: '/inventario/vencimientos?estado=vencidos',
      texto: vencidos === 1 ? '1 lote vencido sigue en stock' : `${vencidos} lotes vencidos siguen en stock`,
    });
  }
  if (sinVender) {
    alertas.push({
      clave: 'lotes_por_vencer', gravedad: 'media', enlace: '/inventario/vencimientos?estado=por_vencer',
      texto: sinVender === 1 ? '1 lote vencerá pronto sin alcanzar a venderse' : `${sinVender} lotes vencerán pronto sin alcanzar a venderse`,
    });
  }
  if (atrasados) {
    alertas.push({
      clave: 'traslados_en_camino', gravedad: 'media', enlace: '/inventario/traslados?estado=en_transito',
      texto: `${atrasados === 1 ? '1 traslado lleva' : `${atrasados} traslados llevan`} más de ${trasladoDias} ${trasladoDias === 1 ? 'día' : 'días'} en camino sin recibirse`,
    });
  }
  return alertas;
}
