import { randomUUID, createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { contextoDe } from '../comun/contexto-tx';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { siguiente } from '../caja/lineas';
import { encolarAutomatico } from '../correo/cola';
import { correoDisponible, urlWeb } from '../correo/correo.service';
import { marcarPendientes } from '../integracion/anotar';
import { parametros } from '../parametros/parametros';
import { notificar } from '../reportes-medida/notificaciones.service';
import { TrabajosService } from '../trabajos/trabajos.service';

/**
 * El control de las aprobaciones por etapas, sin depender de los módulos que lo usan: qué regla calza, pedir la
 * aprobación, mostrarla y cancelarla. Ejecutar lo aprobado está en aprobaciones.service.ts.
 */

export type TipoAprobacion = 'orden_compra' | 'pedido' | 'pago_proveedor' | 'nomina_pago' | 'movimiento_stock' | 'solicitud_compra';
export const TIPOS: [TipoAprobacion, ...TipoAprobacion[]] = ['orden_compra', 'pedido', 'pago_proveedor', 'nomina_pago', 'movimiento_stock', 'solicitud_compra'];
/** Los que no son de una sucursal: quien está limitado a algunas no los aprueba. */
export const DE_LA_EMPRESA: TipoAprobacion[] = ['pago_proveedor', 'nomina_pago'];
export const TRABAJO_RECORDAR = 'aprobaciones.recordar';

export interface Etapa {
  nombre: string;
  roles: string[];
  usuarios: string[];
  minimo: number;
}
export interface Flujo {
  id: string;
  nombre: string;
  tipo: TipoAprobacion;
  activo: boolean;
  duenoSeAprueba: boolean;
  condiciones: { montoDesde?: number; sucursalIds?: string[]; descuentoDesde?: number };
  etapas: Etapa[];
}
export interface Decision {
  etapa: number;
  usuarioId: string;
  decision: 'aprobada' | 'rechazada';
  comentario: string | null;
  en: string;
}
export interface Medida {
  monto: number;
  sucursalIds: string[];
  /** Mayor descuento de sus líneas, en %. Solo pedidos. */
  descuento?: number;
}
export interface Solicitud extends Medida {
  titulo: string;
  documento: { tipo: string; id: string } | null;
  payload: Record<string, unknown>;
  detalle: { etiqueta: string; valor: string }[];
  /** Sin ella, se identifica por el documento. */
  clave?: string;
  solicitanteId?: string;
}

const trabajos = new TrabajosService();

export const aFlujo = (f: Record<string, any>): Flujo => ({
  id: f.id, nombre: f.nombre, tipo: f.tipo, activo: f.activo, duenoSeAprueba: f.dueno_se_aprueba, condiciones: f.condiciones, etapas: f.etapas,
});

export async function flujosDe(q: Q, tipo: TipoAprobacion): Promise<Flujo[]> {
  return (await q(`SELECT * FROM flujos_aprobacion WHERE tipo = $1 AND activo ORDER BY creado_en, id`, [tipo])).map(aFlujo);
}

/** Todas sus condiciones deben cumplirse; entre los que calzan, vale el de monto más alto. */
export function elegirFlujo(flujos: Flujo[], m: Medida): Flujo | null {
  const calzan = flujos.filter((f) => {
    const c = f.condiciones;
    return (
      m.monto >= (c.montoDesde ?? 0) &&
      (!c.sucursalIds?.length || m.sucursalIds.some((s) => c.sucursalIds!.includes(s))) &&
      (!c.descuentoDesde || (m.descuento ?? 0) >= c.descuentoDesde)
    );
  });
  return calzan.sort((a, b) => (b.condiciones.montoDesde ?? 0) - (a.condiciones.montoDesde ?? 0))[0] ?? null;
}

/** La clave de lo que no tiene documento propio (un pago, una merma): la misma persona pidiendo lo mismo. */
export function claveDe(q: Q, s: Sesion, tipo: TipoAprobacion, payload: unknown): string {
  // Otro sistema ya no repite una petición (Idempotency-Key): dos líneas iguales suyas son dos movimientos.
  if (contextoDe(q)?.llave) return `${tipo}:${randomUUID()}`;
  return `${tipo}:${createHash('sha256').update(JSON.stringify([s.usuarioId, payload])).digest('hex')}`;
}

/** Deja la solicitud en espera. Si ya había una igual en curso, devuelve esa. */
export async function solicitar(q: Q, s: Sesion, flujo: Flujo, d: Solicitud): Promise<Aprobacion> {
  const clave = d.clave ?? `${flujo.tipo}:${d.documento!.id}`;
  const enCurso = async () => (await q<{ id: string }>(`SELECT id FROM aprobaciones WHERE clave = $1 AND estado IN ('pendiente', 'con_error')`, [clave]))[0];
  let fila = await enCurso();
  if (!fila) {
    const numero = await siguiente(q, s.tenantId, 'aprobacion');
    const [nueva] = await q<{ id: string }>(
      `INSERT INTO aprobaciones (tenant_id, numero, tipo, titulo, monto, sucursal_id, documento_tipo, documento_id, solicitante_id, clave, payload, etapas, dueno_se_aprueba, detalle)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (tenant_id, clave) WHERE estado IN ('pendiente', 'con_error') DO NOTHING RETURNING id`,
      [
        s.tenantId, numero, flujo.tipo, d.titulo, Math.round(d.monto), new Set(d.sucursalIds).size === 1 ? d.sucursalIds[0] : null, d.documento?.tipo ?? null, d.documento?.id ?? null,
        d.solicitanteId ?? s.usuarioId, clave, JSON.stringify(d.payload), JSON.stringify(flujo.etapas), flujo.duenoSeAprueba, JSON.stringify(d.detalle),
      ],
    );
    fila = nueva ?? (await enCurso());
    if (nueva) {
      await q(`INSERT INTO audit_logs (tenant_id, actor_id, entidad, entidad_id, accion, cambios, ip) VALUES ($1,$2,'aprobacion',$3,'pedir',$4,$5)`, [
        s.tenantId, s.usuarioId, nueva.id, JSON.stringify({ numero, tipo: flujo.tipo, monto: Math.round(d.monto), regla: flujo.nombre }), s.ip ?? null,
      ]);
      await avisarAprobadores(q, s.tenantId, nueva.id);
      const { aprobacionRecordatorioHoras: horas } = await parametros(q);
      await trabajos.encolar(q, s.tenantId, { tipo: TRABAJO_RECORDAR, payload: { aprobacionId: nueva.id }, claveUnica: `aprobacion:${nueva.id}`, ejecutarEn: new Date(Date.now() + horas * 3_600_000), maxIntentos: 20 });
    }
  }
  return (await leerAprobacion(q, s, fila.id))!;
}

/**
 * Corre la operación y, si calza una regla, la deshace y deja la solicitud: así se valida y se mide con las mismas reglas de
 * siempre. Sin reglas del tipo no hace nada distinto.
 */
export async function conControl<T>(
  q: Q, s: Sesion, tipo: TipoAprobacion, ejecutar: () => Promise<T>, medir: (r: T) => Promise<Solicitud | null>,
): Promise<{ hecho: T; porAprobar?: undefined } | { porAprobar: Aprobacion }> {
  const flujos = await flujosDe(q, tipo);
  if (!flujos.length) return { hecho: await ejecutar() };
  const restaurar = marcarPendientes(q);
  await q('SAVEPOINT control_aprobacion');
  const hecho = await ejecutar();
  const solicitud = await medir(hecho);
  const flujo = solicitud && elegirFlujo(flujos, solicitud);
  if (!flujo) {
    await q('RELEASE SAVEPOINT control_aprobacion');
    return { hecho };
  }
  await q('ROLLBACK TO SAVEPOINT control_aprobacion');
  await q('RELEASE SAVEPOINT control_aprobacion');
  restaurar();
  return { porAprobar: await solicitar(q, s, flujo, solicitud) };
}

/* ------------------------------------------------------------------ personas */

export interface Persona {
  id: string;
  nombre: string;
  email: string;
  rolId: string;
  esDueno: boolean;
  /** null: todas. */
  sucursales: string[] | null;
}

/** Las personas activas de la empresa con lo que hace falta para saber si aprueban. */
export async function personas(q: Q, tenantId: string): Promise<Persona[]> {
  const filas = await q<Record<string, any>>(
    `SELECT u.id, u.nombre, u.email, r.id AS rol_id, r.es_dueno,
            CASE WHEN r.es_dueno OR m.todas_sucursales THEN NULL
                 ELSE ARRAY(SELECT ms.sucursal_id::text FROM membresia_sucursales ms WHERE ms.usuario_id = m.usuario_id AND ms.tenant_id = m.tenant_id) END AS sucursales
       FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id WHERE m.tenant_id = $1 AND m.activa AND u.activo`,
    [tenantId],
  );
  return filas.map((f) => ({ id: f.id, nombre: f.nombre, email: f.email, rolId: f.rol_id, esDueno: f.es_dueno, sucursales: f.sucursales }));
}

export const enEtapa = (p: Persona, e: Etapa) => e.usuarios.includes(p.id) || e.roles.includes(p.rolId);
const veLaSucursal = (p: Persona, sucursalId: string | null) => !p.sucursales || (sucursalId !== null && p.sucursales.includes(sucursalId));

/** Puede decidir la etapa actual: está en ella, ve su sucursal, no ha decidido ahí y no es quien pidió (salvo el dueño, si la regla lo deja). */
export function puedeDecidir(a: Record<string, any>, p: Persona | undefined): boolean {
  if (!p || a.estado !== 'pendiente') return false;
  const etapa = (a.etapas as Etapa[])[a.etapa_actual - 1];
  return (
    enEtapa(p, etapa) && veLaSucursal(p, a.sucursal_id) &&
    (p.id !== a.solicitante_id || (p.esDueno && a.dueno_se_aprueba)) &&
    !(a.decisiones as Decision[]).some((d) => d.etapa === a.etapa_actual && d.usuarioId === p.id)
  );
}

/* ------------------------------------------------------------------ avisos */

async function avisar(q: Q, tenantId: string, a: Record<string, any>, quienes: Persona[], titulo: string, cuerpo: string) {
  await notificar(q, tenantId, quienes.map((p) => p.id), { titulo, cuerpo, enlace: `/aprobaciones/${a.id}`, origen: { tipo: 'aprobacion', id: a.id } });
  if (!correoDisponible()) return;
  for (const p of quienes) {
    await encolarAutomatico(q, trabajos, tenantId, {
      tipo: 'alerta', documentoId: a.id, para: [p.email], asunto: titulo, adjuntos: [],
      mensaje: [`Hola, ${p.nombre}:`, cuerpo, `Ver la solicitud: ${urlWeb()}/aprobaciones/${a.id}`].join('\n\n'),
    });
  }
}

/** A quienes todavía pueden decidir la etapa actual. */
export async function avisarAprobadores(q: Q, tenantId: string, id: string, recordatorio = false): Promise<void> {
  const [a] = await q(`SELECT * FROM aprobaciones WHERE id = $1`, [id]);
  const quienes = (await personas(q, tenantId)).filter((p) => puedeDecidir(a, p));
  await avisar(q, tenantId, a, quienes, `${recordatorio ? 'Recordatorio: por aprobar' : 'Por aprobar'}: ${a.titulo}`, `${a.titulo}, por ${pesos(Number(a.monto))}, espera tu aprobación.`);
  await q(`UPDATE aprobaciones SET avisada_en = now() WHERE id = $1`, [id]);
}

/** El resultado, a quien pidió. */
export async function avisarSolicitante(q: Q, tenantId: string, a: Record<string, any>, resultado: string): Promise<void> {
  const quienes = (await personas(q, tenantId)).filter((p) => p.id === a.solicitante_id);
  await avisar(q, tenantId, a, quienes, `${a.titulo}: ${resultado}`, `Tu solicitud N° ${a.numero} (${a.titulo}) ${resultado}.`);
}

/* ------------------------------------------------------------------ lectura */

export interface Aprobacion {
  id: string;
  numero: number;
  tipo: TipoAprobacion;
  estado: 'pendiente' | 'aprobada' | 'rechazada' | 'cancelada' | 'con_error';
  titulo: string;
  monto: number;
  sucursal: { id: string; nombre: string } | null;
  documento: { tipo: string; id: string } | null;
  solicitante: { id: string; nombre: string };
  creadaEn: string;
  etapaActual: number;
  error: string | null;
  puedoDecidir: boolean;
  etapas: { nombre: string; minimo: number; aprobadores: string[]; decisiones: { por: string; decision: 'aprobada' | 'rechazada'; comentario: string | null; en: string }[] }[];
  detalle?: { etiqueta: string; valor: string }[];
}

/** Arma las respuestas, con nombres. `filas` son de `aprobaciones`. */
export async function formar(q: Q, s: Sesion, filas: Record<string, any>[], conDetalle = false): Promise<Aprobacion[]> {
  if (!filas.length) return [];
  const activas = await personas(q, s.tenantId);
  const yo = activas.find((p) => p.id === s.usuarioId);
  const ids = [...new Set(filas.flatMap((a) => [a.solicitante_id, ...(a.decisiones as Decision[]).map((d) => d.usuarioId)]))];
  const nombres = new Map((await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM usuarios WHERE id = ANY($1::uuid[])`, [ids])).map((u) => [u.id, u.nombre]));
  const sucursales = new Map((await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM sucursales`)).map((x) => [x.id, x.nombre]));
  return filas.map((a) => ({
    id: a.id, numero: Number(a.numero), tipo: a.tipo, estado: a.estado, titulo: a.titulo, monto: Number(a.monto),
    sucursal: a.sucursal_id ? { id: a.sucursal_id, nombre: sucursales.get(a.sucursal_id) ?? '' } : null,
    documento: a.documento_id ? { tipo: a.documento_tipo, id: a.documento_id } : null,
    solicitante: { id: a.solicitante_id, nombre: nombres.get(a.solicitante_id) ?? '' },
    creadaEn: new Date(a.creada_en).toISOString(), etapaActual: a.etapa_actual, error: a.error, puedoDecidir: puedeDecidir(a, yo),
    etapas: (a.etapas as Etapa[]).map((e, i) => ({
      nombre: e.nombre, minimo: e.minimo,
      aprobadores: activas.filter((p) => enEtapa(p, e) && veLaSucursal(p, a.sucursal_id) && (p.id !== a.solicitante_id || (p.esDueno && a.dueno_se_aprueba))).map((p) => p.nombre),
      decisiones: (a.decisiones as Decision[]).filter((d) => d.etapa === i + 1).map((d) => ({ por: nombres.get(d.usuarioId) ?? '', decision: d.decision, comentario: d.comentario, en: d.en })),
    })),
    ...(conDetalle ? { detalle: a.detalle } : {}),
  }));
}

