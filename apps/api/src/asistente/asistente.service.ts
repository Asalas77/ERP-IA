import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { tienePermiso } from '../permisos/catalogo';
import { ClienteIA } from './cliente-ia';
import type { Gasto } from './modelos';
import type { Parte } from './herramientas';

export const ConfigSchema = z.object({
  activo: z.boolean(),
  topeUsdMes: z.number().min(1, 'El tope mínimo es 1 dólar').max(10_000, 'El tope máximo es 10.000 dólares').transform((n) => Math.round(n * 100) / 100),
});
export const ListarSchema = z.object({ limite: z.coerce.number().int().min(1).max(100).default(30), desde: z.coerce.number().int().min(0).default(0) });
export const RenombrarSchema = z.object({ titulo: z.string().trim().min(1, 'Escribe un nombre').max(120, 'Usa hasta 120 letras') });

export const mesActual = () => hoyEnChile().slice(0, 7);

/** Si la empresa lo activó y cuánto le queda. Se consulta antes de cada llamada a la API de Claude. */
export async function situacion(q: Q): Promise<{ activo: boolean; agotado: boolean }> {
  const [c] = await q<{ activo: boolean; agotado: boolean }>(
    `SELECT c.activo, COALESCE((SELECT u.usd FROM asistente_uso u WHERE u.mes = $1), 0) >= c.tope_usd_mes AS agotado FROM asistente_config c`,
    [mesActual()],
  );
  return c ?? { activo: false, agotado: false };
}

/** Suma en una sola sentencia: dos respuestas simultáneas no se pisan. */
export function registrarGasto(db: DbService, tenantId: string, g: Gasto, consultas: number) {
  return db.tx(tenantId, (q) =>
    q(
      `INSERT INTO asistente_uso AS u (tenant_id, mes, consultas, tokens_entrada, tokens_salida, tokens_cache_lectura, tokens_cache_escritura, usd)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (tenant_id, mes) DO UPDATE SET consultas = u.consultas + EXCLUDED.consultas, tokens_entrada = u.tokens_entrada + EXCLUDED.tokens_entrada,
         tokens_salida = u.tokens_salida + EXCLUDED.tokens_salida, tokens_cache_lectura = u.tokens_cache_lectura + EXCLUDED.tokens_cache_lectura,
         tokens_cache_escritura = u.tokens_cache_escritura + EXCLUDED.tokens_cache_escritura, usd = u.usd + EXCLUDED.usd`,
      [tenantId, mesActual(), consultas, g.entrada, g.salida, g.cacheLectura, g.cacheEscritura, g.usd.toFixed(6)],
    ),
  );
}

