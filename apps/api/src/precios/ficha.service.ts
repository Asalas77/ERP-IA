import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { formatearPesos, precioDeLista, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { aProductoPrecio, costosDeHoy, costoYMargen, PrecioSchema, ProductoPrecio } from './comun';
import { categoriasConSuperiores, completarListas, FilaLista } from './contexto';
import { promocionesDelProducto } from './promociones.service';
import { tasaIva } from '../impuestos/parametros';

export const TramosSchema = z.object({
  /** Todos los precios por cantidad del producto: reemplazan a los que tenía. */
  tramos: z
    .array(
      z.object({
        /** Sin lista, vale para todos los clientes. */
        listaId: z.string().uuid().nullable().default(null),
        desde: z.number().positive('La cantidad debe ser mayor que cero').max(1_000_000).multipleOf(0.001, 'Usa hasta tres decimales'),
        precio: PrecioSchema,
      }),
    )
    .max(100),
});

const cantidad = (n: number) => String(n).replace('.', ',');

/** Todos los precios de un producto: el de cada lista, los que dependen de la cantidad y sus promociones. */
@Injectable()
export class FichaPreciosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => this.ficha(q, s, await this.producto(q, id)));
  }

  private async ficha(q: Q, s: Sesion, p: ProductoPrecio) {
    const superiores = await categoriasConSuperiores(q);
    const filas = await q<FilaLista>(`SELECT id, nombre, ajuste_porcentaje, redondeo FROM listas_precios WHERE activa ORDER BY lower(nombre)`);
    const listas = await completarListas(q, filas, [p.id], async () => superiores);
    const costo = veCostos(s) ? (await costosDeHoy(q, [p.id])).get(p.id)! : null;
    const iva = await tasaIva(q);
    const conMargen = (precio: number) => (costo === null ? {} : { margenPct: costoYMargen({ precio, exento: p.exento }, costo, iva).margenPct });
    return {
      precio: p.precio,
      ...conMargen(p.precio),
      listas: listas.map((l) => {
        const precio = precioDeLista(p, l);
        return { id: l.id, nombre: l.nombre, precio, precioPropio: l.productos[p.id] ?? null, ...conMargen(precio) };
      }),
      tramos: (await this.tramos(q, p.id)).map((t) => ({ ...t, ...conMargen(t.precio) })),
      promociones: await promocionesDelProducto(q, p, p.categoriaId ? (superiores.get(p.categoriaId) ?? []) : []),
    };
  }

  /** Reemplaza los precios por cantidad. En cada lista, cada tramo debe rebajar el precio del anterior (el primero, el de la lista). */
  guardarTramos(s: Sesion, id: string, d: z.infer<typeof TramosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.producto(q, id, true);
      const antes = await this.tramos(q, id);
      const listaIds = [...new Set(d.tramos.map((t) => t.listaId).filter((x): x is string => x !== null))];
      const filas = await q<FilaLista>(`SELECT id, nombre, ajuste_porcentaje, redondeo FROM listas_precios WHERE id = ANY($1::uuid[])`, [listaIds]);
      if (filas.length !== listaIds.length) throw new BadRequestException('Una de las listas de precios no existe');
      const listas = await completarListas(q, filas, [id]);

      const porUnidad = !unidadAdmiteDecimales(p.unidad);
      for (const lista of [null, ...listas]) {
        const donde = lista ? ` en la lista ${lista.nombre}` : '';
        const tramos = d.tramos.filter((t) => t.listaId === (lista?.id ?? null)).sort((a, b) => a.desde - b.desde);
        let anterior = { desde: 0, precio: precioDeLista(p, lista) };
        for (const t of tramos) {
          if (porUnidad && !Number.isInteger(t.desde)) throw new BadRequestException(`${p.nombre} se vende por unidades: la cantidad debe ser entera`);
          if (porUnidad && t.desde < 2) throw new BadRequestException('Un precio por cantidad parte desde 2 unidades: para una, cambia el precio del producto');
          if (t.desde === anterior.desde) throw new BadRequestException(`Hay dos precios desde ${cantidad(t.desde)}${donde}`);
          if (t.precio >= anterior.precio) {
            throw new BadRequestException(
              `Desde ${cantidad(t.desde)}${donde}, ${formatearPesos(t.precio)} no rebaja el precio de ${formatearPesos(anterior.precio)}${anterior.desde ? ` que ya tiene desde ${cantidad(anterior.desde)}` : ''}`,
            );
          }
          anterior = t;
        }
      }

      await q(`DELETE FROM precios_cantidad WHERE producto_id = $1`, [id]);
      await q(
        `INSERT INTO precios_cantidad (tenant_id, producto_id, lista_id, desde, precio)
         SELECT $1, $2, x."listaId", x.desde, x.precio FROM jsonb_to_recordset($3::jsonb) AS x("listaId" uuid, desde numeric, precio bigint)`,
        [s.tenantId, id, JSON.stringify(d.tramos)],
      );
      const despues = await this.tramos(q, id);
      const describir = (tramos: typeof antes) => tramos.map((t) => `${t.lista ? `${t.lista}, ` : ''}desde ${cantidad(t.desde)}: ${formatearPesos(t.precio)}`);
      const cambios = this.auditoria.diferencias({ preciosPorCantidad: describir(antes) }, { preciosPorCantidad: describir(despues) });
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return this.ficha(q, s, p);
    });
  }

  private async producto(q: Q, id: string, bloquear = false): Promise<ProductoPrecio> {
    const [p] = await q(`SELECT id, sku, nombre, unidad, categoria_id, precio, exento FROM productos WHERE id = $1 ${bloquear ? 'FOR UPDATE' : ''}`, [id]);
    if (!p) throw new NotFoundException('El producto no existe');
    return aProductoPrecio(p);
  }

  /** Incluye los de listas inactivas: si no, al guardar se perderían. */
  private async tramos(q: Q, productoId: string) {
    const filas = await q<{ lista_id: string | null; lista: string | null; desde: string; precio: string }>(
      `SELECT t.lista_id, l.nombre AS lista, t.desde, t.precio FROM precios_cantidad t LEFT JOIN listas_precios l ON l.id = t.lista_id
        WHERE t.producto_id = $1 ORDER BY lower(l.nombre) NULLS FIRST, t.desde`,
      [productoId],
    );
    return filas.map((t) => ({ listaId: t.lista_id, lista: t.lista, desde: Number(t.desde), precio: Number(t.precio) }));
  }
}
