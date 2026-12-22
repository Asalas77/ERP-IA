import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso } from '../comun/fechas';
import { asegurarPlan } from '../contabilidad/plan';
import { CLAVES_PREGUNTA, ClavePregunta, PREGUNTAS_HECHOS } from './hechos-posteriores';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const AnioSchema = z.coerce.number().int().min(2000).max(2100);

export const RevisionHechosSchema = z.object({
  respuestas: z
    .array(
      z.object({
        clave: z.enum(CLAVES_PREGUNTA as [ClavePregunta, ...ClavePregunta[]]),
        respuesta: z.enum(['si', 'no', 'no_aplica']).nullable(),
        comentario: z.string().trim().max(500).nullish(),
      }),
    )
    .max(PREGUNTAS_HECHOS.length),
  /** Fecha en que se autoriza la emisión de los estados (desde el 31-12 del año). */
  fechaAutorizacion: Fecha.nullish(),
});

export const HechoSchema = z.object({
  fechaHecho: Fecha,
  descripcion: z.string().trim().min(5).max(1000),
  tipo: z.enum(['ajusta', 'no_ajusta']),
  efectoEstimado: z.number().int('Los montos son pesos enteros').min(-1e13).max(1e13).nullish(),
  /** Solo los que ajustan: el asiento del año que lo registra. */
  asientoId: z.string().uuid().nullish(),
  revelar: z.boolean().default(true),
});

export const ActualizarHechoSchema = z.object({
  fechaHecho: Fecha.optional(),
  descripcion: z.string().trim().min(5).max(1000).optional(),
  tipo: z.enum(['ajusta', 'no_ajusta']).optional(),
  efectoEstimado: z.number().int('Los montos son pesos enteros').min(-1e13).max(1e13).nullable().optional(),
  asientoId: z.string().uuid().nullable().optional(),
  revelar: z.boolean().optional(),
});

const fechaTexto = (f: string) => `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}`;

interface Respuesta {
  clave: string;
  respuesta: 'si' | 'no' | 'no_aplica' | null;
  comentario: string | null;
}

/** La revisión y los hechos de un ejercicio (también para la nota de hechos posteriores). */
export async function hechosDelAnio(q: Q, anio: number) {
  const [r] = await q<{ respuestas: Respuesta[]; fecha_autorizacion: string | null; completada: boolean; revisado_por_nombre: string | null; revisado_en: Date | string }>(
    `SELECT h.respuestas, h.fecha_autorizacion::text AS fecha_autorizacion, h.completada, u.nombre AS revisado_por_nombre, h.revisado_en
       FROM hechos_posteriores_revision h LEFT JOIN usuarios u ON u.id = h.revisado_por WHERE h.anio = $1`,
    [anio],
  );
  const hechos = await q<{
    id: string; fecha_hecho: string; descripcion: string; tipo: 'ajusta' | 'no_ajusta'; efecto_estimado: string | null; asiento_id: string | null; numero: number | null;
    asiento_anio: number | null; glosa: string | null; revelar: boolean; creado_por_nombre: string | null; creado_en: Date | string;
  }>(
    `SELECT h.*, h.fecha_hecho::text AS fecha_hecho, a.numero, a.anio AS asiento_anio, a.glosa, u.nombre AS creado_por_nombre
       FROM hechos_posteriores h LEFT JOIN asientos a ON a.id = h.asiento_id LEFT JOIN usuarios u ON u.id = h.creado_por
      WHERE h.anio = $1 ORDER BY h.fecha_hecho, h.creado_en`,
    [anio],
  );
  return {
    revision: r ? { respuestas: r.respuestas, fechaAutorizacion: fechaIso(r.fecha_autorizacion), completada: r.completada, revisadoPor: r.revisado_por_nombre, revisadoEn: new Date(r.revisado_en).toISOString() } : null,
    hechos: hechos.map((h) => ({
      id: h.id,
      fechaHecho: h.fecha_hecho,
      descripcion: h.descripcion,
      tipo: h.tipo,
      efectoEstimado: h.efecto_estimado === null ? null : Number(h.efecto_estimado),
      asiento: h.asiento_id ? { id: h.asiento_id, numero: Number(h.numero), anio: Number(h.asiento_anio), glosa: h.glosa ?? '' } : null,
      revelar: h.revelar,
      creadoPor: h.creado_por_nombre,
      creadoEn: new Date(h.creado_en).toISOString(),
    })),
  };
}

