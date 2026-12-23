import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';

export const ListarNotificacionesSchema = z.object({
  limite: z.coerce.number().int().min(1).max(100).default(20),
  desde: z.coerce.number().int().min(0).default(0),
});

export interface NuevaNotificacion {
  titulo: string;
  cuerpo?: string | null;
  /** Ruta interna de la app: empieza con «/». */
  enlace?: string | null;
  origen?: { tipo: string; id?: string };
}

const DIAS_LEIDAS = 90;

/**
 * Deja un aviso en la campana de cada persona, si sigue activa en la empresa. Va en la transacción del hecho que lo
 * origina. De paso borra los avisos de esas personas leídos hace más de 90 días.
 */
export async function notificar(q: Q, tenantId: string, usuarioIds: string[], n: NuevaNotificacion): Promise<void> {
  if (!usuarioIds.length) return;
  await q(
    `INSERT INTO notificaciones (tenant_id, usuario_id, titulo, cuerpo, enlace, origen_tipo, origen_id)
     SELECT $1, m.usuario_id, left($3, 120), left($4, 500), $5, $6, $7 FROM membresias m WHERE m.tenant_id = $1 AND m.usuario_id = ANY($2::uuid[]) AND m.activa`,
    [tenantId, usuarioIds, n.titulo, n.cuerpo ?? null, n.enlace ?? null, n.origen?.tipo ?? null, n.origen?.id ?? null],
  );
  await q(`DELETE FROM notificaciones WHERE usuario_id = ANY($1::uuid[]) AND leida_en < now() - make_interval(days => $2)`, [usuarioIds, DIAS_LEIDAS]);
}

/** Los avisos de quien pregunta: nunca los de otra persona. */
@Injectable()
export class NotificacionesService {
  constructor(private readonly db: DbService) {}

  listar(s: Sesion, f: z.infer<typeof ListarNotificacionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string; titulo: string; cuerpo: string | null; enlace: string | null; creada_en: Date; leida_en: Date | null }>(
        `SELECT id, titulo, cuerpo, enlace, creada_en, leida_en FROM notificaciones WHERE usuario_id = $1 ORDER BY creada_en DESC, id LIMIT $2 OFFSET $3`,
        [s.usuarioId, f.limite, f.desde],
      );
      const [{ total, sin_leer }] = await q<{ total: number; sin_leer: number }>(
        `SELECT count(*)::int AS total, (count(*) FILTER (WHERE leida_en IS NULL))::int AS sin_leer FROM notificaciones WHERE usuario_id = $1`,
        [s.usuarioId],
      );
      return {
        datos: filas.map((n) => ({ id: n.id, titulo: n.titulo, cuerpo: n.cuerpo, enlace: n.enlace, creadaEn: n.creada_en, leida: n.leida_en !== null })),
        total,
        sinLeer: sin_leer,
      };
    });
  }

  async sinLeer(s: Sesion) {
    const [r] = await this.db.tx(s.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM notificaciones WHERE usuario_id = $1 AND leida_en IS NULL`, [s.usuarioId]));
    return { sinLeer: r.n };
  }

  async leer(s: Sesion, id: string) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(`UPDATE notificaciones SET leida_en = COALESCE(leida_en, now()) WHERE id = $1 AND usuario_id = $2 RETURNING id`, [id, s.usuarioId]),
    );
    if (!filas.length) throw new NotFoundException('El aviso no existe');
    return this.sinLeer(s);
  }

  async leerTodas(s: Sesion) {
    await this.db.tx(s.tenantId, (q) => q(`UPDATE notificaciones SET leida_en = now() WHERE usuario_id = $1 AND leida_en IS NULL`, [s.usuarioId]));
    return { sinLeer: 0 };
  }
}
