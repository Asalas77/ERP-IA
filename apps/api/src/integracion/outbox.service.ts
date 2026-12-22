import { createHmac, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { DbService, Q } from '../comun/db.service';
import { descifrar } from '../facturacion/secretos';
import { describirErrorSaliente, fetchSeguro } from './destino-seguro';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import type { Sistema, SistemaLlave } from './permisos';

export interface NuevoEvento {
  /** Por ejemplo "cliente.guardado". */
  evento: string;
  recursoId?: string | null;
  /** Va en el campo `datos` del webhook. */
  cuerpo: unknown;
  /** No se envía a este sistema: es el que originó el cambio (evita los bucles). */
  excepto?: SistemaLlave;
  /** Solo a este sistema (prueba de conexión). */
  solo?: Sistema;
}

/** Cliente HTTP de las entregas; las pruebas ponen uno falso. */
export type ClienteHttp = (url: string, init: RequestInit) => Promise<Response>;

/** Firma de un webhook: v1=<hex de HMAC-SHA256(secreto, "timestamp.cuerpo")>. Igual en ambos sentidos. */
export function firmar(secreto: string, timestamp: number | string, cuerpo: string | Buffer): string {
  return `v1=${createHmac('sha256', secreto).update(`${timestamp}.`).update(cuerpo).digest('hex')}`;
}

/** Segundos de espera tras `intentos` fallidos (sin el azar): 30 s, 1 min, 2 min... hasta 1 hora. */
export function esperaEntrega(intentos: number): number {
  return Math.min(30 * 2 ** intentos, 3600);
}

const HORAS_PARA_FALLIDO = 24;

/**
 * Outbox de eventos salientes. Se escribe en la misma transacción que el hecho, una fila por cada conexión activa;
 * sin conexiones activas no escribe nada. La entrega la hace EntregasService con la cola de trabajos.
 */
@Injectable()
export class OutboxService {
  constructor(private readonly trabajos: TrabajosService) {}

  async encolarEvento(q: Q, tenantId: string, e: NuevoEvento): Promise<string[]> {
    const conexiones = await q<{ sistema: Sistema }>(
      `SELECT sistema FROM conexiones_integracion
        WHERE activa AND ($1::text IS NULL OR sistema <> $1) AND ($2::text IS NULL OR sistema = $2)`,
      [e.excepto ?? null, e.solo ?? null],
    );
    const ids: string[] = [];
    for (const c of conexiones) {
      const id = randomUUID();
      await q(
        `INSERT INTO outbox_eventos (id, tenant_id, sistema_destino, evento, recurso_id, cuerpo, idempotencia)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, tenantId, c.sistema, e.evento, e.recursoId ?? null, JSON.stringify(e.cuerpo ?? {}), `erpia:${tenantId}:${id}`],
      );
      ids.push(id);
    }
    if (ids.length) await this.programarEntrega(q, tenantId);
    return ids;
  }

  /** Deja en la cola el trabajo que entrega los eventos de la empresa (uno solo a la vez). */
  programarEntrega(q: Q, tenantId: string) {
    return this.trabajos.encolar(q, tenantId, { tipo: 'integraciones.entregar', claveUnica: 'integraciones-entregar', maxIntentos: 20 });
  }
}

interface EventoTomado {
  id: string;
  sistema_destino: Sistema;
  evento: string;
  cuerpo: unknown;
  idempotencia: string;
  intentos: number;
  creado_en: Date;
  vencido: boolean;
}

/**
 * Entrega de webhooks. El trabajo `integraciones.entregar` corre por empresa: toma hasta 50 eventos vencidos, los
 * envía firmados y se repite (cada 15 s como mínimo) mientras queden eventos por entregar a conexiones activas.
 */
@Injectable()
export class EntregasService {
  private readonly log = new Logger('Integraciones');
  /** Cliente HTTP inyectable: por defecto fetchSeguro, que rechaza destinos privados o reservados (SSRF). */
  http: ClienteHttp = fetchSeguro;

  constructor(
    private readonly db: DbService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno('integraciones.entregar', async ({ tenantId }) => {
      const { repetirEnSegundos } = await this.entregarPendientes(tenantId);
      return repetirEnSegundos ? { repetirEnSegundos } : undefined;
    });
  }

  async entregarPendientes(tenantId: string, limite = 50): Promise<{ entregados: number; fallidos: number; repetirEnSegundos: number | null }> {
    // Se reservan por 2 minutos (proximo_intento_en) para que otra instancia no los tome mientras se envían.
    const { eventos, conexiones, rut } = await this.db.tx(tenantId, async (q) => {
      const eventos = await q<EventoTomado>(
        `UPDATE outbox_eventos o SET proximo_intento_en = now() + interval '2 minutes'
          WHERE o.id IN (
            SELECT e.id FROM outbox_eventos e
              JOIN conexiones_integracion c ON c.sistema = e.sistema_destino AND c.activa
             WHERE e.estado IN ('pendiente', 'fallido') AND e.proximo_intento_en <= now()
             ORDER BY e.proximo_intento_en, e.creado_en
             LIMIT $1
             FOR UPDATE OF e SKIP LOCKED)
          RETURNING o.id, o.sistema_destino, o.evento, o.cuerpo, o.idempotencia, o.intentos, o.creado_en,
                    o.creado_en < now() - make_interval(hours => $2) AS vencido`,
        [limite, HORAS_PARA_FALLIDO],
      );
      const conexiones = await q<{ sistema: Sistema; url_base: string; secreto_cifrado: string }>(
        `SELECT sistema, url_base, secreto_cifrado FROM conexiones_integracion WHERE activa`,
      );
      const [t] = await q<{ rut: number; dv: string }>(`SELECT rut, dv FROM tenants WHERE id = $1`, [tenantId]);
      return { eventos, conexiones, rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }) };
    });

    let entregados = 0;
    let fallidos = 0;
    for (const e of eventos) {
      const c = conexiones.find((x) => x.sistema === e.sistema_destino);
      if (!c) continue;
      const r = await this.enviar(tenantId, rut, c, e);
      await this.db.tx(tenantId, (q) =>
        r.ok
          ? q(
              `UPDATE outbox_eventos SET estado = 'entregado', entregado_en = now(), intentos = intentos + 1, ultimo_codigo = $2, ultimo_error = NULL
                WHERE id = $1`,
              [e.id, r.codigo],
            )
          : q(
              `UPDATE outbox_eventos SET estado = $2, intentos = intentos + 1, ultimo_codigo = $3, ultimo_error = $4,
                      proximo_intento_en = now() + make_interval(secs => $5)
                WHERE id = $1`,
              [
                e.id, e.vencido ? 'fallido' : 'pendiente', r.codigo, r.error.slice(0, 500),
                e.vencido ? 3600 : Math.round(esperaEntrega(e.intentos) * (0.8 + Math.random() * 0.4)),
              ],
            ),
      );
      if (r.ok) entregados++;
      else fallidos++;
    }

    const [{ segundos }] = await this.db.tx(tenantId, (q) =>
      q<{ segundos: number | null }>(
        `SELECT extract(epoch FROM min(e.proximo_intento_en) - now())::int AS segundos
           FROM outbox_eventos e JOIN conexiones_integracion c ON c.sistema = e.sistema_destino AND c.activa
          WHERE e.estado IN ('pendiente', 'fallido')`,
      ),
    );
    const repetirEnSegundos = segundos === null ? null : Math.min(Math.max(Number(segundos), 15), 3600);
    return { entregados, fallidos, repetirEnSegundos };
  }

  private async enviar(
    tenantId: string,
    rut: string,
    c: { url_base: string; secreto_cifrado: string },
    e: EventoTomado,
  ): Promise<{ ok: true; codigo: number } | { ok: false; codigo: number | null; error: string }> {
    const cuerpo = JSON.stringify({ id: e.id, evento: e.evento, empresa: { rut }, creadoEn: new Date(e.creado_en).toISOString(), datos: e.cuerpo });
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const secreto = descifrar(c.secreto_cifrado, tenantId);
      const res = await this.http(`${c.url_base.replace(/\/+$/, '')}/integracion/webhooks/erpia`, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          'X-Integracion-Sistema': 'erpia',
          'X-Integracion-Evento': e.evento,
          'X-Integracion-Id': e.id,
          'X-Integracion-Timestamp': String(timestamp),
          'X-Integracion-Firma': firmar(secreto, timestamp, cuerpo),
          'Idempotency-Key': e.idempotencia,
        },
        body: cuerpo,
      });
      if (res.status >= 200 && res.status < 300) return { ok: true, codigo: res.status };
      // Al usuario se le muestra solo el código o el tipo de error, nunca el cuerpo de la respuesta remota.
      if (res.status >= 300 && res.status < 400) return { ok: false, codigo: res.status, error: `redirección no seguida (HTTP ${res.status})` };
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, codigo: res.status, error: `HTTP ${res.status}` };
    } catch (err) {
      const error = describirErrorSaliente(err);
      this.log.warn(`No se pudo entregar el evento ${e.id} (${e.evento}) a ${e.sistema_destino}: ${error} (${err instanceof Error ? err.message : String(err)})`);
      return { ok: false, codigo: null, error };
    }
  }
}
