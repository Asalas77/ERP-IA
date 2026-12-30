import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { exigirVersion, resumenDe } from '../comun/version';
import { anotarEvento } from '../integracion/anotar';
import { EN_TRANSITO } from '../inventario/en-transito';
import { comprometidoDe } from '../pedidos/comprometido';
import { tienePermiso } from '../permisos/catalogo';
import { redondear2, redondear3 } from '../produccion/calculo';
import { cargarCosteo, costoActual } from '../produccion/datos';
import { agregarCodigos, CODIGO_BARRA, FilaProducto, formatearSku, siguienteSku, verificarCodigosLibres } from './productos.consultas';

const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const Cantidad = z.number().finite().min(0).max(1e9);
const DiasAviso = z.number().int().min(1, 'De 1 a 365 días').max(365, 'De 1 a 365 días');
const GarantiaMeses = z.number().int().min(1, 'De 1 a 240 meses').max(240, 'De 1 a 240 meses');
const VidaUtil = z.number().int().min(1, 'De 1 a 3.650 días').max(3650, 'De 1 a 3.650 días');

const camposProducto = {
  sku: z.string().trim().max(40).regex(/^[^\s]*$/, 'El SKU no puede tener espacios').optional(),
  nombre: z.string().trim().min(2).max(120),
  descripcion: textoOpcional(500),
  categoriaId: z.string().uuid().nullish().transform((v) => v ?? null),
  tipo: z.enum(['simple', 'pesable', 'servicio', 'pack']).default('simple'),
  unidad: z.enum(['UN', 'KG', 'MT', 'LT']).default('UN'),
  precio: z.number().int().min(0).max(999_999_999),
  exento: z.boolean().default(false),
  codigoImpuestoAdicional: z.number().int().positive().nullish().transform((v) => v ?? null),
  esAlcohol: z.boolean().default(false),
  envaseId: z.string().uuid().nullish().transform((v) => v ?? null),
  /** Es un envase retornable: vuelve al negocio y puede cobrarse como garantía. Se marca solo al elegirlo en otro producto. */
  esEnvase: z.boolean().default(false),
  packDe: z.string().uuid().nullish().transform((v) => v ?? null),
  packCantidad: z.number().positive().max(10000).nullish().transform((v) => v ?? null),
  stockMinimo: Cantidad.default(0),
  ubicacion: textoOpcional(40),
  codigosBarra: z.array(z.string().trim().regex(CODIGO_BARRA, 'Código de barras inválido')).max(20).default([]),
  /** Grupos de modificadores que se ofrecen al vender el producto (restaurante), en orden. */
  gruposModificadores: z.array(z.string().uuid()).max(10).default([]),
  /** Lleva lotes con vencimiento (hito M2): cuándo avisar y, si se elabora aquí, cuántos días dura. */
  controlLotes: z.boolean().default(false),
  diasAvisoVencimiento: DiasAviso.default(30),
  vidaUtilDias: VidaUtil.nullish().transform((v) => v ?? null),
  /** Cada unidad se vende con su número de serie, y su garantía corre desde la venta. */
  controlSeries: z.boolean().default(false),
  garantiaMeses: GarantiaMeses.nullish().transform((v) => v ?? null),
};

export const ProductoSchema = z.object({ ...camposProducto, costo: z.number().min(0).max(1e9).optional() });
export const ActualizarProductoSchema = z.object({
  sku: z.string().trim().min(1).max(40).regex(/^[^\s]*$/, 'El SKU no puede tener espacios').optional(),
  nombre: camposProducto.nombre.optional(),
  descripcion: camposProducto.descripcion.optional(),
  categoriaId: z.string().uuid().nullable().optional(),
  tipo: z.enum(['simple', 'pesable', 'servicio', 'pack']).optional(),
  unidad: z.enum(['UN', 'KG', 'MT', 'LT']).optional(),
  precio: camposProducto.precio.optional(),
  exento: z.boolean().optional(),
  codigoImpuestoAdicional: z.number().int().positive().nullable().optional(),
  esAlcohol: z.boolean().optional(),
  envaseId: z.string().uuid().nullable().optional(),
  esEnvase: z.boolean().optional(),
  packDe: z.string().uuid().nullable().optional(),
  packCantidad: z.number().positive().max(10000).nullable().optional(),
  stockMinimo: Cantidad.optional(),
  ubicacion: textoOpcional(40).optional(),
  activo: z.boolean().optional(),
  codigosBarra: z.array(z.string().trim().regex(CODIGO_BARRA, 'Código de barras inválido')).max(20).optional(),
  gruposModificadores: z.array(z.string().uuid()).max(10).optional(),
  controlLotes: z.boolean().optional(),
  diasAvisoVencimiento: DiasAviso.optional(),
  vidaUtilDias: VidaUtil.nullable().optional(),
  controlSeries: z.boolean().optional(),
  garantiaMeses: GarantiaMeses.nullable().optional(),
});

