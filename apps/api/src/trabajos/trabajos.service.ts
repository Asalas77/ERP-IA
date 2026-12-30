import { Injectable } from '@nestjs/common';
import { Q } from '../comun/db.service';

export interface NuevoTrabajo {
  tipo: string;
  payload?: unknown;
  /** Por defecto, de inmediato. */
  ejecutarEn?: Date;
  /** Evita encolar dos veces el mismo trabajo mientras siga pendiente o en curso. */
  claveUnica?: string;
  /**
   * Con `claveUnica`: si el trabajo ya está en la cola para más tarde, se adelanta; y si justo está corriendo, corre otra vez al
   * terminar. Bloquea la fila del trabajo hasta el fin de la transacción: va al final (contexto-tx.ts, `alConfirmar`).
   */
  despertar?: boolean;
  maxIntentos?: number;
}

const DESPERTAR = `DO UPDATE SET pedido_de_nuevo = jobs.estado = 'en_curso',
          ejecutar_en = CASE WHEN jobs.estado = 'pendiente' THEN LEAST(jobs.ejecutar_en, EXCLUDED.ejecutar_en) ELSE jobs.ejecutar_en END`;

@Injectable()
export class TrabajosService {
  /**
   * Encola un trabajo dentro de la transacción que lo origina (patrón outbox): si la transacción falla, el trabajo
   * tampoco existe. Devuelve el id, o null si ya había uno pendiente con la misma clave.
   */
  async encolar(q: Q, tenantId: string, t: NuevoTrabajo): Promise<string | null> {
    const filas = await q<{ id: string }>(
      `INSERT INTO jobs (tenant_id, tipo, payload, ejecutar_en, clave_unica, max_intentos)
       VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()), $5, COALESCE($6::int, 5))
       ON CONFLICT (tenant_id, clave_unica) WHERE clave_unica IS NOT NULL AND estado IN ('pendiente', 'en_curso')
       ${t.despertar ? DESPERTAR : 'DO NOTHING'}
       RETURNING id`,
      [tenantId, t.tipo, JSON.stringify(t.payload ?? {}), t.ejecutarEn ?? null, t.claveUnica ?? null, t.maxIntentos ?? null],
    );
    return filas[0] ? String(filas[0].id) : null;
  }
}
