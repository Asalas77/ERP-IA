import { Body, Controller, Delete, Get, Header, Param, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AdjuntosService, ListarAdjuntosSchema, SubirAdjuntoSchema } from './adjuntos.service';
import { DeSucursal } from '../permisos/sucursales';

/** Archivos adjuntos. El permiso depende del registro al que pertenecen: lo revisa el servicio. */
@ApiTags('Archivos adjuntos')
@Controller('adjuntos')
export class AdjuntosController {
  constructor(private readonly adjuntos: AdjuntosService) {}

  @SoloSesion()
  @Get()
  @Consulta(ListarAdjuntosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.adjuntos.listar(s, ListarAdjuntosSchema.parse(consulta));
  }

  @SoloSesion()
  @Post()
  @Cuerpo(SubirAdjuntoSchema)
  subir(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.adjuntos.subir(s, SubirAdjuntoSchema.parse(cuerpo));
  }

  /** Siempre como descarga: el navegador nunca abre el archivo dentro del sitio. */
  @SoloSesion()
  @Header('Cache-Control', 'private, no-store')
  @DeSucursal('adjuntos')
  @Get(':id/archivo')
  async descargar(@SesionActual() s: Sesion, @Param('id') id: string) {
    const a = await this.adjuntos.descargar(s, parsearId(id));
    const codificado = encodeURIComponent(a.nombre).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return new StreamableFile(a.contenido, { type: a.tipo, disposition: `attachment; filename*=UTF-8''${codificado}`, length: a.contenido.length });
  }

  @SoloSesion()
  @DeSucursal('adjuntos')
  @Delete(':id')
  quitar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.adjuntos.quitar(s, parsearId(id));
  }
}
