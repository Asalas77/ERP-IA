import { createHmac, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { contextoDe } from '../comun/contexto-tx';
import { DbService, Q } from '../comun/db.service';
import { descifrar } from '../facturacion/secretos';
import { parametros } from '../parametros/parametros';
import { notificar } from '../reportes-medida/notificaciones.service';
import { alEscribirEventos, type Anotados } from './anotar';
import { describirErrorSaliente, fetchSeguro, revisarUrlSinDns } from './destino-seguro';
import { datosDeEvento, EVENTOS, EVENTOS_DE_CONEXIONES, montoDe, type NombreEvento } from './eventos';
import { stockCambiado } from './formas';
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

/** Horas fallando tras las que un evento queda "muerto" (estado terminal; se puede reintentar a mano). */
export const HORAS_PARA_MUERTO = 24;

/** Condición sobre `e`: no hay otro evento anterior sin entregar del mismo recurso al mismo destino. */
const sinAnteriorPendiente = (destino: 'sistema_destino' | 'suscripcion_id') => `(e.recurso_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM outbox_eventos a
   WHERE a.tenant_id = e.tenant_id AND a.${destino} = e.${destino} AND a.recurso_id = e.recurso_id
     AND a.estado = 'pendiente' AND a.secuencia < e.secuencia))`;
const SIN_ANTERIOR_PENDIENTE = sinAnteriorPendiente('sistema_destino');

/** Filtros de una suscripción: solo valen para los eventos que tienen ese dato. */
export interface FiltrosSuscripcion {
  sucursalIds?: string[];
  montoMinimo?: number;
}
const pasaFiltros = (f: FiltrosSuscripcion, evento: NombreEvento, datos: any) => {
  const { filtros } = EVENTOS[evento];
  if (f.sucursalIds?.length && filtros.includes('sucursal') && !f.sucursalIds.includes(datos.sucursalId)) return false;
  return !(f.montoMinimo && filtros.includes('monto') && montoDe(datos) < f.montoMinimo);
};

const trabajos = new TrabajosService();
/**
 * Deja pedida una entrega para el final de la transacción. La cola tiene una sola fila por destino: tomarla antes haría esperar
 * a otras operaciones de la empresa mientras esta termina.
 */
function pedirEntrega(q: Q, tenantId: string, suscripcionId: string | null): Promise<void> {
  const claveUnica = suscripcionId ? `suscripcion:${suscripcionId}` : 'integraciones-entregar';
  const encolar = async () => {
    await trabajos.encolar(q, tenantId, {
      tipo: suscripcionId ? 'suscripciones.entregar' : 'integraciones.entregar', payload: suscripcionId ? { suscripcionId } : {}, claveUnica, despertar: true, maxIntentos: 20,
    });
  };
  const contexto = contextoDe(q);
  if (!contexto) return encolar();
  contexto.alConfirmar.set(`trabajo:${claveUnica}`, encolar);
  return Promise.resolve();
}

interface FilaEvento {
  sistema: Sistema | null;
  suscripcion: string | null;
  evento: string;
  recurso: string | null;
  cuerpo: unknown;
}

async function insertarEventos(q: Q, tenantId: string, filas: FilaEvento[]): Promise<string[]> {
  const conId = filas.map((f) => ({ id: randomUUID(), ...f }));
  await q(
    `INSERT INTO outbox_eventos (id, tenant_id, sistema_destino, suscripcion_id, evento, recurso_id, cuerpo, idempotencia)
     SELECT x.id, $1::uuid, x.sistema, x.suscripcion, x.evento, x.recurso, x.cuerpo, 'erpia:' || $1::uuid || ':' || x.id
       FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS (id uuid, sistema text, suscripcion uuid, evento text, recurso text, cuerpo jsonb)) WITH ORDINALITY
         AS x(id, sistema, suscripcion, evento, recurso, cuerpo, orden) ORDER BY x.orden`,
    [tenantId, JSON.stringify(conId)],
  );
  if (filas.some((f) => f.sistema)) await pedirEntrega(q, tenantId, null);
  for (const id of new Set(filas.flatMap((f) => f.suscripcion ?? []))) await pedirEntrega(q, tenantId, id);
  return conId.map((f) => f.id);
}

/**
 * Escribe lo que una operación dejó anotado: una fila por cada conexión activa (clientes y productos) y por cada suscripción que
 * eligió el evento. Los datos se arman una vez por registro, y solo de los eventos que alguien espera.
 */
async function escribirEventos(q: Q, tenantId: string, { eventos, stock }: Anotados): Promise<void> {
  const nombres = [...new Set<NombreEvento>([...[...eventos.values()].map((e) => e.evento), ...(stock.size ? (['stock.cambiado'] as const) : [])])];
  // Con un bloqueo que solo impide borrarlas: si una se elimina justo ahora, el hecho no falla por avisarle.
  const suscripciones = await q<{ id: string; eventos: string[]; filtros: FiltrosSuscripcion }>(
    `SELECT id, eventos, filtros FROM suscripciones_webhook WHERE activa AND eventos && $1::text[] ORDER BY id FOR KEY SHARE`,
    [nombres],
  );
  const conexiones = nombres.some((n) => EVENTOS_DE_CONEXIONES.includes(n)) ? await q<{ sistema: Sistema }>(`SELECT sistema FROM conexiones_integracion WHERE activa ORDER BY sistema`) : [];
  if (!suscripciones.length && !conexiones.length) return;

  const filas: FilaEvento[] = [];
  const paraSuscripciones = (evento: NombreEvento, recurso: string, cuerpo: unknown) => {
    for (const s of suscripciones) if (s.eventos.includes(evento) && pasaFiltros(s.filtros, evento, cuerpo)) filas.push({ sistema: null, suscripcion: s.id, evento, recurso, cuerpo });
  };
  const datos = new Map<NombreEvento, Map<string, unknown>>();
  for (const n of nombres) {
    if (n === 'stock.cambiado' || !(suscripciones.some((s) => s.eventos.includes(n)) || (conexiones.length && EVENTOS_DE_CONEXIONES.includes(n)))) continue;
    datos.set(n, await datosDeEvento(q, n, [...eventos.values()].filter((e) => e.evento === n).map((e) => e.recursoId)));
  }
  for (const e of eventos.values()) {
    const cuerpo = datos.get(e.evento)?.get(e.recursoId);
    // El registro ya no existe: se creó y se borró en la misma operación.
    if (!cuerpo) continue;
    if (EVENTOS_DE_CONEXIONES.includes(e.evento)) {
      for (const c of conexiones) if (c.sistema !== e.excepto) filas.push({ sistema: c.sistema, suscripcion: null, evento: e.evento, recurso: e.recursoId, cuerpo });
    }
    paraSuscripciones(e.evento, e.recursoId, cuerpo);
  }
  // Primero el hecho (la venta) y después lo que movió: así llegan también los avisos.
  for (const s of stock.values()) {
    if (!suscripciones.some((x) => x.eventos.includes('stock.cambiado'))) break;
    paraSuscripciones('stock.cambiado', s.sucursalId, await stockCambiado(q, s.sucursalId, [...s.productos], s.motivo));
  }
  if (filas.length) await insertarEventos(q, tenantId, filas);
}
alEscribirEventos(escribirEventos);

/**
 * Outbox de eventos salientes. Se escribe en la misma transacción que el hecho, una fila por cada destino; sin a quién avisar
 * no escribe nada. Los hechos se anotan con `anotarEvento`; aquí van los envíos directos (las pruebas de conexión). La entrega
 * la hace EntregasService con la cola de trabajos.
 */
@Injectable()
export class OutboxService {

  async encolarEvento(q: Q, tenantId: string, e: NuevoEvento): Promise<string[]> {
    const conexiones = await q<{ sistema: Sistema }>(
      `SELECT sistema FROM conexiones_integracion
        WHERE activa AND ($1::text IS NULL OR sistema <> $1) AND ($2::text IS NULL OR sistema = $2)`,
      [e.excepto ?? null, e.solo ?? null],
    );
    if (!conexiones.length) return [];
    return insertarEventos(q, tenantId, conexiones.map((c) => ({ sistema: c.sistema, suscripcion: null, evento: e.evento, recurso: e.recursoId ?? null, cuerpo: e.cuerpo ?? {} })));
  }

  /** Un evento de prueba para una suscripción. */
  async encolarPrueba(q: Q, tenantId: string, suscripcionId: string): Promise<string> {
    const [id] = await insertarEventos(q, tenantId, [{ sistema: null, suscripcion: suscripcionId, evento: 'ping', recurso: null, cuerpo: { mensaje: 'Prueba enviada desde ERP-IA' } }]);
    return id;
  }

  /** Deja en la cola el trabajo que entrega los eventos de las conexiones (uno solo a la vez). */
  programarEntrega(q: Q, tenantId: string) {
    return pedirEntrega(q, tenantId, null);
  }

  /** Lo mismo para una suscripción: cada una tiene su trabajo, así una caída no retrasa a las demás. */
  programarSuscripcion(q: Q, tenantId: string, suscripcionId: string) {
    return pedirEntrega(q, tenantId, suscripcionId);
  }
}

interface EventoTomado {
  id: string;
  sistema_destino: Sistema | null;
  evento: string;
  cuerpo: unknown;
  idempotencia: string;
  intentos: number;
  creado_en: Date;
  vencido: boolean;
}
type ResultadoEnvio = { ok: true; codigo: number } | { ok: false; codigo: number | null; error: string };

/** Cuántas suscripciones se atienden a la vez en cada instancia, aparte de los demás trabajos. */
const SUSCRIPCIONES_A_LA_VEZ = Math.max(1, Math.floor(Number(process.env.TRABAJOS_CONCURRENCIA_WEBHOOKS)) || 10);

/** Toma eventos vencidos de un destino. Quedan reservados por 2 minutos (`proximo_intento_en`) para que otra instancia no los tome mientras se envían. */
const TOMAR = (elegibles: string) => `
  -- MATERIALIZED por la misma razón que en la cola de trabajos: que el límite se cumpla con cualquier plan.
  WITH elegidos AS MATERIALIZED (
      ${elegibles}
      ORDER BY e.proximo_intento_en, e.secuencia
      LIMIT $1
      FOR UPDATE OF e SKIP LOCKED),
  tomados AS (
    UPDATE outbox_eventos o SET proximo_intento_en = now() + interval '2 minutes'
     WHERE o.id IN (SELECT id FROM elegidos)
     RETURNING o.id, o.sistema_destino, o.evento, o.cuerpo, o.idempotencia, o.intentos, o.creado_en, o.secuencia,
               COALESCE(o.reactivado_en, o.creado_en) < now() - make_interval(hours => $2) AS vencido)
  -- UPDATE no devuelve las filas en ningún orden: cada tanda se envía en el orden en que ocurrieron los hechos.
  SELECT id, sistema_destino, evento, cuerpo, idempotencia, intentos, creado_en, vencido FROM tomados ORDER BY secuencia`;

/**
 * Entrega de webhooks. El trabajo `integraciones.entregar` corre por empresa: toma los eventos vencidos en lotes de 10,
 * los envía firmados (en orden por recurso) y se repite (cada 15 s como mínimo) mientras queden eventos por entregar a
 * conexiones activas.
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
    worker.registrarExterno(
      'suscripciones.entregar',
      async ({ tenantId, payload }) => {
        const { repetirEnSegundos } = await this.entregarSuscripcion(tenantId, payload.suscripcionId);
        return repetirEnSegundos ? { repetirEnSegundos } : undefined;
      },
      { aparte: SUSCRIPCIONES_A_LA_VEZ },
    );
  }

  /**
   * Entrega los eventos vencidos de la empresa en lotes de `lote` (con su reserva de 2 minutos, que alcanza para un
   * lote completo aunque cada envío agote sus 10 s), hasta vaciar la cola o gastar `presupuestoMs`.
   */
  async entregarPendientes(
    tenantId: string,
    lote = 10,
    presupuestoMs = 45_000,
  ): Promise<{ entregados: number; fallidos: number; muertos: number; repetirEnSegundos: number | null }> {
    const inicio = Date.now();
    let entregados = 0;
    let fallidos = 0;
    let muertos = 0;
    for (;;) {
      const r = await this.entregarLote(tenantId, lote);
      entregados += r.entregados;
      fallidos += r.fallidos;
      muertos += r.muertos;
      if (r.tomados < lote || Date.now() - inicio > presupuestoMs) break;
    }

    // Próxima vuelta: el evento listo más próximo, sin contar los que esperan a otro anterior de su recurso.
    const [{ segundos }] = await this.db.tx(tenantId, (q) =>
      q<{ segundos: number | null }>(
        `SELECT extract(epoch FROM min(e.proximo_intento_en) - now())::int AS segundos
           FROM outbox_eventos e JOIN conexiones_integracion c ON c.sistema = e.sistema_destino AND c.activa
          WHERE e.estado = 'pendiente' AND ${SIN_ANTERIOR_PENDIENTE}`,
      ),
    );
    const repetirEnSegundos = segundos === null ? null : Math.min(Math.max(Number(segundos), 15), 3600);
    return { entregados, fallidos, muertos, repetirEnSegundos };
  }

  private async entregarLote(tenantId: string, limite: number) {
    // Se reservan por 2 minutos (proximo_intento_en) para que otra instancia no los tome mientras se envían. Un evento
    // con otro anterior sin entregar del mismo recurso espera: el otro sistema los recibe en orden.
    const { eventos, conexiones, rut } = await this.db.tx(tenantId, async (q) => {
      const eventos = await q<EventoTomado>(
        TOMAR(`SELECT e.id FROM outbox_eventos e
              JOIN conexiones_integracion c ON c.sistema = e.sistema_destino AND c.activa
             WHERE e.estado = 'pendiente' AND e.proximo_intento_en <= now() AND ${SIN_ANTERIOR_PENDIENTE}`),
        [limite, HORAS_PARA_MUERTO],
      );
      const conexiones = await q<{ sistema: Sistema; url_base: string; secreto_cifrado: string }>(
        `SELECT sistema, url_base, secreto_cifrado FROM conexiones_integracion WHERE activa`,
      );
      return { eventos, conexiones, rut: await rutDe(q, tenantId) };
    });

    let entregados = 0;
    let fallidos = 0;
    let muertos = 0;
    for (const e of eventos) {
      const c = conexiones.find((x) => x.sistema === e.sistema_destino);
      if (!c) continue;
      const r = await this.enviar(`${c.url_base.replace(/\/+$/, '')}/integracion/webhooks/erpia`, () => [descifrar(c.secreto_cifrado, tenantId)], rut, e, c.sistema);
      await this.db.tx(tenantId, (q) => this.anotarEntrega(q, e, r));
      if (r.ok) entregados++;
      else if (e.vencido) {
        muertos++;
        this.log.warn(`Evento ${e.id} (${e.evento}) a ${e.sistema_destino} quedó sin entregar tras ${HORAS_PARA_MUERTO} horas: ${r.error}`);
      } else fallidos++;
    }
    return { tomados: eventos.length, entregados, fallidos, muertos };
  }

  /** Tras 24 horas fallando pasa a "muerto": no se reintenta solo y aparece como alerta. */
  private anotarEntrega(q: Q, e: EventoTomado, r: ResultadoEnvio) {
    return r.ok
      ? q(
          `UPDATE outbox_eventos SET estado = 'entregado', entregado_en = now(), intentos = intentos + 1, ultimo_codigo = $2, ultimo_error = NULL
            WHERE id = $1`,
          [e.id, r.codigo],
        )
      : q(
          `UPDATE outbox_eventos SET estado = $2, intentos = intentos + 1, ultimo_codigo = $3, ultimo_error = $4,
                  proximo_intento_en = now() + make_interval(secs => $5)
            WHERE id = $1 AND estado = 'pendiente'`,
          [
            e.id, e.vencido ? 'muerto' : 'pendiente', r.codigo, r.error.slice(0, 500),
            e.vencido ? 0 : Math.round(esperaEntrega(e.intentos) * (0.8 + Math.random() * 0.4)),
          ],
        );
  }

  /**
   * Entrega los eventos vencidos de una suscripción, en orden por recurso, hasta vaciar la cola o gastar `presupuestoMs`. Si el
   * destino no responde se corta ahí: así una dirección caída ocupa su cupo solo unos segundos por vuelta.
   */
  async entregarSuscripcion(
    tenantId: string,
    id: string,
    lote = 10,
    presupuestoMs = 20_000,
  ): Promise<{ entregados: number; fallidos: number; muertos: number; pausada: boolean; repetirEnSegundos: number | null }> {
    const inicio = Date.now();
    const cuenta = { entregados: 0, fallidos: 0, muertos: 0 };
    let sinRespuesta = false;
    let pausada = false;
    while (!sinRespuesta && !pausada && Date.now() - inicio <= presupuestoMs) {
      const tanda = await this.db.tx(tenantId, async (q) => {
        const [s] = await q<{ url: string; secreto_cifrado: string; secreto_anterior_cifrado: string | null; anterior_vigente: boolean }>(
          `SELECT url, secreto_cifrado, secreto_anterior_cifrado, COALESCE(secreto_anterior_vence_en > now(), false) AS anterior_vigente
             FROM suscripciones_webhook WHERE id = $1 AND activa`,
          [id],
        );
        if (!s) return null;
        const eventos = await q<EventoTomado>(
          TOMAR(`SELECT e.id FROM outbox_eventos e WHERE e.suscripcion_id = $3 AND e.estado = 'pendiente' AND e.proximo_intento_en <= now() AND ${sinAnteriorPendiente('suscripcion_id')}`),
          [lote, HORAS_PARA_MUERTO, id],
        );
        return { s, eventos, rut: await rutDe(q, tenantId) };
      });
      if (!tanda?.eventos.length) break;
      const { s, eventos, rut } = tanda;
      // Durante 24 horas después de rotarlo se firma con los dos: el nuevo primero.
      const secretos = () => [s.secreto_cifrado, ...(s.anterior_vigente && s.secreto_anterior_cifrado ? [s.secreto_anterior_cifrado] : [])].map((x) => descifrar(x, tenantId));
      for (const [i, e] of eventos.entries()) {
        const r = await this.enviar(s.url, secretos, rut, e, 'un webhook');
        pausada = await this.db.tx(tenantId, async (q) => {
          await this.anotarEntrega(q, e, r);
          return this.llevarCuenta(q, tenantId, id, r.ok ? 'entregado' : e.vencido ? 'muerto' : 'fallido');
        });
        cuenta[r.ok ? 'entregados' : e.vencido ? 'muertos' : 'fallidos']++;
        sinRespuesta = !r.ok && r.codigo === null;
        if (sinRespuesta || pausada || Date.now() - inicio > presupuestoMs) {
          // Los que no se alcanzaron a enviar quedan como estaban.
          const resto = eventos.slice(i + 1).map((x) => x.id);
          if (resto.length) await this.db.tx(tenantId, (q) => q(`UPDATE outbox_eventos SET proximo_intento_en = now() WHERE id = ANY($1::uuid[]) AND estado = 'pendiente'`, [resto]));
          break;
        }
      }
    }
    const segundos = await this.db.tx(tenantId, async (q) => {
      // Lo que ya no sirve de los más antiguos.
      await q(
        `DELETE FROM outbox_eventos WHERE id IN (
           SELECT v.id FROM (SELECT id, estado, creado_en FROM outbox_eventos WHERE suscripcion_id = $1 ORDER BY secuencia LIMIT 500) v
            WHERE v.estado <> 'pendiente' AND v.creado_en < now() - interval '30 days')`,
        [id],
      );
      const [p] = await q<{ segundos: number | null }>(
        `SELECT extract(epoch FROM min(e.proximo_intento_en) - now())::int AS segundos
           FROM outbox_eventos e JOIN suscripciones_webhook s ON s.id = e.suscripcion_id AND s.activa
          WHERE e.suscripcion_id = $1 AND e.estado = 'pendiente' AND ${sinAnteriorPendiente('suscripcion_id')}`,
        [id],
      );
      return p.segundos;
    });
    return { ...cuenta, pausada, repetirEnSegundos: segundos === null ? null : Math.min(Math.max(Number(segundos), sinRespuesta ? 30 : 1), 3600) };
  }

  /** Cuenta los avisos perdidos seguidos. Al llegar al tope de la empresa la pausa y avisa a quienes la administran. Devuelve si quedó pausada. */
  private async llevarCuenta(q: Q, tenantId: string, id: string, fin: 'entregado' | 'fallido' | 'muerto'): Promise<boolean> {
    if (fin === 'fallido') return false;
    if (fin === 'entregado') {
      await q(`UPDATE suscripciones_webhook SET muertos_seguidos = 0 WHERE id = $1 AND muertos_seguidos > 0`, [id]);
      return false;
    }
    const [s] = await q<{ nombre: string; muertos_seguidos: number }>(`UPDATE suscripciones_webhook SET muertos_seguidos = muertos_seguidos + 1 WHERE id = $1 AND activa RETURNING nombre, muertos_seguidos`, [id]);
    if (!s || s.muertos_seguidos < (await parametros(q)).webhookFallosPausa) return false;
    await pausarSuscripcion(q, id, `${s.muertos_seguidos} avisos seguidos quedaron sin entregar`);
    const quienes = await q<{ usuario_id: string }>(
      `SELECT m.usuario_id FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
        WHERE m.tenant_id = $1 AND m.activa AND u.activo AND (r.es_dueno OR 'integraciones.gestionar' = ANY (r.permisos))`,
      [tenantId],
    );
    await notificar(q, tenantId, quienes.map((x) => x.usuario_id), {
      titulo: `Se pausó el webhook «${s.nombre}»`.slice(0, 120), enlace: '/configuracion/integraciones?ver=webhooks', origen: { tipo: 'suscripcion_webhook', id },
      cuerpo: `Quedaron ${s.muertos_seguidos} avisos seguidos sin entregar. Revisa que la dirección funcione y reactívalo: puedes reenviar lo que no llegó.`,
    });
    this.log.warn(`La suscripción ${id} de la empresa ${tenantId} se pausó: ${s.muertos_seguidos} eventos seguidos sin entregar`);
    return true;
  }

  private async enviar(url: string, secretos: () => string[], rut: string, e: EventoTomado, destino: string): Promise<ResultadoEnvio> {
    const cuerpo = JSON.stringify({ id: e.id, evento: e.evento, empresa: { rut }, creadoEn: new Date(e.creado_en).toISOString(), datos: e.cuerpo });
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      // fetchSeguro vuelve a revisar la dirección al conectar, con la IP a la que se conecta.
      revisarUrlSinDns(url);
      const res = await this.http(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          'X-Integracion-Sistema': 'erpia',
          'X-Integracion-Evento': e.evento,
          'X-Integracion-Id': e.id,
          'X-Integracion-Timestamp': String(timestamp),
          'X-Integracion-Firma': secretos().map((s) => firmar(s, timestamp, cuerpo)).join(','),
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
      this.log.warn(`No se pudo entregar el evento ${e.id} (${e.evento}) a ${destino}: ${error} (${err instanceof Error ? err.message : String(err)})`);
      return { ok: false, codigo: null, error };
    }
  }
}

async function rutDe(q: Q, tenantId: string): Promise<string> {
  const [t] = await q<{ rut: number; dv: string }>(`SELECT rut, dv FROM tenants WHERE id = $1`, [tenantId]);
  return normalizarRut({ cuerpo: t.rut, dv: t.dv });
}

/** Deja de avisar a una suscripción. Lo que tenía por enviar queda sin entregar: al reactivarla se puede pedir que se reenvíe. */
export async function pausarSuscripcion(q: Q, id: string, motivo: string): Promise<void> {
  await q(`UPDATE suscripciones_webhook SET activa = false, pausada_en = now(), motivo_pausa = left($2, 300) WHERE id = $1`, [id, motivo]);
  await q(`UPDATE outbox_eventos SET estado = 'muerto', ultimo_error = COALESCE(ultimo_error, 'El webhook se pausó antes de enviarlo') WHERE suscripcion_id = $1 AND estado = 'pendiente'`, [id]);
}
