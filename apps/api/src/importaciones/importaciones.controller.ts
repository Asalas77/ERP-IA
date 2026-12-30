import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import {
  AnularImportacionSchema, CambiosImportacionSchema, ImportacionesService, ImportacionSchema, ListarImportacionesSchema, PagoDinSchema, VincularSchema,
} from './importaciones.service';
import { DeSucursal } from '../permisos/sucursales';

@ApiTags('Importaciones')
@Controller('importaciones')
export class ImportacionesController {
  constructor(private readonly importaciones: ImportacionesService) {}

  @Requiere('compras.ver')
  @Get()
  @Consulta(ListarImportacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.importaciones.listar(s, ListarImportacionesSchema.parse(consulta));
  }

  @Requiere('compras.editar')
  @Post()
  @Cuerpo(ImportacionSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.importaciones.crear(s, ImportacionSchema.parse(cuerpo));
  }

  @Requiere('compras.ver')
  @DeSucursal('importaciones')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.importaciones.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @DeSucursal('importaciones')
  @Patch(':id')
  @Cuerpo(CambiosImportacionSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.importaciones.actualizar(s, parsearId(id), CambiosImportacionSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('importaciones')
  @Post(':id/documentos')
  @Cuerpo(VincularSchema)
  vincular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.importaciones.vincular(s, parsearId(id), VincularSchema.parse(cuerpo).compraId);
  }

  @Requiere('compras.editar')
  @DeSucursal('importaciones')
  @Delete(':id/documentos/:compraId')
  desvincular(@SesionActual() s: Sesion, @Param('id') id: string, @Param('compraId') compraId: string) {
    return this.importaciones.desvincular(s, parsearId(id), parsearId(compraId));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('importaciones')
  @Post(':id/pago-din')
  @Cuerpo(PagoDinSchema)
  pagarDin(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.importaciones.pagarDin(s, parsearId(id), PagoDinSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('importaciones')
  @Post(':id/costear')
  costear(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.importaciones.costear(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('importaciones')
  @Post(':id/anular')
  @Cuerpo(AnularImportacionSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.importaciones.anular(s, parsearId(id), AnularImportacionSchema.parse(cuerpo));
  }
}
