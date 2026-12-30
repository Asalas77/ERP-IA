import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, enteroEntorno, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { Permiso, tienePermiso } from '../permisos/catalogo';
import { limpiarNombre, MAX_BYTES, tipoDeArchivo } from './tipos-archivo';

/** Dónde se puede adjuntar: su tabla, y con qué permiso (basta uno) se ve y se cambia. Los mismos del registro. */
const ENTIDADES = {
  compra: { tabla: 'compras', ver: ['compras.ver'], editar: ['compras.editar'] },
  orden_compra: { tabla: 'ordenes_compra', ver: ['compras.ver'], editar: ['compras.editar'] },
  proveedor: { tabla: 'proveedores', ver: ['compras.ver'], editar: ['compras.editar'] },
  cliente: { tabla: 'clientes', ver: ['clientes.editar', 'cobranza.ver', 'credito.autorizar'], editar: ['clientes.editar'] },
  pedido: { tabla: 'pedidos', ver: ['pedidos.ver'], editar: ['pedidos.crear'] },
  asiento: { tabla: 'asientos', ver: ['contabilidad.ver'], editar: ['contabilidad.asientos'] },
  orden_servicio: { tabla: 'ordenes_servicio', ver: ['servicio.gestionar'], editar: ['servicio.gestionar'] },
  contrato: { tabla: 'contratos', ver: ['pedidos.ver', 'compras.ver'], editar: ['contratos.gestionar'] },
  activo: { tabla: 'activos', ver: ['contabilidad.ver'], editar: ['activos.gestionar'] },
} as const satisfies Record<string, { tabla: string; ver: Permiso[]; editar: Permiso[] }>;
type Entidad = keyof typeof ENTIDADES;

const MAX_POR_REGISTRO = 20;

export const ListarAdjuntosSchema = z.object({
  entidad: z.enum(Object.keys(ENTIDADES) as [Entidad, ...Entidad[]]),
  entidadId: z.string().uuid(),
});
export const SubirAdjuntoSchema = ListarAdjuntosSchema.extend({
  nombre: z.string().trim().min(1).max(255),
  /** Contenido en base64, sin el prefijo `data:`. Máximo 10 MB. */
  archivoBase64: z.string().min(1).max(Math.ceil(MAX_BYTES / 3) * 4, 'El archivo pesa más de 10 MB'),
});

const COLUMNAS = `a.id, a.entidad, a.entidad_id, a.nombre, a.tipo, a.tamano, a.subido_por, a.creado_en, u.nombre AS subido_por_nombre`;

