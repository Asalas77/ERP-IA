import { ParametrosTributarios, tasaEn, TasaDesde, TratamientoImpuesto } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';

/** Las tasas de la empresa, con la fecha desde la que rige cada una (tablas tasas_impuestos e impuestos_adicionales). */
export async function parametrosTributarios(q: Q): Promise<ParametrosTributarios> {
  const tasas = await q<{ impuesto: string; desde: string; tasa: string }>(`SELECT impuesto, desde::text AS desde, tasa FROM tasas_impuestos ORDER BY impuesto, desde`);
  const adicionales = await q<{ codigo: number; nombre: string; tratamiento: TratamientoImpuesto; activo: boolean; debito: number | null; compras: number; credito: number }>(
    `SELECT codigo, nombre, tratamiento, activo, f29_debito AS debito, f29_compras AS compras, f29_credito AS credito FROM impuestos_adicionales ORDER BY tratamiento = 'no_suma', tratamiento DESC, codigo`,
  );
  const de = (impuesto: string): TasaDesde[] => tasas.filter((t) => t.impuesto === impuesto).map((t) => ({ desde: t.desde, tasa: Number(t.tasa) }));
  return {
    iva: de('iva'),
    retencionHonorarios: de('retencion_honorarios'),
    derechosAduana: de('derechos_aduana'),
    rentaProPyme: de('renta_pro_pyme_general'),
    rentaSemiIntegrado: de('renta_semi_integrado'),
    restitucionCredito: de('restitucion_credito'),
    adicionales: adicionales.map(({ debito, compras, credito, ...a }) => ({
      ...a, codigo: Number(a.codigo), f29: debito === null ? null : { debito: Number(debito), compras: Number(compras), credito: Number(credito) }, tasas: de(String(a.codigo)),
    })),
  };
}

/** Tasa (%) del impuesto a la renta de un régimen a una fecha. En el transparente la empresa no lo paga: tributan los socios. */
export async function tasaRenta(q: Q, regimen: string, fecha: string): Promise<number> {
  if (regimen === 'pro_pyme_transparente') return 0;
  const [r] = await q<{ tasa: string }>(`SELECT tasa_impuesto('renta_' || $1::text, $2::date) AS tasa`, [regimen, fecha]);
  return Number(r.tasa);
}

/** Tasa de IVA (%) de la empresa a una fecha (hoy si no se indica). */
export async function tasaIva(q: Q, fecha: string = hoyEnChile()): Promise<number> {
  const tasas = await q<{ desde: string; tasa: string }>(`SELECT desde::text AS desde, tasa FROM tasas_impuestos WHERE impuesto = 'iva' ORDER BY desde`);
  return tasaEn(tasas.map((t) => ({ desde: t.desde, tasa: Number(t.tasa) })), fecha);
}
