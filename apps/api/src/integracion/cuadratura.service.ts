import { Injectable, Logger } from '@nestjs/common';
import { DbService, Q } from '../comun/db.service';
import { hoyEnChile, proximaHoraEnChile, sumarDias } from '../comun/fechas';
import { descifrar } from '../facturacion/secretos';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { describirErrorSaliente } from './destino-seguro';
import { totalesDelDia } from './integracion.service';
import { EntregasService, OutboxService } from './outbox.service';
import type { Sistema } from './permisos';

export interface Diferencia {
  campo: string;
  local: number;
  remoto: number;
}

export interface ResultadoCuadratura {
  fecha: string;
  local: Record<string, number>;
  remoto: Record<string, number> | null;
  diferencias: Diferencia[];
  error?: string;
}

/** Hora de Chile a la que corre la cuadratura. */
const HORA_CUADRATURA = 3;

/**
 * Cuadratura nocturna: cada día a las 03:00 de Chile, por cada conexión activa, pide al otro sistema los totales de
 * ayer y los compara con los de ERP-IA. Además purga los webhooks recibidos y los eventos entregados de más de 30 días.
 */
@Injectable()
export class CuadraturaService {
  private readonly log = new Logger('Integraciones');

  constructor(
    private readonly db: DbService,
    private readonly entregas: EntregasService,
    private readonly outbox: OutboxService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno('integraciones.cuadratura', async ({ tenantId }) => {
      const { activas } = await this.cuadrar(tenantId);
      return activas ? { repetirEnSegundos: segundosHasta(proximaHoraEnChile(HORA_CUADRATURA)) } : undefined;
    });
  }

  /** Deja programada la próxima cuadratura de la empresa (una sola a la vez). */
  programar(q: Q, tenantId: string) {
    return this.trabajos.encolar(q, tenantId, {
      tipo: 'integraciones.cuadratura', claveUnica: 'integraciones-cuadratura', ejecutarEn: proximaHoraEnChile(HORA_CUADRATURA), maxIntentos: 20,
    });
  }

  async cuadrar(tenantId: string, fecha = sumarDias(hoyEnChile(), -1)): Promise<{ activas: number; resultados: Record<string, ResultadoCuadratura> }> {
    const conexiones = await this.db.tx(tenantId, (q) =>
      q<{ sistema: Sistema; url_base: string; llave_remota_cifrada: string | null }>(
        `SELECT sistema, url_base, llave_remota_cifrada FROM conexiones_integracion WHERE activa ORDER BY sistema`,
      ),
    );
    const resultados: Record<string, ResultadoCuadratura> = {};
    for (const c of conexiones) {
      const local = { ...(await this.db.tx(tenantId, (q) => totalesDelDia(q, fecha, c.sistema))) } as Record<string, number>;
      const r: ResultadoCuadratura = { fecha, local, remoto: null, diferencias: [] };
      if (!c.llave_remota_cifrada) {
        r.error = 'Falta la llave que te entregó ese sistema para consultarlo';
      } else {
        try {
          const llave = descifrar(c.llave_remota_cifrada, tenantId);
          const res = await this.entregas.http(`${c.url_base.replace(/\/+$/, '')}/integracion/cuadratura?fecha=${fecha}`, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(10_000),
            headers: { Authorization: `Bearer ${llave}`, Accept: 'application/json', 'X-Integracion-Sistema': 'erpia' },
          });
          if (res.status < 200 || res.status >= 300) {
            r.error = `El otro sistema respondió HTTP ${res.status}`;
          } else {
            const cuerpo = (await res.json()) as { totales?: Record<string, unknown> };
            const remoto: Record<string, number> = {};
            for (const [k, v] of Object.entries(cuerpo?.totales ?? {})) if (typeof v === 'number') remoto[k] = v;
            r.remoto = remoto;
            r.diferencias = Object.keys(local)
              .filter((k) => k in remoto && remoto[k] !== local[k])
              .map((k) => ({ campo: k, local: local[k], remoto: remoto[k] }));
          }
        } catch (e) {
          // Solo el tipo de error: ni el mensaje interno ni el cuerpo de la respuesta llegan al usuario.
          r.error = `No se pudo consultar al otro sistema: ${describirErrorSaliente(e)}`;
          this.log.warn(`Cuadratura con ${c.sistema}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (r.error) this.log.warn(`Cuadratura con ${c.sistema} de la empresa ${tenantId}: ${r.error}`);
      await this.db.tx(tenantId, (q) =>
        q(`UPDATE conexiones_integracion SET ultima_cuadratura = $2, ultima_cuadratura_en = now() WHERE sistema = $1`, [c.sistema, JSON.stringify(r)]),
      );
      resultados[c.sistema] = r;
    }

    await this.db.tx(tenantId, async (q) => {
      await q(`DELETE FROM webhooks_recibidos WHERE recibido_en < now() - interval '30 days'`);
      await q(`DELETE FROM outbox_eventos WHERE estado = 'entregado' AND entregado_en < now() - interval '30 days'`);
      await q(`DELETE FROM peticiones_integracion WHERE creada_en < now() - interval '30 days'`);
      // Red de seguridad: si quedó algún evento sin su trabajo de entrega, se vuelve a programar.
      const [pendiente] = await q(`SELECT 1 FROM outbox_eventos WHERE estado IN ('pendiente', 'fallido') LIMIT 1`);
      if (pendiente) await this.outbox.programarEntrega(q, tenantId);
    });
    return { activas: conexiones.length, resultados };
  }
}

const segundosHasta = (d: Date) => Math.max(60, Math.round((d.getTime() - Date.now()) / 1000));
