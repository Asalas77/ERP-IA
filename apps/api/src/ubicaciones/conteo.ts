import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuditoriaService } from '../auditoria/auditoria.service';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { bloquearProductos, redondear3 } from '../stock/movimientos';
import { SeriesSchema } from '../stock/series';
import type { StockService } from '../stock/stock.service';

export const ContarSchema = z
  .object({
    /** Lo pone la pantalla: si el conteo se reenvía, no se repite. */
    id: z.string().uuid(),
    lineas: z
      .array(z.object({ productoId: z.string().uuid(), cantidad: z.number().min(0).max(1e9).transform(redondear3), loteId: z.string().uuid().optional(), series: SeriesSchema.optional() }))
      .max(500),
    /** Lo que hay en la ubicación y no se contó queda en cero. */
    completo: z.boolean().default(false),
  })
  .refine((d) => d.completo || d.lineas.length > 0, 'Indica lo que contaste');

export interface Ubicacion {
  id: string;
  sucursal_id: string;
  codigo: string;
  activa: boolean;
  usa: boolean;
}

export async function leerUbicacion(q: Q, id: string): Promise<Ubicacion> {
  const [u] = await q<Ubicacion>(
    `SELECT u.id, u.sucursal_id, u.codigo, u.activa, s.usa_ubicaciones AS usa FROM ubicaciones u JOIN sucursales s ON s.tenant_id = u.tenant_id AND s.id = u.sucursal_id WHERE u.id = $1`,
    [id],
  );
  if (!u) throw new NotFoundException('La ubicación no existe');
  return u;
}

export const exigirUso = (usa: boolean) => {
  if (!usa) throw new ConflictException('La sucursal no tiene activadas las ubicaciones: actívalas en Configuración › Sucursales');
};

/** Registra la operación; si ese id ya se hizo, entrega lo que respondió entonces. */
export async function operacionPrevia(q: Q, s: Sesion, id: string, sucursalId: string, tipo: 'mover' | 'contar'): Promise<Record<string, any> | null> {
  const nueva = await q(
    `INSERT INTO operaciones_ubicacion (tenant_id, id, sucursal_id, tipo, usuario_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, id) DO NOTHING RETURNING id`,
    [s.tenantId, id, sucursalId, tipo, s.usuarioId],
  );
  if (nueva.length) return null;
  const [o] = await q<{ sucursal_id: string; tipo: string; resultado: Record<string, any> }>(`SELECT sucursal_id, tipo, resultado FROM operaciones_ubicacion WHERE id = $1`, [id]);
  if (o.sucursal_id !== sucursalId || o.tipo !== tipo) throw new ConflictException('Ese identificador ya es de otra operación');
  return o.resultado;
}

export const guardarResultado = (q: Q, id: string, resultado: unknown) => q(`UPDATE operaciones_ubicacion SET resultado = $2 WHERE id = $1`, [id, JSON.stringify(resultado)]);

/** Lo que hay en la ubicación, por producto y lote. */
export async function contenidoDe(q: Q, ubicacionId: string): Promise<{ productoId: string; loteId: string | null; cantidad: number }[]> {
  const filas = await q<{ producto_id: string; lote_id: string | null; cantidad: string }>(
    `SELECT producto_id, lote_id, cantidad FROM stock_ubicaciones WHERE ubicacion_id = $1 AND cantidad > 0 ORDER BY producto_id, lote_id`,
    [ubicacionId],
  );
  return filas.map((f) => ({ productoId: f.producto_id, loteId: f.lote_id, cantidad: Number(f.cantidad) }));
}

/**
 * El conteo de una ubicación, en una transacción abierta: cada diferencia es un ajuste del stock con su asiento, tomado de
 * (o dejado en) esa ubicación. `valor` es el costo de todo lo que cambió.
 */
