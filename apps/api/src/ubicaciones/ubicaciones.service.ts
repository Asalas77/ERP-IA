import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { claveDe, conControl, type Solicitud } from '../aprobaciones/control';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { parcial } from '../comun/parcial';
import { pesos } from '../comun/pesos';
import { Permiso, tienePermiso } from '../permisos/catalogo';
import { bloquearProductos, redondear3 } from '../stock/movimientos';
import { SeriesSchema } from '../stock/series';
import { StockService } from '../stock/stock.service';
import { anotarUbicaciones, existenciasPorLote, filasUbicadas, ordenDeSalida, Parte } from '../stock/ubicaciones';
import { ContarSchema, contarEn, exigirUso, guardarResultado, leerUbicacion, operacionPrevia } from './conteo';
import { codigosDeRango } from './rango';

const Tipo = z.enum(['venta', 'reserva', 'recepcion', 'danado']);
const Codigo = z.string().trim().toUpperCase().min(1, 'Escribe el código').max(20);
const texto = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const Cantidad = z.number().min(0.001, 'Debe ser mayor que cero').max(1e9).transform(redondear3);
const Tope = z.number().min(0).max(1e9).transform(redondear3).nullish();

export const UbicacionSchema = z.object({
  sucursalId: z.string().uuid(),
  codigo: Codigo,
  zona: texto(40),
  descripcion: texto(120),
  orden: z.number().int().min(0).max(1e6).default(0),
  tipo: Tipo.default('venta'),
});
export const ActualizarUbicacionSchema = parcial(UbicacionSchema.omit({ sucursalId: true })).extend({ activa: z.boolean().optional() });
export const RangoSchema = z.object({ sucursalId: z.string().uuid(), desde: Codigo, hasta: Codigo, zona: texto(40), tipo: Tipo, soloVer: z.boolean().default(false) });
export const DesdeTextosSchema = z.object({ sucursalId: z.string().uuid(), soloVer: z.boolean().default(false) });
export const ListarUbicacionesSchema = z.object({
  sucursalId: z.string().uuid().optional(),
  buscar: z.string().trim().max(60).optional(),
  zona: z.string().trim().max(40).optional(),
  tipo: Tipo.optional(),
  limite: z.coerce.number().int().min(1).max(2000).default(100),
  desde: z.coerce.number().int().min(0).default(0),
});
export const HabitualSchema = z.object({ ubicacionId: z.string().uuid().nullable(), minimo: Tope, maximo: Tope });
export const MoverSchema = z.object({
  /** Lo pone la pantalla: si se reenvía, no se mueve de nuevo. */
  id: z.string().uuid(),
  sucursalId: z.string().uuid(),
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(),
        /** null: sin ubicar. */
        desdeId: z.string().uuid().nullable(),
        haciaId: z.string().uuid().nullable(),
        cantidad: Cantidad,
        loteId: z.string().uuid().optional(),
        series: SeriesSchema.optional(),
      }),
    )
    .min(1)
    .max(300),
});
export const SucursalConsultaSchema = z.object({ sucursalId: z.string().uuid() });
export const EtiquetasSchema = z.object({ ids: z.string().min(1).max(80_000).transform((v) => v.split(',')).pipe(z.array(z.string().uuid()).max(2000)) });

const VER: Permiso[] = ['stock.ajustar', 'stock.trasladar', 'ventas.crear'];

