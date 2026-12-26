import { BadRequestException, ConflictException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { MONEDAS, MONEDAS_EXTRANJERAS } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, fechaIso, hoyEnChile, proximaHoraEnChile, sumarDias } from '../comun/fechas';
import { parametros } from '../parametros/parametros';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { type FuentePortal, pedirValores, PORTALES, portalDisponible, separarSaltos, type ValorDia } from './indicadores';
import { exigirVigente, fechaTexto, type FuenteTipoCambio, MonedaExtranjera, parsearTexto } from './tipos-cambio';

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

export const IndicadoresSchema = z.object({
  automatico: z.boolean(),
  fuente: z.enum(['mindicador', 'cmf']),
  hora: z.number().int().min(0).max(23),
});

/** Descarga diaria. También se encola al crear una empresa. */
export const TRABAJO_INDICADORES = { tipo: 'monedas.indicadores', claveUnica: 'monedas-indicadores', maxIntentos: 20 };
const REINTENTO_S = 30 * 60;
/** La descarga diaria vuelve sobre los últimos días, por si el portal los corrigió. */
const DIAS_REPASO = 7;
/** Los valores se publican con anticipación (la UF, hasta el día 9 del mes siguiente). */
const DIAS_ADELANTE = 45;

interface Conexion {
  automatico: boolean;
  fuente: FuentePortal;
  hora: number;
  ultimaEn: Date | null;
  ultimoError: string | null;
}

async function conexionDe(q: Q): Promise<Conexion> {
  const [f] = await q<{ automatico: boolean; fuente: FuentePortal; hora: number; ultima_en: Date | null; ultimo_error: string | null }>(
    `SELECT automatico, fuente, hora, ultima_en, ultimo_error FROM indicadores_empresa`,
  );
  return f
    ? { automatico: f.automatico, fuente: f.fuente, hora: f.hora, ultimaEn: f.ultima_en, ultimoError: f.ultimo_error }
    : { automatico: true, fuente: 'mindicador', hora: 7, ultimaEn: null, ultimoError: null };
}

interface ResultadoIndicador {
  fuente: FuentePortal | null;
  recibidos: number;
  guardados: number;
  respetados: number;
  /** No se guardaron por saltar demasiado contra el día anterior. */
  descartados: ValorDia[];
  error: string | null;
}

