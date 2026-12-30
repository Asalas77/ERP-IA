import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { parcial } from '../comun/parcial';
import { cifrar } from '../facturacion/secretos';
import { parametros } from '../parametros/parametros';
import { DestinoNoPermitido, esLocalDeDesarrollo, revisarUrlSinDns, verificarDestino } from './destino-seguro';
import { EVENTOS, type FiltroEvento, NOMBRES_EVENTOS, type NombreEvento } from './eventos';
import { generarSecreto } from './llaves';
import { type FiltrosSuscripcion, OutboxService, pausarSuscripcion } from './outbox.service';
import { faltanPara } from './permisos';

/** Cada hecho se copia a todas las que lo esperan: es un límite del sistema, no de la empresa. */
const MAX_SUSCRIPCIONES = 20;

/**
 * Adónde se avisa: https a una dirección pública; en desarrollo también http://localhost. A diferencia de una conexión, la ruta va
 * completa y puede llevar parámetros: muchos servicios ponen ahí el identificador del destino.
 */
export function urlDeWebhook(valor: string): string | null {
  let url: URL;
  try {
    url = new URL(valor);
    revisarUrlSinDns(url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !esLocalDeDesarrollo(url)) return null;
  if (url.username || url.password || url.hash) return null;
  return url.href;
}

const Url = z
  .string()
  .trim()
  .max(1000)
  .transform((v, ctx) => {
    const url = urlDeWebhook(v);
    if (!url) {
      ctx.addIssue({ code: 'custom', message: 'Usa una dirección https:// pública, sin usuario ni clave' });
      return z.NEVER;
    }
    return url;
  });
const Filtros = z.object({
  sucursalIds: z.array(z.string().uuid()).max(200).transform((xs) => [...new Set(xs)]).optional(),
  montoMinimo: z.number().int().min(0).max(1e13).optional(),
});
const campos = {
  nombre: z.string().trim().min(1).max(80),
  url: Url,
  eventos: z.array(z.enum(NOMBRES_EVENTOS)).min(1, 'Elige al menos un evento').max(100).transform((xs) => [...new Set(xs)]),
  /** Solo para los eventos que tienen sucursal o monto: los demás llegan siempre. */
  filtros: Filtros,
  activa: z.boolean(),
};
export const NuevaSuscripcionSchema = z.object({ ...campos, filtros: campos.filtros.default({}), activa: campos.activa.default(true) });
export const EditarSuscripcionSchema = parcial(z.object(campos));
export const ListarEntregasSchema = z.object({
  estado: z.enum(['pendiente', 'entregado', 'muerto']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

const LISTAR = `
  SELECT s.*, (SELECT max(o.entregado_en) FROM outbox_eventos o WHERE o.suscripcion_id = s.id) AS ultima_entrega,
         (SELECT count(*)::int FROM outbox_eventos o WHERE o.suscripcion_id = s.id AND o.estado = 'pendiente') AS pendientes,
         (SELECT count(*)::int FROM outbox_eventos o WHERE o.suscripcion_id = s.id AND o.estado = 'muerto') AS fallidos
    FROM suscripciones_webhook s`;

const aSuscripcion = (f: Record<string, any>) => ({
  id: f.id as string,
  nombre: f.nombre as string,
  url: f.url as string,
  eventos: f.eventos as NombreEvento[],
  filtros: f.filtros as FiltrosSuscripcion,
  activa: f.activa as boolean,
  pausadaEn: f.pausada_en as Date | null,
  motivoPausa: f.motivo_pausa as string | null,
  secretoRotadoEn: f.secreto_rotado_en as Date | null,
  ultimaEntrega: f.ultima_entrega as Date | null,
  pendientes: f.pendientes as number,
  /** Sin entregar tras 24 horas de reintentos, o porque se pausó antes. */
  fallidos: f.fallidos as number,
  creadaEn: f.creada_en as Date,
});

/** Avisos a cualquier dirección: Configuración › Integraciones › Webhooks. */
@Injectable()
export class SuscripcionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly outbox: OutboxService,
  ) {}

  catalogo() {
    return NOMBRES_EVENTOS.map((evento) => ({ evento, grupo: EVENTOS[evento].grupo, descripcion: EVENTOS[evento].descripcion, filtros: [...EVENTOS[evento].filtros] as FiltroEvento[] }));
  }

  listar(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => (await q(`${LISTAR} ORDER BY s.creada_en, s.id`)).map(aSuscripcion));
  }

  async crear(s: Sesion, d: z.infer<typeof NuevaSuscripcionSchema>) {
    await this.exigirDestino(d.url);
    return this.db.tx(s.tenantId, async (q) => {
      // De a una por empresa: dos a la vez no pueden pasar juntas el límite.
      await q(`SELECT pg_advisory_xact_lock(hashtext('suscripciones_webhook:' || $1::text))`, [s.tenantId]);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM suscripciones_webhook`);
      if (n >= MAX_SUSCRIPCIONES) throw new ConflictException(`Puedes tener hasta ${MAX_SUSCRIPCIONES} webhooks: elimina uno que ya no uses`);
      await this.revisar(q, s, d.eventos, d.filtros);
      const secreto = generarSecreto();
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO suscripciones_webhook (tenant_id, nombre, url, eventos, filtros, activa, pausada_en, motivo_pausa, secreto_cifrado, secreto_rotado_en, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6 THEN NULL ELSE now() END,$7,$8,now(),$9) RETURNING id`,
        [s.tenantId, d.nombre, d.url, d.eventos, JSON.stringify(d.filtros), d.activa, d.activa ? null : A_MANO, cifrar(secreto, s.tenantId), s.usuarioId],
      );
      await this.anotar(q, s, id, 'crear', { nombre: d.nombre, url: sinParametros(d.url), eventos: d.eventos, filtros: d.filtros, activa: d.activa });
      return { ...(await this.uno(q, id)), secreto };
    });
  }

  async editar(s: Sesion, id: string, d: z.infer<typeof EditarSuscripcionSchema>) {
    if (d.url) await this.exigirDestino(d.url);
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.bloquear(q, id);
      const eventos = d.eventos ?? (antes.eventos as NombreEvento[]);
      const filtros = d.filtros ?? (antes.filtros as FiltrosSuscripcion);
      // Agregar un evento, o cambiar adónde va lo que ya envía, pide poder ver esos datos.
      if (d.eventos || d.filtros || d.url) await this.revisar(q, s, eventos, filtros);
      await q(`UPDATE suscripciones_webhook SET nombre = $2, url = $3, eventos = $4, filtros = $5, actualizada_en = now() WHERE id = $1`, [
        id, d.nombre ?? antes.nombre, d.url ?? antes.url, eventos, JSON.stringify(filtros),
      ]);
      if (d.activa === false && antes.activa) await pausarSuscripcion(q, id, A_MANO);
      if (d.activa === true && !antes.activa) {
        await q(`UPDATE suscripciones_webhook SET activa = true, pausada_en = NULL, motivo_pausa = NULL, muertos_seguidos = 0 WHERE id = $1`, [id]);
      }
      const cambios = this.auditoria.diferencias(
        { nombre: antes.nombre, url: sinParametros(antes.url), eventos: antes.eventos, filtros: antes.filtros, activa: antes.activa }, { ...d, ...(d.url ? { url: sinParametros(d.url) } : {}) },
      );
      if (d.url && d.url !== antes.url && !cambios.url) cambios.url = { antes: sinParametros(antes.url), despues: `${sinParametros(d.url)} (con otros parámetros)` };
      if (Object.keys(cambios).length) await this.anotar(q, s, id, 'editar', { webhook: antes.nombre, ...cambios });
      return this.uno(q, id);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre, url } = await this.bloquear(q, id);
      await q(`DELETE FROM suscripciones_webhook WHERE id = $1`, [id]);
      await this.anotar(q, s, id, 'eliminar', { nombre, url: sinParametros(url) });
    });
  }

  rotarSecreto(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre } = await this.bloquear(q, id);
      const secreto = generarSecreto();
      await q(
        `UPDATE suscripciones_webhook SET secreto_anterior_cifrado = secreto_cifrado, secreto_anterior_vence_en = now() + interval '24 hours',
                secreto_cifrado = $2, secreto_rotado_en = now(), actualizada_en = now() WHERE id = $1`,
        [id, cifrar(secreto, s.tenantId)],
      );
      await this.anotar(q, s, id, 'rotar_secreto', { nombre });
      return { ...(await this.uno(q, id)), secreto };
    });
  }

  probar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.exigirActiva(q, id, 'probarlo');
      return { eventoId: await this.outbox.encolarPrueba(q, s.tenantId, id) };
    });
  }

  /* ------------------------------------------------------------------ entregas */

  entregas(s: Sesion, id: string, f: z.infer<typeof ListarEntregasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [existe] = await q(`SELECT 1 FROM suscripciones_webhook WHERE id = $1`, [id]);
      if (!existe) throw new NotFoundException('El webhook no existe');
      const donde = `suscripcion_id = $1 AND ($2::text IS NULL OR estado = $2)`;
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM outbox_eventos WHERE ${donde}`, [id, f.estado ?? null]);
      const filas = await q(`SELECT * FROM outbox_eventos WHERE ${donde} ORDER BY secuencia DESC LIMIT $3 OFFSET $4`, [id, f.estado ?? null, f.limite, f.desde]);
      return {
        datos: filas.map((e) => ({
          id: e.id as string, evento: e.evento as string, estado: e.estado as string, intentos: e.intentos as number, ultimoCodigo: e.ultimo_codigo as number | null, ultimoError: e.ultimo_error as string | null,
          creadoEn: e.creado_en as Date, entregadoEn: e.entregado_en as Date | null, proximoIntentoEn: e.estado === 'pendiente' ? (e.proximo_intento_en as Date) : null, cuerpo: e.cuerpo as unknown,
        })),
        total,
      };
    });
  }

  /** Lo envía otra vez, con su mismo id: quien ya lo recibió lo reconoce. */
  reenviar(s: Sesion, id: string, eventoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.exigirActiva(q, id, 'reenviar');
      const [e] = await q(`${REENVIAR} WHERE id = $1 AND suscripcion_id = $2 RETURNING id`, [eventoId, id]);
      if (!e) throw new NotFoundException('Ese aviso ya no existe: se guardan por 30 días');
      await this.outbox.programarSuscripcion(q, s.tenantId, id);
      return { ok: true };
    });
  }

  reenviarPendientes(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre } = await this.exigirActiva(q, id, 'reenviar');
      const { webhookDiasReenvio } = await parametros(q);
      const filas = await q(`${REENVIAR} WHERE suscripcion_id = $1 AND estado IN ('pendiente', 'muerto') AND creado_en > now() - make_interval(days => $2) RETURNING id`, [id, webhookDiasReenvio]);
      if (filas.length) {
        await q(`UPDATE suscripciones_webhook SET muertos_seguidos = 0 WHERE id = $1`, [id]);
        await this.outbox.programarSuscripcion(q, s.tenantId, id);
        await this.anotar(q, s, id, 'reenviar', { nombre, avisos: filas.length });
      }
      return { reenviados: filas.length };
    });
  }

  /* ------------------------------------------------------------------ interno */

  private async exigirDestino(url: string) {
    try {
      await verificarDestino(url);
    } catch (e) {
      if (!(e instanceof DestinoNoPermitido)) throw e;
      throw new BadRequestException({ message: 'Revisa los datos ingresados', errores: { url: ['La dirección apunta a una red privada o reservada: usa una dirección pública'] } });
    }
  }

  /** Nadie envía afuera lo que no puede ver en la app, y los filtros nombran algo que existe. */
  private async revisar(q: Q, s: Sesion, eventos: NombreEvento[], filtros: FiltrosSuscripcion) {
    const ajenos = eventos.filter((e) => faltanPara(s, EVENTOS[e].permiso).length);
    if (ajenos.length) throw new ForbiddenException(`No puedes enviar datos que tu rol no ve en la app (${ajenos.join(', ')})`);
    const errores: Record<string, string[]> = {};
    if (filtros.sucursalIds?.length) {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM sucursales WHERE id = ANY($1::uuid[])`, [filtros.sucursalIds]);
      if (n !== filtros.sucursalIds.length) errores['filtros.sucursalIds'] = ['Una de las sucursales no existe'];
      else if (!eventos.some((e) => EVENTOS[e].filtros.includes('sucursal'))) errores['filtros.sucursalIds'] = ['Ninguno de los eventos elegidos es de una sucursal'];
    }
    if (filtros.montoMinimo && !eventos.some((e) => EVENTOS[e].filtros.includes('monto'))) errores['filtros.montoMinimo'] = ['Ninguno de los eventos elegidos tiene un monto'];
    if (Object.keys(errores).length) throw new BadRequestException({ message: 'Revisa los filtros', errores });
  }

  private async bloquear(q: Q, id: string) {
    const [f] = await q<Record<string, any>>(`SELECT * FROM suscripciones_webhook WHERE id = $1 FOR NO KEY UPDATE`, [id]);
    if (!f) throw new NotFoundException('El webhook no existe');
    return f;
  }

  private async exigirActiva(q: Q, id: string, para: string) {
    const f = await this.bloquear(q, id);
    if (!f.activa) throw new ConflictException(`El webhook está pausado: reactívalo para ${para}`);
    return f;
  }

  private async uno(q: Q, id: string) {
    return aSuscripcion((await q(`${LISTAR} WHERE s.id = $1`, [id]))[0]);
  }

  private anotar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'suscripcion_webhook', entidadId: id, accion, cambios, ip: s.ip });
  }
}

const A_MANO = 'Se pausó a mano';
/** Vuelve a la cola con 24 horas nuevas de plazo. */
const REENVIAR = `UPDATE outbox_eventos SET estado = 'pendiente', proximo_intento_en = now(), reactivado_en = now(), entregado_en = NULL`;
/** Los parámetros suelen llevar la clave del destino: no quedan en la auditoría. */
const sinParametros = (url: string) => url.split('?')[0];
