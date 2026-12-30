import { ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { formatearPesos } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { proximaHoraEnChile } from '../comun/fechas';
import { cargarSesion } from '../comun/sesion';
import { conLimite } from '../permisos/sucursales';
import { encolarAutomatico } from '../correo/cola';
import { correoDisponible, urlWeb } from '../correo/correo.service';
import { tienePermiso } from '../permisos/catalogo';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { CATALOGO, TipoDato } from './catalogo';
import { Definicion } from './definicion';
import { ejecutarReporte } from './motor';
import { notificar } from './notificaciones.service';
import { reporteVisible } from './reportes-medida.service';

const MAX_ACTIVAS = 20;
const TIPO_TRABAJO = 'alertas.revisar';

const campos = {
  nombre: z.string().trim().min(2, 'Ponle un nombre de al menos 2 letras').max(80, 'Usa hasta 80 letras'),
  medida: z.string().min(1).max(60),
  operador: z.enum(['mayor', 'mayor_igual', 'menor', 'menor_igual']),
  umbral: z.number().finite().min(-1e15, 'El número es demasiado grande').max(1e15, 'El número es demasiado grande'),
  frecuencia: z.enum(['hora', 'dia', 'semana']).default('dia'),
  /** Hora de Chile, para las diarias y las semanales (los lunes). */
  hora: z.number().int().min(0).max(23).default(8),
  /** Además del aviso en la app, un correo a la cuenta de quien la creó. */
  porCorreo: z.boolean().default(false),
};
export const EditarAlertaSchema = z.object(campos);
export const CrearAlertaSchema = z.object({ id: z.string().uuid(), reporteId: z.string().uuid(), ...campos });
export const ActivarAlertaSchema = z.object({ activa: z.boolean() });

type Alerta = Pick<z.infer<typeof EditarAlertaSchema>, 'medida' | 'operador' | 'umbral'>;

interface FilaAlerta {
  id: string;
  nombre: string;
  reporte_id: string;
  reporte: string;
  definicion: Definicion;
  medida: string;
  operador: Alerta['operador'];
  umbral: string;
  frecuencia: 'hora' | 'dia' | 'semana';
  hora: number;
  activa: boolean;
  en_alerta: boolean;
  proxima_revision: Date;
  ultima_revision: Date | null;
  ultimo_error: string | null;
  creada_por: string;
  por_correo: boolean;
}

const ALERTAS_SQL = `SELECT a.*, r.nombre AS reporte, r.definicion FROM alertas_propias a JOIN reportes_medida r ON r.id = a.reporte_id`;
const TEXTO_OPERADOR = { mayor: 'más de', mayor_igual: 'al menos', menor: 'menos de', menor_igual: 'a lo más' };

const conFormato = (n: number, tipo: TipoDato) => (tipo === 'pesos' ? formatearPesos(n) : `${n.toLocaleString('es-CL', { maximumFractionDigits: 3 })}${tipo === 'porcentaje' ? ' %' : ''}`);

export function proximaRevision(a: { frecuencia: FilaAlerta['frecuencia']; hora: number }, desde = new Date()): Date {
  if (a.frecuencia === 'hora') return new Date(desde.getTime() + 3_600_000);
  let instante = proximaHoraEnChile(a.hora, desde);
  while (a.frecuencia === 'semana' && instante.toLocaleDateString('en-US', { timeZone: 'America/Santiago', weekday: 'short' }) !== 'Mon') instante = proximaHoraEnChile(a.hora, instante);
  return instante;
}

/**
 * ¿Se cumple la condición? Si el reporte agrupa por algo, basta que la cumpla una fila (y se nombran hasta tres); si no, se
 * mira el total. Usa los permisos de `s`.
 */
async function evaluar(q: Q, s: Sesion, a: Alerta & { reporteId: string }): Promise<{ cumple: boolean; texto: string }> {
  const r = await reporteVisible(q, s.usuarioId, a.reporteId);
  const d = r.definicion;
  if (!d.medidas.includes(a.medida)) throw new ConflictException('El reporte ya no mide lo que vigila esta alerta. Edítala y elige otra medida');
  const { nombre, tipo } = CATALOGO[d.conjunto].medidas[a.medida];
  const umbral = `${TEXTO_OPERADOR[a.operador]} ${conFormato(a.umbral, tipo)}`;
  if (!d.dimensiones.length) {
    const valor = (await ejecutarReporte(q, s, { ...d, comparar: undefined })).totales[a.medida];
    const cumple = valor !== null && { mayor: valor > a.umbral, mayor_igual: valor >= a.umbral, menor: valor < a.umbral, menor_igual: valor <= a.umbral }[a.operador];
    return { cumple, texto: `${nombre}: ${valor === null ? 'sin datos' : conFormato(valor, tipo)}. ${cumple ? 'Se cumple' : 'No se cumple'} «${umbral}».` };
  }
  const res = await ejecutarReporte(q, s, {
    ...d, comparar: undefined, limite: 3, filtros: [...d.filtros, { campo: a.medida, operador: a.operador, valor: a.umbral }],
    orden: { campo: a.medida, direccion: a.operador.startsWith('mayor') ? 'desc' : 'asc' },
  });
  const nombres = res.filas.map((f) => `${d.dimensiones.map((k) => f[k]).join(' · ')} (${conFormato(Number(f[a.medida]), tipo)})`);
  return {
    cumple: nombres.length > 0,
    texto: nombres.length ? `${nombre}, ${umbral}: ${nombres.join(', ')}${res.truncado ? ' y otros más' : ''}.` : `Nada tiene ${umbral} en ${nombre.toLowerCase()}.`,
  };
}

/** Alertas propias: revisan un reporte cada cierto tiempo y avisan una vez a quien las creó cuando se cumple la condición. */
@Injectable()
export class AlertasService {
  private readonly log = new Logger('Alertas');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno(TIPO_TRABAJO, async ({ tenantId, payload }) => {
      const proxima = await this.revisar(tenantId, payload.alertaId);
      return proxima ? { repetirEnSegundos: Math.max(1, Math.ceil((proxima.getTime() - Date.now()) / 1000)) } : undefined;
    });
  }

  /* ------------------------------------------------------------------ consultas y cambios */

  async listar(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q<FilaAlerta>(`${ALERTAS_SQL} WHERE a.creada_por = $1 ORDER BY a.activa DESC, lower(a.nombre), a.id`, [s.usuarioId]));
    return { datos: filas.map(aAlerta), maximoActivas: MAX_ACTIVAS };
  }

  private async propia(q: Q, s: Sesion, id: string) {
    const [a] = await q<FilaAlerta>(`${ALERTAS_SQL} WHERE a.id = $1 AND a.creada_por = $2 FOR UPDATE OF a`, [id, s.usuarioId]);
    if (!a) throw new NotFoundException('La alerta no existe');
    return a;
  }

  async crear(s: Sesion, d: z.infer<typeof CrearAlertaSchema>) {
    await this.probarCondicion(s, d);
    return this.db.tx(s.tenantId, async (q) => {
      await this.exigirCupo(q, s, d.id);
      const proxima = proximaRevision(d);
      const filas = await q(
        `INSERT INTO alertas_propias (id, tenant_id, nombre, reporte_id, medida, operador, umbral, frecuencia, hora, proxima_revision, creada_por, por_correo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [d.id, s.tenantId, d.nombre, d.reporteId, d.medida, d.operador, d.umbral, d.frecuencia, d.hora, proxima, s.usuarioId, d.porCorreo],
      );
      if (filas.length) {
        await this.programar(q, s.tenantId, d.id, proxima);
        await this.anotar(q, s, d.id, 'crear', { nombre: d.nombre, reporteId: d.reporteId, medida: d.medida, operador: d.operador, umbral: d.umbral });
      }
      return aAlerta(await this.propia(q, s, d.id));
    });
  }

  /** Cambiar la condición la rearma: vuelve a avisar si se cumple. */
  async editar(s: Sesion, id: string, d: z.infer<typeof EditarAlertaSchema>) {
    const { reporte_id } = await this.db.tx(s.tenantId, (q) => this.propia(q, s, id));
    await this.probarCondicion(s, { ...d, reporteId: reporte_id });
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.propia(q, s, id);
      const proxima = proximaRevision(d);
      await q(
        `UPDATE alertas_propias SET nombre = $2, medida = $3, operador = $4, umbral = $5, frecuencia = $6, hora = $7, proxima_revision = $8, por_correo = $9, en_alerta = false, ultimo_error = NULL WHERE id = $1`,
        [id, d.nombre, d.medida, d.operador, d.umbral, d.frecuencia, d.hora, proxima, d.porCorreo],
      );
      if (antes.activa) await this.programar(q, s.tenantId, id, proxima);
      await this.anotar(q, s, id, 'editar', this.auditoria.diferencias({ ...aAlerta(antes) }, d));
      return aAlerta(await this.propia(q, s, id));
    });
  }

  activar(s: Sesion, id: string, activa: boolean) {
    return this.db.tx(s.tenantId, async (q) => {
      if (activa) await this.exigirCupo(q, s, id);
      const a = await this.propia(q, s, id);
      if (a.activa === activa) return aAlerta(a);
      const proxima = proximaRevision(a);
      await q(`UPDATE alertas_propias SET activa = $2, en_alerta = false, ultimo_error = NULL, proxima_revision = $3 WHERE id = $1`, [id, activa, proxima]);
      if (activa) await this.programar(q, s.tenantId, id, proxima);
      await this.anotar(q, s, id, activa ? 'activar' : 'pausar', { nombre: a.nombre });
      return aAlerta(await this.propia(q, s, id));
    });
  }

  async eliminar(s: Sesion, id: string) {
    await this.db.tx(s.tenantId, async (q) => {
      const a = await this.propia(q, s, id);
      await q(`DELETE FROM alertas_propias WHERE id = $1`, [id]);
      await this.anotar(q, s, id, 'eliminar', { nombre: a.nombre });
    });
  }

  /** «Probar ahora»: el resultado de este momento, sin avisar ni cambiar nada. */
  async probar(s: Sesion, id: string) {
    const a = await this.db.tx(s.tenantId, (q) => this.propia(q, s, id));
    return this.probarCondicion(s, { reporteId: a.reporte_id, medida: a.medida, operador: a.operador, umbral: Number(a.umbral) });
  }

  private probarCondicion(s: Sesion, a: Alerta & { reporteId: string }) {
    return this.db.tx(s.tenantId, (q) => evaluar(q, s, a));
  }

  /** De a una por persona: dos altas simultáneas no se pasan del tope. */
  private async exigirCupo(q: Q, s: Sesion, id: string) {
    await q(`SELECT pg_advisory_xact_lock(hashtext('alertas:' || $1::text || ':' || $2::text))`, [s.tenantId, s.usuarioId]);
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM alertas_propias WHERE creada_por = $1 AND activa AND id <> $2`, [s.usuarioId, id]);
    if (n >= MAX_ACTIVAS) throw new ConflictException(`Puedes tener hasta ${MAX_ACTIVAS} alertas activas: pausa o elimina alguna`);
  }

  private async programar(q: Q, tenantId: string, id: string, cuando: Date) {
    const claveUnica = `alerta:${id}`;
    const nuevo = await this.trabajos.encolar(q, tenantId, { tipo: TIPO_TRABAJO, payload: { alertaId: id }, claveUnica, ejecutarEn: cuando, maxIntentos: 1000 });
    if (!nuevo) await q(`UPDATE jobs SET ejecutar_en = $3 WHERE tenant_id = $1 AND clave_unica = $2 AND estado = 'pendiente'`, [tenantId, claveUnica, cuando]);
  }

  private anotar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'alerta_propia', entidadId: id, accion, cambios, ip: s.ip });
  }

  /* ------------------------------------------------------------------ revisión en segundo plano */

  /**
   * Revisa una alerta con los permisos que tiene hoy quien la creó. Devuelve cuándo toca de nuevo, o null si ya no corre.
   * Si perdió el acceso o el permiso, la desactiva y deja el motivo.
   */
  async revisar(tenantId: string, id: string): Promise<Date | null> {
    const leer = (q: Q, bloqueo = '') => q<FilaAlerta>(`${ALERTAS_SQL} WHERE a.id = $1 AND a.activa ${bloqueo}`, [id]);
    const [a] = await this.db.tx(tenantId, (q) => leer(q));
    if (!a) return null;
    if (a.proxima_revision.getTime() > Date.now() + 1000) return a.proxima_revision;

    let resultado: { cumple: boolean; texto: string } | null = null;
    let error: string | null = null;
    let desactivar = false;
    try {
      const s = await cargarSesion(this.db, a.creada_por, tenantId);
      if (!s) throw new ForbiddenException('Se desactivó: quien la creó ya no tiene acceso a la empresa');
      if (!tienePermiso(s, 'reportes.disenar')) throw new ForbiddenException('Se desactivó: quien la creó ya no puede usar alertas');
      const condicion = { reporteId: a.reporte_id, medida: a.medida, operador: a.operador, umbral: Number(a.umbral) };
      resultado = await conLimite(tenantId, s.sucursales, () => this.probarCondicion(s, condicion));
    } catch (e) {
      const conocido = e instanceof HttpException;
      desactivar = conocido && [403, 404, 409].includes(e.getStatus());
      error = conocido ? e.message : 'No se pudo revisar por un error interno. Se intentará de nuevo';
      if (!conocido) this.log.warn(`La alerta ${id} falló: ${e instanceof Error ? e.message : String(e)}`);
    }

    return this.db.tx(tenantId, async (q) => {
      const [ahora] = await leer(q, 'FOR UPDATE OF a');
      if (!ahora) return null;
      // La editaron mientras se revisaba: este resultado es de la condición anterior.
      if (ahora.proxima_revision.getTime() !== a.proxima_revision.getTime()) return ahora.proxima_revision;
      const proxima = proximaRevision(ahora);
      if (resultado?.cumple && !ahora.en_alerta) {
        await notificar(q, tenantId, [ahora.creada_por], { titulo: ahora.nombre, cuerpo: resultado.texto, enlace: `/reportes/medida/${ahora.reporte_id}`, origen: { tipo: 'alerta_propia', id } });
        if (ahora.por_correo) await this.avisarPorCorreo(q, tenantId, ahora, resultado.texto);
      }
      await q(
        `UPDATE alertas_propias SET en_alerta = COALESCE($2, en_alerta), ultima_revision = now(), proxima_revision = $3, ultimo_error = left($4, 300), activa = $5 WHERE id = $1`,
        [id, desactivar ? false : (resultado?.cumple ?? null), proxima, error, !desactivar],
      );
      return desactivar ? null : proxima;
    });
  }

  /** A la cuenta de quien la creó, si sigue activa en la empresa. Si el correo no está configurado, queda solo el aviso en la app. */
  private async avisarPorCorreo(q: Q, tenantId: string, a: FilaAlerta, texto: string) {
    if (!correoDisponible()) return;
    const [u] = await q<{ email: string; nombre: string }>(
      `SELECT u.email, u.nombre FROM usuarios u JOIN membresias m ON m.usuario_id = u.id WHERE u.id = $1 AND m.tenant_id = $2 AND m.activa AND u.activo`, [a.creada_por, tenantId],
    );
    if (!u) return;
    await encolarAutomatico(q, this.trabajos, tenantId, {
      tipo: 'alerta', documentoId: a.id, para: [u.email], asunto: `Alerta: ${a.nombre}`, adjuntos: [],
      mensaje: [`Hola, ${u.nombre}:`, `Se cumplió tu alerta «${a.nombre}», del reporte «${a.reporte}».`, texto, `Ver el reporte: ${urlWeb()}/reportes/medida/${a.reporte_id}`].join('\n\n'),
    });
  }
}

function aAlerta(a: FilaAlerta) {
  const medida = CATALOGO[a.definicion.conjunto]?.medidas[a.medida];
  return {
    id: a.id, nombre: a.nombre, reporteId: a.reporte_id, reporte: a.reporte, medida: a.medida, medidaNombre: medida?.nombre ?? a.medida, medidaTipo: medida?.tipo ?? 'numero',
    operador: a.operador, umbral: Number(a.umbral), frecuencia: a.frecuencia, hora: Number(a.hora), activa: a.activa, enAlerta: a.en_alerta, proximaRevision: a.proxima_revision,
    ultimaRevision: a.ultima_revision, ultimoError: a.ultimo_error, porCorreo: a.por_correo,
  };
}
