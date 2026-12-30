import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DbService, Q } from '../comun/db.service';
import { LATIDO_WORKER, registrarLatido } from '../comun/latido';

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
  /** Token de esta toma: solo quien lo tiene puede renovar el arrendamiento o cerrar el trabajo. */
  bloqueado_por: string;
}

/** El trabajo cambió de dueño (su arrendamiento venció y otra instancia lo tomó): lo que hizo esta se descarta. */
class ArrendamientoPerdido extends Error {
  constructor(id: string) {
    super(`El trabajo ${id} ya no pertenece a esta instancia (su arrendamiento venció)`);
  }
}

/** Segundos de espera antes del reintento: 30 s, 1 min, 2 min, 4 min... hasta 30 min. */
export function esperaReintento(intento: number): number {
  return Math.min(30 * 2 ** Math.max(intento - 1, 0), 1800);
}

function enteroDeEntorno(nombre: string, porDefecto: number, minimo = 1): number {
  const v = Number(process.env[nombre]);
  return Number.isFinite(v) && v >= minimo ? Math.floor(v) : porDefecto;
}

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());

/**
 * Worker de la cola en PostgreSQL. Toma trabajos con FOR UPDATE SKIP LOCKED, así varias instancias de la API pueden
 * trabajar a la vez sin tomar el mismo.
 *
 * Arrendamiento con latido: al tomar un trabajo se le pone un dueño (`bloqueado_por`) y un plazo (`bloqueado_hasta`)
 * que se renueva cada tercio del plazo mientras corre. Solo se vuelve a tomar un trabajo cuyo plazo venció (la
 * instancia que lo tenía se cayó), por largo que sea; y quien termina verifica que sigue siendo dueño antes de
 * marcarlo. En los transaccionales esa verificación va dentro de la misma transacción: si perdió el trabajo, se
 * deshace todo lo que hizo.
 *
 * Concurrencia: hasta TRABAJOS_CONCURRENCIA trabajos a la vez y TRABAJOS_CONCURRENCIA_TIPO del mismo tipo, así un tipo
 * lento (entregas de webhooks) no detiene a los demás (emisión de DTE). Cada trabajo transaccional corre en la
 * transacción de su empresa: si falla, se deshace lo que hizo y se reintenta más tarde. Se desactiva con
 * WORKER_ENABLED=false.
 */
