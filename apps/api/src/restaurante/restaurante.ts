import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { DeSucursal } from '../permisos/sucursales';

const ComandasSchema = z.object({ sucursalId: z.string().uuid(), estacion: z.enum(['cocina', 'bar']) });

const Opcion = z.object({
  /** Con id se actualiza la opción existente; sin id se crea. */
  id: z.string().uuid().optional(),
  nombre: z.string().trim().min(1).max(60),
  precioExtra: z.number().int().min(0).max(1_000_000).default(0),
  activo: z.boolean().default(true),
});

export const GrupoModificadoresSchema = z.object({
  nombre: z.string().trim().min(1).max(60),
  obligatorio: z.boolean().default(false),
  maximo: z.number().int().min(1).max(20).default(1),
  opciones: z.array(Opcion).min(1).max(40),
});
export const ActualizarGrupoSchema = z.object({
  nombre: z.string().trim().min(1).max(60).optional(),
  obligatorio: z.boolean().optional(),
  maximo: z.number().int().min(1).max(20).optional(),
  activo: z.boolean().optional(),
  /** Reemplaza la lista: las opciones que no vienen quedan inactivas (las ventas pasadas las conservan por nombre). */
  opciones: z.array(Opcion).min(1).max(40).optional(),
});

export interface OpcionElegida {
  id: string;
  nombre: string;
  precioExtra: number;
}

interface FilaGrupo {
  id: string;
  nombre: string;
  obligatorio: boolean;
  maximo: number;
  activo: boolean;
  opciones: { id: string; nombre: string; precioExtra: number; activo: boolean }[];
}

/**
 * Valida los modificadores elegidos para un producto: deben ser opciones activas de sus grupos, cumplir los
 * obligatorios y no pasar el máximo de cada grupo. Devuelve las opciones con su nombre y precio vigentes.
 */
export async function resolverModificadores(q: Q, producto: { id: string; nombre: string }, elegidos: string[]): Promise<OpcionElegida[]> {
  const grupos = await q<{ id: string; nombre: string; obligatorio: boolean; maximo: number }>(
    `SELECT g.id, g.nombre, g.obligatorio, g.maximo FROM producto_grupos_modificadores pg
       JOIN grupos_modificadores g ON g.id = pg.grupo_id WHERE pg.producto_id = $1 AND g.activo ORDER BY pg.orden`,
    [producto.id],
  );
  if (!grupos.length && !elegidos.length) return [];
  const unicos = [...new Set(elegidos)];
  if (unicos.length !== elegidos.length) throw new BadRequestException(`Hay un modificador repetido en ${producto.nombre}`);
  const opciones = unicos.length
    ? await q<{ id: string; grupo_id: string; nombre: string; precio_extra: string }>(
        `SELECT id, grupo_id, nombre, precio_extra FROM modificadores WHERE id = ANY($1::uuid[]) AND activo`,
        [unicos],
      )
    : [];
  const deGrupos = new Set(grupos.map((g) => g.id));
  if (opciones.length !== unicos.length || opciones.some((o) => !deGrupos.has(o.grupo_id))) {
    throw new BadRequestException(`Uno de los modificadores no corresponde a ${producto.nombre}`);
  }
  for (const g of grupos) {
    const n = opciones.filter((o) => o.grupo_id === g.id).length;
    if (g.obligatorio && n === 0) throw new BadRequestException(`Elige ${g.nombre.toLowerCase()} para ${producto.nombre}`);
    if (n > g.maximo) throw new BadRequestException(`En ${g.nombre.toLowerCase()} se puede elegir hasta ${g.maximo}`);
  }
  // En el orden de los grupos y, dentro de cada uno, en el orden elegido.
  return grupos.flatMap((g) =>
    unicos
      .map((id) => opciones.find((o) => o.id === id)!)
      .filter((o) => o.grupo_id === g.id)
      .map((o) => ({ id: o.id, nombre: o.nombre, precioExtra: Number(o.precio_extra) })),
  );
}

