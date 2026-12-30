import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre } from '../comun/fechas';
import { parcial } from '../comun/parcial';
import { unAnioDespues } from './calculo';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha va como AAAA-MM-DD').refine((f) => !Number.isNaN(Date.parse(f)) && new Date(f).toISOString().startsWith(f), 'La fecha no existe');

const Campos = z.object({
  nombre: z.string().trim().min(1).max(80),
  productoId: z.string().uuid().nullish().transform((v) => v ?? null),
  categoriaId: z.string().uuid().nullish().transform((v) => v ?? null),
  /** Sin sucursal, vale para todas. */
  sucursalId: z.string().uuid().nullish().transform((v) => v ?? null),
  desde: Fecha,
  hasta: Fecha,
  tipo: z.enum(['porcentaje', 'cantidad']),
  valor: z.number().min(-100).max(1e9).multipleOf(0.001, 'Usa hasta tres decimales'),
});
export const PronosticoSchema = Campos;
export const ActualizarPronosticoSchema = parcial(Campos);
export const ListarPronosticosSchema = z.object({ sucursalId: z.string().uuid().optional(), productoId: z.string().uuid().optional() });
type Datos = z.infer<typeof Campos>;

const SELECCION = `SELECT x.id, x.nombre, x.producto_id, x.categoria_id, x.sucursal_id, x.desde::text AS desde, x.hasta::text AS hasta, x.tipo, x.valor,
    p.nombre AS producto, c.nombre AS categoria, s.nombre AS sucursal
  FROM pronosticos x LEFT JOIN productos p ON p.id = x.producto_id LEFT JOIN categorias c ON c.id = x.categoria_id LEFT JOIN sucursales s ON s.id = x.sucursal_id`;

const aRespuesta = (f: Record<string, any>) => ({
  id: f.id as string, nombre: f.nombre as string,
  producto: f.producto_id ? { id: f.producto_id as string, nombre: f.producto as string } : null,
  categoria: f.categoria_id ? { id: f.categoria_id as string, nombre: f.categoria as string } : null,
  sucursal: f.sucursal_id ? { id: f.sucursal_id as string, nombre: f.sucursal as string } : null,
  desde: f.desde as string, hasta: f.hasta as string, tipo: f.tipo as Datos['tipo'], valor: Number(f.valor),
});

/** Los pronósticos de todas las sucursales son de la empresa: quien está limitado solo cambia los de las suyas. */
function exigirSuSucursal(s: Sesion, sucursalId: string | null) {
  if (s.sucursales && (!sucursalId || !s.sucursales.includes(sucursalId))) throw new ForbiddenException('Elige una de tus sucursales');
}