export const ListarProductosSchema = z.object({
  buscar: z.string().trim().max(80).optional(),
  categoriaId: z.string().uuid().optional(),
  incluirInactivos: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  /** Con sucursal, el stock es el de esa sucursal (el POS); sin ella, el de toda la empresa. */
  sucursalId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

type DatosValidables = Pick<FilaProducto, 'tipo' | 'unidad' | 'pack_de' | 'pack_cantidad' | 'envase_id' | 'es_envase' | 'control_lotes' | 'control_series'> & { id?: string };

/** El costo solo lo ve quien administra productos, stock o reportes. */
export const veCostos = (s: Sesion) =>
  !s.sinCostos && (tienePermiso(s, 'productos.editar') || tienePermiso(s, 'stock.ajustar') || tienePermiso(s, 'reportes.ver'));

/** Lo que se edita en la ficha. El stock, el costo y la foto cambian por otro lado: no cuentan. */
const versionProducto = (f: FilaProducto & Record<string, unknown>) =>
  resumenDe([
    f.sku, f.nombre, f.descripcion, f.categoria_id, f.tipo, f.unidad, Number(f.precio), f.exento, f.codigo_impuesto_adicional, f.es_alcohol, f.envase_id, f.es_envase, f.pack_de,
    f.pack_cantidad === null ? null : Number(f.pack_cantidad), Number(f.stock_minimo), f.ubicacion, f.activo, f.control_lotes, Number(f.dias_aviso_vencimiento), f.vida_util_dias, f.control_series,
    f.garantia_meses, f.codigos ?? [], f.grupos ?? [],
  ]);

const quitarTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

@Injectable()
export class ProductosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  aRespuesta(f: FilaProducto & Record<string, unknown>, s: Sesion) {
    return {
      id: f.id,
      sku: f.sku,
      nombre: f.nombre,
      descripcion: f.descripcion,
      /** Id de la foto: la imagen está en GET /fotos/:id. */
      foto: f.foto_id,
      categoria: f.categoria_id ? { id: f.categoria_id, nombre: (f.categoria_nombre as string) ?? null } : null,
      tipo: f.tipo,
      unidad: f.unidad,
      precio: Number(f.precio),
      ...(veCostos(s) ? { costoPromedio: Number(f.costo_promedio) } : {}),
      exento: f.exento,
      codigoImpuestoAdicional: f.codigo_impuesto_adicional,
      esAlcohol: f.es_alcohol,
      envaseId: f.envase_id,
      esEnvase: Boolean(f.es_envase),
      packDe: f.pack_de,
      packCantidad: f.pack_cantidad === null ? null : Number(f.pack_cantidad),
      stockMinimo: Number(f.stock_minimo),
      ubicacion: f.ubicacion,
      activo: f.activo,
      codigosBarra: (f.codigos as string[] | null) ?? [],
      gruposModificadores: (f.grupos as string[] | null) ?? [],
      stock: f.tipo === 'servicio' || f.stock_total === undefined || f.stock_total === null ? null : Number(f.stock_total),
      /** Hito C8.2: tiene receta vigente (de venta o de producción). */
      conReceta: Boolean(f.con_receta),
      /** Hito M2: un pack responde por su producto base, que es el que lleva el stock y sus lotes. */
      controlLotes: Boolean(f.lleva_lotes),
      diasAvisoVencimiento: Number(f.dias_aviso_vencimiento),
      vidaUtilDias: f.vida_util_dias,
      controlSeries: Boolean(f.lleva_series),
      garantiaMeses: f.garantia_meses,
      version: versionProducto(f),
    };
  }

  /** Búsqueda por palabras del nombre (sin importar tildes), por SKU o por código de barras exacto. */
  async listar(s: Sesion, filtro: z.infer<typeof ListarProductosSchema>) {
    const termino = filtro.buscar || null;
    const patrones = termino ? quitarTildes(termino).split(/\s+/).filter(Boolean).map((p) => `%${p}%`) : null;
    return this.db.tx(s.tenantId, async (q) => {
      const condiciones = `
        ($1::text[] IS NULL
          OR translate(lower(p.nombre), 'áéíóúüñ', 'aeiouun') LIKE ALL($1::text[])
          OR lower(p.sku) = lower($2)
          OR EXISTS (SELECT 1 FROM codigos_barra cb WHERE cb.producto_id = p.id AND cb.codigo = $2))
        AND ($3::uuid IS NULL OR p.categoria_id = $3::uuid)
        AND ($4::boolean OR p.activo)`;
      const params = [patrones, termino, filtro.categoriaId ?? null, filtro.incluirInactivos ?? false];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM productos p WHERE ${condiciones}`, params);
      const filas = await q<FilaProducto & Record<string, unknown>>(
        `SELECT p.*, c.nombre AS categoria_nombre,
                (SELECT array_agg(cb.codigo ORDER BY cb.codigo) FROM codigos_barra cb WHERE cb.producto_id = p.id) AS codigos,
                (SELECT array_agg(pg.grupo_id ORDER BY pg.orden) FROM producto_grupos_modificadores pg WHERE pg.producto_id = p.id) AS grupos,
                EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente) AS con_receta,
                COALESCE((SELECT b.control_lotes FROM productos b WHERE b.id = p.pack_de), p.control_lotes) AS lleva_lotes,
                COALESCE((SELECT b.control_series FROM productos b WHERE b.id = p.pack_de), p.control_series) AS lleva_series,
                CASE WHEN p.tipo = 'pack'
                     THEN floor(COALESCE((SELECT sum(st.cantidad) FROM stock st WHERE st.producto_id = p.pack_de AND ($7::uuid IS NULL OR st.sucursal_id = $7::uuid)), 0) / p.pack_cantidad)
                     ELSE COALESCE((SELECT sum(st.cantidad) FROM stock st WHERE st.producto_id = p.id AND ($7::uuid IS NULL OR st.sucursal_id = $7::uuid)), 0) END AS stock_total
           FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id
          WHERE ${condiciones}
          ORDER BY lower(p.nombre), p.sku
          LIMIT $5 OFFSET $6`,
        [...params, filtro.limite, filtro.desde, filtro.sucursalId ?? null],
      );
      return { datos: filas.map((f) => this.aRespuesta(f, s)), total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, s, id));
  }

  private async obtenerEn(q: Q, s: Sesion, id: string) {
    const [fila] = await q<FilaProducto & Record<string, unknown>>(
      `SELECT p.*, c.nombre AS categoria_nombre,
              (SELECT array_agg(cb.codigo ORDER BY cb.codigo) FROM codigos_barra cb WHERE cb.producto_id = p.id) AS codigos,
              (SELECT array_agg(pg.grupo_id ORDER BY pg.orden) FROM producto_grupos_modificadores pg WHERE pg.producto_id = p.id) AS grupos,
              EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente) AS con_receta,
              COALESCE((SELECT b.control_lotes FROM productos b WHERE b.id = p.pack_de), p.control_lotes) AS lleva_lotes,
              COALESCE((SELECT b.control_series FROM productos b WHERE b.id = p.pack_de), p.control_series) AS lleva_series
         FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = $1`,
      [id],
    );
    if (!fila) throw new NotFoundException('El producto no existe');
    // Un pack muestra el stock de su producto base, en packs completos.
    const fuente = fila.tipo === 'pack' ? fila.pack_de! : fila.id;
    const enSuUnidad = (n: number) => (fila.tipo === 'pack' ? Math.floor(n / Number(fila.pack_cantidad)) : redondear3(n));
    const porSucursal = await q<{ id: string; nombre: string; activa: boolean; cantidad: string | null; en_camino: string | null }>(
      `SELECT su.id, su.nombre, su.activa, st.cantidad, t.cantidad AS en_camino
         FROM sucursales su LEFT JOIN stock st ON st.sucursal_id = su.id AND st.producto_id = $1
         LEFT JOIN ${EN_TRANSITO} t ON t.destino_id = su.id AND t.producto_id = $1
        WHERE $2::uuid[] IS NULL OR su.id = ANY($2::uuid[])
        ORDER BY su.activa DESC, su.creado_en`,
      [fuente, s.sucursales ?? null],
    );
    const comprometido = new Map((await comprometidoDe(q, [fuente])).map((c) => [c.sucursalId, c.cantidad]));
    const stock = porSucursal.map((r) => {
      const [cantidad, pedido] = [Number(r.cantidad ?? 0), comprometido.get(r.id) ?? 0];
      return {
        sucursal: { id: r.id, nombre: r.nombre, activa: r.activa },
        cantidad: enSuUnidad(cantidad), enCamino: enSuUnidad(Number(r.en_camino ?? 0)), comprometido: enSuUnidad(pedido), disponible: enSuUnidad(cantidad - pedido),
      };
    });
    const total = stock.reduce((t, x) => t + x.cantidad, 0);
    const relacionados = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM productos WHERE id = ANY($1::uuid[])`, [
      [fila.envase_id, fila.pack_de].filter(Boolean),
    ]);
    const nombreDe = (rid: string | null) => (rid ? (relacionados.find((r) => r.id === rid)?.nombre ?? null) : null);
    // Hito C8.2: la receta vigente, con su costo estándar y el de hoy (los costos, solo para quien ve costos).
    let receta: { modo: 'venta' | 'produccion'; costoEstandar: number | null; costoActual: number | null } | null = null;
    if (fila.con_receta) {
      const costeo = await cargarCosteo(q);
      const r = costeo.recetas.get(id)!;
      receta = { modo: r.modo, costoEstandar: veCostos(s) ? redondear2(r.costoEstandar) : null, costoActual: veCostos(s) ? redondear2(costoActual(costeo, id)) : null };
    }
    return {
      ...this.aRespuesta({ ...fila, stock_total: total }, s),
      stockPorSucursal: fila.tipo === 'servicio' ? [] : stock,
      envase: fila.envase_id ? { id: fila.envase_id, nombre: nombreDe(fila.envase_id) } : null,
      productoBase: fila.pack_de ? { id: fila.pack_de, nombre: nombreDe(fila.pack_de) } : null,
      receta,
    };
  }

  crear(s: Sesion, d: z.infer<typeof ProductoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.validarReglas(q, {
        tipo: d.tipo, unidad: d.unidad, pack_de: d.packDe, pack_cantidad: d.packCantidad === null ? null : String(d.packCantidad), envase_id: d.envaseId,
        es_envase: d.esEnvase, control_lotes: d.controlLotes, control_series: d.controlSeries,
      });
      await this.validarCategoria(q, d.categoriaId);
      await this.validarImpuesto(q, d.codigoImpuestoAdicional);
      const codigos = [...new Set(d.codigosBarra)];
      await verificarCodigosLibres(q, codigos, null);
      const sku = d.sku || formatearSku(await siguienteSku(q));
      const [fila] = await q<{ id: string }>(
        `INSERT INTO productos (tenant_id, sku, nombre, descripcion, categoria_id, tipo, unidad, precio, costo_promedio, exento,
                                codigo_impuesto_adicional, es_alcohol, envase_id, pack_de, pack_cantidad, stock_minimo, ubicacion,
                                control_lotes, dias_aviso_vencimiento, vida_util_dias, control_series, garantia_meses, es_envase)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING id`,
        [
          s.tenantId, sku, d.nombre, d.descripcion, d.categoriaId, d.tipo, d.unidad, d.precio, d.costo ?? 0, d.exento,
          d.codigoImpuestoAdicional, d.esAlcohol, d.envaseId, d.packDe, d.packCantidad, d.tipo === 'servicio' ? 0 : d.stockMinimo, d.ubicacion,
          d.controlLotes, d.diasAvisoVencimiento, d.vidaUtilDias, d.controlSeries, d.garantiaMeses, d.esEnvase,
        ],
      );
      await this.marcarEnvase(q, d.envaseId);
      await agregarCodigos(q, s.tenantId, fila.id, codigos);
      await this.fijarGrupos(q, s.tenantId, fila.id, d.gruposModificadores);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: fila.id, accion: 'crear',
        cambios: { sku, nombre: d.nombre, precio: d.precio }, ip: s.ip,
      });
      anotarEvento(q, 'producto.guardado', fila.id);
      return { id: fila.id, sku };
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarProductoSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      // Cambiar qué es o cómo se mide espera también a quienes lo están vendiendo; lo demás, solo a otra edición o a un movimiento de stock.
      const bloqueo = d.tipo || d.unidad || d.sku ? 'FOR UPDATE' : 'FOR NO KEY UPDATE';
      const [antes] = await q<FilaProducto>(`SELECT * FROM productos WHERE id = $1 ${bloqueo}`, [id]);
      if (!antes) throw new NotFoundException('El producto no existe');
      await exigirVersion(q, { leida: version, entidad: 'producto', id, actual: () => this.obtenerEn(q, s, id) });
      if (d.precio !== undefined && d.precio !== Number(antes.precio) && !tienePermiso(s, 'precios.editar')) {
        throw new ForbiddenException('No tienes permiso para cambiar precios');
      }
      const tipo = d.tipo ?? antes.tipo;
      const packDe = d.packDe !== undefined ? d.packDe : tipo === 'pack' ? antes.pack_de : null;
      const packCantidad = d.packCantidad !== undefined ? d.packCantidad : tipo === 'pack' ? Number(antes.pack_cantidad) : null;
      if (tipo !== antes.tipo || (d.unidad && d.unidad !== antes.unidad)) {
        const [mov] = await q(`SELECT 1 FROM movimientos_stock WHERE producto_id = $1 LIMIT 1`, [id]);
        if (mov) throw new BadRequestException('El producto ya tiene movimientos de stock: no se puede cambiar su tipo ni su unidad');
        const [esBase] = await q(`SELECT 1 FROM productos WHERE pack_de = $1 LIMIT 1`, [id]);
        if (esBase && (tipo === 'pack' || tipo === 'servicio')) throw new BadRequestException('Otros packs usan este producto como base');
      }
      if (tipo !== antes.tipo && (tipo === 'pack' || tipo === 'servicio')) {
        // Hito C8.2: un pack o un servicio no tiene receta, y un servicio no es insumo.
        const [conReceta] = await q(`SELECT 1 FROM recetas WHERE producto_id = $1 AND vigente`, [id]);
        if (conReceta) throw new BadRequestException('El producto tiene una receta vigente: desactívala antes de cambiarlo a pack o servicio');
        const [insumo] = await q(`SELECT 1 FROM receta_insumos i JOIN recetas r ON r.id = i.receta_id WHERE i.producto_id = $1 AND r.vigente LIMIT 1`, [id]);
        if (insumo && tipo === 'servicio') throw new BadRequestException('El producto es insumo de una receta vigente: un servicio no puede ser insumo');
      }
      await this.validarReglas(q, {
        id, tipo, unidad: d.unidad ?? antes.unidad, pack_de: packDe, pack_cantidad: packCantidad === null ? null : String(packCantidad),
        envase_id: d.envaseId !== undefined ? d.envaseId : antes.envase_id, es_envase: d.esEnvase ?? antes.es_envase, control_lotes: d.controlLotes ?? antes.control_lotes,
        control_series: d.controlSeries ?? antes.control_series,
      });
      if (antes.control_lotes && d.controlLotes === false) await this.verificarSinLotes(q, antes);
      if (d.categoriaId) await this.validarCategoria(q, d.categoriaId);
      // El que ya tenía se conserva aunque el impuesto se haya desactivado.
      if (d.codigoImpuestoAdicional !== antes.codigo_impuesto_adicional) await this.validarImpuesto(q, d.codigoImpuestoAdicional);

      const columnas: Record<string, unknown> = {
        sku: d.sku, nombre: d.nombre, descripcion: d.descripcion, categoria_id: d.categoriaId, tipo: d.tipo, unidad: d.unidad,
        precio: d.precio, exento: d.exento, codigo_impuesto_adicional: d.codigoImpuestoAdicional, es_alcohol: d.esAlcohol,
        envase_id: d.envaseId, es_envase: d.esEnvase, pack_de: tipo === 'pack' ? packDe : null, pack_cantidad: tipo === 'pack' ? packCantidad : null,
        stock_minimo: d.stockMinimo, ubicacion: d.ubicacion, activo: d.activo,
        control_lotes: d.controlLotes, dias_aviso_vencimiento: d.diasAvisoVencimiento, vida_util_dias: d.vidaUtilDias,
        control_series: d.controlSeries, garantia_meses: d.garantiaMeses,
      };
      const presentes = Object.entries(columnas).filter(([, v]) => v !== undefined);
      await q(
        `UPDATE productos SET ${presentes.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, actualizado_en = now() WHERE id = $1`,
        [id, ...presentes.map(([, v]) => v)],
      );
      await this.marcarEnvase(q, d.envaseId);
      if (d.codigosBarra) {
        const codigos = [...new Set(d.codigosBarra)];
        await verificarCodigosLibres(q, codigos, id);
        await q(`DELETE FROM codigos_barra WHERE producto_id = $1 AND NOT (codigo = ANY($2::text[]))`, [id, codigos]);
        await agregarCodigos(q, s.tenantId, id, codigos);
      }
      if (d.gruposModificadores) await this.fijarGrupos(q, s.tenantId, id, d.gruposModificadores);
      const cambios = this.auditoria.diferencias(
        {
          sku: antes.sku, nombre: antes.nombre, precio: Number(antes.precio), tipo: antes.tipo, activo: antes.activo, stockMinimo: Number(antes.stock_minimo),
          controlLotes: antes.control_lotes, diasAvisoVencimiento: Number(antes.dias_aviso_vencimiento), vidaUtilDias: antes.vida_util_dias,
          controlSeries: antes.control_series, garantiaMeses: antes.garantia_meses,
        },
        {
          sku: d.sku, nombre: d.nombre, precio: d.precio, tipo: d.tipo, activo: d.activo, stockMinimo: d.stockMinimo,
          controlLotes: d.controlLotes, diasAvisoVencimiento: d.diasAvisoVencimiento, vidaUtilDias: d.vidaUtilDias,
          controlSeries: d.controlSeries, garantiaMeses: d.garantiaMeses,
        },
      );
      if (d.codigosBarra) cambios.codigosBarra = { antes: null, despues: d.codigosBarra };
      if (d.gruposModificadores) cambios.gruposModificadores = { antes: null, despues: d.gruposModificadores };
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: id, accion: 'editar', cambios, ip: s.ip });
        anotarEvento(q, 'producto.guardado', id);
      }
      const [despues] = await q<FilaProducto & Record<string, unknown>>(
        `SELECT p.*, (SELECT array_agg(cb.codigo ORDER BY cb.codigo) FROM codigos_barra cb WHERE cb.producto_id = p.id) AS codigos,
                (SELECT array_agg(pg.grupo_id ORDER BY pg.orden) FROM producto_grupos_modificadores pg WHERE pg.producto_id = p.id) AS grupos
           FROM productos p WHERE p.id = $1`,
        [id],
      );
      return { ok: true, version: versionProducto(despues) };
    });
  }

  /** El control de lotes se apaga solo cuando ya no queda nada en lotes, tampoco en camino: si no, esa cantidad perdería su vencimiento. */
  private async verificarSinLotes(q: Q, p: FilaProducto) {
    const [{ en_lotes, en_camino }] = await q<{ en_lotes: string; en_camino: string }>(
      `SELECT COALESCE((SELECT sum(cantidad) FROM stock_lotes WHERE producto_id = $1), 0) AS en_lotes,
              COALESCE((SELECT sum(cantidad) FROM ${EN_TRANSITO} t WHERE producto_id = $1), 0) AS en_camino`,
      [p.id],
    );
    if (Number(en_lotes) + Number(en_camino) === 0) return;
    const cantidad = (Number(en_lotes) || Number(en_camino)).toLocaleString('es-CL');
    throw new ConflictException({
      message: `${p.nombre} tiene ${cantidad} ${Number(en_lotes) ? 'en lotes: véndelo, dalo de baja o quítale el lote' : 'en camino entre sucursales: recíbelo'} antes de desactivar el control de lotes`,
      codigo: 'con_lotes', enLotes: Number(en_lotes), enCamino: Number(en_camino),
    });
  }

  /** Reemplaza los grupos de modificadores del producto, en el orden recibido. */
  private async fijarGrupos(q: Q, tenantId: string, productoId: string, grupos: string[]) {
    const unicos = [...new Set(grupos)];
    if (unicos.length) {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM grupos_modificadores WHERE id = ANY($1::uuid[])`, [unicos]);
      if (n !== unicos.length) throw new BadRequestException('Uno de los grupos de modificadores no existe');
    }
    await q(`DELETE FROM producto_grupos_modificadores WHERE producto_id = $1`, [productoId]);
    await q(
      `INSERT INTO producto_grupos_modificadores (tenant_id, producto_id, grupo_id, orden)
       SELECT $1, $2, g, o - 1 FROM unnest($3::uuid[]) WITH ORDINALITY AS x(g, o)`,
      [tenantId, productoId, unicos],
    );
  }

  private async validarImpuesto(q: Q, codigo: number | null | undefined) {
    if (!codigo) return;
    const [i] = await q(`SELECT 1 FROM impuestos_adicionales WHERE codigo = $1 AND activo AND tratamiento <> 'no_suma'`, [codigo]);
    if (!i) throw new BadRequestException(`El impuesto adicional ${codigo} no está entre los de la empresa: revísalo en Impuestos › Configuración`);
  }

  private async validarCategoria(q: Q, categoriaId: string | null) {
    if (!categoriaId) return;
    const [c] = await q(`SELECT 1 FROM categorias WHERE id = $1`, [categoriaId]);
    if (!c) throw new BadRequestException('La categoría no existe');
  }

  /** Reglas que la base no puede expresar sola: pesables con unidad medible, packs y envases válidos. */
  private async validarReglas(q: Q, p: DatosValidables) {
    if (p.tipo === 'pesable' && p.unidad === 'UN') throw new BadRequestException('Un producto pesable se vende por kilo, metro o litro');
    if (p.control_lotes && p.tipo === 'pack') throw new BadRequestException('Los lotes de un pack se controlan en su producto base');
    if (p.control_lotes && p.tipo === 'servicio') throw new BadRequestException('Un servicio no lleva lotes');
    if (p.control_series && p.tipo === 'pack') throw new BadRequestException('Los números de serie de un pack se controlan en su producto base');
    if (p.control_series && (p.tipo !== 'simple' || p.unidad !== 'UN')) throw new BadRequestException('Los números de serie son para productos que se venden por unidad');
    if (p.tipo === 'pack') {
      if (!p.pack_de || !p.pack_cantidad) throw new BadRequestException('Un pack indica su producto base y cuántas unidades trae');
      if (p.pack_de === p.id) throw new BadRequestException('Un pack no puede contenerse a sí mismo');
      const [base] = await q<{ tipo: string }>(`SELECT tipo FROM productos WHERE id = $1`, [p.pack_de]);
      if (!base) throw new BadRequestException('El producto base del pack no existe');
      if (base.tipo === 'pack' || base.tipo === 'servicio') throw new BadRequestException('El producto base de un pack debe ser simple o pesable');
    } else if (p.pack_de) {
      throw new BadRequestException('Solo un pack tiene producto base');
    }
    if (p.envase_id) {
      if (p.envase_id === p.id) throw new BadRequestException('Un producto no puede ser su propio envase');
      const [envase] = await q<{ tipo: string; unidad: string; control_series: boolean }>(`SELECT tipo, unidad, control_series FROM productos WHERE id = $1`, [p.envase_id]);
      if (!envase) throw new BadRequestException('El envase no existe');
      if (envase.tipo !== 'simple' || envase.unidad !== 'UN' || envase.control_series) throw new BadRequestException('El envase debe ser un producto simple que se vende por unidad y sin números de serie');
    }
    if (p.es_envase && (p.tipo !== 'simple' || p.unidad !== 'UN')) throw new BadRequestException('Un envase retornable es un producto simple que se vende por unidad');
    if (p.es_envase && p.control_series) throw new BadRequestException('Un envase retornable no lleva números de serie');
    if (!p.es_envase && p.id) {
      const [usa] = await q<{ nombre: string }>(`SELECT nombre FROM productos WHERE envase_id = $1 AND id <> $1 LIMIT 1`, [p.id]);
      if (usa) throw new BadRequestException(`Es el envase de ${usa.nombre}: quítalo primero de ahí`);
    }
  }

  private async marcarEnvase(q: Q, envaseId: string | null | undefined) {
    if (envaseId) await q(`UPDATE productos SET es_envase = true, actualizado_en = now() WHERE id = $1 AND NOT es_envase`, [envaseId]);
  }
}
