import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, HttpCode, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DbService, listarMigraciones } from './db.service';
import { Publico } from './decoradores';
import { LATIDO_WORKER, ultimoLatido } from './latido';

/** Resultado de una verificación de /api/salud/lista. Sin datos internos: ni motor, ni nombres de archivos, ni errores. */
export interface Verificacion {
  ok: boolean;
  detalle?: string;
  [dato: string]: unknown;
}

export interface RespuestaLista {
  ok: boolean;
  verificaciones: { baseDeDatos: Verificacion; migraciones: Verificacion; worker: Verificacion };
}

function minutosEntorno(nombre: string, porDefecto: number): number {
  const n = Number(process.env[nombre]);
  return Number.isFinite(n) && n > 0 ? n : porDefecto;
}

/**
 * Chequeos de salud.
 * - GET /api/salud: vida. Liviano; lo usa el HEALTHCHECK del contenedor.
 * - GET /api/salud/lista: preparación (readiness). 200 si la instancia puede atender, 503 si no: base de datos
 *   alcanzable, sin migraciones pendientes y, si el worker corre en esta instancia, que haya hecho un ciclo hace poco y
 *   que la cola no tenga demasiados trabajos atrasados. Lo consulta el balanceador o el monitoreo.
 */
@ApiTags('Salud')
@Controller('salud')
export class SaludController {
  private readonly log = new Logger('Salud');
  private readonly inicio = Date.now();

  constructor(private readonly db: DbService) {}

  @Publico()
  @Get()
  async salud() {
    await this.db.query('SELECT 1');
    return { ok: true, baseDeDatos: this.db.motor };
  }

  @Publico()
  @Get('lista')
  @HttpCode(200)
  async lista(@Res({ passthrough: true }) res: Response): Promise<RespuestaLista> {
    const baseDeDatos = await this.verificarBase();
    const migraciones = baseDeDatos.ok ? await this.verificarMigraciones() : { ok: false, detalle: 'Sin base de datos' };
    const worker = baseDeDatos.ok ? await this.verificarWorker() : { ok: false, detalle: 'Sin base de datos' };
    const ok = baseDeDatos.ok && migraciones.ok && worker.ok;
    res.status(ok ? 200 : 503);
    res.setHeader('Cache-Control', 'no-store');
    return { ok, verificaciones: { baseDeDatos, migraciones, worker } };
  }

  private async verificarBase(): Promise<Verificacion> {
    try {
      await this.db.query('SELECT 1');
      return { ok: true };
    } catch (e) {
      this.log.warn(`Salud: la base de datos no responde: ${e instanceof Error ? e.message : String(e)}`);
      return { ok: false, detalle: 'La base de datos no responde' };
    }
  }

  /** Compara los archivos de infra/db/migrations con la tabla schema_migrations (la que llena scripts/migrate.js). */
  private async verificarMigraciones(): Promise<Verificacion> {
    try {
      const filas = await this.db.query<{ nombre: string }>('SELECT nombre FROM schema_migrations');
      const hechas = new Set(filas.map((f) => f.nombre));
      const pendientes = listarMigraciones().filter((m) => !hechas.has(m)).length;
      return pendientes ? { ok: false, pendientes, detalle: 'Hay migraciones pendientes: ejecuta npm run migrate' } : { ok: true, pendientes: 0 };
    } catch (e) {
      this.log.warn(`Salud: no se pudo leer schema_migrations: ${e instanceof Error ? e.message : String(e)}`);
      return { ok: false, detalle: 'No se pudo leer el registro de migraciones: ejecuta npm run migrate' };
    }
  }

  /**
   * Worker: si está habilitado en esta instancia, su último ciclo debe tener menos de SALUD_WORKER_MINUTOS (2). Con o
   * sin worker local, falla si hay más de SALUD_MAX_ATRASADOS (100) trabajos pendientes vencidos hace más de
   * SALUD_ATRASO_MINUTOS (15): indica que ninguna instancia está procesando la cola.
   */
  private async verificarWorker(): Promise<Verificacion> {
    const habilitado = process.env.WORKER_ENABLED !== 'false';
    const atrasoMin = minutosEntorno('SALUD_ATRASO_MINUTOS', 15);
    const maxAtrasados = Math.floor(minutosEntorno('SALUD_MAX_ATRASADOS', 100));
    const [{ atrasados }] = await this.db.query<{ atrasados: number }>(
      `SELECT count(*)::int AS atrasados FROM jobs
        WHERE estado = 'pendiente' AND ejecutar_en < now() - make_interval(secs => $1)`,
      [Math.round(atrasoMin * 60)],
    );
    const resultado: Verificacion = { ok: true, habilitado, atrasados };
    if (atrasados > maxAtrasados) {
      resultado.ok = false;
      resultado.detalle = `Hay ${atrasados} trabajos atrasados en la cola`;
    }
    if (habilitado) {
      const limiteMs = minutosEntorno('SALUD_WORKER_MINUTOS', 2) * 60_000;
      const ultimo = ultimoLatido(LATIDO_WORKER);
      const referencia = ultimo ?? this.inicio;
      resultado.ultimoCicloHaceSegundos = ultimo === undefined ? null : Math.round((Date.now() - ultimo) / 1000);
      if (Date.now() - referencia > limiteMs) {
        resultado.ok = false;
        resultado.detalle = 'El worker no completa un ciclo hace demasiado tiempo';
      }
    }
    return resultado;
  }
}
