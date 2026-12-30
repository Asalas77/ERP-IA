import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Injectable, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConVersion, exigirVersion, resumenDe, VersionLeida } from '../comun/version';

export const CategoriaSchema = z.object({
  nombre: z.string().trim().min(1).max(60),
  padreId: z.string().uuid().nullish().transform((v) => v ?? null),
  /** Dónde se prepara lo de esta categoría (restaurante): su comanda sale en esa estación. */
  estacion: z.enum(['cocina', 'bar']).nullish().transform((v) => v ?? null),
});
export const ActualizarCategoriaSchema = z.object({
  nombre: z.string().trim().min(1).max(60).optional(),
  activa: z.boolean().optional(),
  orden: z.number().int().min(0).max(10000).optional(),
  estacion: z.enum(['cocina', 'bar']).nullable().optional(),
});

interface FilaCategoria {
  id: string;
  nombre: string;
  padre_id: string | null;
  orden: number;
  activa: boolean;
  estacion: 'cocina' | 'bar' | null;
  productos?: number;
}

const aCategoria = (f: FilaCategoria) => ({
  id: f.id, nombre: f.nombre, padreId: f.padre_id, orden: f.orden, activa: f.activa, estacion: f.estacion, productos: f.productos ?? 0,
  version: resumenDe([f.nombre, f.orden, f.activa, f.estacion]),
});

const LISTAR = `SELECT c.*, (SELECT count(*)::int FROM productos p WHERE p.categoria_id = c.id AND p.activo) AS productos FROM categorias c`;

@Injectable()
export class CategoriasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q<FilaCategoria>(`${LISTAR} ORDER BY c.activa DESC, c.orden, lower(c.nombre)`));
    return filas.map(aCategoria);
  }

  crear(s: Sesion, d: z.infer<typeof CategoriaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.padreId) {
        const [padre] = await q(`SELECT 1 FROM categorias WHERE id = $1`, [d.padreId]);
        if (!padre) throw new NotFoundException('La categoría superior no existe');
      }
      const [fila] = await q<FilaCategoria>(
        `INSERT INTO categorias (tenant_id, nombre, padre_id, estacion) VALUES ($1, $2, $3, $4) RETURNING *`,
        [s.tenantId, d.nombre, d.padreId, d.estacion],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'categoria', entidadId: fila.id, accion: 'crear', cambios: d, ip: s.ip });
      return aCategoria(fila);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarCategoriaSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<FilaCategoria>(`SELECT * FROM categorias WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La categoría no existe');
      await exigirVersion(q, { leida: version, entidad: 'categoria', id, actual: async () => aCategoria((await q<FilaCategoria>(`${LISTAR} WHERE c.id = $1`, [id]))[0]) });
      const [despues] = await q<FilaCategoria>(
        `UPDATE categorias SET nombre = COALESCE($2, nombre), activa = COALESCE($3, activa), orden = COALESCE($4, orden),
                estacion = CASE WHEN $5 THEN $6 ELSE estacion END
          WHERE id = $1 RETURNING *`,
        [id, d.nombre ?? null, d.activa ?? null, d.orden ?? null, d.estacion !== undefined, d.estacion ?? null],
      );
      const cambios = this.auditoria.diferencias(aCategoria(antes), d);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'categoria', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return aCategoria(despues);
    });
  }
}

@ApiTags('Productos')
@Controller('categorias')
export class CategoriasController {
  constructor(private readonly categorias: CategoriasService) {}

  @SoloSesion()
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.categorias.listar(s);
  }

  @Requiere('productos.editar')
  @Post()
  @Cuerpo(CategoriaSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.categorias.crear(s, CategoriaSchema.parse(cuerpo));
  }

  @Requiere('productos.editar')
  @Patch(':id')
  @Cuerpo(ActualizarCategoriaSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.categorias.actualizar(s, parsearId(id), ActualizarCategoriaSchema.parse(cuerpo), version);
  }
}
