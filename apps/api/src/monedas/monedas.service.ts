import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { MONEDAS, MONEDAS_EXTRANJERAS } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { exigirVigente, leerRespuestaCmf, MonedaExtranjera, parsearTexto, urlCmf } from './tipos-cambio';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Extranjera = z.enum(MONEDAS_EXTRANJERAS as [MonedaExtranjera, ...MonedaExtranjera[]]);
const Valor = z.number().positive().max(1e11);

export const ListarTiposCambioSchema = z.object({ moneda: Extranjera, desde: Fecha.optional(), hasta: Fecha.optional() });
export const VigenteSchema = z.object({ moneda: z.enum(['CLP', 'USD', 'EUR', 'CLF']), fecha: Fecha.optional() });
export const GuardarTiposCambioSchema = z.object({ valores: z.array(z.object({ moneda: Extranjera, fecha: Fecha, valor: Valor })).min(1).max(400) });
export const ImportarTiposCambioSchema = z.object({ moneda: Extranjera, texto: z.string().max(200_000), guardar: z.boolean().default(false) });
export const ActualizarTiposCambioSchema = z.object({
  monedas: z.array(Extranjera).min(1).max(3).optional(),
  periodo: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM').optional(),
});

const aTipoCambio = (f: Record<string, any>) => ({
  moneda: f.moneda as MonedaExtranjera,
  fecha: fechaIso(f.fecha)!,
  valor: Number(f.valor),
  fuente: f.fuente as 'manual' | 'cmf' | 'importado',
  actualizadoEn: f.actualizado_en as Date,
  actualizadoPor: (f.actualizado_por_nombre ?? null) as string | null,
});

const SELECT_TIPO = `SELECT t.*, u.nombre AS actualizado_por_nombre FROM tipos_cambio t LEFT JOIN usuarios u ON u.id = t.actualizado_por`;

/** Monedas en uso por la empresa: las de proveedores, compras, cuentas de tesorería y créditos. */
export async function monedasEnUso(q: Q): Promise<MonedaExtranjera[]> {
  const filas = await q<{ moneda: MonedaExtranjera }>(
    `SELECT moneda FROM proveedores WHERE moneda <> 'CLP'
     UNION SELECT moneda FROM compras WHERE moneda <> 'CLP' AND estado <> 'anulada'
     UNION SELECT moneda FROM cuentas_tesoreria WHERE moneda <> 'CLP' AND activa
     UNION SELECT moneda FROM creditos_bancarios WHERE moneda <> 'CLP' AND estado = 'vigente'`,
  );
  return MONEDAS_EXTRANJERAS.filter((m) => filas.some((f) => f.moneda === m));
}

/**
 * Monedas y tipos de cambio por empresa (hito C7.1): consulta, ingreso manual, importación desde texto pegado y
 * descarga desde la API de la CMF (solo con CMF_API_KEY). Lo manual nunca se sobrescribe con lo descargado o importado.
 */