/** Hechos posteriores al cierre de cada ejercicio (hito C9.3; NIC 10, sección 32): lista de verificación y hechos. */
@Injectable()
export class HechosPosterioresService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  private async estadoEn(q: Q, anio: number) {
    const { revision, hechos } = await hechosDelAnio(q, anio);
    const porClave = new Map((revision?.respuestas ?? []).map((r) => [r.clave, r]));
    const advertencias = ['La lista de verificación es una guía: si un hecho ajusta o solo se revela lo decide el contador'];
    if (!revision?.completada) advertencias.push(`La revisión de hechos posteriores de ${anio} no está completa: responde todas las preguntas`);
    if (!revision?.fechaAutorizacion) advertencias.push('Falta la fecha de autorización de los estados financieros');
    for (const h of hechos) {
      if (h.tipo === 'ajusta' && !h.asiento) advertencias.push(`El hecho del ${fechaTexto(h.fechaHecho)} ajusta los estados y no tiene su asiento enlazado`);
    }
    return {
      anio,
      preguntas: PREGUNTAS_HECHOS.map((p) => ({
        clave: p.clave, texto: p.texto, sueleSer: p.sueleSer, respuesta: porClave.get(p.clave)?.respuesta ?? null, comentario: porClave.get(p.clave)?.comentario ?? null,
      })),
      fechaAutorizacion: revision?.fechaAutorizacion ?? null,
      completada: revision?.completada ?? false,
      revisadoPor: revision?.revisadoPor ?? null,
      revisadoEn: revision?.revisadoEn ?? null,
      hechos,
      advertencias,
    };
  }

  obtener(s: Sesion, anio: number) {
    return this.tx(s, (q) => this.estadoEn(q, anio));
  }

  guardarRevision(s: Sesion, anio: number, d: z.infer<typeof RevisionHechosSchema>) {
    return this.tx(s, async (q) => {
      if (d.fechaAutorizacion && d.fechaAutorizacion < `${anio}-12-31`) {
        throw new BadRequestException(`La fecha de autorización no puede ser anterior al cierre del ejercicio (31-12-${anio})`);
      }
      const claves = new Set(d.respuestas.map((r) => r.clave));
      if (claves.size !== d.respuestas.length) throw new BadRequestException('Una pregunta viene respondida dos veces');
      const respuestas = d.respuestas.map((r) => ({ clave: r.clave, respuesta: r.respuesta, comentario: r.comentario || null }));
      const completada = PREGUNTAS_HECHOS.every((p) => respuestas.some((r) => r.clave === p.clave && r.respuesta));
      await q(
        `INSERT INTO hechos_posteriores_revision (tenant_id, anio, respuestas, fecha_autorizacion, completada, revisado_por, revisado_en)
         VALUES ($1,$2,$3,$4,$5,$6, now())
         ON CONFLICT (tenant_id, anio) DO UPDATE SET respuestas = EXCLUDED.respuestas, fecha_autorizacion = EXCLUDED.fecha_autorizacion, completada = EXCLUDED.completada,
                     revisado_por = EXCLUDED.revisado_por, revisado_en = now()`,
        [s.tenantId, anio, JSON.stringify(respuestas), d.fechaAutorizacion ?? null, completada, s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'hechos_posteriores_revision', entidadId: null, accion: 'guardar',
        cambios: { anio, respuestas, fechaAutorizacion: d.fechaAutorizacion ?? null, completada }, ip: s.ip,
      });
      return this.estadoEn(q, anio);
    });
  }

  /** El asiento que registra un hecho que ajusta: del año del ejercicio y vigente. */
  private async validarHecho(q: Q, anio: number, d: { fechaHecho: string; tipo: string; asientoId: string | null }) {
    if (d.fechaHecho <= `${anio}-12-31`) throw new BadRequestException(`Un hecho posterior ocurre después del cierre (31-12-${anio})`);
    if (d.asientoId) {
      if (d.tipo !== 'ajusta') throw new BadRequestException('Solo un hecho que ajusta los estados se enlaza con un asiento');
      const [a] = await q<{ anio: number; vigente: boolean }>(`SELECT anio, vigente FROM asientos WHERE id = $1`, [d.asientoId]);
      if (!a) throw new BadRequestException('El asiento no existe');
      if (Number(a.anio) !== anio) throw new BadRequestException(`El asiento debe ser del ejercicio ${anio}: es el que registra el ajuste en ese año`);
      if (!a.vigente) throw new BadRequestException('El asiento está reversado');
    }
  }

  crearHecho(s: Sesion, anio: number, d: z.infer<typeof HechoSchema>) {
    return this.tx(s, async (q) => {
      await this.validarHecho(q, anio, { fechaHecho: d.fechaHecho, tipo: d.tipo, asientoId: d.asientoId ?? null });
      const [h] = await q<{ id: string }>(
        `INSERT INTO hechos_posteriores (tenant_id, anio, fecha_hecho, descripcion, tipo, efecto_estimado, asiento_id, revelar, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [s.tenantId, anio, d.fechaHecho, d.descripcion, d.tipo, d.efectoEstimado ?? null, d.asientoId ?? null, d.revelar, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'hecho_posterior', entidadId: h.id, accion: 'crear', cambios: { anio, ...d }, ip: s.ip });
      return this.estadoEn(q, anio);
    });
  }

  actualizarHecho(s: Sesion, id: string, d: z.infer<typeof ActualizarHechoSchema>) {
    return this.tx(s, async (q) => {
      const [h] = await q<{ anio: number; fecha_hecho: string; descripcion: string; tipo: string; efecto_estimado: string | null; asiento_id: string | null; revelar: boolean }>(
        `SELECT anio, fecha_hecho::text AS fecha_hecho, descripcion, tipo, efecto_estimado, asiento_id, revelar FROM hechos_posteriores WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!h) throw new NotFoundException('El hecho no existe');
      const tipo = d.tipo ?? h.tipo;
      // Un hecho que pasa a «no ajusta» suelta su asiento.
      const asientoId = d.asientoId !== undefined ? d.asientoId : tipo === 'ajusta' ? h.asiento_id : null;
      const nuevo = {
        fechaHecho: d.fechaHecho ?? h.fecha_hecho, descripcion: d.descripcion ?? h.descripcion, tipo,
        efectoEstimado: d.efectoEstimado !== undefined ? d.efectoEstimado : h.efecto_estimado === null ? null : Number(h.efecto_estimado), asientoId, revelar: d.revelar ?? h.revelar,
      };
      await this.validarHecho(q, Number(h.anio), nuevo);
      await q(
        `UPDATE hechos_posteriores SET fecha_hecho = $2, descripcion = $3, tipo = $4, efecto_estimado = $5, asiento_id = $6, revelar = $7 WHERE id = $1`,
        [id, nuevo.fechaHecho, nuevo.descripcion, nuevo.tipo, nuevo.efectoEstimado, nuevo.asientoId, nuevo.revelar],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'hecho_posterior', entidadId: id, accion: 'editar',
        cambios: this.auditoria.diferencias({ fechaHecho: h.fecha_hecho, descripcion: h.descripcion, tipo: h.tipo, asientoId: h.asiento_id, revelar: h.revelar }, nuevo), ip: s.ip,
      });
      return this.estadoEn(q, Number(h.anio));
    });
  }

  eliminarHecho(s: Sesion, id: string) {
    return this.tx(s, async (q) => {
      const [h] = await q<{ anio: number; descripcion: string }>(`DELETE FROM hechos_posteriores WHERE id = $1 RETURNING anio, descripcion`, [id]);
      if (!h) throw new NotFoundException('El hecho no existe');
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'hecho_posterior', entidadId: id, accion: 'eliminar', cambios: { anio: h.anio, descripcion: h.descripcion }, ip: s.ip });
      return this.estadoEn(q, Number(h.anio));
    });
  }
}
