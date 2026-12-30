import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { parcial } from '../comun/parcial';
import { cifrar } from '../facturacion/secretos';
import { CuadraturaService } from './cuadratura.service';
import { DestinoNoPermitido, esLocalDeDesarrollo, revisarUrlSinDns, verificarDestino } from './destino-seguro';
import { esIpOCidr, generarLlave, generarSecreto } from './llaves';
import { OutboxService } from './outbox.service';
import { CLAVES_PERMISOS_INTEGRACION, faltanPara, type PermisoIntegracion, Sistema, SISTEMAS_LLAVE } from './permisos';

/**
 * https obligatorio; en desarrollo también http://localhost y http://127.0.0.1. Rechaza las IP literales privadas o
 * reservadas; los nombres se resuelven y revisan al guardar (verificarDestino) y otra vez en cada envío (fetchSeguro).
 */
export function urlBaseValida(valor: string): string | null {
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return null;
  }
  const local = url.protocol === 'http:' && esLocalDeDesarrollo(url);
  if (url.protocol !== 'https:' && !local) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  try {
    revisarUrlSinDns(url);
  } catch {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export const ConexionSchema = z.object({
  activa: z.boolean(),
  urlBase: z
    .string()
    .trim()
    .max(300)
    .transform((v, ctx) => {
      const url = urlBaseValida(v);
      if (!url) {
        ctx.addIssue({ code: 'custom', message: 'Usa una dirección https:// pública, sin usuario, clave ni parámetros' });
        return z.NEVER;
      }
      return url;
    }),
  /** undefined: no se toca; null o vacío: se borra. */
  llaveRemota: z.string().trim().max(500).nullable().optional(),
});

const camposLlave = {
  nombre: z.string().trim().min(2).max(60),
  permisos: z.array(z.enum(CLAVES_PERMISOS_INTEGRACION)).min(1, 'Elige al menos un permiso').transform((p) => [...new Set(p)]),
  ipsPermitidas: z
    .array(z.string().trim().refine(esIpOCidr, 'IP o rango no válido (ej. 200.1.2.3 o 200.1.2.0/24)'))
    .max(50),
  limitePorMinuto: z.number().int().min(1).max(10_000),
};
export const NuevaLlaveSchema = z.object({
  ...camposLlave,
  sistema: z.enum(SISTEMAS_LLAVE),
  ipsPermitidas: camposLlave.ipsPermitidas.default([]),
  limitePorMinuto: camposLlave.limitePorMinuto.default(120),
  /** A nombre de quién queda lo que escribe. Por defecto, quien la crea. */
  responsableId: z.string().uuid().optional(),
});
export const EditarLlaveSchema = parcial(z.object({ ...camposLlave, responsableId: z.string().uuid() }));

export const ListaSchema = z.object({
  estado: z.enum(['pendiente', 'entregado', 'fallido', 'muerto', 'descartado']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

const aLlave = (l: Record<string, any>) => ({
  id: l.id as string,
  nombre: l.nombre as string,
  sistema: l.sistema as string,
  prefijo: l.prefijo as string,
  permisos: l.permisos as string[],
  ipsPermitidas: l.ips_permitidas as string[],
  limitePorMinuto: l.limite_por_minuto as number,
  creadaEn: l.creada_en as Date,
  usadaEn: l.usada_en as Date | null,
  revocadaEn: l.revocada_en as Date | null,
  /** Lo que escribe la llave queda a su nombre. Si ya no está activa, la llave no escribe. */
  responsable: l.responsable_id ? { id: l.responsable_id as string, nombre: l.responsable as string, activo: Boolean(l.responsable_activo) } : null,
});
const SQL_LLAVES = `
  SELECT l.*, u.nombre AS responsable,
         u.activo AND EXISTS (SELECT 1 FROM membresias m WHERE m.usuario_id = u.id AND m.tenant_id = l.tenant_id AND m.activa) AS responsable_activo
    FROM llaves_integracion l LEFT JOIN usuarios u ON u.id = l.responsable_id`;

const SQL_CONEXIONES = `
  SELECT c.*,
         (SELECT json_build_object('evento', w.evento, 'recibidoEn', w.recibido_en)
            FROM webhooks_recibidos w WHERE w.sistema = c.sistema ORDER BY w.recibido_en DESC LIMIT 1) AS ultimo_recibido,
         (SELECT max(o.entregado_en) FROM outbox_eventos o WHERE o.sistema_destino = c.sistema) AS ultima_entrega,
         (SELECT count(*)::int FROM outbox_eventos o WHERE o.sistema_destino = c.sistema AND o.estado = 'pendiente') AS pendientes,
         (SELECT count(*)::int FROM outbox_eventos o WHERE o.sistema_destino = c.sistema AND o.estado IN ('fallido', 'muerto')) AS fallidos
    FROM conexiones_integracion c`;

const aConexion = (c: Record<string, any>) => ({
  sistema: c.sistema as Sistema,
  activa: c.activa as boolean,
  urlBase: c.url_base as string,
  tieneLlaveRemota: Boolean(c.llave_remota_cifrada),
  secretoRotadoEn: (c.secreto_rotado_en ?? null) as Date | null,
  ultimoEventoRecibido: (c.ultimo_recibido ?? null) as { evento: string; recibidoEn: string } | null,
  ultimaEntrega: (c.ultima_entrega ?? null) as Date | null,
  pendientes: c.pendientes as number,
  fallidos: c.fallidos as number,
  ultimaCuadratura: c.ultima_cuadratura ? { ...c.ultima_cuadratura, realizadaEn: c.ultima_cuadratura_en } : null,
});

/** Configuración › Integraciones: conexiones con otros sistemas y llaves de integración. */
@Injectable()
export class IntegracionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly outbox: OutboxService,
    private readonly cuadratura: CuadraturaService,
  ) {}

  resumen(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const conexiones = await q(`${SQL_CONEXIONES} ORDER BY c.sistema`);
      const llaves = await q(`${SQL_LLAVES} ORDER BY l.revocada_en IS NOT NULL, l.creada_en DESC`);
      return { conexiones: conexiones.map(aConexion), llaves: llaves.map(aLlave), alertas: await this.contarAlertas(q) };
    });
  }

  alertas(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.contarAlertas(q));
  }

  private async contarAlertas(q: Q) {
    const [a] = await q<{ fallidos: number; pendientes: number }>(
      // "fallidos": eventos muertos (sin entrega tras 24 horas; ya no se reintentan solos).
      `SELECT count(*) FILTER (WHERE estado IN ('fallido', 'muerto'))::int AS fallidos, count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes
         FROM outbox_eventos WHERE sistema_destino IS NOT NULL AND estado IN ('pendiente', 'fallido', 'muerto')`,
    );
    return a;
  }

  private async conexion(q: Q, sistema: Sistema) {
    const [c] = await q(`${SQL_CONEXIONES} WHERE c.sistema = $1`, [sistema]);
    return aConexion(c);
  }

  /** Crea o edita la conexión. Al crearla genera el secreto de firma y lo devuelve esta única vez. */
  async guardarConexion(s: Sesion, sistema: Sistema, d: z.infer<typeof ConexionSchema>) {
    try {
      await verificarDestino(d.urlBase);
    } catch (e) {
      if (!(e instanceof DestinoNoPermitido)) throw e;
      throw new BadRequestException({
        message: 'Revisa los datos ingresados',
        errores: { urlBase: ['La dirección apunta a una red privada o reservada: usa una dirección pública'] },
      });
    }
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM conexiones_integracion WHERE sistema = $1 FOR UPDATE`, [sistema]);
      const llaveRemota = d.llaveRemota === undefined ? undefined : d.llaveRemota ? cifrar(d.llaveRemota, s.tenantId) : null;
      let secreto: string | undefined;
      if (!antes) {
        secreto = generarSecreto();
        await q(
          `INSERT INTO conexiones_integracion (tenant_id, sistema, activa, url_base, secreto_cifrado, secreto_rotado_en, llave_remota_cifrada)
           VALUES ($1,$2,$3,$4,$5,now(),$6)`,
          [s.tenantId, sistema, d.activa, d.urlBase, cifrar(secreto, s.tenantId), llaveRemota ?? null],
        );
      } else {
        await q(
          `UPDATE conexiones_integracion SET activa = $2, url_base = $3,
                  llave_remota_cifrada = CASE WHEN $4::boolean THEN $5 ELSE llave_remota_cifrada END, actualizada_en = now()
            WHERE sistema = $1`,
          [sistema, d.activa, d.urlBase, llaveRemota !== undefined, llaveRemota ?? null],
        );
      }
      const [fila] = await q<{ id: string }>(`SELECT id FROM conexiones_integracion WHERE sistema = $1`, [sistema]);
      const cambios = this.auditoria.diferencias(
        antes ? { activa: antes.activa, urlBase: antes.url_base, tieneLlaveRemota: Boolean(antes.llave_remota_cifrada) } : {},
        { activa: d.activa, urlBase: d.urlBase, tieneLlaveRemota: llaveRemota === undefined ? Boolean(antes?.llave_remota_cifrada) : Boolean(llaveRemota) },
      );
      if (Object.keys(cambios).length || !antes) {
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'conexion_integracion', entidadId: fila.id, accion: antes ? 'editar' : 'crear',
          cambios: { sistema, ...cambios }, ip: s.ip,
        });
      }
      if (d.activa) {
        await this.cuadratura.programar(q, s.tenantId);
        await this.outbox.programarEntrega(q, s.tenantId);
      }
      return { ...(await this.conexion(q, sistema)), ...(secreto ? { secreto } : {}) };
    });
  }

  /** Secreto nuevo, que se muestra una sola vez. El anterior sigue valiendo 24 horas para los webhooks entrantes. */
  rotarSecreto(s: Sesion, sistema: Sistema) {
    return this.db.tx(s.tenantId, async (q) => {
      const secreto = generarSecreto();
      const [c] = await q<{ id: string }>(
        `UPDATE conexiones_integracion SET secreto_anterior_cifrado = secreto_cifrado, secreto_anterior_vence_en = now() + interval '24 hours',
                secreto_cifrado = $2, secreto_rotado_en = now(), actualizada_en = now()
          WHERE sistema = $1 RETURNING id`,
        [sistema, cifrar(secreto, s.tenantId)],
      );
      if (!c) throw new NotFoundException('Primero configura la conexión');
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'conexion_integracion', entidadId: c.id, accion: 'rotar_secreto', cambios: { sistema }, ip: s.ip,
      });
      return { secreto };
    });
  }

  ping(s: Sesion, sistema: Sistema) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ activa: boolean }>(`SELECT activa FROM conexiones_integracion WHERE sistema = $1`, [sistema]);
      if (!c) throw new NotFoundException('Primero configura la conexión');
      if (!c.activa) throw new BadRequestException('Activa la conexión antes de probarla');
      const [eventoId] = await this.outbox.encolarEvento(q, s.tenantId, {
        evento: 'ping', cuerpo: { mensaje: 'Prueba de conexión desde ERP-IA' }, solo: sistema,
      });
      return { eventoId };
    });
  }

  reintentar(s: Sesion, sistema: Sistema) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q(
        // Los muertos vuelven a la cola con 24 horas nuevas de plazo.
        `UPDATE outbox_eventos SET proximo_intento_en = now(), estado = 'pendiente',
                reactivado_en = CASE WHEN estado = 'pendiente' THEN reactivado_en ELSE now() END
          WHERE sistema_destino = $1 AND estado IN ('pendiente', 'fallido', 'muerto') RETURNING id`,
        [sistema],
      );
      if (filas.length) await this.outbox.programarEntrega(q, s.tenantId);
      return { reintentados: filas.length };
    });
  }

  async eventos(s: Sesion, sistema: Sistema, f: z.infer<typeof ListaSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `SELECT id, evento, estado, intentos, ultimo_error, ultimo_codigo, creado_en, entregado_en FROM outbox_eventos
          WHERE sistema_destino = $1 AND ($2::text IS NULL OR estado = $2) ORDER BY creado_en DESC LIMIT $3`,
        [sistema, f.estado ?? null, f.limite],
      ),
    );
    return {
      datos: filas.map((e) => ({
        id: e.id, evento: e.evento, estado: e.estado, intentos: e.intentos, ultimoError: e.ultimo_error, ultimoCodigo: e.ultimo_codigo,
        creadoEn: e.creado_en, entregadoEn: e.entregado_en,
      })),
    };
  }

  async recibidos(s: Sesion, sistema: Sistema, limite: number) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(`SELECT * FROM webhooks_recibidos WHERE sistema = $1 ORDER BY recibido_en DESC LIMIT $2`, [sistema, limite]),
    );
    return {
      datos: filas.map((w) => ({ eventoId: w.evento_id, evento: w.evento, recibidoEn: w.recibido_en, resultado: w.resultado, detalle: w.detalle })),
    };
  }

  private async llave(q: Q, id: string) {
    return aLlave((await q(`${SQL_LLAVES} WHERE l.id = $1`, [id]))[0]);
  }

  /**
   * Una llave nunca puede más que su responsable, ni que quien la crea: si no, alguien sin permiso para la contabilidad podría
   * leerla con una llave a nombre del dueño.
   */
  private async exigirAlcance(q: Q, s: Sesion, responsableId: string, permisos: PermisoIntegracion[]) {
    const ajenos = permisos.filter((p) => faltanPara(s, p).length);
    if (ajenos.length) throw new ForbiddenException(`No puedes dar permisos que tú no tienes en la app (${ajenos.join(', ')})`);
    const [r] = await q<{ nombre: string; es_dueno: boolean; permisos: string[] }>(
      `SELECT u.nombre, r.es_dueno, r.permisos FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
        WHERE m.usuario_id = $1 AND m.tenant_id = $2 AND m.activa AND u.activo`,
      [responsableId, s.tenantId],
    );
    const falla = (mensaje: string) => new BadRequestException({ message: mensaje, errores: { responsableId: [mensaje] } });
    if (!r) throw falla('La persona responsable debe estar activa en la empresa');
    const faltan = permisos.filter((p) => faltanPara({ esDueno: r.es_dueno, permisos: r.permisos }, p).length);
    if (faltan.length) throw falla(`El rol de ${r.nombre} no alcanza para ${faltan.join(', ')}: elige a otra persona o quita esos permisos`);
  }

  /** Personas activas que pueden responder por una llave, y qué permisos de llave cubre su rol. */
  async responsables(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string; rol: string; es_dueno: boolean; permisos: string[] }>(
        `SELECT u.id, u.nombre, r.nombre AS rol, r.es_dueno, r.permisos FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
          WHERE m.tenant_id = $1 AND m.activa AND u.activo ORDER BY lower(u.nombre), u.id`,
        [s.tenantId],
      ),
    );
    return filas.map((f) => ({ id: f.id, nombre: f.nombre, rol: f.rol, permisos: CLAVES_PERMISOS_INTEGRACION.filter((p) => !faltanPara({ esDueno: f.es_dueno, permisos: f.permisos }, p).length) }));
  }

  /** Llave nueva: se devuelve completa esta única vez; en la base queda solo su hash. */
  crearLlave(s: Sesion, d: z.infer<typeof NuevaLlaveSchema>) {
    const responsableId = d.responsableId ?? s.usuarioId;
    return this.db.tx(s.tenantId, async (q) => {
      await this.exigirAlcance(q, s, responsableId, d.permisos);
      const { llave, prefijo, hash } = generarLlave();
      const [fila] = await q(
        `INSERT INTO llaves_integracion (tenant_id, nombre, sistema, prefijo, hash, permisos, ips_permitidas, limite_por_minuto, creada_por, responsable_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [s.tenantId, d.nombre, d.sistema, prefijo, hash, d.permisos, d.ipsPermitidas, d.limitePorMinuto, s.usuarioId, responsableId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'llave_integracion', entidadId: fila.id, accion: 'crear',
        cambios: { nombre: d.nombre, sistema: d.sistema, prefijo, permisos: d.permisos, ipsPermitidas: d.ipsPermitidas, limitePorMinuto: d.limitePorMinuto, responsableId },
        ip: s.ip,
      });
      return { llave, ...(await this.llave(q, fila.id)) };
    });
  }

  editarLlave(s: Sesion, id: string, d: z.infer<typeof EditarLlaveSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM llaves_integracion WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La llave no existe');
      if (antes.revocada_en) throw new ConflictException('La llave está revocada: crea una nueva');
      const responsableId = d.responsableId ?? (antes.responsable_id as string | null);
      if (d.permisos || d.responsableId) {
        if (!responsableId) throw new BadRequestException({ message: 'Elige a la persona responsable de la llave', errores: { responsableId: ['Es obligatorio'] } });
        await this.exigirAlcance(q, s, responsableId, d.permisos ?? antes.permisos);
      }
      await q(
        `UPDATE llaves_integracion SET nombre = COALESCE($2, nombre), permisos = COALESCE($3, permisos), ips_permitidas = COALESCE($4, ips_permitidas),
                limite_por_minuto = COALESCE($5, limite_por_minuto), responsable_id = $6 WHERE id = $1`,
        [id, d.nombre ?? null, d.permisos ?? null, d.ipsPermitidas ?? null, d.limitePorMinuto ?? null, responsableId],
      );
      const cambios = this.auditoria.diferencias(
        { nombre: antes.nombre, permisos: antes.permisos, ipsPermitidas: antes.ips_permitidas, limitePorMinuto: antes.limite_por_minuto, responsableId: antes.responsable_id }, d,
      );
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'llave_integracion', entidadId: id, accion: 'editar', cambios: { llaveEditada: antes.nombre, ...cambios }, ip: s.ip });
      }
      return this.llave(q, id);
    });
  }

  revocarLlave(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM llaves_integracion WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La llave no existe');
      if (antes.revocada_en) throw new ConflictException('La llave ya estaba revocada');
      await q(`UPDATE llaves_integracion SET revocada_en = now(), revocada_por = $2 WHERE id = $1`, [id, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'llave_integracion', entidadId: id, accion: 'revocar',
        cambios: { nombre: antes.nombre, prefijo: antes.prefijo }, ip: s.ip,
      });
      return this.llave(q, id);
    });
  }
}