/** Configuración, gasto y conversaciones del asistente (hito M5). Las respuestas están en RespuestasService. */
@Injectable()
export class AsistenteService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly ia: ClienteIA,
  ) {}

  async estado(s: Sesion) {
    const { activo, agotado } = await this.db.tx(s.tenantId, situacion);
    return { disponible: this.ia.cliente !== null, activo, puedeUsar: tienePermiso(s, 'asistente.usar'), agotado };
  }

  /* ------------------------------------------------------------------ configuración y gasto */

  config(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.leerConfig(q));
  }

  private async leerConfig(q: Q) {
    const [c] = await q<{ activo: boolean; tope_usd_mes: string; activado_en: Date | null; nombre: string | null }>(
      `SELECT c.activo, c.tope_usd_mes, c.activado_en, u.nombre FROM asistente_config c LEFT JOIN usuarios u ON u.id = c.activado_por`,
    );
    const uso = await q<{ mes: string; consultas: number; usd: string }>('SELECT mes, consultas, usd FROM asistente_uso ORDER BY mes DESC LIMIT 6');
    const meses = uso.map((u) => ({ mes: u.mes, consultas: u.consultas, usd: Number(u.usd) }));
    const mes = mesActual();
    return {
      disponible: this.ia.cliente !== null,
      activo: c?.activo ?? false,
      topeUsdMes: Number(c?.tope_usd_mes ?? 10),
      activadoPor: c?.nombre ?? null,
      activadoEn: c?.activado_en ? new Date(c.activado_en).toISOString() : null,
      mes: meses.find((m) => m.mes === mes) ?? { mes, consultas: 0, usd: 0 },
      anteriores: meses.filter((m) => m.mes !== mes),
    };
  }

  configurar(s: Sesion, d: z.infer<typeof ConfigSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q('INSERT INTO asistente_config (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING', [s.tenantId]);
      const [antes] = await q<{ activo: boolean; tope_usd_mes: string }>('SELECT activo, tope_usd_mes FROM asistente_config FOR UPDATE');
      const activar = d.activo && !antes.activo;
      if (activar && !this.ia.cliente) throw new BadRequestException('El servidor todavía no tiene la credencial del asistente: pídesela a quien lo administra');
      const cambios = this.auditoria.diferencias({ activo: antes.activo, topeUsdMes: Number(antes.tope_usd_mes) }, d);
      if (Object.keys(cambios).length) {
        await q(
          `UPDATE asistente_config SET activo = $1, tope_usd_mes = $2, actualizado_en = now(),
                  activado_por = CASE WHEN $3 THEN $4::uuid ELSE activado_por END, activado_en = CASE WHEN $3 THEN now() ELSE activado_en END`,
          [d.activo, d.topeUsdMes, activar, s.usuarioId],
        );
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asistente', entidadId: s.tenantId, accion: activar ? 'activar' : antes.activo && !d.activo ? 'apagar' : 'editar', cambios, ip: s.ip });
      }
      return this.leerConfig(q);
    });
  }

  /* ------------------------------------------------------------------ conversaciones: cada persona ve solo las suyas */

  listar(s: Sesion, f: z.infer<typeof ListarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string; titulo: string; actualizada_en: Date; total: string }>(
        `SELECT id, titulo, actualizada_en, count(*) OVER () AS total FROM asistente_conversaciones WHERE usuario_id = $1
          ORDER BY actualizada_en DESC, id LIMIT $2 OFFSET $3`,
        [s.usuarioId, f.limite, f.desde],
      );
      return { datos: filas.map((c) => ({ id: c.id, titulo: c.titulo, actualizadaEn: new Date(c.actualizada_en).toISOString() })), total: Number(filas[0]?.total ?? 0) };
    });
  }

  /** Preguntas y respuestas como las ve la persona: nunca los bloques que van y vienen con la API. */
  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ titulo: string; respondiendo: boolean }>(
        'SELECT titulo, COALESCE(ocupada_hasta > now(), false) AS respondiendo FROM asistente_conversaciones WHERE id = $1 AND usuario_id = $2',
        [id, s.usuarioId],
      );
      if (!c) throw new NotFoundException('La conversación no existe');
      const filas = await q<{ id: string; rol: 'user' | 'assistant'; texto: string | null; adjuntos: Parte[] | null; creado_en: Date }>(
        'SELECT id, rol, texto, adjuntos, creado_en FROM asistente_mensajes WHERE conversacion_id = $1 ORDER BY id',
        [id],
      );
      const turnos: { id: number; pregunta: string; creadoEn: string; partes: Parte[] }[] = [];
      for (const m of filas) {
        // Los mensajes de usuario sin texto llevan los resultados de las herramientas: son parte de la respuesta.
        if (m.rol === 'user' && m.texto !== null) turnos.push({ id: Number(m.id), pregunta: m.texto, creadoEn: new Date(m.creado_en).toISOString(), partes: [] });
        else turnos[turnos.length - 1]?.partes.push(...(m.texto ? [{ tipo: 'texto' as const, texto: m.texto }] : []), ...(m.adjuntos ?? []));
      }
      return { id, titulo: c.titulo, respondiendo: c.respondiendo, turnos };
    });
  }

  async renombrar(s: Sesion, id: string, titulo: string) {
    const filas = await this.db.tx(s.tenantId, (q) => q('UPDATE asistente_conversaciones SET titulo = $3 WHERE id = $1 AND usuario_id = $2 RETURNING id', [id, s.usuarioId, titulo]));
    if (!filas.length) throw new NotFoundException('La conversación no existe');
    return { id, titulo };
  }

  async eliminar(s: Sesion, id: string) {
    const filas = await this.db.tx(s.tenantId, (q) => q('DELETE FROM asistente_conversaciones WHERE id = $1 AND usuario_id = $2 RETURNING id', [id, s.usuarioId]));
    if (!filas.length) throw new NotFoundException('La conversación no existe');
  }
}
