import { Injectable } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { DbService } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { lineaEeff } from '../contabilidad/eeff-lineas';
import { EstadosService, haceUnAnio } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import { conceptosXbrl } from './xbrl-conceptos';
import { documentoXbrl } from './xbrl';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const XbrlSchema = z.object({ hasta: Fecha.optional(), comparativo: z.enum(['si', 'no']).default('si') });

/** Exportación XBRL de los estados IFRS, con los mismos valores que los estados de la empresa (estadosEn). */
@Injectable()
export class XbrlService {
  constructor(
    private readonly db: DbService,
    private readonly estados: EstadosService,
  ) {}

  conceptos() {
    return conceptosXbrl();
  }

  documento(s: Sesion, f: z.infer<typeof XbrlSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      const hasta = f.hasta ?? hoyEnChile();
      const anio = Number(hasta.slice(0, 4));
      const comparativo = f.comparativo === 'si';
      const e = await this.estados.estadosEn(q, s.tenantId, { hasta, libro: 'ifrs', comparativo: f.comparativo });
      const [t] = await q<{ rut: number; dv: string; razon_social: string }>(`SELECT rut, dv, razon_social FROM tenants WHERE id = $1`, [s.tenantId]);
      // El RUT sin puntos (76123456-7) identifica a la entidad.
      const rut = normalizarRut({ cuerpo: t.rut, dv: t.dv }).replace(/\./g, '');
      const valores = new Map<string, { actual: number; anterior: number }>();
      const total = (claves: string[]) => {
        const xs = e.situacion.secciones.filter((x) => claves.includes(x.clave));
        return { actual: xs.reduce((a, x) => a + x.total.actual, 0), anterior: xs.reduce((a, x) => a + x.total.anterior, 0) };
      };
      for (const sec of e.situacion.secciones) for (const l of sec.lineas) valores.set(l.codigo, { actual: l.actual, anterior: l.anterior });
      valores.set('total_activo_corriente', total(['activo_corriente']));
      valores.set('total_activo_no_corriente', total(['activo_no_corriente']));
      valores.set('total_activos', e.situacion.totalActivos);
      valores.set('total_pasivo_corriente', total(['pasivo_corriente']));
      valores.set('total_pasivo_no_corriente', total(['pasivo_no_corriente']));
      valores.set('total_pasivos', total(['pasivo_corriente', 'pasivo_no_corriente']));
      valores.set('total_patrimonio', total(['patrimonio']));
      valores.set('total_pasivos_patrimonio', e.situacion.totalPasivosPatrimonio);
      // Resultados: los gastos van positivos en la taxonomía (conceptos de saldo deudor).
      for (const l of e.resultados.lineas) {
        const signo = lineaEeff(l.codigo)?.signo === -1 ? -1 : 1;
        valores.set(l.codigo, { actual: signo * l.actual || 0, anterior: signo * l.anterior || 0 });
      }
      const { xml } = documentoXbrl({
        rut, razonSocial: t.razon_social, hasta, desde: `${anio}-01-01`, comparativo, finAnterior: `${anio - 1}-12-31`, desdeAnterior: `${anio - 1}-01-01`,
        hastaAnterior: haceUnAnio(hasta), valores, advertencias: e.advertencias,
      });
      return { nombre: `estados-ifrs-${rut}-${hasta}.xbrl`, contenido: xml };
    });
  }
}