@Injectable()
export class RestauranteService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listarGrupos(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.gruposEn(q));
  }

  private async gruposEn(q: Q, id?: string): Promise<FilaGrupo[]> {
    const filas = await q<FilaGrupo>(
      `SELECT g.id, g.nombre, g.obligatorio, g.maximo, g.activo,
              COALESCE((SELECT json_agg(json_build_object('id', m.id, 'nombre', m.nombre, 'precioExtra', m.precio_extra, 'activo', m.activo) ORDER BY m.orden, m.nombre)
                          FROM modificadores m WHERE m.grupo_id = g.id), '[]') AS opciones
         FROM grupos_modificadores g WHERE ($1::uuid IS NULL OR g.id = $1::uuid)
        ORDER BY g.activo DESC, lower(g.nombre)`,
      [id ?? null],
    );
    return filas.map((g) => ({ ...g, maximo: Number(g.maximo), opciones: g.opciones.map((o) => ({ ...o, precioExtra: Number(o.precioExtra) })) }));
  }

  crearGrupo(s: Sesion, d: z.infer<typeof GrupoModificadoresSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.nombreLibre(q, d.nombre, null);
      const [g] = await q<{ id: string }>(
        `INSERT INTO grupos_modificadores (tenant_id, nombre, obligatorio, maximo) VALUES ($1,$2,$3,$4) RETURNING id`,
        [s.tenantId, d.nombre, d.obligatorio, d.maximo],
      );
      await this.guardarOpciones(q, s.tenantId, g.id, d.opciones);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_modificadores', entidadId: g.id, accion: 'crear', cambios: d, ip: s.ip,
      });
      return (await this.gruposEn(q, g.id))[0];
    });
  }

  actualizarGrupo(s: Sesion, id: string, d: z.infer<typeof ActualizarGrupoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT 1 FROM grupos_modificadores WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('El grupo de modificadores no existe');
      if (d.nombre) await this.nombreLibre(q, d.nombre, id);
      await q(
        `UPDATE grupos_modificadores SET nombre = COALESCE($2, nombre), obligatorio = COALESCE($3, obligatorio),
                maximo = COALESCE($4, maximo), activo = COALESCE($5, activo) WHERE id = $1`,
        [id, d.nombre ?? null, d.obligatorio ?? null, d.maximo ?? null, d.activo ?? null],
      );
      if (d.opciones) await this.guardarOpciones(q, s.tenantId, id, d.opciones);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_modificadores', entidadId: id, accion: 'editar', cambios: d, ip: s.ip,
      });
      return (await this.gruposEn(q, id))[0];
    });
  }

  private async nombreLibre(q: Q, nombre: string, id: string | null) {
    const [otro] = await q(`SELECT 1 FROM grupos_modificadores WHERE lower(nombre) = lower($1) AND ($2::uuid IS NULL OR id <> $2::uuid)`, [nombre, id]);
    if (otro) throw new BadRequestException(`Ya existe un grupo llamado "${nombre}"`);
  }

  private async guardarOpciones(q: Q, tenantId: string, grupoId: string, opciones: z.infer<typeof Opcion>[]) {
    const nombres = opciones.map((o) => o.nombre.toLowerCase());
    if (new Set(nombres).size !== nombres.length) throw new BadRequestException('Hay opciones con el mismo nombre');
    const existentes = new Set((await q<{ id: string }>(`SELECT id FROM modificadores WHERE grupo_id = $1`, [grupoId])).map((m) => m.id));
    const conservadas: string[] = [];
    for (const [orden, o] of opciones.entries()) {
      if (o.id) {
        if (!existentes.has(o.id)) throw new BadRequestException(`La opción ${o.nombre} no es de este grupo`);
        await q(`UPDATE modificadores SET nombre = $2, precio_extra = $3, activo = $4, orden = $5 WHERE id = $1`, [o.id, o.nombre, o.precioExtra, o.activo, orden]);
        conservadas.push(o.id);
      } else {
        const [m] = await q<{ id: string }>(
          `INSERT INTO modificadores (tenant_id, grupo_id, nombre, precio_extra, activo, orden) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [tenantId, grupoId, o.nombre, o.precioExtra, o.activo, orden],
        );
        conservadas.push(m.id);
      }
    }
    await q(`UPDATE modificadores SET activo = false WHERE grupo_id = $1 AND NOT (id = ANY($2::uuid[]))`, [grupoId, conservadas]);
  }

  /** Comandas pendientes de una estación y las últimas despachadas, para la pantalla de cocina o bar. */
  @Consulta(ComandasSchema)
  comandas(s: Sesion, sucursalId: string, estacion: 'cocina' | 'bar') {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string; pedido: number; pedido_serie: string | null; lineas: unknown; estado: string; creada_en: Date; lista_en: Date | null; numero: string | null; mesa: string | null }>(
        `(SELECT co.*, v.numero, v.pedido_serie FROM comandas co LEFT JOIN ventas v ON v.id = co.venta_id
           WHERE co.sucursal_id = $1 AND co.estacion = $2 AND co.estado = 'pendiente' ORDER BY co.creada_en LIMIT 100)
         UNION ALL
         (SELECT co.*, v.numero, v.pedido_serie FROM comandas co LEFT JOIN ventas v ON v.id = co.venta_id
           WHERE co.sucursal_id = $1 AND co.estacion = $2 AND co.estado = 'lista' ORDER BY co.lista_en DESC LIMIT 10)`,
        [sucursalId, estacion],
      );
      return filas.map((c) => ({
        id: c.id, pedido: c.pedido, pedidoSerie: c.pedido_serie, venta: c.numero === null ? null : Number(c.numero), mesa: c.mesa, lineas: c.lineas, estado: c.estado, creadaEn: c.creada_en, listaEn: c.lista_en,
      }));
    });
  }

  marcarLista(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ id: string }>(`UPDATE comandas SET estado = 'lista', lista_en = now() WHERE id = $1 AND estado = 'pendiente' RETURNING id`, [id]);
      if (!c) {
        const [existe] = await q(`SELECT 1 FROM comandas WHERE id = $1`, [id]);
        if (!existe) throw new NotFoundException('La comanda no existe');
      }
      return { ok: true };
    });
  }
}

@ApiTags('Restaurante')
@Controller()
export class RestauranteController {
  constructor(private readonly restaurante: RestauranteService) {}

  @SoloSesion()
  @Get('modificadores')
  grupos(@SesionActual() s: Sesion) {
    return this.restaurante.listarGrupos(s);
  }

  @Requiere('productos.editar')
  @Post('modificadores')
  @Cuerpo(GrupoModificadoresSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.restaurante.crearGrupo(s, GrupoModificadoresSchema.parse(cuerpo));
  }

  @Requiere('productos.editar')
  @Patch('modificadores/:id')
  @Cuerpo(ActualizarGrupoSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.restaurante.actualizarGrupo(s, parsearId(id), ActualizarGrupoSchema.parse(cuerpo));
  }

  @Requiere('ventas.crear')
  @Get('comandas')
  comandas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const { sucursalId, estacion } = ComandasSchema.parse(consulta);
    return this.restaurante.comandas(s, sucursalId, estacion);
  }

  @Requiere('ventas.crear')
  @HttpCode(200)
  @DeSucursal('comandas')
  @Post('comandas/:id/lista')
  lista(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.restaurante.marcarLista(s, parsearId(id));
  }
}
