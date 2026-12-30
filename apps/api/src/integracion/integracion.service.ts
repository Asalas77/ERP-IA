import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { CLIENTES, type Pagina, paginar, PRODUCTOS, uno } from './formas';
import type { LlaveIntegracion } from './llave.guard';

export const StockSchema = z.object({
  sucursalId: z.string().uuid().optional(),
  productoIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.string().uuid()).max(500).optional()),
});

export const FechaSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').refine((f) => !Number.isNaN(Date.parse(f)), 'Fecha inválida');

export interface Totales {
  clientesActualizados: number;
  productosActualizados: number;
  eventosEmitidos: number;
}

/** Totales de un día (en hora de Chile) para la cuadratura. Los eventos se cuentan hacia `sistema` (o todos). */
export async function totalesDelDia(q: Q, fecha: string, sistema: string | null): Promise<Totales> {
  const dia = (col: string) =>
    `${col} >= ($1::date::timestamp AT TIME ZONE 'America/Santiago') AND ${col} < (($1::date + 1)::timestamp AT TIME ZONE 'America/Santiago')`;
  const [t] = await q<Totales>(
    `SELECT (SELECT count(*)::int FROM clientes WHERE ${dia('actualizado_en')}) AS "clientesActualizados",
            (SELECT count(*)::int FROM productos WHERE ${dia('actualizado_en')}) AS "productosActualizados",
            (SELECT count(*)::int FROM outbox_eventos WHERE ${dia('creado_en')} AND sistema_destino IS NOT NULL AND ($2::text IS NULL OR sistema_destino = $2)
                AND evento <> 'ping') AS "eventosEmitidos"`,
    [fecha, sistema],
  );
  return t;
}

/** Lo que ven y hacen los otros sistemas con su llave (rutas /api/integracion/v1). */
@Injectable()
export class IntegracionService {
  constructor(private readonly db: DbService) {}

  private async empresaDe(q: Q, tenantId: string) {
    const [t] = await q(`SELECT rut, dv, razon_social, giro, direccion, comuna, ciudad, rubro FROM tenants WHERE id = $1`, [tenantId]);
    return t;
  }

  ping(l: LlaveIntegracion) {
    return this.db.tx(l.tenantId, async (q) => {
      const t = await this.empresaDe(q, l.tenantId);
      return {
        ok: true,
        sistema: 'erpia',
        empresa: { rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), razonSocial: t.razon_social },
        llave: { nombre: l.nombre, permisos: l.permisos },
      };
    });
  }

  empresa(l: LlaveIntegracion) {
    return this.db.tx(l.tenantId, async (q) => {
      const t = await this.empresaDe(q, l.tenantId);
      return {
        rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), razonSocial: t.razon_social, giro: t.giro, direccion: t.direccion,
        comuna: t.comuna, ciudad: t.ciudad, rubro: t.rubro,
      };
    });
  }

  async sucursales(l: LlaveIntegracion) {
    const filas = await this.db.tx(l.tenantId, (q) => q(`SELECT id, nombre, direccion, activa FROM sucursales ORDER BY nombre`));
    return { datos: filas.map((s) => ({ id: s.id, nombre: s.nombre, direccion: s.direccion, activa: s.activa })) };
  }

  clientes(l: LlaveIntegracion, f: Pagina) {
    return this.db.tx(l.tenantId, (q) => paginar(q, CLIENTES, f));
  }

  async clientePorRut(l: LlaveIntegracion, texto: string) {
    const rut = parsearRut(texto);
    if (!rut) throw new BadRequestException('RUT inválido: revisa el dígito verificador');
    return this.db.tx(l.tenantId, async (q) => {
      const [c] = await q<{ id: string }>(`SELECT id FROM clientes WHERE rut = $1`, [rut.cuerpo]);
      if (!c) throw new NotFoundException('No hay un cliente con ese RUT');
      return (await uno(q, CLIENTES, c.id))!;
    });
  }

  productos(l: LlaveIntegracion, f: Pagina) {
    return this.db.tx(l.tenantId, (q) => paginar(q, PRODUCTOS, f));
  }

  async stock(l: LlaveIntegracion, f: z.infer<typeof StockSchema>) {
    const filas = await this.db.tx(l.tenantId, (q) =>
      q(
        `SELECT s.producto_id, s.sucursal_id, s.cantidad, p.costo_promedio
           FROM stock s JOIN productos p ON p.id = s.producto_id
          WHERE ($1::uuid IS NULL OR s.sucursal_id = $1::uuid) AND ($2::uuid[] IS NULL OR s.producto_id = ANY($2::uuid[]))
          ORDER BY s.producto_id, s.sucursal_id
          LIMIT 5000`,
        [f.sucursalId ?? null, f.productoIds ?? null],
      ),
    );
    return {
      datos: filas.map((s) => ({
        productoId: s.producto_id, sucursalId: s.sucursal_id, cantidad: Number(s.cantidad), costoPromedio: Number(s.costo_promedio),
      })),
    };
  }

  async cuadratura(l: LlaveIntegracion, fecha: string) {
    const totales = await this.db.tx(l.tenantId, (q) => totalesDelDia(q, fecha, l.sistema === 'otro' ? null : l.sistema));
    return { fecha, totales };
  }
}