@Injectable()
export class UbicacionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly stock: StockService,
  ) {}

  /** Cualquiera de los tres permisos deja ver. */
  private ver<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    if (!VER.some((p) => tienePermiso(s, p))) throw new ForbiddenException(`No tienes permiso para esto (${VER.join(' o ')})`);
    return this.db.tx(s.tenantId, fn);
  }

  listar(s: Sesion, f: z.infer<typeof ListarUbicacionesSchema>) {
    return this.ver(s, async (q) => {
      const desde = `FROM ubicaciones u
        WHERE ($1::uuid IS NULL OR u.sucursal_id = $1) AND ($2::text IS NULL OR u.codigo ILIKE '%' || $2 || '%' OR u.descripcion ILIKE '%' || $2 || '%')
          AND ($3::text IS NULL OR u.zona = $3) AND ($4::text IS NULL OR u.tipo = $4)`;
      const params = [f.sucursalId ?? null, f.buscar || null, f.zona || null, f.tipo ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${desde}`, params);
      const filas = await q<Record<string, any>>(
        `SELECT u.*, (SELECT count(DISTINCT x.producto_id)::int FROM stock_ubicaciones x WHERE x.ubicacion_id = u.id AND x.cantidad > 0) AS productos,
                (SELECT COALESCE(sum(x.cantidad), 0) FROM stock_ubicaciones x WHERE x.ubicacion_id = u.id) AS unidades
           ${desde} ORDER BY u.zona NULLS LAST, u.orden, u.codigo LIMIT $5 OFFSET $6`,
        [...params, f.limite, f.desde],
      );
      return { datos: filas.map(aUbicacion), total };
    });
  }

  crear(s: Sesion, d: z.infer<typeof UbicacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.sucursal(q, d.sucursalId);
      const [fila] = await q<Record<string, any>>(
        `INSERT INTO ubicaciones (tenant_id, sucursal_id, codigo, zona, descripcion, orden, tipo) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (tenant_id, sucursal_id, codigo) DO NOTHING RETURNING *`,
        [s.tenantId, d.sucursalId, d.codigo, d.zona, d.descripcion, d.orden, d.tipo],
      );
      if (!fila) throw new ConflictException(`Ya existe la ubicación ${d.codigo} en esa sucursal`);
      await this.auditar(q, s, fila.id, 'crear', { ...d });
      return aUbicacion(fila);
    });
  }

  /** Con `soloVer` muestra lo que se crearía. Las que ya existen se dejan como están. */
  rango(s: Sesion, d: z.infer<typeof RangoSchema>) {
    const codigos = codigosDeRango(d.desde, d.hasta);
    return this.db.tx(s.tenantId, async (q) => {
      await this.sucursal(q, d.sucursalId);
      const existentes = new Set(
        (await q<{ codigo: string }>(`SELECT codigo FROM ubicaciones WHERE sucursal_id = $1 AND codigo = ANY($2::text[])`, [d.sucursalId, codigos])).map((x) => x.codigo),
      );
      const nuevas = codigos.filter((c) => !existentes.has(c));
      if (!d.soloVer && nuevas.length) {
        await q(
          `INSERT INTO ubicaciones (tenant_id, sucursal_id, codigo, zona, tipo, orden)
           SELECT $1, $2, x.codigo, $3, $4, x.n FROM unnest($5::text[], $6::int[]) AS x(codigo, n) ON CONFLICT (tenant_id, sucursal_id, codigo) DO NOTHING`,
          [s.tenantId, d.sucursalId, d.zona, d.tipo, nuevas, nuevas.map((c) => codigos.indexOf(c) + 1)],
        );
        await this.auditar(q, s, d.sucursalId, 'crear_rango', { desde: d.desde, hasta: d.hasta, creadas: nuevas.length });
      }
      return { total: codigos.length, creadas: d.soloVer ? 0 : nuevas.length, existentes: existentes.size, codigos };
    });
  }

  /** Crea ubicaciones desde el texto «ubicación» de las fichas y las deja como habituales. */
  desdeTextos(s: Sesion, d: z.infer<typeof DesdeTextosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.sucursal(q, d.sucursalId);
      const productos = await q<{ id: string; codigo: string }>(
        `SELECT id, upper(trim(ubicacion)) AS codigo FROM productos WHERE activo AND tipo IN ('simple', 'pesable') AND length(trim(ubicacion)) BETWEEN 1 AND 20 ORDER BY codigo`,
      );
      const codigos = [...new Set(productos.map((p) => p.codigo))];
      if (!d.soloVer && codigos.length) {
        await q(
          `INSERT INTO ubicaciones (tenant_id, sucursal_id, codigo) SELECT $1, $2, x FROM unnest($3::text[]) AS x ON CONFLICT (tenant_id, sucursal_id, codigo) DO NOTHING`,
          [s.tenantId, d.sucursalId, codigos],
        );
        await q(
          `INSERT INTO producto_ubicaciones (tenant_id, producto_id, sucursal_id, ubicacion_id)
           SELECT $1, x.id, $2, u.id FROM jsonb_to_recordset($3::jsonb) AS x(id uuid, codigo text) JOIN ubicaciones u ON u.sucursal_id = $2 AND u.codigo = x.codigo
           ON CONFLICT (tenant_id, producto_id, sucursal_id) DO NOTHING`,
          [s.tenantId, d.sucursalId, JSON.stringify(productos)],
        );
        await this.auditar(q, s, d.sucursalId, 'crear_desde_textos', { ubicaciones: codigos.length, productos: productos.length });
      }
      return { codigos, productos: productos.length };
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarUbicacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<Record<string, any>>(`SELECT * FROM ubicaciones WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La ubicación no existe');
      if (d.activa === false && antes.activa) {
        const [hay] = await q(`SELECT 1 FROM stock_ubicaciones WHERE ubicacion_id = $1 AND cantidad > 0 LIMIT 1`, [id]);
        if (hay) throw new ConflictException(`${antes.codigo} tiene mercadería: muévela antes de desactivarla`);
      }
      if (d.codigo && d.codigo !== antes.codigo) {
        const [otra] = await q(`SELECT 1 FROM ubicaciones WHERE sucursal_id = $1 AND codigo = $2`, [antes.sucursal_id, d.codigo]);
        if (otra) throw new ConflictException(`Ya existe la ubicación ${d.codigo} en esa sucursal`);
      }
      const columnas = Object.entries({ codigo: d.codigo, zona: d.zona, descripcion: d.descripcion, orden: d.orden, tipo: d.tipo, activa: d.activa }).filter(([, v]) => v !== undefined);
      if (!columnas.length) return aUbicacion(antes);
      const [despues] = await q<Record<string, any>>(
        `UPDATE ubicaciones SET ${columnas.map(([c], i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [id, ...columnas.map(([, v]) => v)],
      );
      await this.auditar(q, s, id, 'editar', Object.fromEntries(columnas));
      return aUbicacion(despues);
    });
  }

  obtener(s: Sesion, id: string) {
    return this.ver(s, async (q) => {
      const [u] = await q<Record<string, any>>(`SELECT * FROM ubicaciones WHERE id = $1`, [id]);
      if (!u) throw new NotFoundException('La ubicación no existe');
      const contenido = await q<Record<string, any>>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, x.lote_id, l.codigo AS lote, l.vencimiento::text AS vencimiento, x.cantidad, COALESCE(pu.ubicacion_id = x.ubicacion_id, false) AS habitual
           FROM stock_ubicaciones x JOIN productos p ON p.id = x.producto_id LEFT JOIN lotes l ON l.id = x.lote_id
           LEFT JOIN producto_ubicaciones pu ON pu.producto_id = x.producto_id AND pu.sucursal_id = x.sucursal_id
          WHERE x.ubicacion_id = $1 AND x.cantidad > 0 ORDER BY p.nombre, l.vencimiento NULLS LAST`,
        [id],
      );
      const movimientos = await q<Record<string, any>>(
        `SELECT m.id, m.cantidad, m.tipo, COALESCE(m.motivo, k.motivo) AS motivo, k.tipo AS tipo_stock, m.creado_en, p.id AS producto_id, p.nombre AS producto, l.codigo AS lote, us.nombre AS usuario
           FROM movimientos_ubicacion m JOIN productos p ON p.id = m.producto_id LEFT JOIN lotes l ON l.id = m.lote_id
           LEFT JOIN movimientos_stock k ON k.id = m.movimiento_id LEFT JOIN usuarios us ON us.id = m.usuario_id
          WHERE m.ubicacion_id = $1 ORDER BY m.id DESC LIMIT 50`,
        [id],
      );
      return {
        ...aUbicacion(u), sucursalId: u.sucursal_id as string,
        contenido: contenido.map((c) => ({
          producto: { id: c.id, sku: c.sku, nombre: c.nombre, unidad: c.unidad }, lote: c.lote_id ? { id: c.lote_id, codigo: c.lote, vencimiento: c.vencimiento } : null,
          cantidad: Number(c.cantidad), habitual: c.habitual as boolean,
        })),
        movimientos: movimientos.map((m) => ({
          id: String(m.id), cantidad: Number(m.cantidad), tipo: (m.tipo_stock ?? m.tipo) as string, motivo: m.motivo as string | null, creadoEn: m.creado_en as Date,
          producto: { id: m.producto_id, nombre: m.producto }, lote: m.lote as string | null, usuario: m.usuario as string | null,
        })),
      };
    });
  }

  deProducto(s: Sesion, productoId: string, sucursalId: string) {
    return this.ver(s, async (q) => {
      const [p] = await q<{ base: string }>(`SELECT COALESCE(pack_de, id) AS base FROM productos WHERE id = $1`, [productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      const [st] = await q<{ cantidad: string }>(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [p.base, sucursalId]);
      const [h] = await q<Record<string, any>>(
        `SELECT pu.ubicacion_id, pu.minimo, pu.maximo, u.codigo, u.tipo FROM producto_ubicaciones pu JOIN ubicaciones u ON u.id = pu.ubicacion_id
          WHERE pu.producto_id = $1 AND pu.sucursal_id = $2`,
        [p.base, sucursalId],
      );
      const filas = (await filasUbicadas(q, { tenantId: s.tenantId, productoId: p.base, sucursalId })).sort(ordenDeSalida());
      const lotes = new Map(
        (await q<{ id: string; codigo: string; vencimiento: string | null }>(`SELECT id, codigo, vencimiento::text AS vencimiento FROM lotes WHERE producto_id = $1`, [p.base])).map((l) => [l.id, l]),
      );
      const habitual = (id: string) => ({ habitual: h?.ubicacion_id === id, minimo: h?.ubicacion_id === id && h.minimo !== null ? Number(h.minimo) : null, maximo: h?.ubicacion_id === id && h.maximo !== null ? Number(h.maximo) : null });
      const ubicaciones = filas.map((f) => ({
        ubicacion: { id: f.ubicacionId, codigo: f.codigo, tipo: f.tipo }, lote: f.loteId ? lotes.get(f.loteId)! : null, cantidad: f.cantidad, ...habitual(f.ubicacionId),
      }));
      if (h && !filas.some((f) => f.ubicacionId === h.ubicacion_id)) {
        ubicaciones.unshift({ ubicacion: { id: h.ubicacion_id, codigo: h.codigo, tipo: h.tipo }, lote: null, cantidad: 0, ...habitual(h.ubicacion_id) });
      }
      const ubicado = filas.reduce((t, f) => redondear3(t + f.cantidad), 0);
      return { sinUbicar: Math.max(redondear3(Number(st?.cantidad ?? 0) - ubicado), 0), ubicaciones };
    });
  }

  habitual(s: Sesion, productoId: string, sucursalId: string, d: z.infer<typeof HabitualSchema>) {
    if (s.sucursales && !s.sucursales.includes(sucursalId)) throw new NotFoundException('No encontramos ese registro');
    return this.db.tx(s.tenantId, async (q) => {
      await this.sucursal(q, sucursalId);
      const [p] = await q<{ nombre: string; tipo: string }>(`SELECT nombre, tipo FROM productos WHERE id = $1`, [productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      if (p.tipo === 'pack' || p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} no se ubica: hazlo en el producto base`);
      if (d.ubicacionId === null) {
        await q(`DELETE FROM producto_ubicaciones WHERE producto_id = $1 AND sucursal_id = $2`, [productoId, sucursalId]);
      } else {
        const u = await leerUbicacion(q, d.ubicacionId);
        if (u.sucursal_id !== sucursalId || !u.activa) throw new BadRequestException('Esa ubicación no existe en la sucursal o está inactiva');
        if (d.minimo != null && d.maximo != null && d.maximo < d.minimo) throw new BadRequestException('El máximo no puede ser menor que el mínimo');
        await q(
          `INSERT INTO producto_ubicaciones (tenant_id, producto_id, sucursal_id, ubicacion_id, minimo, maximo) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, producto_id, sucursal_id) DO UPDATE SET ubicacion_id = EXCLUDED.ubicacion_id, minimo = EXCLUDED.minimo, maximo = EXCLUDED.maximo`,
          [s.tenantId, productoId, sucursalId, d.ubicacionId, d.minimo ?? null, d.maximo ?? null],
        );
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: productoId, accion: 'ubicacion_habitual', cambios: { sucursalId, ...d }, ip: s.ip });
      return { ok: true };
    });
  }

  /** Mueve entre ubicaciones (o desde y hacia «sin ubicar»): no cambia stock, costo ni contabilidad. */
  mover(s: Sesion, d: z.infer<typeof MoverSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      exigirUso((await this.sucursal(q, d.sucursalId)).usa_ubicaciones);
      const previa = await operacionPrevia(q, s, d.id, d.sucursalId, 'mover');
      if (previa) return previa;
      await bloquearProductos(q, d.lineas.map((l) => l.productoId));
      for (const l of d.lineas) await this.moverLinea(q, s, d.sucursalId, d.id, l);
      const respuesta = { lineas: d.lineas.length };
      await guardarResultado(q, d.id, respuesta);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ubicacion', entidadId: d.id, accion: 'mover', cambios: { sucursalId: d.sucursalId, lineas: d.lineas }, ip: s.ip });
      return respuesta;
    });
  }

  private async moverLinea(q: Q, s: Sesion, sucursalId: string, operacionId: string, l: z.infer<typeof MoverSchema>['lineas'][number]) {
    const [p] = await q<{ nombre: string; tipo: string; unidad: string }>(`SELECT nombre, tipo, unidad FROM productos WHERE id = $1`, [l.productoId]);
    if (!p) throw new NotFoundException('El producto no existe');
    if (p.tipo === 'pack' || p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} no se ubica: mueve el producto base`);
    if (l.desdeId === l.haciaId) throw new BadRequestException('El origen y el destino son el mismo');
    if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) throw new BadRequestException(`${p.nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
    for (const id of [l.desdeId, l.haciaId]) {
      if (!id) continue;
      const u = await leerUbicacion(q, id);
      if (u.sucursal_id !== sucursalId) throw new BadRequestException('Esa ubicación es de otra sucursal');
      if (id === l.haciaId && !u.activa) throw new BadRequestException(`${u.codigo} está inactiva`);
    }
    const lugar = { tenantId: s.tenantId, productoId: l.productoId, sucursalId };
    const filas = (await filasUbicadas(q, lugar)).sort(ordenDeSalida());
    let fuentes: { loteId: string | null; cantidad: number }[];
    if (l.desdeId) fuentes = filas.filter((f) => f.ubicacionId === l.desdeId);
    else {
      // Sin ubicar: de cada lote, lo que hay en la sucursal menos lo ubicado.
      const caben = await existenciasPorLote(q, lugar);
      for (const f of filas) caben.set(f.loteId ?? '', redondear3((caben.get(f.loteId ?? '') ?? 0) - f.cantidad));
      fuentes = [...caben].map(([lote, cantidad]) => ({ loteId: lote || null, cantidad }));
    }
    fuentes = fuentes.filter((f) => f.cantidad > 0 && (!l.loteId || f.loteId === l.loteId));
    const hay = fuentes.reduce((t, f) => redondear3(t + f.cantidad), 0);
    if (hay < l.cantidad) {
      throw new ConflictException({ message: `De ${p.nombre} hay ${hay.toLocaleString('es-CL')} ${l.desdeId ? 'en esa ubicación' : 'sin ubicar'}`, codigo: 'ubicacion_sin_stock', disponible: hay });
    }
    let resto = l.cantidad;
    const partes: Parte[] = [];
    for (const f of fuentes) {
      const n = Math.min(resto, f.cantidad);
      if (n <= 0) continue;
      resto = redondear3(resto - n);
      if (l.desdeId) partes.push({ ubicacionId: l.desdeId, loteId: f.loteId, cantidad: -n });
      if (l.haciaId) partes.push({ ubicacionId: l.haciaId, loteId: f.loteId, cantidad: n });
    }
    await anotarUbicaciones(q, { ...lugar, operacionId, tipo: 'mover', usuarioId: s.usuarioId }, partes);
    if (l.series?.length) {
      if (l.series.length > l.cantidad) throw new BadRequestException(`De ${p.nombre} mueves ${l.cantidad} y se indicaron ${l.series.length} números`);
      const puestas = await q(
        `UPDATE series SET ubicacion_id = $5 WHERE producto_id = $1 AND sucursal_id = $2 AND numero = ANY($3::text[]) AND estado = 'disponible'
            AND ($4::uuid IS NULL OR ubicacion_id = $4) RETURNING id`,
        [l.productoId, sucursalId, l.series, l.desdeId, l.haciaId],
      );
      if (puestas.length !== l.series.length) throw new BadRequestException(`Algún número de serie de ${p.nombre} no está donde dices`);
    }
  }

  /** El conteo de una ubicación puede quedar esperando aprobación, como los demás conteos. */
  contar(s: Sesion, id: string, d: z.infer<typeof ContarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await conControl(q, s, 'movimiento_stock', () => contarEn(q, s, this.stock, this.auditoria, id, d), (m) => this.solicitud(q, s, id, d, m));
      return r.porAprobar ? { porAprobar: r.porAprobar } : r.hecho.respuesta;
    });
  }

  private async solicitud(q: Q, s: Sesion, ubicacionId: string, d: z.infer<typeof ContarSchema>, m: Awaited<ReturnType<typeof contarEn>>): Promise<Solicitud | null> {
    if (m.valor === null) return null;
    const [su] = await q<{ nombre: string }>(`SELECT nombre FROM sucursales WHERE id = $1`, [m.ubicacion.sucursal_id]);
    return {
      titulo: `Toma de inventario en ${m.ubicacion.codigo}`, monto: m.valor, sucursalIds: [m.ubicacion.sucursal_id], documento: null,
      clave: claveDe(q, s, 'movimiento_stock', d.id),
      payload: { conteo: { ubicacionId, datos: d }, esperado: m.esperado },
      detalle: [{ etiqueta: 'Ubicación', valor: m.ubicacion.codigo }, { etiqueta: 'Sucursal', valor: su.nombre }, { etiqueta: 'Valor al costo', valor: pesos(m.valor) }],
    };
  }

  /** Productos cuya ubicación habitual está bajo su mínimo y tienen en reserva. */
  reponer(s: Sesion, sucursalId: string) {
    return this.ver(s, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, pu.minimo, pu.maximo, u.id AS ubicacion_id, u.codigo,
                COALESCE((SELECT sum(cantidad) FROM stock_ubicaciones x WHERE x.ubicacion_id = pu.ubicacion_id AND x.producto_id = pu.producto_id), 0) AS cantidad,
                (SELECT jsonb_agg(jsonb_build_object('id', r.id, 'codigo', r.codigo, 'cantidad', t.n) ORDER BY r.orden, r.codigo)
                   FROM (SELECT ubicacion_id, sum(cantidad) AS n FROM stock_ubicaciones WHERE producto_id = pu.producto_id AND sucursal_id = pu.sucursal_id GROUP BY 1) t
                   JOIN ubicaciones r ON r.id = t.ubicacion_id WHERE r.tipo = 'reserva' AND r.id <> pu.ubicacion_id AND t.n > 0) AS reserva
           FROM producto_ubicaciones pu JOIN productos p ON p.id = pu.producto_id JOIN ubicaciones u ON u.id = pu.ubicacion_id
          WHERE pu.sucursal_id = $1 AND pu.minimo IS NOT NULL AND p.activo ORDER BY u.orden, u.codigo, p.nombre`,
        [sucursalId],
      );
      return {
        datos: filas
          .filter((f) => f.reserva && Number(f.cantidad) < Number(f.minimo))
          .map((f) => {
            const desde = (f.reserva as { id: string; codigo: string; cantidad: number }[]).map((r) => ({ ubicacion: { id: r.id, codigo: r.codigo }, cantidad: Number(r.cantidad) }));
            const enReserva = desde.reduce((t, x) => redondear3(t + x.cantidad), 0);
            return {
              producto: { id: f.id, sku: f.sku, nombre: f.nombre, unidad: f.unidad }, habitual: { id: f.ubicacion_id, codigo: f.codigo },
              cantidad: Number(f.cantidad), minimo: Number(f.minimo), maximo: f.maximo === null ? null : Number(f.maximo),
              sugerido: Math.min(redondear3(Number(f.maximo ?? f.minimo) - Number(f.cantidad)), enReserva), desde,
            };
          }),
      };
    });
  }

  etiquetas(s: Sesion, ids: string[]) {
    return this.ver(s, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT u.id, u.codigo, u.zona, u.descripcion, su.nombre AS sucursal FROM ubicaciones u JOIN sucursales su ON su.id = u.sucursal_id
          WHERE u.id = ANY($1::uuid[]) ORDER BY u.zona NULLS LAST, u.orden, u.codigo`,
        [ids],
      );
      return { datos: filas.map((f) => ({ id: f.id, codigo: f.codigo, zona: f.zona, descripcion: f.descripcion, sucursal: f.sucursal, qr: f.codigo as string })) };
    });
  }

  private async sucursal(q: Q, id: string) {
    const [su] = await q<{ usa_ubicaciones: boolean }>(`SELECT usa_ubicaciones FROM sucursales WHERE id = $1`, [id]);
    if (!su) throw new NotFoundException('La sucursal no existe');
    return su;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ubicacion', entidadId: id, accion, cambios, ip: s.ip });
  }
}

const aUbicacion = (u: Record<string, any>) => ({
  id: u.id as string, codigo: u.codigo as string, zona: u.zona as string | null, descripcion: u.descripcion as string | null, tipo: u.tipo as string,
  orden: Number(u.orden), activa: u.activa as boolean, productos: Number(u.productos ?? 0), unidades: Number(u.unidades ?? 0),
});
