import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LineaContrato, preciar, repartirContrato, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { comprometidoDe } from '../pedidos/comprometido';
import { cargarContextoPrecios } from '../precios/contexto';
import { redondear3 } from '../produccion/calculo';
import { producto } from './condiciones.service';

export const AlternativosSchema = z.object({
  /** En el orden en que se ofrecen. */
  alternativos: z.array(z.object({ productoId: z.string().uuid(), ambosSentidos: z.boolean().default(false) })).max(20),
});
export const DisponiblesSchema = z.object({ sucursalId: z.string().uuid(), clienteId: z.string().uuid().optional() });

@Injectable()
export class AlternativosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  obtener(s: Sesion, productoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await producto(q, productoId);
      return this.leer(q, productoId);
    });
  }

  /** Los propios, y aparte los que se ofrecen porque el otro producto los declaró en ambos sentidos. */
  private async leer(q: Q, productoId: string) {
    const filas = await q<Record<string, any>>(
      `SELECT p.id, p.sku, p.nombre, p.unidad, a.ambos_sentidos, a.producto_id = $1 AS propio, a.orden
         FROM producto_alternativos a JOIN productos p ON p.id = CASE WHEN a.producto_id = $1 THEN a.alternativo_id ELSE a.producto_id END
        WHERE a.producto_id = $1 OR (a.alternativo_id = $1 AND a.ambos_sentidos)
        ORDER BY propio DESC, a.orden, lower(p.nombre)`,
      [productoId],
    );
    const aFila = (f: Record<string, any>) => ({ producto: { id: f.id as string, sku: f.sku as string, nombre: f.nombre as string, unidad: f.unidad as string }, ambosSentidos: f.ambos_sentidos as boolean });
    const propios = filas.filter((f) => f.propio);
    return { alternativos: propios.map(aFila), desdeOtros: filas.filter((f) => !f.propio && !propios.some((x) => x.id === f.id)).map(aFila) };
  }

  guardar(s: Sesion, productoId: string, d: z.infer<typeof AlternativosSchema>) {
    const ids = d.alternativos.map((x) => x.productoId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay un producto repetido');
    if (ids.includes(productoId)) throw new BadRequestException('Un producto no puede ser alternativa de sí mismo');
    return this.db.tx(s.tenantId, async (q) => {
      const p = await producto(q, productoId, true);
      const otros = await q<{ id: string; nombre: string; tipo: string; pack_de: string | null }>(`SELECT id, nombre, tipo, pack_de FROM productos WHERE id = ANY($1::uuid[])`, [ids]);
      if (otros.length !== ids.length) throw new BadRequestException('Uno de los productos no existe');
      for (const o of otros) {
        if (o.tipo === 'servicio' || p.tipo === 'servicio') throw new BadRequestException('Los servicios no llevan stock: no tienen alternativos');
        if ((o.pack_de ?? o.id) === (p.pack_de ?? productoId)) throw new BadRequestException(`${o.nombre} es el mismo producto en otro formato`);
      }
      const antes = await this.leer(q, productoId);
      await q(`DELETE FROM producto_alternativos WHERE producto_id = $1`, [productoId]);
      for (const [orden, x] of d.alternativos.entries()) {
        await q(`INSERT INTO producto_alternativos (tenant_id, producto_id, alternativo_id, orden, ambos_sentidos) VALUES ($1,$2,$3,$4,$5)`, [
          s.tenantId, productoId, x.productoId, orden, x.ambosSentidos,
        ]);
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: productoId, accion: 'cambiar_alternativos',
        cambios: { antes: antes.alternativos.map((x) => x.producto.nombre), despues: ids }, ip: s.ip,
      });
      return this.leer(q, productoId);
    });
  }

  /** Los alternativos que tienen stock disponible en la sucursal, con el precio que le corresponde a ese cliente ahí. */
  disponibles(s: Sesion, productoId: string, f: z.infer<typeof DisponiblesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await producto(q, productoId);
      if (!(await q(`SELECT 1 FROM sucursales WHERE id = $1`, [f.sucursalId])).length) throw new NotFoundException('La sucursal no existe');
      if (f.clienteId && !(await q(`SELECT 1 FROM clientes WHERE id = $1`, [f.clienteId])).length) throw new NotFoundException('El cliente no existe');
      const { alternativos, desdeOtros } = await this.leer(q, productoId);
      const ids = [...alternativos, ...desdeOtros].map((x) => x.producto.id);
      if (!ids.length) return { datos: [] };
      const filas = await q<{ id: string; sku: string; nombre: string; unidad: string; categoria_id: string | null; precio: string; base: string; factor: string; stock: string }>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, p.categoria_id, p.precio, COALESCE(p.pack_de, p.id) AS base, COALESCE(p.pack_cantidad, 1) AS factor,
                COALESCE((SELECT cantidad FROM stock st WHERE st.producto_id = COALESCE(p.pack_de, p.id) AND st.sucursal_id = $2), 0) AS stock
           FROM productos p WHERE p.activo AND p.id = ANY($1::uuid[])`,
        [ids, f.sucursalId],
      );
      const comprometido = new Map(
        (await comprometidoDe(q, filas.map((x) => x.base))).filter((c) => c.sucursalId === f.sucursalId).map((c) => [c.productoId, c.cantidad]),
      );
      const hay = ids.flatMap((id) => {
        const p = filas.find((x) => x.id === id);
        if (!p) return [];
        const libre = (Number(p.stock) - (comprometido.get(p.base) ?? 0)) / Number(p.factor);
        const disponible = Number(p.factor) === 1 ? redondear3(libre) : Math.floor(redondear3(libre));
        return disponible > 0 ? [{ p, disponible }] : [];
      });
      if (!hay.length) return { datos: [] };
      const contexto = await cargarContextoPrecios(q, { sucursalId: f.sucursalId, clienteId: f.clienteId, productoIds: hay.map((x) => x.p.id) });
      return {
        datos: hay.map(({ p, disponible }) => {
          const linea = {
            productoId: p.id, categoriaId: p.categoria_id, precio: Number(p.precio), cantidad: 1, porUnidad: !unidadAdmiteDecimales(p.unidad),
          };
          let contrato: LineaContrato | undefined;
          try {
            contrato = repartirContrato([linea], contexto.contratos)[0].linea.contrato;
          } catch (e) {
            // Un contrato que ya no alcanza y bloquea: se muestra el precio normal.
            if (!(e instanceof RangeError)) throw e;
          }
          const [x] = preciar([{ ...linea, contrato }], contexto);
          return {
            producto: { id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad }, disponible,
            precio: x.precioUnitario - x.descuentoPromocion, contrato: x.contrato ? { numero: x.contrato.numero } : null,
          };
        }),
      };
    });
  }
}
