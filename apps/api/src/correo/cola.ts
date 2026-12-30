import { randomUUID } from 'node:crypto';
import type { Q } from '../comun/db.service';
import { hoyEnChile, instanteEnChile, sumarDias } from '../comun/fechas';
import { DemasiadosIntentos } from '../comun/limitador';
import { parametros } from '../parametros/parametros';
import type { TrabajosService } from '../trabajos/trabajos.service';
import { enUnaLinea, type TipoCorreo } from './plantillas';

export const TRABAJO_ENVIAR = 'correos.enviar';

export interface NuevoCorreo {
  id?: string;
  tipo: TipoCorreo;
  documentoId: string | null;
  clienteId?: string | null;
  proveedorId?: string | null;
  /** El período de un estado de cuenta. */
  rango?: { desde: string; hasta: string };
  para: string[];
  cc?: string[];
  asunto: string;
  mensaje: string;
  adjuntos: string[];
  automatico: boolean;
  creadoPor: string | null;
}

export const textoTope = (tope: number) => `Se llegó al tope de ${tope.toLocaleString('es-CL')} correos por día. Se cambia en Configuración › Parámetros`;

/**
 * Cuántos correos más puede enviar hoy la empresa. El candado, hasta el fin de la transacción, evita que dos envíos a la vez
 * usen el mismo cupo.
 */
export async function cupoDelDia(q: Q, tenantId: string): Promise<{ cupo: number; tope: number }> {
  await q(`SELECT pg_advisory_xact_lock(hashtext('correos:' || $1::text))`, [tenantId]);
  const { correosDia: tope } = await parametros(q);
  const [{ n }] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM correos_enviados WHERE encolado_en >= date_trunc('day', now() AT TIME ZONE 'America/Santiago') AT TIME ZONE 'America/Santiago'`,
  );
  return { cupo: Math.max(0, tope - n), tope };
}

export function topeAlcanzado(tope: number): DemasiadosIntentos {
  const manana = instanteEnChile(sumarDias(hoyEnChile(), 1), 0);
  return new DemasiadosIntentos(textoTope(tope), Math.max(60, Math.ceil((manana.getTime() - Date.now()) / 1000)));
}

export async function exigirCupo(q: Q, tenantId: string): Promise<void> {
  const { cupo, tope } = await cupoDelDia(q, tenantId);
  if (!cupo) throw topeAlcanzado(tope);
}

/** El trabajo solo se encola cuando el correo pasa a pendiente. Sus reintentos los cuenta el correo, no la cola. */
export const encolarEnvio = (q: Q, trabajos: TrabajosService, tenantId: string, correoId: string) =>
  trabajos.encolar(q, tenantId, { tipo: TRABAJO_ENVIAR, payload: { correoId }, maxIntentos: 20 });

/**
 * Guarda un correo y lo deja en la cola, en la transacción de quien lo pide. Devuelve su id, o null si ya existía. Antes hay que
 * mirar el cupo del día. Con `motivo` no sale: queda como fallido, a la vista, para que alguien lo envíe después.
 */
export async function encolarCorreo(q: Q, trabajos: TrabajosService, tenantId: string, c: NuevoCorreo, motivo: string | null = null): Promise<string | null> {
  const [nuevo] = await q<{ id: string }>(
    `INSERT INTO correos_enviados (id, tenant_id, tipo, documento_id, cliente_id, proveedor_id, para, cc, asunto, mensaje, adjuntos, automatico, creado_por, estado, error, encolado_en, desde, hasta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,left($9, 300),$10,$11,$12,$13, CASE WHEN $14::text IS NULL THEN 'pendiente' ELSE 'fallido' END, $14, CASE WHEN $14::text IS NULL THEN now() END, $15, $16)
     ON CONFLICT DO NOTHING RETURNING id`,
    [
      c.id ?? randomUUID(), tenantId, c.tipo, c.documentoId, c.clienteId ?? null, c.proveedorId ?? null, c.para, c.cc ?? [], enUnaLinea(c.asunto), c.mensaje, c.adjuntos,
      c.automatico, c.creadoPor, motivo, c.rango?.desde ?? null, c.rango?.hasta ?? null,
    ],
  );
  if (!nuevo) return null;
  if (motivo === null) await encolarEnvio(q, trabajos, tenantId, nuevo.id);
  return nuevo.id;
}

/** Un correo que nadie está esperando en pantalla: si se llegó al tope del día, queda anotado como fallido en vez de fallar. */
export async function encolarAutomatico(q: Q, trabajos: TrabajosService, tenantId: string, c: Omit<NuevoCorreo, 'automatico' | 'creadoPor'>): Promise<string | null> {
  const { cupo, tope } = await cupoDelDia(q, tenantId);
  return encolarCorreo(q, trabajos, tenantId, { ...c, automatico: true, creadoPor: null }, cupo ? null : textoTope(tope));
}
