import { Injectable } from '@nestjs/common';
import { DbService, Q } from '../comun/db.service';

export interface EntradaAuditoria {
  tenantId: string;
  actorId: string | null;
  entidad: string;
  entidadId?: string | null;
  accion: string;
  cambios?: Record<string, unknown>;
  ip?: string;
  /** Si el cambio lo hizo otro sistema con una llave de integración (actorId null): queda su nombre en el detalle. */
  llave?: { nombre: string; sistema: string };
}

/** Quién cambió qué, cuándo y desde dónde. Las filas solo se agregan: la API no puede editarlas ni borrarlas. */
@Injectable()
export class AuditoriaService {
  constructor(private readonly db: DbService) {}

  /** Se registra en la misma transacción del cambio: si el cambio falla, tampoco queda el registro. */
  async registrar(q: Q, e: EntradaAuditoria): Promise<void> {
    await q(
      `INSERT INTO audit_logs (tenant_id, actor_id, entidad, entidad_id, accion, cambios, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        e.tenantId, e.actorId, e.entidad, e.entidadId ?? null, e.accion,
        JSON.stringify({ ...(e.cambios ?? {}), ...(e.llave ? { llave: e.llave.nombre, sistema: e.llave.sistema } : {}) }),
        e.ip ?? null,
      ],
    );
  }

  /** Campos de `nuevos` que cambiaron respecto de `antes`: { campo: { antes, despues } }. */
  diferencias(antes: Record<string, unknown>, nuevos: Record<string, unknown>) {
    const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
    for (const [campo, despues] of Object.entries(nuevos)) {
      if (despues === undefined) continue;
      if (JSON.stringify(antes[campo] ?? null) !== JSON.stringify(despues ?? null)) {
        cambios[campo] = { antes: antes[campo] ?? null, despues };
      }
    }
    return cambios;
  }

  /** Más recientes primero, de a `limite`, con `antesDe` como cursor (id de la última fila recibida). */
  async listar(tenantId: string, filtro: { antesDe?: string; limite: number }) {
    const filas = await this.db.tx(tenantId, (q) =>
      q<{
        id: string; entidad: string; entidad_id: string | null; accion: string; cambios: unknown; ip: string | null;
        creado_en: Date; actor_nombre: string | null; actor_email: string | null;
      }>(
        `SELECT a.id, a.entidad, a.entidad_id, a.accion, a.cambios, a.ip, a.creado_en, u.nombre AS actor_nombre, u.email AS actor_email
           FROM audit_logs a LEFT JOIN usuarios u ON u.id = a.actor_id
          WHERE ($1::bigint IS NULL OR a.id < $1::bigint)
          ORDER BY a.id DESC
          LIMIT $2`,
        [filtro.antesDe ?? null, filtro.limite + 1],
      ),
    );
    const datos = filas.slice(0, filtro.limite).map((f) => ({
      id: String(f.id),
      entidad: f.entidad,
      entidadId: f.entidad_id,
      accion: f.accion,
      cambios: f.cambios,
      ip: f.ip,
      creadoEn: f.creado_en,
      actor: f.actor_nombre ? { nombre: f.actor_nombre, email: f.actor_email } : null,
    }));
    return { datos, siguiente: filas.length > filtro.limite ? datos[datos.length - 1].id : null };
  }
}
