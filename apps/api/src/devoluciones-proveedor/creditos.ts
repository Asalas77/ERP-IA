import { BadRequestException, ConflictException } from '@nestjs/common';
import { type AuditoriaService } from '../auditoria/auditoria.service';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { anularContabilizacion } from '../contabilidad/automaticos';
import { redondear3 } from '../stock/movimientos';

/** Cómo una nota de crédito de un proveedor acredita la mercadería que se le devolvió. */

export interface LineaPorAcreditar {
  linea: number;
  productoId: string;
  cantidad: number;
  costo: number;
  /** Lo que ya acreditaron otras notas. */
  acreditada: number;
  costoAcreditado: number;
}

export interface Credito {
  linea: number;
  cantidad: number;
  costo: number;
}

/**
 * De cada producto acredita lo que trae la nota, hasta lo que falta. Si no trae ninguno de los productos devueltos (viene
 * como un solo monto), acredita todo lo que falta. El costo de lo último que falta de una línea es todo lo que le queda: así
 * la cuenta termina en cero aunque se acredite por partes.
 */
export function calcularCreditos(lineas: LineaPorAcreditar[], enNota: Map<string, number>): Credito[] {
  const porMonto = !lineas.some((l) => enNota.has(l.productoId));
  return lineas.flatMap((l) => {
    const falta = redondear3(l.cantidad - l.acreditada);
    const cantidad = porMonto ? falta : Math.min(falta, redondear3(enNota.get(l.productoId) ?? 0));
    if (cantidad <= 0) return [];
    const quedaCosto = l.costo - l.costoAcreditado;
    return [{ linea: l.linea, cantidad, costo: cantidad >= falta ? quedaCosto : Math.min(quedaCosto, Math.round((l.costo * cantidad) / l.cantidad)) }];
  });
}

const ESTADO: Record<string, string> = { acreditada: 'ya está acreditada', cerrada: 'se cerró sin nota de crédito', anulada: 'está anulada' };

/** La devolución que se quiere acreditar, con lo que acreditaría la nota. Falla si no corresponde. */
export async function creditosDeNota(q: Q, d: { notaId: string; devolucionId: string; proveedorId: string; bloquear: boolean }) {
  const devolucion = await exigirPorAcreditar(q, d);
  const lineas = await q<Record<string, any>>(
    `SELECT l.linea, l.producto_id, l.cantidad, l.costo, COALESCE(sum(cr.cantidad), 0) AS acreditada, COALESCE(sum(cr.costo), 0) AS costo_acreditado
       FROM devolucion_proveedor_lineas l
       LEFT JOIN (SELECT x.* FROM devolucion_proveedor_creditos x JOIN compras n ON n.id = x.compra_id WHERE n.estado = 'aceptada' AND n.id <> $2) cr ON cr.devolucion_id = l.devolucion_id AND cr.linea = l.linea
      WHERE l.devolucion_id = $1 GROUP BY l.tenant_id, l.devolucion_id, l.linea ORDER BY l.linea`,
    [d.devolucionId, d.notaId],
  );
  const enNota = await q<{ producto_id: string; cantidad: string }>(
    `SELECT COALESCE(p.pack_de, p.id) AS producto_id, sum(cl.cantidad * cl.factor * COALESCE(p.pack_cantidad, 1)) AS cantidad
       FROM compra_lineas cl JOIN productos p ON p.id = cl.producto_id WHERE cl.compra_id = $1 GROUP BY 1`,
    [d.notaId],
  );
  const pendientes = lineas.map((l): LineaPorAcreditar => ({
    linea: Number(l.linea), productoId: l.producto_id, cantidad: Number(l.cantidad), costo: Number(l.costo), acreditada: Number(l.acreditada), costoAcreditado: Number(l.costo_acreditado),
  }));
  const creditos = calcularCreditos(pendientes, new Map(enNota.map((x) => [x.producto_id, Number(x.cantidad)])));
  if (!creditos.length) throw new ConflictException(`Los productos de esta nota de crédito ya están acreditados en la devolución N° ${devolucion.numero}: acéptala sin unirla`);
  const completa = pendientes.every((l) => redondear3(l.cantidad - l.acreditada - (creditos.find((c) => c.linea === l.linea)?.cantidad ?? 0)) <= 0);
  return { numero: devolucion.numero, creditos, completa };
}