@Injectable()
export class TrabajosWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Trabajos');
  private readonly manejadores = new Map<string, Registro>();
  /** Cupos propios de algunos tipos. */
  private readonly aparte = new Map<string, number>();
  private temporizador?: NodeJS.Timeout;
  private cerrando = false;
  /** Trabajos corriendo en esta instancia, por id. */
  private readonly enCurso = new Map<string, { tipo: string; promesa: Promise<void> }>();
  private reclamando: Promise<unknown> = Promise.resolve();
  private ultimaPurga = 0;

  /** Plazo del arrendamiento, en segundos. El latido lo renueva cada tercio. */
  arriendoSegundos = enteroDeEntorno('TRABAJOS_ARRIENDO_SEG', 60, 1);
  concurrencia = enteroDeEntorno('TRABAJOS_CONCURRENCIA', 4);
  concurrenciaPorTipo = enteroDeEntorno('TRABAJOS_CONCURRENCIA_TIPO', 2);
  /** Días que se guardan los trabajos terminados (hechos o fallidos). */
  diasPurga = enteroDeEntorno('TRABAJOS_PURGA_DIAS', 30);
  /** Tope de espera, al apagar, por los trabajos en curso. */
  esperaApagadoMs = enteroDeEntorno('TRABAJOS_APAGADO_MS', 25_000, 0);

  constructor(private readonly db: DbService) {}

  registrar(tipo: string, manejador: ManejadorTrabajo): void {
    this.manejadores.set(tipo, { tipo: 'transaccional', fn: manejador });
  }

  /** Con `aparte`, los trabajos de ese tipo tienen sus propios cupos y no ocupan los de los demás. */
  registrarExterno(tipo: string, manejador: ManejadorExterno, opciones: { aparte?: number } = {}): void {
    this.manejadores.set(tipo, { tipo: 'externo', fn: manejador });
    if (opciones.aparte) this.aparte.set(tipo, opciones.aparte);
  }

  onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    this.temporizador = setInterval(() => {
      this.ciclo().catch((e) => this.log.error(e instanceof Error ? e.message : String(e)));
    }, 2000);
  }

  /** Deja de tomar trabajos y espera a los que están corriendo, con tope; los que no alcancen vuelven por arrendamiento vencido. */
  async onModuleDestroy() {
    this.cerrando = true;
    if (this.temporizador) clearInterval(this.temporizador);
    const pendientes = [...this.enCurso.values()].map((t) => t.promesa);
    if (!pendientes.length) return;
    this.log.log(`Esperando ${pendientes.length} trabajo(s) en curso antes de apagar`);
    const termino = await Promise.race([Promise.allSettled(pendientes).then(() => true), esperar(this.esperaApagadoMs).then(() => false)]);
    if (!termino) this.log.warn('Se apagó con trabajos en curso: se retomarán cuando venza su arrendamiento');
  }

  /** Un ciclo del temporizador: llena los cupos libres sin esperar a que terminen, y purga una vez por hora. */
  private async ciclo(): Promise<void> {
    if (this.cerrando) return;
    await this.llenarCupos(this.concurrencia + [...this.aparte.values()].reduce((t, n) => t + n, 0));
    if (Date.now() - this.ultimaPurga > 3_600_000) {
      this.ultimaPurga = Date.now();
      const n = await this.purgar();
      if (n) this.log.log(`Se purgaron ${n} trabajos terminados hace más de ${this.diasPurga} días`);
    }
    // /api/salud/lista revisa que el último ciclo sea reciente.
    registrarLatido(LATIDO_WORKER);
  }

  /**
   * Toma hasta `limite` trabajos vencidos y los ejecuta respetando la concurrencia, esperando a que terminen.
   * Devuelve cuántos tomó. Las pruebas lo llaman directamente.
   */
  async procesarPendientes(limite = 10): Promise<number> {
    let tomados = 0;
    const propios = new Set<Promise<void>>();
    while (!this.cerrando) {
      if (tomados < limite) {
        const tanda = await this.llenarCupos(limite - tomados);
        tomados += tanda.length;
        for (const p of tanda) {
          const seguro = p.catch(() => undefined).finally(() => propios.delete(seguro));
          propios.add(seguro);
        }
      }
      if (!propios.size) break;
      // Cuando se libera un cupo se intenta tomar otro: un trabajo lento no detiene a los del resto de los tipos.
      await Promise.race(propios);
    }
    return tomados;
  }

  /** Borra los trabajos hechos o fallidos que terminaron hace más de `dias` días (en tandas de 5.000). */
  async purgar(dias = this.diasPurga): Promise<number> {
    let total = 0;
    for (;;) {
      const filas = await this.db.query<{ id: string }>(
        `DELETE FROM jobs WHERE id IN (
           SELECT id FROM jobs WHERE estado IN ('hecho', 'fallido') AND terminado_en < now() - make_interval(days => $1) LIMIT 5000)
         RETURNING id`,
        [dias],
      );
      total += filas.length;
      if (filas.length < 5000) return total;
    }
  }

  /** Toma trabajos, de a uno, mientras haya cupo (global y por tipo) y no más de `maximo`. Devuelve sus promesas. */
  private llenarCupos(maximo: number): Promise<Promise<void>[]> {
    // En serie: dos llamadas simultáneas no deben pasarse del cupo.
    const r = this.reclamando.then(async () => {
      const lanzados: Promise<void>[] = [];
      while (lanzados.length < maximo && !this.cerrando) {
        const porTipo = new Map<string, number>();
        for (const t of this.enCurso.values()) porTipo.set(t.tipo, (porTipo.get(t.tipo) ?? 0) + 1);
        const comunes = [...porTipo].reduce((t, [tipo, n]) => t + (this.aparte.has(tipo) ? 0 : n), 0);
        const lleno = comunes >= this.concurrencia;
        if (lleno && !this.aparte.size) break;
        const saturados = [...porTipo].filter(([tipo, n]) => n >= (this.aparte.get(tipo) ?? this.concurrenciaPorTipo)).map(([tipo]) => tipo);
        const trabajo = await this.reclamar(saturados, lleno ? [...this.aparte.keys()] : null);
        if (!trabajo) break;
        const promesa = this.ejecutar(trabajo).finally(() => this.enCurso.delete(trabajo.id));
        this.enCurso.set(trabajo.id, { tipo: trabajo.tipo, promesa });
        lanzados.push(promesa);
      }
      return lanzados;
    });
    this.reclamando = r.catch(() => undefined);
    return r;
  }

  /** Toma el trabajo más antiguo vencido: pendiente o en curso con el arrendamiento vencido. */
  private async reclamar(excluirTipos: string[], soloTipos: string[] | null): Promise<TrabajoTomado | null> {
    const [t] = await this.db.query<TrabajoTomado>(
      // MATERIALIZED: como subconsulta de un IN, con la tabla casi vacía PostgreSQL la repite por cada fila y toma varios
      // trabajos en vez de uno; los demás quedarían en curso sin que nadie los ejecute hasta que venza su arrendamiento.
      `WITH elegido AS MATERIALIZED (
          SELECT id FROM jobs
           WHERE ((estado = 'pendiente' AND ejecutar_en <= now())
                  OR (estado = 'en_curso' AND COALESCE(bloqueado_hasta, bloqueado_en + interval '5 minutes') < now()))
             AND NOT (tipo = ANY($3::text[])) AND ($4::text[] IS NULL OR tipo = ANY($4::text[]))
           ORDER BY ejecutar_en, id
           LIMIT 1
           FOR UPDATE SKIP LOCKED)
       UPDATE jobs SET estado = 'en_curso', pedido_de_nuevo = false, bloqueado_en = now(), bloqueado_por = $1,
              bloqueado_hasta = now() + make_interval(secs => $2), intentos = intentos + 1
        WHERE id IN (SELECT id FROM elegido)
        RETURNING id, tenant_id, tipo, payload, intentos, max_intentos, bloqueado_por`,
      [randomUUID(), this.arriendoSegundos, excluirTipos, soloTipos],
    );
    return t ? { ...t, id: String(t.id) } : null;
  }

  /** Renueva el arrendamiento mientras el trabajo corre. Devuelve la función que detiene el latido. */
  private latido(t: TrabajoTomado): () => void {
    const intervalo = setInterval(() => {
      this.db
        .query(
          `UPDATE jobs SET bloqueado_hasta = now() + make_interval(secs => $3)
            WHERE id = $1 AND bloqueado_por = $2 AND estado = 'en_curso' RETURNING id`,
          [t.id, t.bloqueado_por, this.arriendoSegundos],
        )
        .then((filas) => {
          if (!filas.length) this.log.warn(`Trabajo ${t.id} (${t.tipo}): se perdió el arrendamiento mientras corría`);
        })
        .catch((e) => this.log.warn(`No se pudo renovar el arrendamiento del trabajo ${t.id}: ${e instanceof Error ? e.message : String(e)}`));
    }, Math.max(Math.floor((this.arriendoSegundos * 1000) / 3), 200));
    intervalo.unref?.();
    return () => clearInterval(intervalo);
  }

  private async ejecutar(t: TrabajoTomado): Promise<void> {
    // Retomado tras una caída con los intentos ya agotados: no se vuelve a correr.
    if (t.intentos > t.max_intentos) {
      await this.cerrar(t, 'fallido', 'Se agotaron los intentos: el trabajo quedó a medias en una instancia que se detuvo');
      return;
    }
    const detenerLatido = this.latido(t);
    try {
      const manejador = this.manejadores.get(t.tipo);
      if (!manejador) throw new Error(`No hay manejador registrado para el tipo "${t.tipo}"`);
      const ctx = { tenantId: t.tenant_id, payload: t.payload, intento: t.intentos };
      if (manejador.tipo === 'externo') {
        const resultado = await manejador.fn(ctx);
        if (resultado?.repetirEnSegundos) {
          // Trabajo periódico (seguimiento de estados): vuelve a la cola con los intentos en cero.
          const filas = await this.db.query(
            `UPDATE jobs SET estado = 'pendiente', intentos = 0, bloqueado_en = NULL, bloqueado_hasta = NULL, bloqueado_por = NULL,
                    ultimo_error = NULL, ejecutar_en = now() + make_interval(secs => CASE WHEN pedido_de_nuevo THEN 0 ELSE $3 END)
              WHERE id = $1 AND bloqueado_por = $2 AND estado = 'en_curso' RETURNING id`,
            [t.id, t.bloqueado_por, resultado.repetirEnSegundos],
          );
          if (!filas.length) this.log.warn(new ArrendamientoPerdido(t.id).message);
          return;
        }
        if (!(await this.terminarExterno(t))) this.log.warn(new ArrendamientoPerdido(t.id).message);
      } else {
        // El cierre va en la misma transacción que el trabajo: si ya no es nuestro, se deshace todo.
        await this.db.tx(t.tenant_id, async (q) => {
          await manejador.fn({ ...ctx, q });
          const filas = await q(
            `UPDATE jobs SET estado = 'hecho', terminado_en = now(), bloqueado_en = NULL, bloqueado_hasta = NULL, ultimo_error = NULL
              WHERE id = $1 AND bloqueado_por = $2 AND estado = 'en_curso' RETURNING id`,
            [t.id, t.bloqueado_por],
          );
          if (!filas.length) throw new ArrendamientoPerdido(t.id);
        });
      }
    } catch (e) {
      if (e instanceof ArrendamientoPerdido) {
        this.log.warn(e.message);
        return;
      }
      const mensaje = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
      const definitivo = t.intentos >= t.max_intentos;
      const cerrado = await this.cerrar(t, definitivo ? 'fallido' : 'pendiente', mensaje, esperaReintento(t.intentos));
      if (cerrado) this.log.warn(`Trabajo ${t.id} (${t.tipo}) falló en el intento ${t.intentos}/${t.max_intentos}: ${mensaje}`);
      else this.log.warn(new ArrendamientoPerdido(t.id).message);
    } finally {
      detenerLatido();
    }
  }

  /** Lo da por hecho, salvo que alguien lo haya pedido de nuevo mientras corría: entonces vuelve a la cola para ahora mismo. */
  private async terminarExterno(t: TrabajoTomado): Promise<boolean> {
    const filas = await this.db.query(
      `UPDATE jobs SET estado = CASE WHEN pedido_de_nuevo THEN 'pendiente' ELSE 'hecho' END, intentos = CASE WHEN pedido_de_nuevo THEN 0 ELSE intentos END,
              ejecutar_en = CASE WHEN pedido_de_nuevo THEN now() ELSE ejecutar_en END, terminado_en = CASE WHEN pedido_de_nuevo THEN NULL ELSE now() END,
              ultimo_error = NULL, bloqueado_en = NULL, bloqueado_hasta = NULL
        WHERE id = $1 AND bloqueado_por = $2 AND estado = 'en_curso' RETURNING id`,
      [t.id, t.bloqueado_por],
    );
    return filas.length > 0;
  }

  /** Cierra el trabajo si sigue siendo de esta toma. Devuelve false si otra instancia ya lo tiene. */
  private async cerrar(t: TrabajoTomado, estado: 'hecho' | 'pendiente' | 'fallido', error: string | null = null, esperaSeg = 0): Promise<boolean> {
    const filas = await this.db.query(
      `UPDATE jobs SET
          estado = $3,
          ultimo_error = $4,
          bloqueado_en = NULL,
          bloqueado_hasta = NULL,
          ejecutar_en = CASE WHEN $3 = 'pendiente' THEN now() + make_interval(secs => $5) ELSE ejecutar_en END,
          terminado_en = CASE WHEN $3 = 'pendiente' THEN NULL ELSE now() END
        WHERE id = $1 AND bloqueado_por = $2 AND estado = 'en_curso'
        RETURNING id`,
      [t.id, t.bloqueado_por, estado, error, esperaSeg],
    );
    return filas.length > 0;
  }
}
