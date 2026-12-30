import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { DeSucursal } from '../permisos/sucursales';
import { AprobacionesService, AprobarSchema, FlujoSchema, ListarAprobacionesSchema, RechazarSchema } from './aprobaciones.service';

@ApiTags('Aprobaciones')
@Controller('aprobaciones')
export class AprobacionesController {
  constructor(private readonly aprobaciones: AprobacionesService) {}

  @Requiere('configuracion.editar')
  @Get('flujos')
  flujos(@SesionActual() s: Sesion) {
    return this.aprobaciones.flujos(s);
  }

  @Requiere('configuracion.editar')
  @Post('flujos')
  @Cuerpo(FlujoSchema)
  crearFlujo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.aprobaciones.guardar(s, FlujoSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Put('flujos/:id')
  @Cuerpo(FlujoSchema)
  editarFlujo(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.aprobaciones.guardar(s, FlujoSchema.parse(cuerpo), parsearId(id));
  }

  @Requiere('configuracion.editar')
  @Delete('flujos/:id')
  eliminarFlujo(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.aprobaciones.eliminar(s, parsearId(id));
  }

  @SoloSesion()
  @Get()
  @Consulta(ListarAprobacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.aprobaciones.listar(s, ListarAprobacionesSchema.parse(consulta));
  }

  /** Cuántas esperan la decisión de quien pregunta. */
  @SoloSesion()
  @Get('pendientes')
  pendientes(@SesionActual() s: Sesion) {
    return this.aprobaciones.pendientes(s);
  }

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.aprobaciones.obtener(s, parsearId(id));
  }

  @SoloSesion()
  @HttpCode(200)
  @DeSucursal('aprobaciones')
  @Post(':id/aprobar')
  @Cuerpo(AprobarSchema)
  aprobar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.aprobaciones.decidir(s, parsearId(id), 'aprobada', AprobarSchema.parse(cuerpo ?? {}).comentario || null);
  }

  @SoloSesion()
  @HttpCode(200)
  @DeSucursal('aprobaciones')
  @Post(':id/rechazar')
  @Cuerpo(RechazarSchema)
  rechazar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.aprobaciones.decidir(s, parsearId(id), 'rechazada', RechazarSchema.parse(cuerpo).motivo);
  }

  @SoloSesion()
  @HttpCode(200)
  @DeSucursal('aprobaciones')
  @Post(':id/cancelar')
  cancelar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.aprobaciones.cancelar(s, parsearId(id));
  }

  @SoloSesion()
  @HttpCode(200)
  @DeSucursal('aprobaciones')
  @Post(':id/reintentar')
  reintentar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.aprobaciones.reintentar(s, parsearId(id));
  }
}