@Injectable()
export class MonedasService {
  private readonly log = new Logger('Monedas');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  catalogo(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const hoy = hoyEnChile();
      const enUso = await monedasEnUso(q);
      const conHoy = await q<{ moneda: string }>(`SELECT moneda FROM tipos_cambio WHERE fecha = $1`, [hoy]);
      return {
        monedas: MONEDAS.map((m) => ({ ...m })),
        descargaAutomatica: Boolean(process.env.CMF_API_KEY),
        enUso,
        faltaHoy: enUso.filter((m) => !conHoy.some((c) => c.moneda === m)),
        hoy,
      };
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarTiposCambioSchema>) {
    const hoy = hoyEnChile();
    const desde = f.desde ?? `${hoy.slice(0, 7)}-01`;
    const hasta = f.hasta ?? hoy;
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q(`${SELECT_TIPO} WHERE t.moneda = $1 AND t.fecha BETWEEN $2::date AND $3::date ORDER BY t.fecha`, [f.moneda, desde, hasta]);
      return { moneda: f.moneda, desde, hasta, datos: filas.map(aTipoCambio) };
    });
  }

  vigente(s: Sesion, f: z.infer<typeof VigenteSchema>) {
    const fecha = f.fecha ?? hoyEnChile();
    return this.db.tx(s.tenantId, async (q) => {
      const v = await exigirVigente(q, f.moneda, fecha);
      return { moneda: f.moneda, fechaPedida: fecha, fecha: v.fecha, valor: v.valor, fuente: v.fuente, advertencia: v.advertencia };
    });
  }

  guardar(s: Sesion, d: z.infer<typeof GuardarTiposCambioSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      for (const v of d.valores) {
        await q(
          `INSERT INTO tipos_cambio (tenant_id, moneda, fecha, valor, fuente, actualizado_por) VALUES ($1,$2,$3,$4,'manual',$5)
           ON CONFLICT (tenant_id, moneda, fecha) DO UPDATE SET valor = EXCLUDED.valor, fuente = 'manual', actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
          [s.tenantId, v.moneda, v.fecha, v.valor, s.usuarioId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tipos_cambio', entidadId: null, accion: 'guardar',
        cambios: { valores: d.valores.slice(0, 50) }, ip: s.ip,
      });
      const filas = await q(
        `${SELECT_TIPO} WHERE (t.moneda, t.fecha) IN (SELECT x.moneda, x.fecha FROM jsonb_to_recordset($1::jsonb) AS x(moneda text, fecha date)) ORDER BY t.moneda, t.fecha`,
        [JSON.stringify(d.valores.map((v) => ({ moneda: v.moneda, fecha: v.fecha })))],
      );
      return { guardados: d.valores.length, datos: filas.map(aTipoCambio) };
    });
  }

  importar(s: Sesion, d: z.infer<typeof ImportarTiposCambioSchema>) {
    const { validos, errores } = parsearTexto(d.texto);
    if (!d.guardar || !validos.length) return Promise.resolve({ moneda: d.moneda, validos, errores, guardados: 0, respetados: 0 });
    return this.db.tx(s.tenantId, async (q) => {
      const { guardados, respetados } = await this.guardarSinPisar(q, s.tenantId, d.moneda, validos, 'importado', s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tipos_cambio', entidadId: null, accion: 'importar',
        cambios: { moneda: d.moneda, guardados, respetados, errores: errores.length }, ip: s.ip,
      });
      return { moneda: d.moneda, validos, errores, guardados, respetados };
    });
  }

  /** Guarda valores con fuente cmf o importado; las fechas con un valor manual se respetan. */
  private async guardarSinPisar(q: Q, tenantId: string, moneda: MonedaExtranjera, valores: { fecha: string; valor: number }[], fuente: 'cmf' | 'importado', usuarioId: string | null) {
    if (!valores.length) return { guardados: 0, respetados: 0 };
    const filas = await q<{ fecha: string }>(
      `INSERT INTO tipos_cambio (tenant_id, moneda, fecha, valor, fuente, actualizado_por)
       SELECT $1, $2, x.fecha, x.valor, $3, $4 FROM jsonb_to_recordset($5::jsonb) AS x(fecha date, valor numeric)
       ON CONFLICT (tenant_id, moneda, fecha) DO UPDATE SET valor = EXCLUDED.valor, fuente = EXCLUDED.fuente, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()
        WHERE tipos_cambio.fuente <> 'manual'
       RETURNING fecha::text AS fecha`,
      [tenantId, moneda, fuente, usuarioId, JSON.stringify(valores)],
    );
    return { guardados: filas.length, respetados: valores.length - filas.length };
  }

  /**
   * Descarga los valores del mes desde la API de la CMF. Sin CMF_API_KEY responde 409. Un error de una moneda no
   * impide guardar las otras: queda en su `error`.
   */
  async actualizar(s: Sesion, d: z.infer<typeof ActualizarTiposCambioSchema>) {
    const apiKey = process.env.CMF_API_KEY;
    if (!apiKey) throw new ConflictException('La descarga automática no está configurada');
    const periodo = d.periodo ?? hoyEnChile().slice(0, 7);
    const [anio, mes] = periodo.split('-').map(Number);
    const monedas = d.monedas ?? MONEDAS_EXTRANJERAS;
    const resultado: { moneda: MonedaExtranjera; recibidos: number; guardados: number; respetados: number; error: string | null }[] = [];
    for (const moneda of monedas) {
      let valores: { fecha: string; valor: number }[] = [];
      try {
        const res = await fetch(urlCmf(moneda, anio, mes, apiKey), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`la CMF respondió ${res.status}`);
        valores = leerRespuestaCmf(moneda, await res.json());
      } catch (e) {
        this.log.warn(`No se pudo descargar ${moneda} ${periodo} desde la CMF: ${(e as Error).message}`);
        resultado.push({ moneda, recibidos: 0, guardados: 0, respetados: 0, error: `No se pudo descargar: ${(e as Error).message}` });
        continue;
      }
      const r = await this.db.tx(s.tenantId, (q) => this.guardarSinPisar(q, s.tenantId, moneda, valores, 'cmf', s.usuarioId));
      resultado.push({ moneda, recibidos: valores.length, ...r, error: null });
    }
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tipos_cambio', entidadId: null, accion: 'actualizar_cmf', cambios: { periodo, monedas: resultado }, ip: s.ip,
      }),
    );
    return { periodo, monedas: resultado };
  }
}