@Injectable()
export class AdjuntosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(s: Sesion, d: z.infer<typeof ListarAdjuntosSchema>) {
    this.exigir(s, d.entidad, 'ver');
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(`SELECT ${COLUMNAS} FROM adjuntos a JOIN usuarios u ON u.id = a.subido_por WHERE a.entidad = $1 AND a.entidad_id = $2 ORDER BY a.creado_en, a.id`, [d.entidad, d.entidadId]),
    );
    return filas.map(aRespuesta);
  }

  async subir(s: Sesion, d: z.infer<typeof SubirAdjuntoSchema>) {
    this.exigir(s, d.entidad, 'editar');
    const contenido = Buffer.from(d.archivoBase64, 'base64');
    if (contenido.toString('base64') !== d.archivoBase64) throw new BadRequestException('El archivo llegó dañado: vuelve a subirlo');
    if (contenido.length > MAX_BYTES) throw new BadRequestException('El archivo pesa más de 10 MB');
    const nombre = limpiarNombre(d.nombre);
    const tipo = tipoDeArchivo(nombre, contenido);
    if (!tipo) throw new BadRequestException('Ese archivo no se puede adjuntar. Sirven PDF, imágenes (JPG, PNG, WEBP), Excel (.xlsx), Word (.docx), XML, CSV y TXT');
    const sha256 = createHash('sha256').update(contenido).digest('hex');
    return this.db.tx(s.tenantId, async (q) => {
      // De a uno por empresa: dos archivos a la vez no pueden pasar juntos el límite.
      await q(`SELECT pg_advisory_xact_lock(hashtext('adjuntos:' || $1::text))`, [s.tenantId]);
      const [registro] = await q(`SELECT id FROM ${ENTIDADES[d.entidad].tabla} WHERE id = $1`, [d.entidadId]);
      if (!registro) throw new NotFoundException('El registro no existe');
      const [uso] = await q<{ n: string; repetido: boolean | null; total: string }>(
        `SELECT count(*) FILTER (WHERE entidad = $1 AND entidad_id = $2) AS n,
                bool_or(entidad = $1 AND entidad_id = $2 AND sha256 = $3) AS repetido, COALESCE(sum(tamano), 0) AS total FROM adjuntos`,
        [d.entidad, d.entidadId, sha256],
      );
      if (uso.repetido) throw new ConflictException('Ese archivo ya está adjunto');
      if (Number(uso.n) >= MAX_POR_REGISTRO) throw new ConflictException(`Cada registro admite hasta ${MAX_POR_REGISTRO} archivos`);
      const cupoMb = enteroEntorno('ADJUNTOS_MAX_MB', 1024);
      if (Number(uso.total) + contenido.length > cupoMb * 1024 * 1024) throw new ConflictException(`La empresa llegó a su límite de ${cupoMb} MB en archivos adjuntos`);
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO adjuntos (tenant_id, entidad, entidad_id, nombre, tipo, tamano, sha256, contenido, subido_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [s.tenantId, d.entidad, d.entidadId, nombre, tipo, contenido.length, sha256, contenido, s.usuarioId],
      );
      await this.registrar(q, s, 'adjuntar', d.entidad, d.entidadId, { archivo: nombre, tamano: contenido.length, sha256 });
      return aRespuesta(await this.buscar(q, id));
    });
  }

  async descargar(s: Sesion, id: string) {
    const a = await this.db.tx(s.tenantId, async (q) => {
      const fila = await this.buscar(q, id);
      this.exigir(s, fila.entidad, 'ver');
      const [{ contenido }] = await q<{ contenido: Uint8Array }>(`SELECT contenido FROM adjuntos WHERE id = $1`, [id]);
      return { nombre: fila.nombre as string, tipo: fila.tipo as string, contenido };
    });
    return { ...a, contenido: Buffer.from(a.contenido) };
  }

  /** Borra el archivo. En la auditoría quedan su nombre y su huella (SHA-256). */
  quitar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const a = await this.buscar(q, id);
      this.exigir(s, a.entidad, 'editar');
      const [borrado] = await q<{ sha256: string }>(`DELETE FROM adjuntos WHERE id = $1 RETURNING sha256`, [id]);
      if (!borrado) throw new NotFoundException('El archivo no existe');
      await this.registrar(q, s, 'quitar_adjunto', a.entidad, a.entidad_id, { archivo: a.nombre, tamano: Number(a.tamano), sha256: borrado.sha256 });
      return { ok: true };
    });
  }

  private async buscar(q: Q, id: string) {
    const [a] = await q(`SELECT ${COLUMNAS} FROM adjuntos a JOIN usuarios u ON u.id = a.subido_por WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('El archivo no existe');
    return a;
  }

  private exigir(s: Sesion, entidad: Entidad, accion: 'ver' | 'editar') {
    if (!ENTIDADES[entidad][accion].some((p) => tienePermiso(s, p))) throw new ForbiddenException('No tienes permiso para los archivos de este registro');
  }

  private registrar(q: Q, s: Sesion, accion: string, entidad: string, entidadId: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad, entidadId, accion, cambios, ip: s.ip });
  }
}

/** Al anular una compra se borran sus activos: lo adjunto a ellos pasa a la compra, salvo lo que ella ya tenía. */
export async function pasarAdjuntosDeActivosACompra(q: Q, activoIds: string[], compraId: string): Promise<void> {
  await q(
    `DELETE FROM adjuntos a WHERE a.entidad = 'activo' AND a.entidad_id = ANY($1::uuid[]) AND EXISTS (
       SELECT 1 FROM adjuntos b WHERE b.sha256 = a.sha256
          AND ((b.entidad = 'compra' AND b.entidad_id = $2) OR (b.entidad = 'activo' AND b.entidad_id = ANY($1::uuid[]) AND b.id < a.id)))`,
    [activoIds, compraId],
  );
  await q(`UPDATE adjuntos SET entidad = 'compra', entidad_id = $2 WHERE entidad = 'activo' AND entidad_id = ANY($1::uuid[])`, [activoIds, compraId]);
}

function aRespuesta(a: Record<string, any>) {
  return {
    id: a.id as string, nombre: a.nombre as string, tipo: a.tipo as string, tamano: Number(a.tamano),
    subidoPor: a.subido_por_nombre as string, creadoEn: a.creado_en as Date,
  };
}
