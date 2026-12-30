import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';

const Cantidad = z.number().positive().max(1e9).multipleOf(0.001, 'Usa hasta tres decimales').nullish().transform((v) => v ?? null);

export const ReposicionSchema = z.object({
  proveedores: z
    .array(
      z.object({
        proveedorId: z.string().uuid(),
        preferido: z.boolean().default(false),
        plazoDias: z.number().int().min(0).max(365).nullish().transform((v) => v ?? null),
        compraMinima: Cantidad,
        multiplo: Cantidad,
        costoPactado: z.number().min(0).max(1e10).nullish().transform((v) => v ?? null),
      }),
    )
    .max(30),
});

/** Con qué condiciones se le compra un producto a cada proveedor. */
@Injectable()
export class CondicionesService {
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

  private async leer(q: Q, productoId: string) {
    const filas = await q<Record<string, any>>(
      `SELECT c.*, pr.razon_social, pr.plazo_dias AS plazo_general FROM producto_proveedores c JOIN proveedores pr ON pr.id = c.proveedor_id
        WHERE c.producto_id = $1 ORDER BY c.preferido DESC, lower(pr.razon_social)`,
      [productoId],
    );
    const numero = (v: unknown) => (v === null ? null : Number(v));
    return {
      proveedores: filas.map((f) => ({
        proveedor: { id: f.proveedor_id as string, razonSocial: f.razon_social as string, plazoDias: numero(f.plazo_general) },
        preferido: f.preferido as boolean, plazoDias: numero(f.plazo_dias), compraMinima: numero(f.compra_minima), multiplo: numero(f.multiplo),
        costoPactado: numero(f.costo_pactado),
      })),
    };
  }

  guardar(s: Sesion, productoId: string, d: z.infer<typeof ReposicionSchema>) {
    const ids = d.proveedores.map((x) => x.proveedorId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay un proveedor repetido');
    if (d.proveedores.filter((x) => x.preferido).length > 1) throw new BadRequestException('Elige un solo proveedor preferido');
    return this.db.tx(s.tenantId, async (q) => {
      const p = await producto(q, productoId, true);
      if (p.tipo !== 'simple' && p.tipo !== 'pesable') throw new BadRequestException('Solo se compran productos simples o por peso');
      const enteros = d.proveedores.every((x) => [x.compraMinima, x.multiplo].every((n) => n === null || Number.isInteger(n)));
      if (!unidadAdmiteDecimales(p.unidad) && !enteros) throw new BadRequestException(`${p.nombre} se cuenta por unidades: el mínimo y el múltiplo van enteros`);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM proveedores WHERE id = ANY($1::uuid[])`, [ids]);
      if (n !== ids.length) throw new BadRequestException('Uno de los proveedores no existe');
      const antes = await this.leer(q, productoId);
      await q(`DELETE FROM producto_proveedores WHERE producto_id = $1`, [productoId]);
      for (const x of d.proveedores) {
        await q(
          `INSERT INTO producto_proveedores (tenant_id, producto_id, proveedor_id, preferido, plazo_dias, compra_minima, multiplo, costo_pactado)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [s.tenantId, productoId, x.proveedorId, x.preferido, x.plazoDias, x.compraMinima, x.multiplo, x.costoPactado],
        );
      }
      const despues = await this.leer(q, productoId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: productoId, accion: 'cambiar_reposicion',
        cambios: { antes: antes.proveedores, despues: despues.proveedores }, ip: s.ip,
      });
      return despues;
    });
  }
}

/** El producto, o 404; con `bloquear`, nadie más lo cambia hasta terminar. */
export async function producto(q: Q, id: string, bloquear = false) {
  const [p] = await q<{ nombre: string; tipo: string; unidad: string; pack_de: string | null }>(
    `SELECT nombre, tipo, unidad, pack_de FROM productos WHERE id = $1${bloquear ? ' FOR NO KEY UPDATE' : ''}`,
    [id],
  );
  if (!p) throw new NotFoundException('El producto no existe');
  return p;
}
