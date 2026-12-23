import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AutorizacionesService, EncargadosSchema, FijarPinSchema, ResponderSchema, SolicitarSchema } from './autorizaciones.service';

/** Autorizar una operación de otra persona. Cada acción revisa en el servicio el permiso que se presta. */
@ApiTags('Autorizaciones')
@Controller('autorizaciones')
export class AutorizacionesController {
  constructor(private readonly autorizaciones: AutorizacionesService) {}

  @SoloSesion()
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.autorizaciones.listar(s);
  }

  @SoloSesion()
  @Get('pin')
  miPin(@SesionActual() s: Sesion) {
    return this.autorizaciones.miPin(s);
  }

  @SoloSesion()
  @Put('pin')
  @Cuerpo(FijarPinSchema)
  fijarPin(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.autorizaciones.fijarPin(s, FijarPinSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Delete('pin')
  quitarPin(@SesionActual() s: Sesion) {
    return this.autorizaciones.quitarPin(s);
  }

  @SoloSesion()
  @Get('encargados')
  @Consulta(EncargadosSchema)
  encargados(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.autorizaciones.encargados(s, EncargadosSchema.parse(consulta).permiso);
  }

  /** El id se envía en la cabecera `X-Autorizacion` al repetir la operación. Sirve una vez. */
  @SoloSesion()
  @Post()
  @Cuerpo(SolicitarSchema)
  solicitar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.autorizaciones.solicitar(s, SolicitarSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.autorizaciones.obtener(s, parsearId(id));
  }

  @SoloSesion()
  @HttpCode(200)
  @Post(':id/responder')
  @Cuerpo(ResponderSchema)
  responder(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.autorizaciones.responder(s, parsearId(id), ResponderSchema.parse(cuerpo).aprobar);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post(':id/cancelar')
  cancelar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.autorizaciones.cancelar(s, parsearId(id));
  }
}
