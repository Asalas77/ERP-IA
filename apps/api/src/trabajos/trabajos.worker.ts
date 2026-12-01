import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DbService, Q } from '../comun/db.service';

export interface ContextoTrabajo {
  /** Consultas dentro de la transacción de la empresa del trabajo (con RLS). */
  q: Q;
  tenantId: string;
  payload: any;
  /** Número de intento, desde 1. */
  intento: number;
}

export type ManejadorTrabajo = (ctx: ContextoTrabajo) => Promise<void>;

/**
 * Trabajo que habla con servicios externos (API_SII): corre fuera de una transacción, para no retener la conexión
 * mientras espera la red, y abre las suyas con el DbService. Puede pedir repetirse más tarde.
 */
export type ManejadorExterno = (ctx: Omit<ContextoTrabajo, 'q'>) => Promise<void | { repetirEnSegundos: number }>;

type Registro = { tipo: 'transaccional'; fn: ManejadorTrabajo } | { tipo: 'externo'; fn: ManejadorExterno };

interface TrabajoTomado {
  id: string;
  tenant_id: string;
  tipo: string;
  payload: unknown;
  intentos: number;
  max_intentos: number;
}

/** Segundos de espera antes del reintento: 30 s, 1 min, 2 min, 4 min... hasta 30 min. */
export function esperaReintento(intento: number): number {
  return Math.min(30 * 2 ** Math.max(intento - 1, 0), 1800);
}

/**
 * Worker de la cola en PostgreSQL. Toma trabajos con FOR UPDATE SKIP LOCKED, así varias instancias de la API pueden
 * trabajar a la vez sin tomar el mismo. Cada trabajo corre en la transacción de su empresa: si falla, se deshace lo que
 * hizo y se reintenta más tarde. Se desactiva con WORKER_ENABLED=false.
 */
@Injectable()
export class TrabajosWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Trabajos');
  private readonly manejadores = new Map<string, Registro>();
  private temporizador?: NodeJS.Timeout;
  private procesando = false;

  constructor(private readonly db: DbService) {}

  registrar(tipo: string, manejador: ManejadorTrabajo): void {
    this.manejadores.set(tipo, { tipo: 'transaccional', fn: manejador });
  }

  registrarExterno(tipo: string, manejador: ManejadorExterno): void {
    this.manejadores.set(tipo, { tipo: 'externo', fn: manejador });
  }

  onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    this.temporizador = setInterval(() => {
      this.procesarPendientes().catch((e) => this.log.error(e instanceof Error ? e.message : String(e)));
    }, 2000);
  }

  onModuleDestroy() {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Toma hasta `limite` trabajos vencidos y los ejecuta. Devuelve cuántos tomó. Las pruebas lo llaman directamente. */
  async procesarPendientes(limite = 10): Promise<number> {
    if (this.procesando) return 0;
    this.procesando = true;
    try {
      // Trabajos que quedaron "en curso" por una caída de la instancia: se liberan después de 5 minutos.
      await this.db.query(
        `UPDATE jobs SET estado = 'pendiente', bloqueado_en = NULL
          WHERE estado = 'en_curso' AND bloqueado_en < now() - interval '5 minutes'`,
      );
      const tomados = await this.db.query<TrabajoTomado>(
        `UPDATE jobs SET estado = 'en_curso', bloqueado_en = now(), intentos = intentos + 1
          WHERE id IN (
            SELECT id FROM jobs
             WHERE estado = 'pendiente' AND ejecutar_en <= now()
             ORDER BY ejecutar_en, id
             LIMIT $1
             FOR UPDATE SKIP LOCKED)
          RETURNING id, tenant_id, tipo, payload, intentos, max_intentos`,
        [limite],
      );
      for (const trabajo of tomados) await this.ejecutar(trabajo);
      return tomados.length;
    } finally {
      this.procesando = false;
    }
  }

  private async ejecutar(t: TrabajoTomado): Promise<void> {
    try {
      const manejador = this.manejadores.get(t.tipo);
      if (!manejador) throw new Error(`No hay manejador registrado para el tipo "${t.tipo}"`);
      const ctx = { tenantId: t.tenant_id, payload: t.payload, intento: t.intentos };
      if (manejador.tipo === 'externo') {
        const resultado = await manejador.fn(ctx);
        if (resultado?.repetirEnSegundos) {
          // Trabajo periódico (seguimiento de estados): vuelve a la cola con los intentos en cero.
          await this.db.query(
            `UPDATE jobs SET estado = 'pendiente', intentos = 0, bloqueado_en = NULL, ultimo_error = NULL,
                    ejecutar_en = now() + make_interval(secs => $2) WHERE id = $1`,
            [t.id, resultado.repetirEnSegundos],
          );
          return;
        }
      } else {
        await this.db.tx(t.tenant_id, (q) => manejador.fn({ ...ctx, q }));
      }
      await this.db.query(
        `UPDATE jobs SET estado = 'hecho', terminado_en = now(), bloqueado_en = NULL, ultimo_error = NULL WHERE id = $1`,
        [t.id],
      );
    } catch (e) {
      const mensaje = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
      const definitivo = t.intentos >= t.max_intentos;
      await this.db.query(
        `UPDATE jobs SET
            estado = $2,
            ultimo_error = $3,
            bloqueado_en = NULL,
            ejecutar_en = CASE WHEN $2 = 'pendiente' THEN now() + make_interval(secs => $4) ELSE ejecutar_en END,
            terminado_en = CASE WHEN $2 = 'fallido' THEN now() ELSE NULL END
          WHERE id = $1`,
        [t.id, definitivo ? 'fallido' : 'pendiente', mensaje, esperaReintento(t.intentos)],
      );
      this.log.warn(`Trabajo ${t.id} (${t.tipo}) falló en el intento ${t.intentos}/${t.max_intentos}: ${mensaje}`);
    }
  }
}
