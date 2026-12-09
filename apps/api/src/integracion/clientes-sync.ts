import type { Rut } from '@erpia/dominio';
import { z } from 'zod';
import { Q } from '../comun/db.service';

/** Texto opcional que distingue "no viene" (undefined: no se toca) de "viene vacío" (null: se borra). */
const opcional = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));

/** Campos de un cliente que llegan desde otro sistema. Los largos son los del SII (ver clientes/clientes.ts). */
export const CamposClienteSchema = z.object({
  razonSocial: z.string().trim().min(2).max(100),
  giro: opcional(40),
  direccion: opcional(70),
  comuna: opcional(20),
  ciudad: opcional(20),
  email: z.string().trim().max(80).email().or(z.literal('')).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
  telefono: opcional(20),
});
export type CamposCliente = z.infer<typeof CamposClienteSchema>;

const COLUMNAS: Record<keyof CamposCliente, string> = {
  razonSocial: 'razon_social', giro: 'giro', direccion: 'direccion', comuna: 'comuna', ciudad: 'ciudad', email: 'email', telefono: 'telefono',
};

/**
 * Crea o actualiza un cliente por RUT. Los campos que no vienen no se tocan. Devuelve la fila anterior (null si es
 * nuevo) y el id.
 */
export async function guardarClientePorRut(
  q: Q,
  tenantId: string,
  rut: Rut,
  d: CamposCliente,
): Promise<{ id: string; antes: Record<string, any> | null }> {
  const [antes] = await q(`SELECT * FROM clientes WHERE rut = $1 FOR UPDATE`, [rut.cuerpo]);
  if (!antes) {
    const [c] = await q<{ id: string }>(
      `INSERT INTO clientes (tenant_id, rut, dv, razon_social, giro, direccion, comuna, ciudad, email, telefono)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [tenantId, rut.cuerpo, rut.dv, d.razonSocial, d.giro ?? null, d.direccion ?? null, d.comuna ?? null, d.ciudad ?? null, d.email ?? null, d.telefono ?? null],
    );
    return { id: c.id, antes: null };
  }
  const presentes = (Object.keys(COLUMNAS) as (keyof CamposCliente)[]).filter((k) => d[k] !== undefined);
  if (presentes.length) {
    await q(
      `UPDATE clientes SET ${presentes.map((k, i) => `${COLUMNAS[k]} = $${i + 2}`).join(', ')}, actualizado_en = now() WHERE id = $1`,
      [antes.id, ...presentes.map((k) => d[k])],
    );
  }
  return { id: antes.id, antes };
}

/** Campos que cambiarían, en la forma de la auditoría: { campo: { antes, despues } }. */
export function cambiosCliente(antes: Record<string, any> | null, d: CamposCliente) {
  const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
  for (const [k, col] of Object.entries(COLUMNAS) as [keyof CamposCliente, string][]) {
    if (d[k] === undefined) continue;
    const previo = antes ? (antes[col] ?? null) : null;
    if (previo !== d[k]) cambios[k] = { antes: previo, despues: d[k] };
  }
  return cambios;
}

/**
 * Guarda el id que tiene el registro en el otro sistema. Si ese id externo estaba asociado a otro registro (por ejemplo,
 * tras fusionar dos altas en paralelo), pasa a este.
 */
export async function guardarIdExterno(q: Q, tenantId: string, recurso: string, recursoId: string, sistema: string, externoId: string) {
  await q(`DELETE FROM ids_externos WHERE recurso = $1 AND sistema = $2 AND externo_id = $3 AND recurso_id <> $4`, [recurso, sistema, externoId, recursoId]);
  await q(
    `INSERT INTO ids_externos (tenant_id, recurso, recurso_id, sistema, externo_id) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, recurso, recurso_id, sistema) DO UPDATE SET externo_id = EXCLUDED.externo_id, actualizado_en = now()`,
    [tenantId, recurso, recursoId, sistema, externoId],
  );
}
