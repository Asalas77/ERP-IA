import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { precioDeLista } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { AjusteSchema, aProductoPrecio, CON_SUBCATEGORIAS, costosDeHoy, costoYMargen, patronesDe, PrecioSchema, RedondeoSchema, SIN_TILDES } from './comun';
import { completarListas, FilaLista } from './contexto';
import { parcial } from '../comun/parcial';
import { exigirVersion, resumenDe } from '../comun/version';
import { tasaIva } from '../impuestos/parametros';

const campos = {
  nombre: z.string().trim().min(2).max(60),
  /** Ajuste general sobre el precio de góndola, en porcentaje. */
  ajustePorcentaje: AjusteSchema,
  /** A cuántos pesos se redondea el precio ajustado. */
  redondeo: RedondeoSchema,
  activa: z.boolean(),
  /** Ajustes propios de algunas categorías, que valen también en sus subcategorías. Reemplazan a los que había. */
  categorias: z.array(z.object({ categoriaId: z.string().uuid(), ajustePorcentaje: AjusteSchema })).max(500),
};
export const ListaSchema = z.object({
  id: z.string().uuid().optional(),
  nombre: campos.nombre,
  ajustePorcentaje: campos.ajustePorcentaje.default(0),
  redondeo: campos.redondeo.default(1),
  activa: campos.activa.default(true),
  categorias: campos.categorias.default([]),
});
export const ActualizarListaSchema = parcial(z.object(campos));

