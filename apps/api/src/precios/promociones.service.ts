import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  diaDeLaSemana, formatearPesos, momentoEnChile, preciar, Promocion, redondear, resumenPromocion, TipoPromocion, unidadAdmiteDecimales, UNIDADES,
} from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile, sumarDias } from '../comun/fechas';
import { exigirVersion, resumenDe } from '../comun/version';
import { precioNeto, redondear2 } from '../produccion/calculo';
import { Alcance, costosDeHoy, exigirListaActiva, patronesDe, PRECIO_MAXIMO, productosDelAlcance, SIN_TILDES, SQL_ALCANCE } from './comun';
import { completarListas, FilaLista } from './contexto';
import { resultadosPromocion } from './resultados';
import { tasaIva } from '../impuestos/parametros';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  // Date lee el 30 de febrero como 2 de marzo: la fecha es válida si vuelve igual.
  .refine((f) => {
    const d = new Date(`${f}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(f);
  }, 'La fecha no es válida');
const Hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM');
const Ids = (max: number) => z.array(z.string().uuid()).max(max).default([]).transform((ids) => [...new Set(ids)]);

const campos = {
  tipo: z.enum(['porcentaje', 'precio_fijo', 'lleva_paga']),
  porcentaje: z.number().gt(0, 'El descuento debe ser mayor que 0 %').max(100, 'El descuento no puede pasar de 100 %').multipleOf(0.01, 'Usa hasta dos decimales').nullable().default(null),
  precio: z.number().int('El precio va en pesos, sin decimales').min(1, 'El precio debe ser mayor que cero').max(PRECIO_MAXIMO).nullable().default(null),
  lleva: z.number().int('Usa un número entero').min(2, 'Debe llevar al menos 2').max(100, 'Hasta 100 unidades').nullable().default(null),
  paga: z.number().int('Usa un número entero').min(1, 'Debe pagar al menos 1').nullable().default(null),
  /** En lleva_paga: junta unidades de distintos productos del alcance; gratis las más baratas. */
  combinable: z.boolean().default(false),
  alcance: z.enum(['todo', 'categorias', 'productos']),
  productoIds: Ids(2000),
  /** Incluyen sus subcategorías. */
  categoriaIds: Ids(500),
  /** Vacío: en todas las sucursales. */
  sucursalIds: Ids(200),
  /** Solo para quienes compran con esta lista de precios. */
  listaId: z.string().uuid().nullable().default(null),
  desde: Fecha,
  hasta: Fecha.nullable().default(null),
  /** 1 = lunes ... 7 = domingo. Vacío: todos los días. */
  dias: z.array(z.number().int().min(1).max(7)).max(7).default([]).transform((d) => [...new Set(d)].sort()),
  /** En hora de Chile. Si termina antes de lo que empieza, cruza la medianoche. */
  horaDesde: Hora.nullable().default(null),
  horaHasta: Hora.nullable().default(null),
};
type DatosPromocion = z.infer<z.ZodObject<typeof campos>>;

function reglas(d: DatosPromocion, ctx: z.RefinementCtx) {
  const falta = (campo: keyof DatosPromocion, message: string) => ctx.addIssue({ code: 'custom', path: [campo], message });
  if (d.tipo === 'porcentaje' && d.porcentaje === null) falta('porcentaje', 'Indica el porcentaje de descuento');
  if (d.tipo === 'precio_fijo' && d.precio === null) falta('precio', 'Indica el precio de la promoción');
  if (d.tipo === 'lleva_paga') {
    if (d.lleva === null) falta('lleva', 'Indica cuántas unidades lleva');
    if (d.paga === null) falta('paga', 'Indica cuántas unidades paga');
    if (d.lleva !== null && d.paga !== null && d.paga >= d.lleva) falta('paga', 'Debe pagar menos unidades de las que lleva');
  }
  if (d.alcance === 'productos' && !d.productoIds.length) falta('productoIds', 'Elige al menos un producto');
  if (d.alcance === 'categorias' && !d.categoriaIds.length) falta('categoriaIds', 'Elige al menos una categoría');
  if ((d.horaDesde === null) !== (d.horaHasta === null)) falta(d.horaDesde === null ? 'horaDesde' : 'horaHasta', 'Indica la hora de inicio y la de término');
  else if (d.horaDesde !== null && d.horaDesde === d.horaHasta) falta('horaHasta', 'La hora de término debe ser distinta de la de inicio');
  if (d.hasta && d.hasta < d.desde) falta('hasta', 'La fecha de término es anterior a la de inicio');
  else if (d.hasta && d.dias.length) {
    let fecha = d.desde;
    while (fecha <= d.hasta && !d.dias.includes(diaDeLaSemana(fecha))) fecha = sumarDias(fecha, 1);
    if (fecha > d.hasta) falta('dias', 'Ninguno de esos días cae entre las fechas de la promoción');
  }
}

/** Deja solo lo que usa el tipo y el alcance elegidos (el formulario puede traer restos de otra opción). */
const soloLoSuyo = <T extends DatosPromocion>(d: T): T => ({
  ...d,
  porcentaje: d.tipo === 'porcentaje' ? d.porcentaje : null,
  precio: d.tipo === 'precio_fijo' ? d.precio : null,
  lleva: d.tipo === 'lleva_paga' ? d.lleva : null,
  paga: d.tipo === 'lleva_paga' ? d.paga : null,
  combinable: d.tipo === 'lleva_paga' && d.combinable,
  productoIds: d.alcance === 'productos' ? d.productoIds : [],
  categoriaIds: d.alcance === 'categorias' ? d.categoriaIds : [],
});

export const PromocionSchema = z
  .object({ id: z.string().uuid().optional(), nombre: z.string().trim().min(2).max(80), ...campos, activa: z.boolean().default(true) })
  .superRefine(reglas)
  .transform(soloLoSuyo);
export const SimularPromocionSchema = z.object(campos).superRefine(reglas).transform(soloLoSuyo);
export const ActivarPromocionSchema = z.object({ activa: z.boolean() });
export const ListarPromocionesSchema = z.object({
  estado: z.enum(['vigentes', 'programadas', 'terminadas', 'inactivas']).default('vigentes'),
  buscar: z.string().trim().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

/** Según la fecha de Chile. La de una franja que cruza la medianoche termina a su hora del día siguiente. */
const ESTADO = `CASE
  WHEN NOT p.activa THEN 'inactiva'
  WHEN p.desde > (now() AT TIME ZONE 'America/Santiago')::date THEN 'programada'
  WHEN p.hasta + interval '1 day' + CASE WHEN p.hora_hasta < p.hora_desde THEN p.hora_hasta::interval ELSE interval '0' END <= now() AT TIME ZONE 'America/Santiago' THEN 'terminada'
  ELSE 'vigente' END`;

const SQL_PROMOCION = `
  SELECT p.id, p.nombre, p.tipo, p.porcentaje, p.precio, p.lleva, p.paga, p.combinable, p.alcance, p.desde::text AS desde, p.hasta::text AS hasta, p.dias,
         to_char(p.hora_desde, 'HH24:MI') AS hora_desde, to_char(p.hora_hasta, 'HH24:MI') AS hora_hasta, p.lista_id, l.nombre AS lista_nombre, p.activa,
         ${ESTADO} AS estado,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'nombre', s.nombre) ORDER BY s.nombre) FROM promocion_sucursales x
                     JOIN sucursales s ON s.id = x.sucursal_id WHERE x.promocion_id = p.id), '[]') AS sucursales
    FROM promociones p LEFT JOIN listas_precios l ON l.id = p.lista_id`;

const aPromocion = (p: Record<string, any>) => ({
  id: p.id as string,
  nombre: p.nombre as string,
  tipo: p.tipo as TipoPromocion,
  porcentaje: p.porcentaje === null ? null : Number(p.porcentaje),
  precio: p.precio === null ? null : Number(p.precio),
  lleva: p.lleva === null ? null : Number(p.lleva),
  paga: p.paga === null ? null : Number(p.paga),
  combinable: p.combinable as boolean,
  alcance: p.alcance as Alcance,
  sucursales: p.sucursales as { id: string; nombre: string }[],
  lista: p.lista_id ? { id: p.lista_id as string, nombre: p.lista_nombre as string } : null,
  desde: p.desde as string,
  hasta: p.hasta as string | null,
  dias: (p.dias as number[]).map(Number),
  horaDesde: p.hora_desde as string | null,
  horaHasta: p.hora_hasta as string | null,
  activa: p.activa as boolean,
  estado: p.estado as 'vigente' | 'programada' | 'terminada' | 'inactiva',
});

/** Lo que se edita: su estado depende también de la fecha, y de lo que incluye importa cuáles son, no su precio de hoy. */
const versionPromocion = ({ estado: _, id: _id, sucursales, lista, ...p }: ReturnType<typeof aPromocion>, incluye: string[]) =>
  resumenDe({ ...p, sucursales: sucursales.map((x) => x.id).sort(), lista: lista?.id ?? null, incluye: [...incluye].sort() });

/** Promociones vigentes o por empezar que incluyen un producto: por él mismo, por su categoría (o una superior) o por todo el local. */
export async function promocionesDelProducto(q: Q, producto: { id: string; unidad: string }, categorias: string[]) {
  const filas = await q(
    `SELECT * FROM (${SQL_PROMOCION}
       WHERE p.activa AND (p.alcance = 'todo' OR EXISTS (SELECT 1 FROM promocion_productos x WHERE x.promocion_id = p.id AND x.producto_id = $1)
              OR EXISTS (SELECT 1 FROM promocion_categorias x WHERE x.promocion_id = p.id AND x.categoria_id = ANY($2::uuid[])))) t
      WHERE t.estado IN ('vigente', 'programada') ORDER BY t.desde, lower(t.nombre)`,
    [producto.id, categorias],
  );
  // Un "lleva 3, paga 2" no alcanza a lo que se vende por peso.
  return filas.map(aPromocion).filter((p) => p.tipo !== 'lleva_paga' || !unidadAdmiteDecimales(producto.unidad));
}

const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const POR_PESO = UNIDADES.filter((u) => u.decimales).map((u) => u.codigo as string);
const recortar = (nombres: string[]) => (nombres.length > 50 ? [...nombres.slice(0, 50), `y ${nombres.length - 50} más`] : nombres);

/** Promociones: qué rebajan, a qué, dónde y cuándo. Cuál se aplica a una venta lo decide `preciar` (@erpia/dominio). */
@Injectable()
export class PromocionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarPromocionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const estado = { vigentes: 'vigente', programadas: 'programada', terminadas: 'terminada', inactivas: 'inactiva' }[f.estado];
      const condiciones = `${ESTADO} = $1 AND ($2::text[] IS NULL OR ${SIN_TILDES('p.nombre')} LIKE ALL($2::text[]))`;
      const params = [estado, patronesDe(f.buscar)];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM promociones p WHERE ${condiciones}`, params);
      // Las programadas, primero la que empieza antes; las demás, primero la más reciente.
      const filas = await q(
        `SELECT t.*, a.nombres, a.total AS incluye
           FROM (${SQL_PROMOCION} WHERE ${condiciones} ORDER BY p.desde ${estado === 'programada' ? 'ASC' : 'DESC'}, lower(p.nombre), p.id LIMIT $3 OFFSET $4) t
           CROSS JOIN LATERAL (
             SELECT count(*)::int AS total, COALESCE((array_agg(x.nombre ORDER BY lower(x.nombre)))[1:3], '{}') AS nombres FROM (
               SELECT pr.nombre FROM promocion_productos pp JOIN productos pr ON pr.id = pp.producto_id WHERE pp.promocion_id = t.id
               UNION ALL
               SELECT c.nombre FROM promocion_categorias pc JOIN categorias c ON c.id = pc.categoria_id WHERE pc.promocion_id = t.id) x) a
          ORDER BY t.desde ${estado === 'programada' ? 'ASC' : 'DESC'}, lower(t.nombre), t.id`,
        [...params, f.limite, f.desde],
      );
      // `incluye`: cuántos productos o categorías tiene, con el nombre de los primeros.
      return { datos: filas.map((p) => ({ ...aPromocion(p), incluye: { total: p.incluye as number, nombres: p.nombres as string[] } })), total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, id));
  }

  private async detalle(q: Q, id: string) {
    const [fila] = await q(`${SQL_PROMOCION} WHERE p.id = $1`, [id]);
    if (!fila) throw new NotFoundException('La promoción no existe');
    const promocion = aPromocion(fila);
    const productos = await q<{ id: string; sku: string; nombre: string; unidad: string; precio: string; activo: boolean }>(
      `SELECT p.id, p.sku, p.nombre, p.unidad, p.precio, p.activo FROM promocion_productos x JOIN productos p ON p.id = x.producto_id
        WHERE x.promocion_id = $1 ORDER BY lower(p.nombre), p.id`,
      [id],
    );
    const categorias = await q<{ id: string; nombre: string }>(
      `SELECT c.id, c.nombre FROM promocion_categorias x JOIN categorias c ON c.id = x.categoria_id WHERE x.promocion_id = $1 ORDER BY lower(c.nombre), c.id`,
      [id],
    );
    const [{ usada }] = await q<{ usada: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM venta_lineas WHERE promocion_id = $1) OR EXISTS (SELECT 1 FROM cotizacion_lineas WHERE promocion_id = $1)
           OR EXISTS (SELECT 1 FROM pedido_lineas WHERE promocion_id = $1) AS usada`,
      [id],
    );
    const ids = promocion.alcance === 'productos' ? productos.map((p) => p.id) : categorias.map((c) => c.id);
    return {
      ...promocion,
      productos: productos.map((p) => ({ ...p, precio: Number(p.precio) })),
      categorias,
      /** Tiene ventas, cotizaciones o pedidos: ya no se elimina, solo se desactiva. */
      usada,
      ignorados: await this.ignorados(q, promocion.tipo, promocion.alcance, ids),
      version: versionPromocion(promocion, ids),
    };
  }

  crear(s: Sesion, d: z.infer<typeof PromocionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.id && (await q(`SELECT 1 FROM promociones WHERE id = $1`, [d.id])).length) return this.detalle(q, d.id);
      this.exigirInicio(d.desde);
      if (d.listaId) await exigirListaActiva(q, d.listaId);
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO promociones (id, tenant_id, nombre, tipo, porcentaje, precio, lleva, paga, combinable, alcance, desde, hasta, dias, hora_desde, hora_hasta, lista_id, activa, creada_por)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::smallint[], $14, $15, $16, $17, $18) RETURNING id`,
        [
          d.id ?? null, s.tenantId, d.nombre, d.tipo, d.porcentaje, d.precio, d.lleva, d.paga, d.combinable, d.alcance, d.desde, d.hasta, d.dias, d.horaDesde, d.horaHasta,
          d.listaId, d.activa, s.usuarioId,
        ],
      );
      await this.fijarAlcance(q, s.tenantId, id, d);
      const promocion = await this.detalle(q, id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'promocion', entidadId: id, accion: 'crear',
        cambios: { ...this.paraAuditar(promocion), ...(promocion.alcance === 'todo' ? {} : { incluye: recortar(this.nombresDe(promocion)) }) }, ip: s.ip,
      });
      return promocion;
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof PromocionSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.bloquear(q, id);
      const antes = await this.detalle(q, id);
      await exigirVersion(q, { leida: version, entidad: 'promocion', id, actual: async () => antes });
      if (d.desde !== antes.desde) this.exigirInicio(d.desde);
      if (d.listaId && d.listaId !== antes.lista?.id) await exigirListaActiva(q, d.listaId);
      await q(
        `UPDATE promociones SET nombre = $2, tipo = $3, porcentaje = $4, precio = $5, lleva = $6, paga = $7, combinable = $8, alcance = $9, desde = $10, hasta = $11,
                dias = $12::smallint[], hora_desde = $13, hora_hasta = $14, lista_id = $15, activa = $16, actualizada_en = now() WHERE id = $1`,
        [id, d.nombre, d.tipo, d.porcentaje, d.precio, d.lleva, d.paga, d.combinable, d.alcance, d.desde, d.hasta, d.dias, d.horaDesde, d.horaHasta, d.listaId, d.activa],
      );
      await this.fijarAlcance(q, s.tenantId, id, d);
      const despues = await this.detalle(q, id);
      const cambios: Record<string, unknown> = this.auditoria.diferencias(this.paraAuditar(antes), this.paraAuditar(despues));
      const [eran, son] = [this.nombresDe(antes), this.nombresDe(despues)];
      const agrega = son.filter((n) => !eran.includes(n));
      const quita = eran.filter((n) => !son.includes(n));
      if (agrega.length) cambios.agrega = recortar(agrega);
      if (quita.length) cambios.quita = recortar(quita);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'promocion', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return despues;
    });
  }

  activar(s: Sesion, id: string, activa: boolean, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.bloquear(q, id);
      await exigirVersion(q, { leida: version, entidad: 'promocion', id, actual: () => this.detalle(q, id) });
      if (antes.activa !== activa) {
        await q(`UPDATE promociones SET activa = $2, actualizada_en = now() WHERE id = $1`, [id, activa]);
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'promocion', entidadId: id, accion: activa ? 'activar' : 'desactivar', cambios: { nombre: antes.nombre }, ip: s.ip,
        });
      }
      return this.detalle(q, id);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre } = await this.bloquear(q, id);
      if ((await this.detalle(q, id)).usada) {
        throw new ConflictException(`«${nombre}» ya tiene ventas, cotizaciones o pedidos, así que no se puede eliminar. Puedes desactivarla: deja de aplicarse y se conservan sus resultados`);
      }
      await q(`DELETE FROM promociones WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'promocion', entidadId: id, accion: 'eliminar', cambios: { nombre }, ip: s.ip });
    });
  }

  /** Lo que haría la promoción, sin guardarla: a cuántos productos alcanza, un ejemplo y cuáles se venderían bajo el costo. */
  simular(s: Sesion, d: z.infer<typeof SimularPromocionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const ids = d.alcance === 'productos' ? d.productoIds : d.categoriaIds;
      const ignorados = await this.ignorados(q, d.tipo, d.alcance, ids);
      const productos = (await productosDelAlcance(q, d.alcance, ids)).filter((p) => d.tipo !== 'lleva_paga' || !unidadAdmiteDecimales(p.unidad));
      const filas = d.listaId ? await q<FilaLista>(`SELECT id, nombre, ajuste_porcentaje, redondeo FROM listas_precios WHERE id = $1`, [d.listaId]) : [];
      const [lista = null] = await completarListas(q, filas);
      const costos = veCostos(s) ? await costosDeHoy(q, productos.map((p) => p.id)) : null;

      // Sin fechas, horario ni sucursal: se muestra lo que hará cuando corra.
      const momento = momentoEnChile();
      const iva = await tasaIva(q);
      const promocion: Promocion = {
        ...d, id: '', nombre: '', alcance: 'todo', sucursalIds: [], listaId: null, desde: momento.fecha, hasta: null, dias: [], horaDesde: null, horaHasta: null,
      };
      const cantidad = d.tipo === 'lleva_paga' ? d.lleva! : 1;
      let ejemplo: string | null = null;
      let sinRebaja = 0;
      let sinCosto = 0;
      const bajoCosto: { id: string; sku: string; nombre: string; precio: number; precioPromocion: number; netoPorUnidad: number; costo: number }[] = [];
      for (const p of productos) {
        const [r] = preciar(
          [{ productoId: p.id, categoriaId: p.categoriaId, precio: p.precio, cantidad, porUnidad: !unidadAdmiteDecimales(p.unidad) }],
          { lista, tramos: [], promociones: [promocion], sucursalId: '', momento },
        );
        if (!r.descuentoPromocion) {
          sinRebaja++;
          continue;
        }
        const antes = redondear(cantidad * r.precioUnitario);
        const total = antes - r.descuentoPromocion;
        ejemplo ??=
          d.tipo === 'lleva_paga'
            ? `${cantidad} ${p.nombre} por ${formatearPesos(total)} (antes ${formatearPesos(antes)})`
            : `${p.nombre} a ${formatearPesos(total)}${POR_UNIDAD_DE[p.unidad] ?? ''} (antes ${formatearPesos(antes)})`;
        const costo = costos?.get(p.id) ?? 0;
        if (!costo) sinCosto++;
        const neto = precioNeto(total, p.exento, iva) / cantidad;
        if (costo > 0 && neto < costo) {
          bajoCosto.push({
            id: p.id, sku: p.sku, nombre: p.nombre, precio: r.precioUnitario, precioPromocion: Math.round(total / cantidad), netoPorUnidad: redondear2(neto), costo: redondear2(costo),
          });
        }
      }
      return {
        resumen: resumenPromocion(d),
        /** Productos activos a los que rebaja. */
        productos: productos.length - sinRebaja,
        /** Del alcance, los que ya cuestan lo mismo o menos (un precio fijo mayor que el de hoy). */
        sinRebaja,
        ignorados,
        ejemplo,
        ...(costos
          ? {
              bajoCosto: { total: bajoCosto.length, datos: bajoCosto.sort((a, b) => a.netoPorUnidad / a.costo - b.netoPorUnidad / b.costo).slice(0, 50) },
              /** No se sabe si pierden plata: su costo no está registrado. */
              sinCosto,
            }
          : {}),
      };
    });
  }

  resultados(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.detalle(q, id);
      const ids = p.alcance === 'productos' ? p.productos.map((x) => x.id) : p.categorias.map((c) => c.id);
      return resultadosPromocion(q, { ...p, ids, sucursalIds: p.sucursales.map((x) => x.id), porPeso: p.tipo === 'lleva_paga' ? POR_PESO : [] }, veCostos(s));
    });
  }

  /** En "lleva N, paga M", los productos por peso del alcance: se venden sin la promoción. */
  private async ignorados(q: Q, tipo: TipoPromocion, alcance: Alcance, ids: string[]) {
    if (tipo !== 'lleva_paga') return { total: 0, nombres: [] as string[] };
    const [r] = await q<{ total: number; nombres: string[] }>(
      `SELECT count(*)::int AS total, COALESCE((array_agg(p.nombre ORDER BY lower(p.nombre)))[1:5], '{}') AS nombres
         FROM productos p WHERE p.activo AND p.unidad = ANY($2::text[]) AND ${SQL_ALCANCE(alcance, '$1')}`,
      [ids, POR_PESO],
    );
    return r;
  }

  private async bloquear(q: Q, id: string) {
    const [p] = await q<{ nombre: string; activa: boolean }>(`SELECT nombre, activa FROM promociones WHERE id = $1 FOR UPDATE`, [id]);
    if (!p) throw new NotFoundException('La promoción no existe');
    return p;
  }

  /** Una promoción corre desde que se guarda: con un inicio anterior, sus resultados contarían días en que no existía. */
  private exigirInicio(desde: string) {
    if (desde < hoyEnChile()) throw new BadRequestException('La promoción no puede empezar antes de hoy');
  }

  private async fijarAlcance(q: Q, tenantId: string, id: string, d: z.infer<typeof PromocionSchema>) {
    // Los nombres de tabla y columna vienen del código, nunca del cliente.
    const partes = [
      { tabla: 'promocion_productos', columna: 'producto_id', origen: 'productos', ids: d.productoIds, falta: 'Uno de los productos no existe' },
      { tabla: 'promocion_categorias', columna: 'categoria_id', origen: 'categorias', ids: d.categoriaIds, falta: 'Una de las categorías no existe' },
      { tabla: 'promocion_sucursales', columna: 'sucursal_id', origen: 'sucursales', ids: d.sucursalIds, falta: 'Una de las sucursales no existe' },
    ];
    for (const p of partes) {
      await q(`DELETE FROM ${p.tabla} WHERE promocion_id = $1`, [id]);
      if (!p.ids.length) continue;
      const filas = await q(
        `INSERT INTO ${p.tabla} (tenant_id, promocion_id, ${p.columna}) SELECT $1, $2, o.id FROM ${p.origen} o WHERE o.id = ANY($3::uuid[]) RETURNING 1`,
        [tenantId, id, p.ids],
      );
      if (filas.length !== p.ids.length) throw new BadRequestException(p.falta);
    }
    if (d.tipo === 'lleva_paga' && d.alcance === 'productos') {
      const [{ sirven }] = await q<{ sirven: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM productos WHERE id = ANY($1::uuid[]) AND unidad <> ALL($2::text[])) AS sirven`,
        [d.productoIds, POR_PESO],
      );
      if (!sirven) throw new BadRequestException(`Una promoción ${d.lleva}x${d.paga} es para productos que se venden por unidad: los que elegiste se venden por peso o medida`);
    }
  }

  private nombresDe(p: { productos: { nombre: string }[]; categorias: { nombre: string }[] }) {
    return [...p.productos, ...p.categorias].map((x) => x.nombre);
  }

  private paraAuditar(p: Awaited<ReturnType<PromocionesService['detalle']>>) {
    return {
      nombre: p.nombre, promocion: `${resumenPromocion(p)}${p.combinable ? ', combinando productos' : ''}`,
      alcance: { todo: 'Todos los productos', categorias: 'Algunas categorías', productos: 'Algunos productos' }[p.alcance],
      sucursales: p.sucursales.length ? p.sucursales.map((x) => x.nombre) : 'Todas', lista: p.lista?.nombre ?? null, desde: p.desde, hasta: p.hasta,
      dias: p.dias.length ? p.dias.map((n) => DIAS[n - 1]) : 'Todos', horario: p.horaDesde ? `${p.horaDesde} a ${p.horaHasta}` : null, activa: p.activa,
    };
  }
}

const POR_UNIDAD_DE: Record<string, string> = { KG: ' el kilo', MT: ' el metro', LT: ' el litro' };