/** Falla si la devolución no es de ese proveedor o ya no espera una nota de crédito. */
export async function exigirPorAcreditar(q: Q, d: { devolucionId: string; proveedorId: string; bloquear?: boolean }): Promise<{ numero: number }> {
  const [f] = await q<{ numero: string; estado: string; proveedor_id: string }>(
    `SELECT numero, estado, proveedor_id FROM devoluciones_proveedor WHERE id = $1${d.bloquear ? ' FOR UPDATE' : ''}`, [d.devolucionId],
  );
  if (!f || f.proveedor_id !== d.proveedorId) throw new BadRequestException('La devolución no existe o es de otro proveedor');
  if (f.estado !== 'emitida') throw new ConflictException(`La devolución N° ${f.numero} ${ESTADO[f.estado] ?? `está ${f.estado}`}: no espera una nota de crédito`);
  return { numero: Number(f.numero) };
}

/** Une una nota de crédito que se está aceptando a su devolución. Va antes de contabilizar la nota. */
export async function acreditarDevolucion(q: Q, s: Sesion, auditoria: AuditoriaService, d: { notaId: string; devolucionId: string; proveedorId: string }): Promise<void> {
  const { numero, creditos, completa } = await creditosDeNota(q, { ...d, bloquear: true });
  await q(`UPDATE compras SET devolucion_proveedor_id = $2 WHERE id = $1`, [d.notaId, d.devolucionId]);
  await q(
    `INSERT INTO devolucion_proveedor_creditos (tenant_id, compra_id, devolucion_id, linea, cantidad, costo)
     SELECT $1, $2, $3, x.linea, x.cantidad, x.costo FROM jsonb_to_recordset($4::jsonb) AS x(linea int, cantidad numeric, costo bigint)`,
    [s.tenantId, d.notaId, d.devolucionId, JSON.stringify(creditos)],
  );
  if (completa) {
    await q(`UPDATE devoluciones_proveedor SET estado = 'acreditada' WHERE id = $1`, [d.devolucionId]);
    await soltarNotasPorRevisar(q, d.devolucionId, d.notaId);
  }
  await auditoria.registrar(q, {
    tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'devolucion_proveedor', entidadId: d.devolucionId, accion: 'acreditar',
    cambios: { numero, notaId: d.notaId, costo: creditos.reduce((t, c) => t + c.costo, 0), completa }, ip: s.ip,
  });
}

/** La devolución dejó de esperar notas: las que se habían registrado para ella y siguen por revisar quedan sin unir. */
export async function soltarNotasPorRevisar(q: Q, devolucionId: string, salvo: string | null = null): Promise<void> {
  await q(`UPDATE compras SET devolucion_proveedor_id = NULL WHERE devolucion_proveedor_id = $1 AND estado = 'por_revisar' AND id IS DISTINCT FROM $2::uuid`, [devolucionId, salvo]);
}

/**
 * Se anuló una nota que acreditaba una devolución: lo suyo vuelve a estar pendiente (sus créditos ya no cuentan) y la
 * devolución espera otra nota. Si se había cerrado por el resto, ese cierre se reversa: se decide de nuevo con el total.
 */
export async function reabrirDevolucion(q: Q, s: Sesion, auditoria: AuditoriaService, d: { devolucionId: string; motivo: string }): Promise<void> {
  const [f] = await q<{ numero: string; estado: string }>(`SELECT numero, estado FROM devoluciones_proveedor WHERE id = $1 FOR UPDATE`, [d.devolucionId]);
  if (!f || f.estado === 'emitida' || f.estado === 'anulada') return;
  await q(`UPDATE devoluciones_proveedor SET estado = 'emitida', cerrada_en = NULL, cerrada_por = NULL, motivo_cierre = NULL WHERE id = $1`, [d.devolucionId]);
  if (f.estado === 'cerrada') {
    await anularContabilizacion(q, s.tenantId, { tipo: 'cierre_devolucion_proveedor', id: d.devolucionId }, { glosa: `Se reabre la devolución N° ${f.numero}: ${d.motivo}`, usuarioId: s.usuarioId });
  }
  await auditoria.registrar(q, {
    tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'devolucion_proveedor', entidadId: d.devolucionId, accion: 'reabrir', cambios: { estadoAnterior: f.estado, motivo: d.motivo }, ip: s.ip,
  });
}