export const ProductosListaSchema = z.object({
  buscar: z.string().trim().max(80).optional(),
  /** Incluye sus subcategorías. */
  categoriaId: z.string().uuid().optional(),
  /** Solo los que tienen un precio propio en la lista. */
  soloPropios: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const PreciosListaSchema = z.object({
  /** `precio` nulo quita el precio propio: el producto vuelve al ajuste de la lista. */
  productos: z.array(z.object({ productoId: z.string().uuid(), precio: PrecioSchema.nullable() })).min(1).max(1000, 'Guarda hasta 1.000 precios por vez'),
});

interface FilaListaUso extends FilaLista {
  activa: boolean;
  clientes: number;
  sucursales: number;
  precios_propios: number;
}

const SQL_LISTAS = `
  SELECT l.id, l.nombre, l.ajuste_porcentaje, l.redondeo, l.activa,
         (SELECT count(*)::int FROM clientes c WHERE c.lista_precio_id = l.id) AS clientes,
         (SELECT count(*)::int FROM sucursales s WHERE s.lista_precio_id = l.id) AS sucursales,
         (SELECT count(*)::int FROM lista_precio_productos x JOIN productos p ON p.id = x.producto_id WHERE x.lista_id = l.id AND p.activo) AS precios_propios
    FROM listas_precios l`;

const aLista = (l: FilaListaUso) => ({
  id: l.id, nombre: l.nombre, ajustePorcentaje: Number(l.ajuste_porcentaje), redondeo: Number(l.redondeo), activa: l.activa,
  clientes: l.clientes, sucursales: l.sucursales, preciosPropios: l.precios_propios,
});

const contar = (n: number, uno: string, varios: string) => (n ? `${n} ${n === 1 ? uno : varios}` : null);

/** Listas de precios: ajuste general, ajustes por categoría y precios propios. El precio lo calcula `precioDeLista`. */
@Injectable()
export class ListasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => (await q<FilaListaUso>(`${SQL_LISTAS} ORDER BY l.activa DESC, lower(l.nombre)`)).map(aLista));
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, id));
  }

  private async detalle(q: Q, id: string) {
    const [l] = await q<FilaListaUso>(`${SQL_LISTAS} WHERE l.id = $1`, [id]);
    if (!l) throw new NotFoundException('La lista de precios no existe');
    const categorias = await q<{ id: string; nombre: string; ajuste_porcentaje: string }>(
      `SELECT c.id, c.nombre, x.ajuste_porcentaje FROM lista_precio_categorias x JOIN categorias c ON c.id = x.categoria_id
        WHERE x.lista_id = $1 ORDER BY lower(c.nombre), c.id`,
      [id],
    );
    const lista = { ...aLista(l), categorias: categorias.map((c) => ({ categoriaId: c.id, nombre: c.nombre, ajustePorcentaje: Number(c.ajuste_porcentaje) })) };
    return { ...lista, version: await this.version(q, lista) };
  }

  /**
   * Tiene dos partes: la de los datos de la lista y la de sus precios propios. Se guardan por separado, así que cambiar una no
   * choca con quien está editando la otra.
   */
  private async version(q: Q, l: { id: string; nombre: string; ajustePorcentaje: number; redondeo: number; activa: boolean; categorias: { categoriaId: string; ajustePorcentaje: number }[] }) {
    const [{ precios }] = await q<{ precios: string | null }>(`SELECT md5(string_agg(producto_id || ':' || precio, ',' ORDER BY producto_id)) AS precios FROM lista_precio_productos WHERE lista_id = $1`, [l.id]);
    const datos = resumenDe([l.nombre, l.ajustePorcentaje, l.redondeo, l.activa, l.categorias.map((c) => [c.categoriaId, c.ajustePorcentaje]).sort()]);
    return `${datos}.${precios ?? 'sin-precios'}`;
  }

  crear(s: Sesion, d: z.infer<typeof ListaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.id && (await q(`SELECT 1 FROM listas_precios WHERE id = $1`, [d.id])).length) return this.detalle(q, d.id);
      // Un doble clic puede llegar justo entre la consulta anterior y esta: la lista «repetida» es la misma.
      await this.exigirNombreLibre(q, d.nombre, d.id ?? null);
      const [creada] = await q<{ id: string }>(
        `INSERT INTO listas_precios (id, tenant_id, nombre, ajuste_porcentaje, redondeo, activa) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6)
         ON CONFLICT DO NOTHING RETURNING id`,
        [d.id ?? null, s.tenantId, d.nombre, d.ajustePorcentaje, d.redondeo, d.activa],
      );
      if (!creada) {
        // Otra petición la creó mientras tanto: la misma si coincide el id; si no, otra con el mismo nombre.
        if (d.id && (await q(`SELECT 1 FROM listas_precios WHERE id = $1`, [d.id])).length) return this.detalle(q, d.id);
        throw new ConflictException('Ya tienes una lista con ese nombre');
      }
      const { id } = creada;
      await this.fijarCategorias(q, s.tenantId, id, d.categorias);
      const lista = await this.detalle(q, id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'lista_precios', entidadId: id, accion: 'crear', cambios: this.paraAuditar(lista), ip: s.ip,
      });
      return lista;
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarListaSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.bloquear(q, id);
      const antes = await this.detalle(q, id);
      await exigirVersion(q, { leida: version, entidad: 'lista_precios', id, actual: async () => antes, parte: (v) => v.split('.')[0] });
      if (d.nombre) await this.exigirNombreLibre(q, d.nombre, id);
      await q(
        `UPDATE listas_precios SET nombre = COALESCE($2, nombre), ajuste_porcentaje = COALESCE($3, ajuste_porcentaje), redondeo = COALESCE($4, redondeo),
                activa = COALESCE($5, activa), actualizada_en = now() WHERE id = $1`,
        [id, d.nombre ?? null, d.ajustePorcentaje ?? null, d.redondeo ?? null, d.activa ?? null],
      );
      if (d.categorias) await this.fijarCategorias(q, s.tenantId, id, d.categorias);
      const despues = await this.detalle(q, id);
      const cambios = this.auditoria.diferencias(this.paraAuditar(antes), this.paraAuditar(despues));
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'lista_precios', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return despues;
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre } = await this.bloquear(q, id);
      const [u] = await q<{ clientes: number; sucursales: number; promociones: number; vendida: boolean }>(
        `SELECT (SELECT count(*)::int FROM clientes WHERE lista_precio_id = $1) AS clientes,
                (SELECT count(*)::int FROM sucursales WHERE lista_precio_id = $1) AS sucursales,
                (SELECT count(*)::int FROM promociones WHERE lista_id = $1) AS promociones,
                EXISTS (SELECT 1 FROM venta_lineas WHERE lista_precio_id = $1) OR EXISTS (SELECT 1 FROM cotizacion_lineas WHERE lista_precio_id = $1)
                  OR EXISTS (SELECT 1 FROM pedido_lineas WHERE lista_precio_id = $1) AS vendida`,
        [id],
      );
      const usos = [
        contar(u.clientes, 'cliente', 'clientes'), contar(u.sucursales, 'sucursal', 'sucursales'), contar(u.promociones, 'promoción', 'promociones'),
        u.vendida ? 'ventas o cotizaciones con sus precios' : null,
      ].filter(Boolean);
      if (usos.length) {
        throw new ConflictException(`«${nombre}» no se puede eliminar porque tiene ${usos.join(', ')}. Puedes desactivarla: deja de aplicarse y se conserva su historial`);
      }
      await q(`DELETE FROM listas_precios WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'lista_precios', entidadId: id, accion: 'eliminar', cambios: { nombre }, ip: s.ip });
    });
  }

  /** Productos activos con su precio de góndola y el que tienen en la lista. */
  productos(s: Sesion, id: string, f: z.infer<typeof ProductosListaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [fila] = await q<FilaLista>(`SELECT id, nombre, ajuste_porcentaje, redondeo FROM listas_precios WHERE id = $1`, [id]);
      if (!fila) throw new NotFoundException('La lista de precios no existe');
      const condiciones = `p.activo
        AND ($1::text[] IS NULL OR ${SIN_TILDES('p.nombre')} LIKE ALL($1::text[]) OR lower(p.sku) = lower($2)
             OR EXISTS (SELECT 1 FROM codigos_barra cb WHERE cb.producto_id = p.id AND cb.codigo = $2))
        AND ($3::uuid[] IS NULL OR p.categoria_id IN ${CON_SUBCATEGORIAS('$3')})
        AND (NOT $4::boolean OR EXISTS (SELECT 1 FROM lista_precio_productos x WHERE x.producto_id = p.id AND x.lista_id = $5))`;
      const params = [patronesDe(f.buscar), f.buscar || null, f.categoriaId ? [f.categoriaId] : null, f.soloPropios ?? false, id];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM productos p WHERE ${condiciones}`, params);
      const filas = await q(
        `SELECT p.id, p.sku, p.nombre, p.unidad, p.categoria_id, p.precio, p.exento, c.nombre AS categoria
           FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id
          WHERE ${condiciones} ORDER BY lower(p.nombre), p.sku LIMIT $6 OFFSET $7`,
        [...params, f.limite, f.desde],
      );
      const ids = filas.map((p) => p.id as string);
      const [lista] = await completarListas(q, [fila], ids);
      const costos = veCostos(s) ? await costosDeHoy(q, ids) : null;
      const iva = await tasaIva(q);
      return {
        datos: filas.map((x) => {
          const p = aProductoPrecio(x);
          const precioLista = precioDeLista(p, lista);
          return {
            ...p, categoria: x.categoria as string | null, precioLista, precioPropio: lista.productos[p.id] ?? null,
            ...(costos ? costoYMargen({ precio: precioLista, exento: p.exento }, costos.get(p.id)!, iva) : {}),
          };
        }),
        total,
        /** La de la lista: se envía al guardar estos precios. */
        version: (await this.detalle(q, id)).version,
      };
    });
  }

  guardarPrecios(s: Sesion, id: string, d: z.infer<typeof PreciosListaSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const { nombre } = await this.bloquear(q, id);
      const nuevos = new Map(d.productos.map((p) => [p.productoId, p.precio]));
      if (nuevos.size !== d.productos.length) throw new BadRequestException('Hay un producto repetido');
      const productos = await q<{ id: string; sku: string; nombre: string; antes: string | null }>(
        `SELECT p.id, p.sku, p.nombre, x.precio AS antes
           FROM productos p LEFT JOIN lista_precio_productos x ON x.producto_id = p.id AND x.lista_id = $1 WHERE p.id = ANY($2::uuid[]) ORDER BY lower(p.nombre)`,
        [id, [...nuevos.keys()]],
      );
      if (productos.length !== nuevos.size) throw new BadRequestException('Uno de los productos no existe');
      await exigirVersion(q, {
        leida: version, entidad: 'lista_precios', id, parte: (v) => v.split('.')[1] ?? v, acciones: ['cambiar_precios'],
        // Con el precio propio que hoy tiene cada producto que se quería guardar.
        actual: async () => ({ ...(await this.detalle(q, id)), productos: productos.map((p) => ({ productoId: p.id, sku: p.sku, nombre: p.nombre, precio: p.antes === null ? null : Number(p.antes) })) }),
      });
      const cambian = productos.map((p) => ({ ...p, antes: p.antes === null ? null : Number(p.antes), despues: nuevos.get(p.id)! })).filter((p) => p.antes !== p.despues);
      if (!cambian.length) return { cambiados: 0, version: (await this.detalle(q, id)).version };
      // La API de integración entrega los precios propios con la lista.
      await q(`UPDATE listas_precios SET actualizada_en = now() WHERE id = $1`, [id]);
      await q(`DELETE FROM lista_precio_productos WHERE lista_id = $1 AND producto_id = ANY($2::uuid[])`, [id, cambian.map((p) => p.id)]);
      await q(
        `INSERT INTO lista_precio_productos (tenant_id, lista_id, producto_id, precio)
         SELECT $1, $2, x.id, x.despues FROM jsonb_to_recordset($3::jsonb) AS x(id uuid, despues bigint) WHERE x.despues IS NOT NULL`,
        [s.tenantId, id, JSON.stringify(cambian.map((p) => ({ id: p.id, despues: p.despues })))],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'lista_precios', entidadId: id, accion: 'cambiar_precios',
        // Con cientos de cambios queda el detalle de los primeros; el resto se ve en la lista.
        cambios: { lista: nombre, productos: cambian.length, ...Object.fromEntries(cambian.slice(0, 50).map((p) => [`${p.sku} ${p.nombre}`, { antes: p.antes, despues: p.despues }])) },
        ip: s.ip,
      });
      return { cambiados: cambian.length, version: (await this.detalle(q, id)).version };
    });
  }

  /** Bloquea la lista: dos personas que la editan (o una que la elimina y otra que la asigna) pasan de a una. */
  private async bloquear(q: Q, id: string) {
    const [l] = await q<{ nombre: string }>(`SELECT nombre FROM listas_precios WHERE id = $1 FOR UPDATE`, [id]);
    if (!l) throw new NotFoundException('La lista de precios no existe');
    return l;
  }

  private async exigirNombreLibre(q: Q, nombre: string, id: string | null) {
    const [otra] = await q(`SELECT 1 FROM listas_precios WHERE lower(nombre) = lower($1) AND ($2::uuid IS NULL OR id <> $2)`, [nombre, id]);
    if (otra) throw new ConflictException('Ya tienes una lista con ese nombre');
  }

  private async fijarCategorias(q: Q, tenantId: string, listaId: string, categorias: z.infer<typeof ListaSchema>['categorias']) {
    if (new Set(categorias.map((c) => c.categoriaId)).size !== categorias.length) throw new BadRequestException('Hay una categoría repetida');
    await q(`DELETE FROM lista_precio_categorias WHERE lista_id = $1`, [listaId]);
    const filas = await q(
      `INSERT INTO lista_precio_categorias (tenant_id, lista_id, categoria_id, ajuste_porcentaje)
       SELECT $1, $2, c.id, x.ajuste FROM jsonb_to_recordset($3::jsonb) AS x(id uuid, ajuste numeric) JOIN categorias c ON c.id = x.id RETURNING 1`,
      [tenantId, listaId, JSON.stringify(categorias.map((c) => ({ id: c.categoriaId, ajuste: c.ajustePorcentaje })))],
    );
    if (filas.length !== categorias.length) throw new BadRequestException('Una de las categorías no existe');
  }

  private paraAuditar(l: Awaited<ReturnType<ListasService['detalle']>>) {
    return {
      nombre: l.nombre, ajustePorcentaje: l.ajustePorcentaje, redondeo: l.redondeo, activa: l.activa,
      categorias: l.categorias.map((c) => `${c.nombre}: ${c.ajustePorcentaje} %`),
    };
  }
}
