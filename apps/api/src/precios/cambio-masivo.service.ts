import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { formatearPesos, precioDeLista } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { productosIntegracion } from '../integracion/formas';
import { OutboxService } from '../integracion/outbox.service';
import { precioNeto } from '../produccion/calculo';
import { AjusteSchema, costosDeHoy, costoYMargen, PRECIO_MAXIMO, productosDelAlcance, RedondeoSchema } from './comun';
import { tasaIva } from '../impuestos/parametros';

export const CambioMasivoSchema = z
  .object({
    alcance: z.enum(['todo', 'categorias', 'productos']),
    /** Categorías (con sus subcategorías) o productos, según el alcance. */
    ids: z.array(z.string().uuid()).max(2000).default([]),
    /** 5 sube un 5 %; -5 lo baja. */
    porcentaje: AjusteSchema.refine((p) => p !== 0, 'Indica cuánto cambian los precios'),
    redondeo: RedondeoSchema.default(1),
    /** false: solo muestra cómo quedarían. */
    aplicar: z.boolean().default(false),
  })
  .refine((d) => d.alcance === 'todo' || d.ids.length > 0, { path: ['ids'], message: 'Elige al menos uno' });

/** Productos que se detallan en la vista previa; el total es de todos. */
const MAX_DETALLE = 200;

/** Sube o baja el precio de góndola de muchos productos a la vez. */
@Injectable()
export class CambioMasivoService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly outbox: OutboxService,
  ) {}

  cambiar(s: Sesion, d: z.infer<typeof CambioMasivoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const productos = await productosDelAlcance(q, d.alcance, d.ids);
      // Es el mismo cálculo y redondeo que el ajuste de una lista.
      const ajuste = { id: '', nombre: '', ajustePorcentaje: d.porcentaje, redondeo: d.redondeo, categorias: {}, productos: {} };
      const nuevos = productos.map((p) => ({ ...p, precioNuevo: precioDeLista(p, ajuste) }));
      const cambian = nuevos.filter((p) => p.precioNuevo !== p.precio);
      const pasado = cambian.find((p) => p.precioNuevo > PRECIO_MAXIMO);
      if (pasado) throw new BadRequestException(`${pasado.nombre} quedaría en ${formatearPesos(pasado.precioNuevo)}: es más de lo permitido`);
      if (d.aplicar) {
        await this.aplicar(q, s, d, cambian);
        return { aplicado: true, total: cambian.length };
      }

      const iva = await tasaIva(q);
      const costos = veCostos(s) ? await costosDeHoy(q, cambian.map((p) => p.id)) : null;
      const bajoCosto = (p: (typeof cambian)[number]) => precioNeto(p.precioNuevo, p.exento, iva) < (costos?.get(p.id) ?? 0);
      const perdidas = cambian.filter(bajoCosto);
      return {
        aplicado: false,
        /** Productos que cambian de precio; `sinCambio`, los que el redondeo deja igual. */
        total: cambian.length,
        sinCambio: nuevos.length - cambian.length,
        ...(costos ? { bajoCosto: perdidas.length } : {}),
        // Primero los que quedarían bajo el costo: son los que hay que mirar.
        datos: [...perdidas, ...cambian.filter((p) => !bajoCosto(p))].slice(0, MAX_DETALLE).map((p) => ({
          id: p.id, sku: p.sku, nombre: p.nombre, precio: p.precio, precioNuevo: p.precioNuevo,
          ...(costos ? costoYMargen({ precio: p.precioNuevo, exento: p.exento }, costos.get(p.id)!, iva) : {}),
        })),
      };
    });
  }

  private async aplicar(q: Q, s: Sesion, d: z.infer<typeof CambioMasivoSchema>, cambian: { id: string; precio: number; precioNuevo: number }[]) {
    if (!cambian.length) throw new BadRequestException('Con ese porcentaje y redondeo no cambia ningún precio');
    const datos = JSON.stringify(cambian.map((p) => ({ id: p.id, antes: p.precio, nuevo: p.precioNuevo })));
    // En orden de id, como las ventas, para no trabarse con ellas. Si alguien cambió uno de estos precios recién, no se pisa.
    await q(`SELECT 1 FROM productos WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`, [cambian.map((p) => p.id)]);
    const guardados = await q(
      `UPDATE productos p SET precio = x.nuevo, actualizado_en = now()
         FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, antes bigint, nuevo bigint) WHERE p.id = x.id AND p.precio = x.antes RETURNING 1`,
      [datos],
    );
    if (guardados.length !== cambian.length) throw new ConflictException('Alguien cambió uno de estos precios recién: mira de nuevo cómo quedan');
    const categorias = d.alcance === 'categorias' ? await q<{ nombre: string }>(`SELECT nombre FROM categorias WHERE id = ANY($1::uuid[]) ORDER BY lower(nombre)`, [d.ids]) : [];
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', accion: 'cambio_masivo_precios',
      cambios: {
        porcentaje: d.porcentaje, redondeo: d.redondeo, productos: cambian.length,
        alcance: { todo: 'Todos los productos', categorias: categorias.map((c) => c.nombre), productos: 'Productos elegidos' }[d.alcance],
      },
      ip: s.ip,
    });
    await this.outbox.encolarLote(q, s.tenantId, 'producto.guardado', () => productosIntegracion(q, cambian.map((p) => p.id)));
  }
}