const aTipoCambio = (f: Record<string, any>) => ({
  moneda: f.moneda as MonedaExtranjera,
  fecha: fechaIso(f.fecha)!,
  valor: Number(f.valor),
  fuente: f.fuente as FuenteTipoCambio,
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
 * descarga desde un portal de indicadores (mindicador.cl, o la CMF con CMF_API_KEY), a pedido y sola cada día. Lo manual nunca
 * se sobrescribe con lo descargado o importado.
 */
@Injectable()
export class MonedasService implements OnApplicationBootstrap {
  private readonly log = new Logger('Monedas');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno(TRABAJO_INDICADORES.tipo, ({ tenantId }) => this.descargaDiaria(tenantId));
  }

  /** Deja programada la descarga en las empresas que aún no la tienen. */
  async onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    try {
      for (const e of await this.db.query<{ id: string }>(`SELECT id FROM tenants`)) {
        await this.db.tx(e.id, async (q) => {
          if ((await conexionDe(q)).automatico) await this.trabajos.encolar(q, e.id, TRABAJO_INDICADORES);
        });
      }
    } catch (e) {
      this.log.warn(`No se pudo programar la descarga de indicadores: ${(e as Error).message}`);
    }
  }

  catalogo(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const hoy = hoyEnChile();
      const enUso = await monedasEnUso(q);
      const ultimos = await q<{ moneda: string; fecha: string }>(`SELECT moneda, max(fecha)::text AS fecha FROM tipos_cambio WHERE fecha <= $1::date GROUP BY moneda`, [hoy]);
      const c = await conexionDe(q);
      const conectada = c.automatico && (portalDisponible('mindicador') || portalDisponible('cmf'));
      // Con la descarga al día, que hoy no haya valor es normal: el dólar no se publica en feriados ni fines de semana.
      const alDia = conectada && !c.ultimoError && !!c.ultimaEn && Date.now() - new Date(c.ultimaEn).getTime() < 36 * 3_600_000;
      const tolerancia = alDia ? (await parametros(q)).tipoCambioDias : 0;
      return {
        monedas: MONEDAS.map((m) => ({ ...m })),
        descargaAutomatica: portalDisponible('mindicador') || portalDisponible('cmf'),
        indicadores: {
          automatico: c.automatico,
          fuente: c.fuente,
          hora: c.hora,
          ultimaEn: c.ultimaEn,
          error: c.ultimoError,
          portales: (Object.keys(PORTALES) as FuentePortal[]).map((codigo) => ({ codigo, nombre: PORTALES[codigo], disponible: portalDisponible(codigo) })),
        },
        enUso,
        faltaHoy: enUso.filter((m) => {
          const ultimo = ultimos.find((x) => x.moneda === m);
          return !ultimo || diasEntre(ultimo.fecha, hoy) > tolerancia;
        }),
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

  /** Conexión con el portal: cuál, a qué hora y si la descarga corre sola. */
  configurarIndicadores(s: Sesion, d: z.infer<typeof IndicadoresSchema>) {
    if (d.automatico && !portalDisponible(d.fuente)) throw new BadRequestException(`${PORTALES[d.fuente]} no está disponible en esta instalación`);
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO indicadores_empresa (tenant_id, automatico, fuente, hora) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id) DO UPDATE SET automatico = EXCLUDED.automatico, fuente = EXCLUDED.fuente, hora = EXCLUDED.hora`,
        [s.tenantId, d.automatico, d.fuente, d.hora],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tipos_cambio', entidadId: null, accion: 'configurar_indicadores', cambios: d, ip: s.ip });
      if (d.automatico) {
        // La descarga pendiente se mueve a la hora nueva; si no había ninguna, corre ahora y desde ahí sigue a su hora.
        const movidas = await q(`UPDATE jobs SET ejecutar_en = $3 WHERE tenant_id = $1 AND clave_unica = $2 AND estado = 'pendiente' AND ejecutar_en > now() RETURNING id`, [
          s.tenantId, TRABAJO_INDICADORES.claveUnica, proximaHoraEnChile(d.hora),
        ]);
        if (!movidas.length) await this.trabajos.encolar(q, s.tenantId, TRABAJO_INDICADORES);
      }
      return d;
    });
  }

  /** Guarda valores descargados o importados; las fechas con un valor manual se respetan (y con `respetar`, también otras fuentes). */
  private async guardarSinPisar(q: Q, tenantId: string, moneda: MonedaExtranjera, valores: ValorDia[], fuente: Exclude<FuenteTipoCambio, 'manual'>, usuarioId: string | null, respetar: FuenteTipoCambio[] = ['manual']) {
    if (!valores.length) return { guardados: 0, respetados: 0 };
    const filas = await q<{ fecha: string }>(
      `INSERT INTO tipos_cambio (tenant_id, moneda, fecha, valor, fuente, actualizado_por)
       SELECT $1, $2, x.fecha, x.valor, $3, $4 FROM jsonb_to_recordset($5::jsonb) AS x(fecha date, valor numeric)
       ON CONFLICT (tenant_id, moneda, fecha) DO UPDATE SET valor = EXCLUDED.valor, fuente = EXCLUDED.fuente, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()
        WHERE tipos_cambio.fuente <> ALL($6::text[])
       RETURNING fecha::text AS fecha`,
      [tenantId, moneda, fuente, usuarioId, JSON.stringify(valores), respetar],
    );
    return { guardados: filas.length, respetados: valores.length - filas.length };
  }

  /** Pide al portal elegido y, si falla, al otro que esté disponible. */
  private async pedir(preferida: FuentePortal, indicador: MonedaExtranjera | 'UTM', desde: string, hasta: string): Promise<{ fuente: FuentePortal; valores: ValorDia[] }> {
    const otra: FuentePortal = preferida === 'cmf' ? 'mindicador' : 'cmf';
    // La UTM solo se descarga de mindicador.cl.
    const orden = (indicador === 'UTM' ? (['mindicador'] as FuentePortal[]) : [preferida, otra]).filter(portalDisponible);
    let error = new Error('no hay un portal disponible');
    for (const fuente of orden) {
      try {
        return { fuente, valores: await pedirValores(fuente, indicador, desde, hasta) };
      } catch (e) {
        error = e as Error;
        this.log.warn(`No se pudo descargar ${indicador} desde ${PORTALES[fuente]}: ${error.message}`);
      }
    }
    throw error;
  }

  private async descargarMoneda(tenantId: string, moneda: MonedaExtranjera, preferida: FuentePortal, desde: string, hasta: string, usuarioId: string | null, respetar?: FuenteTipoCambio[]): Promise<ResultadoIndicador> {
    const vacio = { fuente: null, recibidos: 0, guardados: 0, respetados: 0, descartados: [] };
    try {
      const { fuente, valores } = await this.pedir(preferida, moneda, desde, hasta);
      return await this.db.tx(tenantId, async (q) => {
        const conocidos = await q<{ fecha: string; valor: string }>(
          `SELECT fecha::text AS fecha, valor FROM tipos_cambio WHERE moneda = $1 AND fecha <= $3::date
             AND (fuente = 'manual' OR fecha < $2::date) AND fecha >= $2::date - 60`,
          [moneda, desde, hasta],
        );
        const { buenos, raros } = separarSaltos(valores, conocidos.map((x) => ({ fecha: x.fecha, valor: Number(x.valor) })), (await parametros(q)).tipoCambioSalto);
        // Un valor raro que la persona ya ingresó a mano no es un problema pendiente.
        const manuales = new Set((await q<{ fecha: string }>(`SELECT fecha::text AS fecha FROM tipos_cambio WHERE moneda = $1 AND fuente = 'manual' AND fecha BETWEEN $2::date AND $3::date`, [moneda, desde, hasta])).map((x) => x.fecha));
        const descartados = raros.filter((r) => !manuales.has(r.fecha));
        const r = await this.guardarSinPisar(q, tenantId, moneda, buenos, fuente, usuarioId, respetar);
        return {
          fuente, recibidos: valores.length, ...r, descartados,
          error: descartados.length ? `El valor del ${fechaTexto(descartados[0].fecha)} cambia demasiado respecto del anterior: revísalo e ingrésalo a mano si es correcto` : null,
        };
      });
    } catch (e) {
      return { ...vacio, error: `No se pudo descargar: ${(e as Error).message}` };
    }
  }

  /** UTM de cada mes. Es la que reajusta el remanente en el F29; un valor ingresado a mano se respeta. */
  private async descargarUtm(tenantId: string, desde: string, hasta: string, usuarioId: string | null): Promise<ResultadoIndicador> {
    const vacio = { fuente: null, recibidos: 0, guardados: 0, respetados: 0, descartados: [] };
    try {
      const { fuente, valores } = await this.pedir('mindicador', 'UTM', `${desde.slice(0, 7)}-01`, hasta);
      const guardados = await this.db.tx(tenantId, (q) =>
        q(
          `INSERT INTO utm_empresa (tenant_id, periodo, valor, fuente, actualizado_por)
           SELECT $1, x.periodo, x.valor, 'mindicador', $2 FROM jsonb_to_recordset($3::jsonb) AS x(periodo text, valor bigint)
           ON CONFLICT (tenant_id, periodo) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()
            WHERE utm_empresa.fuente <> 'manual'
           RETURNING periodo`,
          [tenantId, usuarioId, JSON.stringify(valores.map((v) => ({ periodo: v.fecha.slice(0, 7), valor: Math.round(v.valor) })))],
        ),
      );
      return { fuente, recibidos: valores.length, guardados: guardados.length, respetados: valores.length - guardados.length, descartados: [], error: null };
    } catch (e) {
      return { ...vacio, error: `No se pudo descargar: ${(e as Error).message}` };
    }
  }

  private anotarDescarga(q: Q, tenantId: string, error: string | null) {
    return q(
      `INSERT INTO indicadores_empresa (tenant_id, ultima_en, ultimo_error) VALUES ($1, CASE WHEN $2::text IS NULL THEN now() END, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET ultima_en = COALESCE(EXCLUDED.ultima_en, indicadores_empresa.ultima_en), ultimo_error = EXCLUDED.ultimo_error`,
      [tenantId, error],
    );
  }

  /**
   * Descarga ahora los valores de un mes. Sin un portal disponible responde 409. Un error de una moneda no impide guardar las
   * otras: queda en su `error`.
   */
  async actualizar(s: Sesion, d: z.infer<typeof ActualizarTiposCambioSchema>) {
    if (!portalDisponible('mindicador') && !portalDisponible('cmf')) throw new ConflictException('La descarga automática no está configurada');
    const periodo = d.periodo ?? hoyEnChile().slice(0, 7);
    const desde = `${periodo}-01`;
    const hasta = sumarDias(`${sumarDias(desde, 31).slice(0, 7)}-01`, -1);
    const { fuente } = await this.db.tx(s.tenantId, (q) => conexionDe(q));
    const monedas: ({ moneda: MonedaExtranjera } & ResultadoIndicador)[] = [];
    for (const moneda of d.monedas ?? MONEDAS_EXTRANJERAS) monedas.push({ moneda, ...(await this.descargarMoneda(s.tenantId, moneda, fuente, desde, hasta, s.usuarioId)) });
    const utm = d.monedas || !portalDisponible('mindicador') ? null : await this.descargarUtm(s.tenantId, desde, hasta, s.usuarioId);
    await this.db.tx(s.tenantId, async (q) => {
      if (periodo === hoyEnChile().slice(0, 7) && !d.monedas) await this.anotarDescarga(q, s.tenantId, this.resumenErrores(monedas, utm));
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tipos_cambio', entidadId: null, accion: 'actualizar_indicadores', cambios: { periodo, monedas, utm }, ip: s.ip,
      });
    });
    return { periodo, monedas, utm };
  }

  private resumenErrores(monedas: ({ moneda: string } & ResultadoIndicador)[], utm: ResultadoIndicador | null): string | null {
    const errores = [...monedas.map((m) => ({ nombre: MONEDAS.find((x) => x.codigo === m.moneda)!.nombre, error: m.error })), { nombre: 'UTM', error: utm?.error ?? null }].filter((x) => x.error);
    return errores.length ? errores.map((x) => `${x.nombre}: ${x.error}`).join(' · ') : null;
  }

  /** El trabajo de cada día: desde el último valor descargado (la primera vez, todo el año) hasta lo ya publicado. */
  async descargaDiaria(tenantId: string): Promise<void | { repetirEnSegundos: number }> {
    const { conexion, desdes } = await this.db.tx(tenantId, async (q) => {
      const hoy = hoyEnChile();
      // La primera vez, el año completo y al menos el mes anterior.
      const inicio = [`${hoy.slice(0, 4)}-01-01`, sumarDias(hoy, -31)].sort()[0];
      const ultimos = await q<{ moneda: string; fecha: string }>(`SELECT moneda, max(fecha)::text AS fecha FROM tipos_cambio WHERE fuente IN ('mindicador', 'cmf') AND fecha <= $1::date GROUP BY moneda`, [hoy]);
      return {
        conexion: await conexionDe(q),
        desdes: MONEDAS_EXTRANJERAS.map((moneda) => {
          const ultimo = ultimos.find((u) => u.moneda === moneda)?.fecha;
          return { moneda, desde: ultimo ? sumarDias(ultimo, -DIAS_REPASO) : inicio, inicio };
        }),
      };
    });
    // Apagada: no se repite. Al encenderla se vuelve a encolar.
    if (!conexion.automatico) return;
    const manana = { repetirEnSegundos: Math.max(60, Math.round((proximaHoraEnChile(conexion.hora).getTime() - Date.now()) / 1000)) };
    if (!portalDisponible('mindicador') && !portalDisponible('cmf')) return manana;
    const hasta = sumarDias(hoyEnChile(), DIAS_ADELANTE);
    const monedas: ({ moneda: MonedaExtranjera } & ResultadoIndicador)[] = [];
    // Sola no pisa nada que haya puesto una persona, tampoco lo pegado desde Excel.
    for (const { moneda, desde } of desdes) monedas.push({ moneda, ...(await this.descargarMoneda(tenantId, moneda, conexion.fuente, desde, hasta, null, ['manual', 'importado'])) });
    const utm = portalDisponible('mindicador') ? await this.descargarUtm(tenantId, desdes[0].inicio, hasta, null) : null;
    await this.db.tx(tenantId, (q) => this.anotarDescarga(q, tenantId, this.resumenErrores(monedas, utm)));
    // Un valor por confirmar no se arregla insistiendo; una falla de conexión, sí.
    const fallo = [...monedas, ...(utm ? [utm] : [])].some((m) => m.error && !m.descartados.length);
    return fallo ? { repetirEnSegundos: Math.min(REINTENTO_S, manana.repetirEnSegundos) } : manana;
  }
}