export async function contarEn(q: Q, s: Sesion, stock: StockService, auditoria: AuditoriaService, ubicacionId: string, d: z.infer<typeof ContarSchema>) {
  const u = await leerUbicacion(q, ubicacionId);
  exigirUso(u.usa);
  const previa = await operacionPrevia(q, s, d.id, u.sucursal_id, 'contar');
  if (previa) return { respuesta: previa, valor: null as number | null, esperado: [], ubicacion: u };

  await bloquearProductos(q, [...d.lineas.map((l) => l.productoId), ...(await contenidoDe(q, u.id)).map((c) => c.productoId)]);
  const esperado = await contenidoDe(q, u.id);
  const clave = (p: string, l: string | null) => `${p}|${l ?? ''}`;
  const contado = new Map<string, { productoId: string; loteId: string | null; cantidad: number; series?: string[] }>();
  for (const l of d.lineas) {
    const k = clave(l.productoId, l.loteId ?? null);
    if (contado.has(k)) throw new BadRequestException('Hay un producto repetido en el conteo');
    contado.set(k, { productoId: l.productoId, loteId: l.loteId ?? null, cantidad: l.cantidad, series: l.series });
  }
  if (d.completo) {
    for (const c of esperado) if (!contado.has(clave(c.productoId, c.loteId))) contado.set(clave(c.productoId, c.loteId), { ...c, cantidad: 0 });
  }
  const productos = new Map(
    (await q<{ id: string; nombre: string; tipo: string; control_series: boolean }>(`SELECT id, nombre, tipo, control_series FROM productos WHERE id = ANY($1::uuid[])`, [
      [...contado.values()].map((c) => c.productoId),
    ])).map((p) => [p.id, p]),
  );
  const hay = new Map(esperado.map((c) => [clave(c.productoId, c.loteId), c.cantidad]));
  const lineas = [...contado].map(([k, c]) => {
    const p = productos.get(c.productoId);
    if (!p) throw new NotFoundException('El producto no existe');
    if (p.tipo === 'pack' || p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} no se cuenta en una ubicación: cuenta el producto base`);
    return { ...c, nombre: p.nombre, conSeries: p.control_series, diferencia: redondear3(c.cantidad - (hay.get(k) ?? 0)) };
  });
  // Primero lo que falta: así queda lugar para lo que sobra.
  lineas.sort((a, b) => a.diferencia - b.diferencia);

  let valor = 0;
  const ajustes: { productoId: string; loteId: string | null; diferencia: number }[] = [];
  for (const l of lineas) {
    if (l.diferencia !== 0) {
      let bajas: string[] | undefined;
      if (l.conSeries && l.diferencia < 0 && l.series) {
        const aqui = await q<{ numero: string }>(`SELECT numero FROM series WHERE producto_id = $1 AND ubicacion_id = $2 AND estado = 'disponible' ORDER BY numero`, [l.productoId, u.id]);
        bajas = aqui.map((x) => x.numero).filter((n) => !l.series!.includes(n)).slice(0, Math.floor(-l.diferencia));
      }
      const r = await stock.moverEn(q, s, {
        productoId: l.productoId, sucursalId: u.sucursal_id, tipo: 'ajuste', cantidad: l.diferencia, motivo: `Toma de inventario en ${u.codigo}`, ubicacionId: u.id,
        lotes: l.loteId ? [{ loteId: l.loteId, cantidad: Math.abs(l.diferencia) }] : undefined, series: bajas,
      });
      valor += r.valor ?? 0;
      ajustes.push({ productoId: l.productoId, loteId: l.loteId, diferencia: l.diferencia });
    }
    if (l.series) await seriesEnUbicacion(q, u, l.productoId, l.series);
  }
  const respuesta = { sinCambios: ajustes.length === 0, ajustes };
  await guardarResultado(q, d.id, respuesta);
  await auditoria.registrar(q, {
    tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ubicacion', entidadId: u.id, accion: 'contar', cambios: { codigo: u.codigo, completo: d.completo, ajustes }, ip: s.ip,
  });
  return { respuesta, valor: ajustes.length ? valor : null, esperado, ubicacion: u, motivo: 'conteo' };
}

/** Los números encontrados quedan en la ubicación; los demás del producto que figuraban ahí, sin ubicar. */
async function seriesEnUbicacion(q: Q, u: Ubicacion, productoId: string, numeros: string[]) {
  await q(`UPDATE series SET ubicacion_id = NULL WHERE producto_id = $1 AND ubicacion_id = $2 AND numero <> ALL($3::text[])`, [productoId, u.id, numeros]);
  const puestas = await q<{ numero: string }>(
    `UPDATE series SET ubicacion_id = $3 WHERE producto_id = $1 AND sucursal_id = $4 AND numero = ANY($2::text[]) AND estado = 'disponible' RETURNING numero`,
    [productoId, numeros, u.id, u.sucursal_id],
  );
  const falta = numeros.find((n) => !puestas.some((x) => x.numero === n));
  if (falta) throw new BadRequestException(`La serie ${falta} no está disponible en esta sucursal`);
}