export async function leerAprobacion(q: Q, s: Sesion, id: string): Promise<Aprobacion | null> {
  return (await formar(q, s, await q(`SELECT * FROM aprobaciones WHERE id = $1`, [id])))[0] ?? null;
}

/** La última solicitud de un documento, para su ficha. */
export async function aprobacionDe(q: Q, s: Sesion, tipo: TipoAprobacion, documentoId: string): Promise<Aprobacion | null> {
  return (await formar(q, s, await q(`SELECT * FROM aprobaciones WHERE tipo = $1 AND documento_id = $2 ORDER BY numero DESC LIMIT 1`, [tipo, documentoId])))[0] ?? null;
}

export async function enCursoDe(q: Q, tipo: TipoAprobacion, documentoId: string): Promise<{ id: string; numero: number } | null> {
  const [a] = await q<{ id: string; numero: string }>(`SELECT id, numero FROM aprobaciones WHERE tipo = $1 AND documento_id = $2 AND estado IN ('pendiente', 'con_error')`, [tipo, documentoId]);
  return a ? { id: a.id, numero: Number(a.numero) } : null;
}

export async function exigirSinAprobacionEnCurso(q: Q, tipo: TipoAprobacion, documentoId: string, que: string): Promise<void> {
  const a = await enCursoDe(q, tipo, documentoId);
  if (a) throw new ConflictException({ message: `${que}: está en la solicitud de aprobación N° ${a.numero}`, codigo: 'en_aprobacion', aprobacionId: a.id });
}

/** El documento se anuló: su solicitud ya no tiene qué aprobar. */
export async function cancelarDe(q: Q, s: Sesion, tipo: TipoAprobacion, documentoId: string): Promise<void> {
  const filas = await q<{ id: string }>(
    `UPDATE aprobaciones SET estado = 'cancelada', resuelta_en = now() WHERE tipo = $1 AND documento_id = $2 AND estado IN ('pendiente', 'con_error') RETURNING id`,
    [tipo, documentoId],
  );
  for (const a of filas) {
    await q(`INSERT INTO audit_logs (tenant_id, actor_id, entidad, entidad_id, accion, cambios, ip) VALUES ($1,$2,'aprobacion',$3,'cancelar',$4,$5)`, [
      s.tenantId, s.usuarioId, a.id, JSON.stringify({ motivo: 'Se anuló el documento' }), s.ip ?? null,
    ]);
  }
}