@Injectable()
export class PronosticosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarPronosticosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q(
        `${SELECCION} WHERE ($1::uuid IS NULL OR x.sucursal_id IS NULL OR x.sucursal_id = $1) AND ($2::uuid IS NULL OR x.producto_id = $2)
          ORDER BY x.desde DESC, lower(x.nombre), x.id LIMIT 500`,
        [f.sucursalId ?? null, f.productoId ?? null],
      );
      return { datos: filas.map(aRespuesta) };
    });
  }

  crear(s: Sesion, d: Datos) {
    exigirSuSucursal(s, d.sucursalId);
    return this.db.tx(s.tenantId, (q) => this.insertar(q, s, d));
  }

  private async insertar(q: Q, s: Sesion, d: Datos) {
    await this.validar(q, d, null);
    const [{ id }] = await q<{ id: string }>(
      `INSERT INTO pronosticos (tenant_id, nombre, producto_id, categoria_id, sucursal_id, desde, hasta, tipo, valor, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [s.tenantId, d.nombre, d.productoId, d.categoriaId, d.sucursalId, d.desde, d.hasta, d.tipo, d.valor, s.usuarioId],
    );
    await this.anotar(q, s, id, 'crear', d);
    return this.uno(q, id);
  }

  actualizar(s: Sesion, id: string, cambios: z.infer<typeof ActualizarPronosticoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.datos(q, id);
      exigirSuSucursal(s, antes.sucursalId);
      const d = { ...antes, ...Object.fromEntries(Object.entries(cambios).filter(([, v]) => v !== undefined)) } as Datos;
      exigirSuSucursal(s, d.sucursalId);
      await this.validar(q, d, id);
      await q(
        `UPDATE pronosticos SET nombre = $2, producto_id = $3, categoria_id = $4, sucursal_id = $5, desde = $6, hasta = $7, tipo = $8, valor = $9 WHERE id = $1`,
        [id, d.nombre, d.productoId, d.categoriaId, d.sucursalId, d.desde, d.hasta, d.tipo, d.valor],
      );
      await this.anotar(q, s, id, 'editar', this.auditoria.diferencias(antes, cambios));
      return this.uno(q, id);
    });
  }

  borrar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.datos(q, id);
      exigirSuSucursal(s, antes.sucursalId);
      await q(`DELETE FROM pronosticos WHERE id = $1`, [id]);
      await this.anotar(q, s, id, 'borrar', antes);
    });
  }

  /** El mismo pronóstico, un año después. */
  copiar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const d = await this.datos(q, id);
      exigirSuSucursal(s, d.sucursalId);
      return this.insertar(q, s, { ...d, desde: unAnioDespues(d.desde), hasta: unAnioDespues(d.hasta) });
    });
  }

  private async datos(q: Q, id: string): Promise<Datos> {
    const [f] = await q<Record<string, any>>(`${SELECCION} WHERE x.id = $1 FOR UPDATE OF x`, [id]);
    if (!f) throw new NotFoundException('El pronóstico no existe');
    return {
      nombre: f.nombre, productoId: f.producto_id, categoriaId: f.categoria_id, sucursalId: f.sucursal_id, desde: f.desde, hasta: f.hasta,
      tipo: f.tipo, valor: Number(f.valor),
    };
  }

  private async uno(q: Q, id: string) {
    const [f] = await q(`${SELECCION} WHERE x.id = $1`, [id]);
    return aRespuesta(f);
  }

  private async validar(q: Q, d: Datos, id: string | null) {
    if (Boolean(d.productoId) === Boolean(d.categoriaId)) throw new BadRequestException('Elige un producto o una categoría');
    if (d.hasta < d.desde) throw new BadRequestException('La fecha final no puede ser anterior a la inicial');
    if (diasEntre(d.desde, d.hasta) > 365) throw new BadRequestException('El período puede durar hasta un año');
    if (d.tipo === 'porcentaje' && d.valor > 1000) throw new BadRequestException('El porcentaje va de -100 a 1.000');
    if (d.tipo === 'cantidad' && d.valor < 0) throw new BadRequestException('La cantidad no puede ser negativa');
    if (d.tipo === 'cantidad' && !d.productoId) throw new BadRequestException('Una cantidad fija se indica por producto; para una categoría usa un porcentaje');
    for (const [tabla, valor, nombre] of [['productos', d.productoId, 'El producto'], ['categorias', d.categoriaId, 'La categoría'], ['sucursales', d.sucursalId, 'La sucursal']] as const) {
      if (valor && !(await q(`SELECT 1 FROM ${tabla} WHERE id = $1`, [valor])).length) throw new BadRequestException(`${nombre} no existe`);
    }
    // Dos personas creando a la vez no dejan dos pronósticos iguales en las mismas fechas.
    await q(`SELECT pg_advisory_xact_lock(hashtext('pronosticos:' || current_setting('app.tenant_id')))`);
    const [otro] = await q<{ nombre: string }>(
      `SELECT nombre FROM pronosticos WHERE ($1::uuid IS NULL OR id <> $1) AND producto_id IS NOT DISTINCT FROM $2 AND categoria_id IS NOT DISTINCT FROM $3
          AND sucursal_id IS NOT DISTINCT FROM $4 AND desde <= $6::date AND hasta >= $5::date LIMIT 1`,
      [id, d.productoId, d.categoriaId, d.sucursalId, d.desde, d.hasta],
    );
    if (otro) throw new ConflictException(`Ya hay un pronóstico en esas fechas: «${otro.nombre}»`);
  }

  private anotar(q: Q, s: Sesion, id: string, accion: string, cambios: object) {
    return this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'pronostico', entidadId: id, accion, cambios: cambios as Record<string, unknown>, ip: s.ip,
    });
  }
}
