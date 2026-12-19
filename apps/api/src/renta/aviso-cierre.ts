import { Q } from '../comun/db.service';
import type { Regimen } from './calculo';

const NOMBRE_REGIMEN: Record<Regimen, string> = { pro_pyme_general: 'Pro Pyme general', pro_pyme_transparente: 'Pro Pyme transparente', semi_integrado: 'semi integrado' };

/** Advertencia del cierre anual (hito C9.1): la renta del año no está contabilizada. No bloquea el cierre. */
export async function advertenciaRentaAnual(q: Q, tenantId: string, anio: number): Promise<string | null> {
  const [t] = await q<{ regimen_tributario: Regimen }>(`SELECT regimen_tributario FROM tenants WHERE id = $1`, [tenantId]);
  if (!t || t.regimen_tributario === 'pro_pyme_transparente') return null;
  const [d] = await q<{ estado: string }>(`SELECT estado FROM determinaciones_renta WHERE anio = $1`, [anio]);
  if (d?.estado === 'contabilizada') return null;
  return `La renta anual de ${anio} (régimen ${NOMBRE_REGIMEN[t.regimen_tributario]}) no está contabilizada: sin su provisión, el impuesto a la renta no queda en el ejercicio. Revísala en Impuestos › Renta anual (por validar con el contador)`;
}
