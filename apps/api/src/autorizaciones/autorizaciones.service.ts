import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { LimitesAuth } from '../auth/limites-auth';
import { tienePermiso } from '../permisos/catalogo';
import { notificar } from '../reportes-medida/notificaciones.service';
import { AUTORIZABLES, CON_PERMISO, type PermisoAutorizable, PERMISOS_AUTORIZABLES } from './exigir';

const MAX_FALLOS = 5;
const MINUTOS_BLOQUEO = 15;
/** Cuánto espera una solicitud a que alguien la responda, y cuánto dura aprobada sin usarse. */
const MINUTOS_PENDIENTE = 10;
const MINUTOS_APROBADA = 5;
/** Solicitudes por persona en esos 10 minutos, también las canceladas: cada una avisa a todos los encargados. */
const MAX_SOLICITUDES = 10;

/** Todos iguales o una escalera (1234, 9876): lo primero que alguien prueba. */
function pinFacil(pin: string): boolean {
  const pasos = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i])));
  return pasos.size === 1 && [0, 1, -1].includes([...pasos][0]);
}
const Pin = z.string().regex(/^\d{4,8}$/, 'El PIN lleva de 4 a 8 números');

export const FijarPinSchema = z.object({
  /** Contraseña de la cuenta: quien encuentre la sesión abierta no puede cambiar el PIN. */
  clave: z.string().min(1).max(200),
  pin: Pin.refine((p) => !pinFacil(p), 'Es muy fácil de adivinar: evita números iguales o seguidos'),
});
export const EncargadosSchema = z.object({ permiso: z.enum(PERMISOS_AUTORIZABLES) });
export const SolicitarSchema = z
  .object({
    permiso: z.enum(PERMISOS_AUTORIZABLES),
    valor: z.number().min(0).max(1e11),
    referencia: z.string().uuid().nullish(),
    /** Con el PIN queda aprobada al instante. Sin él, se avisa a quienes pueden aprobarla. */
    encargadoId: z.string().uuid().optional(),
    pin: Pin.optional(),
  })
  .refine((d) => !d.encargadoId === !d.pin, { message: 'Elige quién autoriza y escribe su PIN', path: ['pin'] });
export const ResponderSchema = z.object({ aprobar: z.boolean() });

interface Fila {
  id: string;
  permiso: PermisoAutorizable;
  valor: string;
  estado: string;
  vencida: boolean;
  usada_en: Date | null;
  creada_en: Date;
  con_pin: boolean;
  solicitante: string;
  decidida_por_nombre: string | null;
}
const COLUMNAS = `a.id, a.permiso, a.valor, a.estado, a.usada_en IS NULL AND a.vence_en <= now() AS vencida, a.usada_en, a.creada_en, a.con_pin,
  so.nombre AS solicitante, de.nombre AS decidida_por_nombre`;
const DESDE = `FROM autorizaciones a JOIN usuarios so ON so.id = a.solicitante_id LEFT JOIN usuarios de ON de.id = a.decidida_por`;

const presentar = (a: Fila) => ({
  id: a.id,
  detalle: AUTORIZABLES[a.permiso](Number(a.valor)),
  estado: a.estado === 'pendiente' && a.vencida ? 'vencida' : a.usada_en ? 'usada' : a.estado,
  solicitante: a.solicitante,
  decididaPor: a.decidida_por_nombre,
  conPin: a.con_pin,
  creadaEn: new Date(a.creada_en).toISOString(),
});

type Resultado = { id: string; estado: 'aprobada' | 'pendiente' } | { fallo: string; estado: number };

