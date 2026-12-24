import { ParametrosTributarios, tasaEn, TasaDesde, TratamientoImpuesto } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';

/** Las tasas de la empresa, con la fecha desde la que rige cada una (tablas tasas_impuestos e impuestos_adicionales). */
export async function parametrosTributarios(q: Q): Promise<ParametrosTributarios> {
  const tasas = await q<{ impuesto: string; desde: string; tasa: string }>(`SELECT impuesto, desde::text AS desde, tasa FROM tasas_impuestos ORDER BY impuesto, desde`);
  const adicionales = await q<{ codigo: number; nombre: string; tratamiento: TratamientoImpuesto; activo: boolean }>(
    `SELECT codigo, nombre, tratamiento, activo FROM impuestos_adicionales ORDER BY tratamiento = 'no_suma', tratamiento DESC, codigo`,
  );
  const de = (impuesto: string): TasaDesde[] => tasas.filter((t) => t.impuesto === impuesto).map((t) => ({ desde: t.desde, tasa: Number(t.tasa) }));
  return {
    iva: de('iva'),
    retencionHonorarios: de('retencion_honorarios'),
    derechosAduana: de('derechos_aduana'),
    adicionales: adicionales.map((a) => ({ ...a, codigo: Number(a.codigo), tasas: de(String(a.codigo)) })),
  };
}

/** Tasa de IVA (%) de la empresa a una fecha (hoy si no se indica). */
export async function tasaIva(q: Q, fecha: string = hoyEnChile()): Promise<number> {
  const tasas = await q<{ desde: string; tasa: string }>(`SELECT desde::text AS desde, tasa FROM tasas_impuestos WHERE impuesto = 'iva' ORDER BY desde`);
  return tasaEn(tasas.map((t) => ({ desde: t.desde, tasa: Number(t.tasa) })), fecha);
}
