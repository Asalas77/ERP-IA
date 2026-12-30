import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import {
  buscarCiclo, consumoPorUnidad, costoReceta, MAX_NIVELES, margen, niveles, porcentaje, precioNeto, RecetaGrafo, redondear2, redondear6,
} from './calculo';
import { cargarCosteo, costoActual, Costeo, grafoDe } from './datos';
import { tasaIva } from '../impuestos/parametros';
import { exigirVersion, resumenDe } from '../comun/version';

const Cantidad = z.number().positive().max(1_000_000);

export const ListarRecetasSchema = z.object({
  modo: z.enum(['venta', 'produccion']).optional(),
  buscar: z.string().trim().max(80).optional(),
});

export const GuardarRecetaSchema = z.object({
  modo: z.enum(['venta', 'produccion']),
  rendimiento: Cantidad,
  insumos: z
    .array(z.object({ productoId: z.string().uuid(), cantidad: Cantidad, mermaPct: z.number().min(0).max(99).default(0) }))
    .min(1, 'Indica al menos un insumo')
    .max(60),
  nota: z.string().trim().max(500).optional(),
});

export const GuardarModificadorInsumosSchema = z.object({
  insumos: z
    .array(z.object({ productoId: z.string().uuid(), cantidad: z.number().min(-1_000_000).max(1_000_000).refine((c) => c !== 0, 'La cantidad no puede ser cero') }))
    .max(20),
});

export interface ProductoCorto {
  id: string;
  sku: string;
  nombre: string;
  unidad: string;
  tipo: string;
}

interface FilaProducto extends ProductoCorto {
  precio: string;
  exento: boolean;
  activo: boolean;
  costo_promedio: string;
  categoria_id: string | null;
  categoria: string | null;
  stock: string;
}

const corto = (p: ProductoCorto): ProductoCorto => ({ id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad, tipo: p.tipo });
const quitarTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const iso = (f: Date | string | null) => (f ? new Date(f).toISOString() : null);

