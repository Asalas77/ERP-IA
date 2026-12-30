import { BadRequestException, Body, Controller, Delete, Get, Header, Injectable, NotFoundException, Param, Put, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { tipoDeArchivo } from '../adjuntos/tipos-archivo';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Publico, Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { anotarEvento } from '../integracion/anotar';

/** La web la achica antes de subirla; esto es para que una carta con muchas fotos abra rápido en un celular. */
const MAX_BYTES = 600 * 1024;
export const FotoSchema = z.object({
  /** Imagen JPG, PNG o WEBP en base64, sin el prefijo `data:`. Máximo 600 KB. */
  archivoBase64: z.string().min(1).max(Math.ceil(MAX_BYTES / 3) * 4, 'La foto pesa más de 600 KB'),
});

@Injectable()
export class FotosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  guardar(s: Sesion, productoId: string, base64: string) {
    const contenido = Buffer.from(base64, 'base64');
    if (contenido.toString('base64') !== base64) throw new BadRequestException('La foto llegó dañada: vuelve a subirla');
    // El tipo sale de los primeros bytes, nunca de lo que diga quien la sube.
    const tipo = ['jpg', 'png', 'webp'].map((ext) => tipoDeArchivo(`foto.${ext}`, contenido)).find(Boolean);
    if (!tipo) throw new BadRequestException('La foto debe ser JPG, PNG o WEBP');
    return this.cambiar(s, productoId, { tipo, contenido });
  }

  quitar(s: Sesion, productoId: string) {
    return this.cambiar(s, productoId, null);
  }

  private cambiar(s: Sesion, productoId: string, foto: { tipo: string; contenido: Buffer } | null) {
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q(`SELECT 1 FROM productos WHERE id = $1 FOR UPDATE`, [productoId]);
      if (!p) throw new NotFoundException('El producto no existe');
      await q(`DELETE FROM producto_fotos WHERE producto_id = $1`, [productoId]);
      const [nueva] = foto
        ? await q<{ id: string }>(`INSERT INTO producto_fotos (tenant_id, producto_id, tipo, contenido) VALUES ($1,$2,$3,$4) RETURNING id`, [s.tenantId, productoId, foto.tipo, foto.contenido])
        : [];
      const fotoId = nueva?.id ?? null;
      await q(`UPDATE productos SET foto_id = $2, actualizado_en = now() WHERE id = $1`, [productoId, fotoId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', entidadId: productoId, accion: foto ? 'cambiar_foto' : 'quitar_foto', cambios: {}, ip: s.ip });
      anotarEvento(q, 'producto.guardado', productoId);
      return { foto: fotoId };
    });
  }

  async leer(id: string) {
    const f = await this.db.transaccion(async (t) => {
      await t.q(`SELECT set_config('app.foto_id', $1, true)`, [id]);
      const [fila] = await t.q<{ tipo: string; contenido: Uint8Array }>(`SELECT tipo, contenido FROM producto_fotos WHERE id = $1`, [id]);
      return fila;
    });
    if (!f) throw new NotFoundException('La foto no existe');
    return { tipo: f.tipo, contenido: Buffer.from(f.contenido) };
  }
}

@ApiTags('Productos')
@Controller()
export class FotosController {
  constructor(private readonly fotos: FotosService) {}

  @Requiere('productos.editar')
  @Put('productos/:id/foto')
  @Cuerpo(FotoSchema)
  guardar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.fotos.guardar(s, parsearId(id), FotoSchema.parse(cuerpo).archivoBase64);
  }

  @Requiere('productos.editar')
  @Delete('productos/:id/foto')
  quitar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.fotos.quitar(s, parsearId(id));
  }

  /** Pública: la piden las etiquetas <img> de la app y de la carta de las mesas. Una foto nueva tiene otra dirección. */
  @Publico()
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Get('fotos/:id')
  async leer(@Param('id') id: string) {
    const f = await this.fotos.leer(parsearId(id));
    return new StreamableFile(f.contenido, { type: f.tipo, disposition: 'inline', length: f.contenido.length });
  }
}
