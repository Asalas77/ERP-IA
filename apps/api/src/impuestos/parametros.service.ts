import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TRATAMIENTOS_IMPUESTO, TratamientoImpuesto } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { Sesion } from '../comun/decoradores';
import { DbService, Q } from '../comun/db.service';
import { parametrosTributarios } from './parametros';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida').refine((v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v), 'Fecha inválida');
const Tasa = z.number().min(0, 'La tasa va de 0 a 100 %').max(100, 'La tasa va de 0 a 100 %').refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'La tasa admite hasta 3 decimales');
const Impuesto = z.string().regex(/^(iva|retencion_honorarios|derechos_aduana|renta_pro_pyme_general|renta_semi_integrado|restitucion_credito|\d{1,6})$/, 'Impuesto desconocido');

export const CodigoImpuestoSchema = z.coerce.number().int().min(1).max(999_999);
export const TasaSchema = z.object({ impuesto: Impuesto, desde: Fecha, tasa: Tasa });
export const QuitarTasaSchema = z.object({ impuesto: Impuesto, desde: Fecha });
export const ImpuestoAdicionalSchema = z.object({
  nombre: z.string().trim().min(2).max(80),
  tratamiento: z.enum(TRATAMIENTOS_IMPUESTO.map((t) => t.codigo) as [TratamientoImpuesto, ...TratamientoImpuesto[]]),
  activo: z.boolean().default(true),
  /** Tasa inicial, solo al crear el impuesto. Las siguientes se agregan con la fecha desde la que rigen. */
  tasa: Tasa.optional(),
  desde: Fecha.optional(),
});

/** Tasas de impuestos e impuestos adicionales de la empresa. Los documentos ya guardados conservan sus montos. */
@Injectable()
export class ParametrosTributariosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  obtener(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => parametrosTributarios(q));
  }

  /** Agrega una tasa que rige desde una fecha, o corrige la que ya hay desde esa fecha. */
  guardarTasa(s: Sesion, d: z.infer<typeof TasaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.validarImpuesto(q, d.impuesto);
      const [antes] = await q<{ tasa: string }>(`SELECT tasa FROM tasas_impuestos WHERE impuesto = $1 AND desde = $2`, [d.impuesto, d.desde]);
      await this.insertarTasa(q, s, d);
      await this.auditar(q, s, d.impuesto, 'tasa_guardada', { desde: d.desde, tasa: { antes: antes ? Number(antes.tasa) : null, despues: d.tasa } });
      return parametrosTributarios(q);
    });
  }

  quitarTasa(s: Sesion, d: z.infer<typeof QuitarTasaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      // Se bloquean las tasas del impuesto: dos personas quitando a la vez no pueden dejarlo sin ninguna.
      const tasas = await q<{ desde: string; tasa: string }>(`SELECT desde::text AS desde, tasa FROM tasas_impuestos WHERE impuesto = $1 ORDER BY desde FOR UPDATE`, [d.impuesto]);
      const quitada = tasas.find((t) => t.desde === d.desde);
      if (!quitada) throw new NotFoundException('Esa tasa no existe');
      if (tasas.length === 1) throw new BadRequestException('Un impuesto necesita al menos una tasa: corrige esta en vez de quitarla');
      await q(`DELETE FROM tasas_impuestos WHERE impuesto = $1 AND desde = $2`, [d.impuesto, d.desde]);
      await this.auditar(q, s, d.impuesto, 'tasa_quitada', { desde: d.desde, tasa: Number(quitada.tasa) });
      return parametrosTributarios(q);
    });
  }

  guardarAdicional(s: Sesion, codigo: number, d: z.infer<typeof ImpuestoAdicionalSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<{ nombre: string; tratamiento: string; activo: boolean }>(`SELECT nombre, tratamiento, activo FROM impuestos_adicionales WHERE codigo = $1 FOR UPDATE`, [codigo]);
      if (!antes && (d.tasa === undefined || !d.desde)) throw new BadRequestException('Indica la tasa del impuesto y desde cuándo rige');
      if (antes && d.tasa !== undefined) throw new BadRequestException('El impuesto ya existe: agrega la tasa con la fecha desde la que rige');
      await q(
        `INSERT INTO impuestos_adicionales (tenant_id, codigo, nombre, tratamiento, activo) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, codigo) DO UPDATE SET nombre = EXCLUDED.nombre, tratamiento = EXCLUDED.tratamiento, activo = EXCLUDED.activo`,
        [s.tenantId, codigo, d.nombre, d.tratamiento, d.activo],
      );
      if (!antes) await this.insertarTasa(q, s, { impuesto: String(codigo), desde: d.desde!, tasa: d.tasa! });
      await this.auditar(q, s, String(codigo), antes ? 'editar' : 'crear', {
        ...(antes ? {} : { tasa: d.tasa, desde: d.desde }),
        ...Object.fromEntries((['nombre', 'tratamiento', 'activo'] as const).filter((c) => antes?.[c] !== d[c]).map((c) => [c, { antes: antes?.[c] ?? null, despues: d[c] }])),
      });
      return parametrosTributarios(q);
    });
  }

  private insertarTasa(q: Q, s: Sesion, d: z.infer<typeof TasaSchema>) {
    return q(
      `INSERT INTO tasas_impuestos (tenant_id, impuesto, desde, tasa) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, impuesto, desde) DO UPDATE SET tasa = EXCLUDED.tasa`,
      [s.tenantId, d.impuesto, d.desde, d.tasa],
    );
  }

  private async validarImpuesto(q: Q, impuesto: string) {
    if (!/^\d+$/.test(impuesto)) return;
    const [i] = await q(`SELECT 1 FROM impuestos_adicionales WHERE codigo = $1`, [Number(impuesto)]);
    if (!i) throw new NotFoundException(`No existe el impuesto adicional ${impuesto}`);
  }

  private auditar(q: Q, s: Sesion, impuesto: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'impuesto', accion, cambios: { impuesto, ...cambios }, ip: s.ip });
  }
}
