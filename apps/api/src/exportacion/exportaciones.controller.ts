import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AnularExportacionSchema, ExportacionesService, ExportacionSchema, ListarExportacionesSchema } from './exportaciones.service';
import { tablasAduana } from './tablas';
import { DeSucursal } from '../permisos/sucursales';

@ApiTags('Exportaciones')
@Controller()
export class ExportacionesController {
  constructor(private readonly exportaciones: ExportacionesService) {}

  /** Tablas de Aduana (Anexo 51) para los selectores de la factura de exportación y del cliente extranjero. */
  @SoloSesion()
  @Get('exportacion/tablas')
  tablas() {
    return tablasAduana();
  }

  @Requiere('documentos.leer')
  @Get('exportaciones')
  @Consulta(ListarExportacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.exportaciones.listar(s, ListarExportacionesSchema.parse(consulta));
  }

  @Requiere('ventas.crear')
  @Post('exportaciones')
  @Cuerpo(ExportacionSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.exportaciones.crear(s, ExportacionSchema.parse(cuerpo));
  }

  @Requiere('documentos.leer')
  @DeSucursal('ventas')
  @Get('exportaciones/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.exportaciones.obtener(s, parsearId(id));
  }

  @Requiere('ventas.anular')
  @HttpCode(200)
  @DeSucursal('ventas')
  @Post('exportaciones/:id/anular')
  @Cuerpo(AnularExportacionSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.exportaciones.anular(s, parsearId(id), AnularExportacionSchema.parse(cuerpo));
  }
}