@Injectable()
export class AutorizacionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly limites: LimitesAuth,
  ) {}

  /* ------------------------------------------------------------------ PIN propio */

  async miPin(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q('SELECT 1 FROM autorizacion_pines WHERE usuario_id = $1', [s.usuarioId]));
    return { tiene: filas.length > 0, puedeAutorizar: PERMISOS_AUTORIZABLES.some((p) => tienePermiso(s, p)) };
  }

  async fijarPin(s: Sesion, d: z.infer<typeof FijarPinSchema>) {
    if (!PERMISOS_AUTORIZABLES.some((p) => tienePermiso(s, p))) throw new ForbiddenException('Tu rol no autoriza operaciones de otras personas: no necesitas un PIN');
    // El mismo límite del cambio de contraseña: con una sesión robada tampoco se adivina por aquí.
    this.limites.antesDeCambiarClave(s.usuarioId);
    const [u] = await this.db.query<{ password_hash: string }>('SELECT password_hash FROM usuarios WHERE id = $1 AND activo', [s.usuarioId]);
    if (!u || !(await bcrypt.compare(d.clave, u.password_hash))) {
      this.limites.cambioClaveFallido(s.usuarioId);
      throw new BadRequestException('Tu contraseña no es correcta');
    }
    const hash = await bcrypt.hash(d.pin, costoBcrypt());
    await this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO autorizacion_pines (tenant_id, usuario_id, hash) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, usuario_id) DO UPDATE SET hash = EXCLUDED.hash, fallos = 0, bloqueado_hasta = NULL, actualizado_en = now()`,
        [s.tenantId, s.usuarioId, hash],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion: 'fijar_pin', cambios: {}, ip: s.ip });
    });
    return this.miPin(s);
  }

  async quitarPin(s: Sesion) {
    await this.db.tx(s.tenantId, async (q) => {
      const filas = await q('DELETE FROM autorizacion_pines WHERE usuario_id = $1 RETURNING usuario_id', [s.usuarioId]);
      if (filas.length) await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion: 'quitar_pin', cambios: {}, ip: s.ip });
    });
    return this.miPin(s);
  }

  /* ------------------------------------------------------------------ pedir */

  /** Quiénes pueden autorizar con su PIN en este momento. */
  encargados(s: Sesion, permiso: PermisoAutorizable) {
    return this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string }>(
        `SELECT u.id, u.nombre FROM autorizacion_pines p JOIN usuarios u ON u.id = p.usuario_id WHERE p.usuario_id <> $1 AND ${CON_PERMISO('p.usuario_id', '$2')} ORDER BY u.nombre`,
        [s.usuarioId, permiso],
      ),
    );
  }

  async solicitar(s: Sesion, d: z.infer<typeof SolicitarSchema>) {
    if (tienePermiso(s, d.permiso)) throw new BadRequestException('Tienes ese permiso: no necesitas autorización');
    const r = await this.db.tx(s.tenantId, async (q): Promise<Resultado> => (d.encargadoId ? this.conPin(q, s, d, d.encargadoId, d.pin!) : this.avisar(q, s, d)));
    // Fuera de la transacción: el intento fallido ya quedó contado.
    if ('fallo' in r) throw new HttpException(r.fallo, r.estado);
    return r;
  }

  private async conPin(q: Q, s: Sesion, d: z.infer<typeof SolicitarSchema>, encargadoId: string, pin: string) {
    if (encargadoId === s.usuarioId) throw new BadRequestException('No puedes autorizarte tú');
    // FOR UPDATE: varios intentos simultáneos se cuentan de a uno.
    const [p] = await q<{ hash: string; fallos: number; bloqueado: boolean; puede: boolean }>(
      `SELECT p.hash, p.fallos, COALESCE(p.bloqueado_hasta > now(), false) AS bloqueado, ${CON_PERMISO('p.usuario_id', '$2')} AS puede
         FROM autorizacion_pines p WHERE p.usuario_id = $1 FOR UPDATE OF p`,
      [encargadoId, d.permiso],
    );
    if (!p?.puede) throw new BadRequestException('Esa persona no puede autorizar esto con PIN');
    const bloqueado = { fallo: `El PIN se bloqueó por ${MINUTOS_BLOQUEO} minutos después de ${MAX_FALLOS} intentos. Pide la aprobación por la app.`, estado: 429 };
    if (p.bloqueado) return bloqueado;
    if (!(await bcrypt.compare(pin, p.hash))) {
      const fallos = p.fallos + 1;
      const agota = fallos >= MAX_FALLOS;
      await q(
        `UPDATE autorizacion_pines SET fallos = $2, bloqueado_hasta = CASE WHEN $3 THEN now() + make_interval(mins => $4) END WHERE usuario_id = $1`,
        [encargadoId, agota ? 0 : fallos, agota, MINUTOS_BLOQUEO],
      );
      if (!agota) return { fallo: `El PIN no es correcto. ${MAX_FALLOS - fallos === 1 ? 'Queda 1 intento' : `Quedan ${MAX_FALLOS - fallos} intentos`}.`, estado: 400 };
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: encargadoId, accion: 'bloquear_pin', cambios: { intentos: MAX_FALLOS }, ip: s.ip });
      await notificar(q, s.tenantId, [encargadoId], { titulo: 'Tu PIN se bloqueó', cuerpo: `Hubo ${MAX_FALLOS} intentos fallidos. Si no fuiste tú, cámbialo en Mi cuenta.`, enlace: '/mi-cuenta' });
      return bloqueado;
    }
    await q('UPDATE autorizacion_pines SET fallos = 0, bloqueado_hasta = NULL WHERE usuario_id = $1', [encargadoId]);
    const [a] = await q<{ id: string }>(
      `INSERT INTO autorizaciones (tenant_id, solicitante_id, permiso, valor, referencia, estado, decidida_por, decidida_en, con_pin, vence_en)
       VALUES ($1, $2, $3, $4, $5, 'aprobada', $6, now(), true, now() + make_interval(mins => ${MINUTOS_APROBADA})) RETURNING id`,
      [s.tenantId, s.usuarioId, d.permiso, d.valor, d.referencia ?? null, encargadoId],
    );
    await this.auditar(q, s, encargadoId, a.id, 'aprobar', d, true);
    return { id: a.id, estado: 'aprobada' as const };
  }

  private async avisar(q: Q, s: Sesion, d: z.infer<typeof SolicitarSchema>) {
    const quienes = await q<{ usuario_id: string }>(`SELECT x.usuario_id FROM membresias x WHERE x.usuario_id <> $1 AND x.tenant_id = $3 AND ${CON_PERMISO('x.usuario_id', '$2')}`, [s.usuarioId, d.permiso, s.tenantId]);
    if (!quienes.length) throw new ConflictException('Nadie más en la empresa tiene ese permiso');
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM autorizaciones WHERE solicitante_id = $1 AND NOT con_pin AND creada_en > now() - make_interval(mins => ${MINUTOS_PENDIENTE})`, [s.usuarioId]);
    if (n >= MAX_SOLICITUDES) throw new ConflictException('Hiciste muchas solicitudes seguidas: espera unos minutos o pide el PIN');
    const [a] = await q<{ id: string; nombre: string }>(
      `INSERT INTO autorizaciones (tenant_id, solicitante_id, permiso, valor, referencia, vence_en)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => ${MINUTOS_PENDIENTE})) RETURNING id, (SELECT nombre FROM usuarios WHERE id = $2) AS nombre`,
      [s.tenantId, s.usuarioId, d.permiso, d.valor, d.referencia ?? null],
    );
    await notificar(q, s.tenantId, quienes.map((x) => x.usuario_id), {
      titulo: `${a.nombre.slice(0, 60)} pide tu autorización`, cuerpo: `${AUTORIZABLES[d.permiso](d.valor)}. Vence en ${MINUTOS_PENDIENTE} minutos.`, enlace: '/autorizaciones', origen: { tipo: 'autorizacion', id: a.id },
    });
    return { id: a.id, estado: 'pendiente' as const };
  }

  /** La propia solicitud: la caja la consulta mientras espera. */
  async obtener(s: Sesion, id: string) {
    const [a] = await this.db.tx(s.tenantId, (q) => q<Fila>(`SELECT ${COLUMNAS} ${DESDE} WHERE a.id = $1 AND a.solicitante_id = $2`, [id, s.usuarioId]));
    if (!a) throw new NotFoundException('La solicitud no existe');
    return presentar(a);
  }

  async cancelar(s: Sesion, id: string) {
    await this.db.tx(s.tenantId, (q) => q(`UPDATE autorizaciones SET estado = 'cancelada' WHERE id = $1 AND solicitante_id = $2 AND estado = 'pendiente'`, [id, s.usuarioId]));
    return this.obtener(s, id);
  }

  /* ------------------------------------------------------------------ responder */

  /** Lo que espera respuesta y lo resuelto hace poco, de los permisos que tiene quien pregunta. */
  listar(s: Sesion) {
    const permisos = PERMISOS_AUTORIZABLES.filter((p) => tienePermiso(s, p));
    return this.db.tx(s.tenantId, async (q) => {
      const vigente = `a.estado = 'pendiente' AND a.vence_en > now()`;
      const pendientes = await q<Fila>(`SELECT ${COLUMNAS} ${DESDE} WHERE a.permiso = ANY($1) AND a.solicitante_id <> $2 AND ${vigente} ORDER BY a.creada_en`, [permisos, s.usuarioId]);
      const recientes = await q<Fila>(`SELECT ${COLUMNAS} ${DESDE} WHERE a.permiso = ANY($1) AND NOT (${vigente}) ORDER BY a.creada_en DESC, a.id LIMIT 50`, [permisos]);
      return { puedeAutorizar: permisos.length > 0, pendientes: pendientes.map(presentar), recientes: recientes.map(presentar) };
    });
  }

  async responder(s: Sesion, id: string, aprobar: boolean) {
    return this.db.tx(s.tenantId, async (q) => {
      const [a] = await q<Fila & { solicitante_id: string; referencia: string | null }>(`SELECT ${COLUMNAS}, a.solicitante_id, a.referencia ${DESDE} WHERE a.id = $1 FOR UPDATE OF a`, [id]);
      if (!a || !tienePermiso(s, a.permiso)) throw new NotFoundException('La solicitud no existe');
      if (a.solicitante_id === s.usuarioId) throw new ForbiddenException('No puedes autorizarte tú');
      if (a.estado !== 'pendiente' || a.vencida) {
        throw new ConflictException(a.estado === 'pendiente' ? 'La solicitud venció: pide que la hagan de nuevo' : a.decidida_por_nombre ? `Ya la respondió ${a.decidida_por_nombre}` : 'La solicitud se canceló');
      }
      await q(`UPDATE autorizaciones SET estado = $2, decidida_por = $3, decidida_en = now(), vence_en = now() + make_interval(mins => ${MINUTOS_APROBADA}) WHERE id = $1`, [id, aprobar ? 'aprobada' : 'rechazada', s.usuarioId]);
      await this.auditar(q, s, s.usuarioId, id, aprobar ? 'aprobar' : 'rechazar', { permiso: a.permiso, valor: Number(a.valor), referencia: a.referencia }, false, a.solicitante_id);
      const [despues] = await q<Fila>(`SELECT ${COLUMNAS} ${DESDE} WHERE a.id = $1`, [id]);
      return presentar(despues);
    });
  }

  private auditar(q: Q, s: Sesion, actorId: string, id: string, accion: string, p: { permiso: PermisoAutorizable; valor: number; referencia?: string | null }, conPin: boolean, solicitanteId = s.usuarioId) {
    return this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId, entidad: 'autorizacion', entidadId: id, accion, cambios: { detalle: AUTORIZABLES[p.permiso](p.valor), operacionId: p.referencia ?? null, solicitanteId, conPin }, ip: s.ip,
    });
  }
}