/** Productos con su categoría y su stock total en la empresa. */
async function productos(q: Q, ids: string[]): Promise<Map<string, FilaProducto>> {
  if (!ids.length) return new Map();
  const filas = await q<FilaProducto>(
    `SELECT p.id, p.sku, p.nombre, p.unidad, p.tipo, p.precio, p.exento, p.activo, p.costo_promedio, p.categoria_id, c.nombre AS categoria,
            COALESCE((SELECT sum(st.cantidad) FROM stock st WHERE st.producto_id = CASE WHEN p.tipo = 'pack' THEN p.pack_de ELSE p.id END), 0) AS stock
       FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(filas.map((p) => [p.id, p]));
}

/** Margen estándar y actual de una receta de venta (null en producción). */
function margenes(modo: string, neto: number, costoEstandar: number, actual: number) {
  if (modo !== 'venta') return { margenEstandar: null, margenEstandarPct: null, margenActual: null, margenActualPct: null };
  const e = margen(neto, costoEstandar);
  const a = margen(neto, actual);
  return { margenEstandar: e.margen, margenEstandarPct: e.margenPct, margenActual: a.margen, margenActualPct: a.margenPct };
}

/**
 * Recetas del hito C8.2: una vigente por producto con su historial de versiones, costo estándar congelado contra el de
 * hoy (recursivo con las subrecetas), dónde se usa cada insumo y los insumos que agregan o quitan los modificadores.
 */
@Injectable()
export class RecetasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarRecetasSchema>) {
    const termino = f.buscar || null;
    const patrones = termino ? quitarTildes(termino).split(/\s+/).filter(Boolean).map((p) => `%${p}%`) : null;
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{
        id: string; producto_id: string; modo: 'venta' | 'produccion'; version: number; rendimiento: string; costo_estandar: string; costo_calculado_en: Date;
        insumos: number;
      }>(
        `SELECT r.id, r.producto_id, r.modo, r.version, r.rendimiento, r.costo_estandar, r.costo_calculado_en,
                (SELECT count(*)::int FROM receta_insumos i WHERE i.receta_id = r.id) AS insumos
           FROM recetas r JOIN productos p ON p.id = r.producto_id
          WHERE r.vigente AND ($1::text IS NULL OR r.modo = $1)
            AND ($2::text[] IS NULL OR translate(lower(p.nombre), 'áéíóúüñ', 'aeiouun') LIKE ALL($2::text[]) OR lower(p.sku) = lower($3))
          ORDER BY lower(p.nombre), p.sku`,
        [f.modo ?? null, patrones, termino],
      );
      if (!filas.length) return [];
      const costeo = await cargarCosteo(q);
      const iva = await tasaIva(q);
      const info = await productos(q, filas.map((r) => r.producto_id));
      return filas.map((r) => {
        const p = info.get(r.producto_id)!;
        const estandar = Number(r.costo_estandar);
        const actual = costoActual(costeo, r.producto_id);
        const neto = precioNeto(Number(p.precio), p.exento, iva);
        return {
          id: r.id,
          producto: { ...corto(p), categoria: p.categoria_id ? { id: p.categoria_id, nombre: p.categoria! } : null, activo: p.activo },
          modo: r.modo, version: Number(r.version), rendimiento: Number(r.rendimiento), costoEstandar: redondear2(estandar), costoActual: redondear2(actual),
          variacionPct: porcentaje(actual - estandar, estandar), insumos: r.insumos, costoCalculadoEn: iso(r.costo_calculado_en)!, precio: Number(p.precio),
          precioNeto: r.modo === 'venta' ? neto : null, ...margenes(r.modo, neto, estandar, actual),
        };
      });
    });
  }

  obtener(s: Sesion, productoId: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, productoId));
  }

  private async detalle(q: Q, productoId: string) {
    const costeo = await cargarCosteo(q, [productoId]);
    const versiones = await q<{
      id: string; version: number; modo: 'venta' | 'produccion'; rendimiento: string; costo_estandar: string; vigente: boolean; nota: string | null; creado_por: string;
      creado_en: Date; desactivada_en: Date | null; costo_calculado_en: Date; insumos: { productoId: string; cantidad: number; mermaPct: number; costoUnitario: number }[];
    }>(
      `SELECT r.id, r.version, r.modo, r.rendimiento, r.costo_estandar, r.vigente, r.nota, u.nombre AS creado_por, r.creado_en, r.desactivada_en, r.costo_calculado_en,
              COALESCE((SELECT json_agg(json_build_object('productoId', i.producto_id, 'cantidad', i.cantidad, 'mermaPct', i.merma_pct, 'costoUnitario', i.costo_unitario)
                                 ORDER BY i.linea) FROM receta_insumos i WHERE i.receta_id = r.id), '[]') AS insumos
         FROM recetas r JOIN usuarios u ON u.id = r.creado_por WHERE r.producto_id = $1 ORDER BY r.version DESC`,
      [productoId],
    );
    const ids = new Set([productoId, ...versiones.flatMap((v) => v.insumos.map((i) => i.productoId))]);
    for (const r of costeo.recetas.values()) for (const i of r.insumos) ids.add(i.productoId);
    const info = await productos(q, [...ids]);
    const p = info.get(productoId);
    if (!p) throw new NotFoundException('El producto no existe');
    const iva = await tasaIva(q);

    const vigente = costeo.recetas.get(productoId);
    const filaVigente = versiones.find((v) => v.vigente);
    let receta = null;
    if (vigente && filaVigente) {
      const { costo: actual, lineas } = costoReceta(vigente, costeo);
      const estandar = vigente.costoEstandar;
      receta = {
        id: vigente.id, version: vigente.version, modo: vigente.modo, rendimiento: vigente.rendimiento, costoEstandar: redondear2(estandar),
        costoActual: redondear2(actual), variacionPct: porcentaje(actual - estandar, estandar), costoCalculadoEn: iso(filaVigente.costo_calculado_en)!,
        nota: filaVigente.nota, creadoPor: filaVigente.creado_por, creadoEn: iso(filaVigente.creado_en)!,
        insumos: lineas.map((l, i) => {
          const ip = info.get(l.productoId)!;
          return {
            linea: i + 1, producto: corto(ip), cantidad: l.cantidad, mermaPct: l.mermaPct, consumoPorUnidad: redondear6(l.consumoPorUnidad),
            costoUnitario: redondear2(l.costoUnitario), origenCosto: l.origen, costoUnitarioEstandar: redondear2(vigente.insumos[i].costoUnitario),
            costoLinea: redondear2(l.costoLinea), pctCosto: porcentaje(l.costoLinea, actual), esElaborado: costeo.produccion.has(l.productoId), stock: Number(ip.stock),
          };
        }),
        ...margenes(vigente.modo, precioNeto(Number(p.precio), p.exento, iva), estandar, actual),
      };
    }
    return {
      producto: {
        ...corto(p), categoria: p.categoria_id ? { id: p.categoria_id, nombre: p.categoria! } : null, precio: Number(p.precio), precioNeto: precioNeto(Number(p.precio), p.exento, iva),
        exento: p.exento, costoPromedio: redondear2(Number(p.costo_promedio)), stock: Number(p.stock),
      },
      receta,
      versiones: versiones.map((v) => ({
        id: v.id, version: Number(v.version), modo: v.modo, rendimiento: Number(v.rendimiento), costoEstandar: redondear2(Number(v.costo_estandar)), vigente: v.vigente,
        nota: v.nota, creadoPor: v.creado_por, creadoEn: iso(v.creado_en)!, desactivadaEn: iso(v.desactivada_en),
        insumos: v.insumos.map((i) => ({
          producto: corto(info.get(i.productoId)!), cantidad: Number(i.cantidad), mermaPct: Number(i.mermaPct), costoUnitarioEstandar: redondear2(Number(i.costoUnitario)),
        })),
      })),
      arbol: vigente ? this.arbol(vigente, costeo, info, [productoId]) : [],
      /** Cada guardado crea una receta nueva: basta saber cuál está vigente. Recalcular sus costos no cuenta. */
      version: resumenDe(vigente?.id ?? 'sin receta'),
    };
  }

  /** Árbol de subrecetas: los insumos elaborados traen los insumos de su receta de producción. */
  private arbol(receta: RecetaGrafo, costeo: Costeo, info: Map<string, FilaProducto>, camino: string[]): unknown[] {
    return costoReceta(receta, costeo, camino).lineas.map((l) => {
      const sub = costeo.produccion.get(l.productoId);
      const hijos = sub && !camino.includes(l.productoId) && camino.length < MAX_NIVELES ? this.arbol(sub, costeo, info, [...camino, l.productoId]) : [];
      return {
        producto: corto(info.get(l.productoId)!), consumoPorUnidad: redondear6(l.consumoPorUnidad), costoUnitario: redondear2(l.costoUnitario),
        costoLinea: redondear2(l.costoLinea), hijos,
      };
    });
  }

  /** Crea una versión nueva de la receta (la anterior queda en el historial) y congela su costo estándar con los costos de hoy. */
  guardar(s: Sesion, productoId: string, d: z.infer<typeof GuardarRecetaSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ nombre: string; tipo: string }>(`SELECT nombre, tipo FROM productos WHERE id = $1 FOR UPDATE`, [productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      await exigirVersion(q, { leida: version, entidad: 'receta', id: productoId, actual: () => this.detalle(q, productoId) });
      if (p.tipo === 'pack' || p.tipo === 'servicio') {
        throw new BadRequestException(`${p.nombre} es un ${p.tipo}: solo los productos simples o pesables tienen receta`);
      }
      const ids = d.insumos.map((i) => i.productoId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay un insumo repetido: junta sus cantidades en una línea');
      if (ids.includes(productoId)) throw new BadRequestException(`${p.nombre} no puede ser insumo de su propia receta`);
      const costeo = await cargarCosteo(q, ids);
      const insumos = await productos(q, ids);
      for (const id of ids) {
        const i = insumos.get(id);
        if (!i) throw new BadRequestException('Uno de los insumos no existe');
        if (i.tipo === 'servicio') throw new BadRequestException(`${i.nombre} es un servicio: no puede ser insumo`);
        if (costeo.recetas.get(id)?.modo === 'venta') throw new BadRequestException(`${i.nombre} tiene receta de venta (se arma al venderlo): no puede ser insumo`);
      }
      if (d.modo === 'venta') {
        const [padre] = await q<{ nombre: string }>(
          `SELECT p.nombre FROM receta_insumos i JOIN recetas r ON r.id = i.receta_id JOIN productos p ON p.id = r.producto_id
            WHERE i.producto_id = $1 AND r.vigente LIMIT 1`,
          [productoId],
        );
        if (padre) throw new BadRequestException(`${p.nombre} es insumo de ${padre.nombre}: un producto que se usa como insumo tiene receta de producción, no de venta`);
      }
      const grafo = grafoDe(costeo);
      const ciclo = buscarCiclo(productoId, ids, grafo);
      if (ciclo) {
        const nombres = await productos(q, [...new Set(ciclo)]);
        throw new BadRequestException(`La receta forma un ciclo: ${ciclo.map((id) => nombres.get(id)?.nombre ?? id).join(' → ')}`);
      }
      grafo.set(productoId, ids);
      if (Math.max(0, ...niveles(grafo).values()) > MAX_NIVELES) throw new BadRequestException(`Las subrecetas pueden tener hasta ${MAX_NIVELES} niveles`);

      const nueva: RecetaGrafo = { productoId, rendimiento: d.rendimiento, insumos: d.insumos };
      const { costo, lineas } = costoReceta(nueva, costeo);
      const [anterior] = await q<{ id: string; version: number; costo_estandar: string }>(
        `UPDATE recetas SET vigente = false, desactivada_en = now() WHERE producto_id = $1 AND vigente RETURNING id, version, costo_estandar`,
        [productoId],
      );
      const [{ version: siguiente }] = await q<{ version: number }>(`SELECT COALESCE(max(version), 0) + 1 AS version FROM recetas WHERE producto_id = $1`, [productoId]);
      const [r] = await q<{ id: string }>(
        `INSERT INTO recetas (tenant_id, producto_id, version, modo, rendimiento, costo_estandar, nota, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.tenantId, productoId, siguiente, d.modo, d.rendimiento, Math.round(costo * 10_000) / 10_000, d.nota ?? null, s.usuarioId],
      );
      await q(
        `INSERT INTO receta_insumos (tenant_id, receta_id, linea, producto_id, cantidad, merma_pct, costo_unitario)
         SELECT $1, $2, x.linea, x.producto_id, x.cantidad, x.merma, x.costo FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, cantidad numeric, merma numeric, costo numeric)`,
        [
          s.tenantId, r.id,
          JSON.stringify(lineas.map((l, i) => ({ linea: i + 1, producto_id: l.productoId, cantidad: l.cantidad, merma: l.mermaPct, costo: Math.round(l.costoUnitario * 10_000) / 10_000 }))),
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'receta', entidadId: r.id, accion: anterior ? 'nueva_version' : 'crear',
        cambios: {
          productoId, version: Number(siguiente), modo: d.modo, rendimiento: d.rendimiento, insumos: d.insumos, costoEstandar: redondear2(costo),
          ...(anterior ? { versionAnterior: Number(anterior.version), costoEstandarAnterior: redondear2(Number(anterior.costo_estandar)) } : {}),
        },
        ip: s.ip,
      });
      return this.detalle(q, productoId);
    });
  }

  /** Desactiva la receta vigente: el producto vuelve a funcionar como antes (si se vende, descuenta su propio stock). */
  desactivar(s: Sesion, productoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [r] = await q<{ id: string; version: number }>(
        `UPDATE recetas SET vigente = false, desactivada_en = now() WHERE producto_id = $1 AND vigente RETURNING id, version`,
        [productoId],
      );
      if (!r) throw new NotFoundException('El producto no tiene una receta vigente');
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'receta', entidadId: r.id, accion: 'desactivar', cambios: { productoId, version: Number(r.version) }, ip: s.ip,
      });
    });
  }

  /** Congela el costo estándar de todas las recetas vigentes con los costos de hoy. */
  recalcular(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const costeo = await cargarCosteo(q);
      const info = await productos(q, [...costeo.recetas.keys()]);
      const recetas = [];
      for (const r of costeo.recetas.values()) {
        const { costo, lineas } = costoReceta(r, costeo);
        const nuevo = Math.round(costo * 10_000) / 10_000;
        await q(`UPDATE recetas SET costo_estandar = $2, costo_calculado_en = now() WHERE id = $1`, [r.id, nuevo]);
        for (const [i, l] of lineas.entries()) {
          await q(`UPDATE receta_insumos SET costo_unitario = $3 WHERE receta_id = $1 AND linea = $2`, [r.id, r.insumos[i].linea, Math.round(l.costoUnitario * 10_000) / 10_000]);
        }
        recetas.push({
          recetaId: r.id, producto: corto(info.get(r.productoId)!), modo: r.modo, version: r.version, anterior: redondear2(r.costoEstandar), nuevo: redondear2(nuevo),
          variacion: redondear2(nuevo - r.costoEstandar), variacionPct: porcentaje(nuevo - r.costoEstandar, r.costoEstandar),
        });
      }
      recetas.sort((a, b) => Math.abs(b.variacionPct ?? 0) - Math.abs(a.variacionPct ?? 0) || a.producto.nombre.localeCompare(b.producto.nombre, 'es'));
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'receta', accion: 'recalcular', cambios: { recetas: recetas.length, conVariacion: recetas.filter((r) => r.variacion !== 0).length }, ip: s.ip,
      });
      return { actualizadas: recetas.length, recetas };
    });
  }

  /** Recetas vigentes que usan el producto como insumo. */
  dondeSeUsa(s: Sesion, productoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<ProductoCorto & { receta_id: string; modo: 'venta' | 'produccion'; version: number; rendimiento: string; cantidad: string; merma_pct: string }>(
        `SELECT r.id AS receta_id, r.modo, r.version, r.rendimiento, i.cantidad, i.merma_pct, p.id, p.sku, p.nombre, p.unidad, p.tipo
           FROM receta_insumos i JOIN recetas r ON r.id = i.receta_id JOIN productos p ON p.id = r.producto_id
          WHERE i.producto_id = $1 AND r.vigente ORDER BY lower(p.nombre)`,
        [productoId],
      );
      return filas.map((f) => ({
        recetaId: f.receta_id, producto: corto(f), modo: f.modo, version: Number(f.version), cantidad: Number(f.cantidad), mermaPct: Number(f.merma_pct),
        consumoPorUnidad: redondear6(consumoPorUnidad(Number(f.cantidad), Number(f.merma_pct), Number(f.rendimiento))),
      }));
    });
  }

  /* ------------------------------------------------------------------ modificadores con insumos */

  modificadores(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.modificadoresEn(q));
  }

  private async modificadoresEn(q: Q, id?: string) {
    const filas = await q<{ id: string; nombre: string; grupo_id: string; grupo: string; insumos: { cantidad: number; producto: ProductoCorto }[] }>(
      `SELECT m.id, m.nombre, g.id AS grupo_id, g.nombre AS grupo,
              COALESCE((SELECT json_agg(json_build_object('cantidad', mi.cantidad,
                                                          'producto', json_build_object('id', p.id, 'sku', p.sku, 'nombre', p.nombre, 'unidad', p.unidad, 'tipo', p.tipo))
                                        ORDER BY lower(p.nombre))
                          FROM modificador_insumos mi JOIN productos p ON p.id = mi.producto_id WHERE mi.modificador_id = m.id), '[]') AS insumos
         FROM modificadores m JOIN grupos_modificadores g ON g.id = m.grupo_id
        WHERE ($1::uuid IS NULL AND m.activo AND g.activo) OR m.id = $1::uuid
        ORDER BY lower(g.nombre), m.orden, lower(m.nombre)`,
      [id ?? null],
    );
    return filas.map((m) => ({
      id: m.id, nombre: m.nombre, grupo: { id: m.grupo_id, nombre: m.grupo }, insumos: m.insumos.map((i) => ({ producto: i.producto, cantidad: Number(i.cantidad) })),
    }));
  }

  /** Reemplaza los insumos que agrega (cantidad > 0) o quita (cantidad < 0) un modificador por unidad vendida. */
  guardarModificador(s: Sesion, modificadorId: string, d: z.infer<typeof GuardarModificadorInsumosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [m] = await q(`SELECT 1 FROM modificadores WHERE id = $1`, [modificadorId]);
      if (!m) throw new NotFoundException('El modificador no existe');
      const ids = d.insumos.map((i) => i.productoId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay un insumo repetido');
      const info = await productos(q, ids);
      const costeo = ids.length ? await cargarCosteo(q, ids) : null;
      for (const id of ids) {
        const p = info.get(id);
        if (!p) throw new BadRequestException('Uno de los insumos no existe');
        if (p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} es un servicio: no puede ser insumo`);
        if (costeo?.recetas.get(id)?.modo === 'venta') throw new BadRequestException(`${p.nombre} tiene receta de venta: no puede ser insumo`);
      }
      await q(`DELETE FROM modificador_insumos WHERE modificador_id = $1`, [modificadorId]);
      for (const i of d.insumos) {
        await q(`INSERT INTO modificador_insumos (tenant_id, modificador_id, producto_id, cantidad) VALUES ($1,$2,$3,$4)`, [s.tenantId, modificadorId, i.productoId, i.cantidad]);
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'modificador', entidadId: modificadorId, accion: 'insumos', cambios: { insumos: d.insumos }, ip: s.ip,
      });
      const [resultado] = await this.modificadoresEn(q, modificadorId);
      return resultado;
    });
  }
}
