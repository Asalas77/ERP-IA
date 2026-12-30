import type { Q } from '../comun/db.service';
import { sumarDias } from '../comun/fechas';
import { parametros } from '../parametros/parametros';
import type { Alerta } from '../reportes/alertas';

/** Avisos del panel: contratos vigentes por vencer y contratos casi consumidos. */
export async function alertasContratos(q: Q, hoy: string): Promise<Alerta[]> {
  const p = await parametros(q);
  const [{ vencen }] = await q<{ vencen: number }>(
    `SELECT count(*)::int AS vencen FROM contratos WHERE estado = 'vigente' AND hasta BETWEEN $1::date AND $2::date`,
    [hoy, sumarDias(hoy, p.contratoAvisoDias)],
  );
  const [{ consumidos }] = await q<{ consumidos: number }>(
    `SELECT count(DISTINCT c.id)::int AS consumidos FROM contratos c JOIN contrato_lineas l ON l.contrato_id = c.id
      WHERE c.estado = 'vigente' AND c.hasta >= $1::date AND l.cantidad IS NOT NULL AND (l.reservado + l.consumido) * 100 >= l.cantidad * $2::numeric`,
    [hoy, p.contratoAvisoConsumo],
  );
  const alertas: Alerta[] = [];
  if (vencen) {
    alertas.push({ clave: 'contratos_por_vencer', gravedad: 'media', enlace: '/contratos', texto: `${vencen === 1 ? '1 contrato vence' : `${vencen} contratos vencen`} en ${p.contratoAvisoDias} días o menos` });
  }
  if (consumidos) {
    alertas.push({ clave: 'contratos_consumidos', gravedad: 'media', enlace: '/contratos', texto: `${consumidos === 1 ? '1 contrato ya usó' : `${consumidos} contratos ya usaron`} el ${p.contratoAvisoConsumo} % de lo pactado` });
  }
  return alertas;
}
