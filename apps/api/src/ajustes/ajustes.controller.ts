import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  AjustesService, IngresoDiferidoSchema, MatrizSchema, ParametrosSchema, RegistrarAjustesSchema, VacacionesSchema, VnrManualSchema,
} from './ajustes.service';

/**
 * Ajustes IFRS del mes, sus parámetros y bases, y los ingresos diferidos. Las rutas fijas van antes de
 * `ajustes/:periodo`, que las taparía.
 */
@ApiTags('Ajustes IFRS')
@Controller('contabilidad')
export class AjustesController {
  constructor(private readonly ajustes: AjustesService) {}

  /* ------------------------------------------------------------ matriz de deterioro y parámetros */

  @Requiere('contabilidad.ver')
  @Get('ajustes/matriz-deterioro')
  matriz(@SesionActual() s: Sesion) {
    return this.ajustes.matriz(s);
  }

  @Requiere('contabilidad.ajustes')
  @Put('ajustes/matriz-deterioro')
  @Cuerpo(MatrizSchema)
  guardarMatriz(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ajustes.guardarMatriz(s, MatrizSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('ajustes/parametros')
  parametros(@SesionActual() s: Sesion) {
    return this.ajustes.parametros(s);
  }

  @Requiere('contabilidad.ajustes')
  @Put('ajustes/parametros')
  @Cuerpo(ParametrosSchema)
  guardarParametros(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ajustes.guardarParametros(s, ParametrosSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Put('ajustes/vnr-manual/:productoId')
  @Cuerpo(VnrManualSchema)
  guardarVnrManual(@SesionActual() s: Sesion, @Param('productoId') productoId: string, @Body() cuerpo: unknown) {
    return this.ajustes.guardarVnrManual(s, parsearId(productoId), VnrManualSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('ajustes/vacaciones/:periodo')
  vacaciones(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.ajustes.vacaciones(s, periodo);
  }

  @Requiere('contabilidad.ajustes')
  @Put('ajustes/vacaciones/:periodo')
  @Cuerpo(VacacionesSchema)
  guardarVacaciones(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.ajustes.guardarVacaciones(s, periodo, VacacionesSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ ajustes del mes */

  @Requiere('contabilidad.ver')
  @Get('ajustes/:periodo')
  obtener(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.ajustes.obtener(s, periodo);
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('ajustes/:periodo/registrar')
  @Cuerpo(RegistrarAjustesSchema)
  registrar(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.ajustes.registrar(s, periodo, RegistrarAjustesSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ ingresos diferidos */

  @Requiere('contabilidad.ver')
  @Get('ingresos-diferidos')
  ingresos(@SesionActual() s: Sesion) {
    return this.ajustes.listarIngresos(s);
  }

  @Requiere('contabilidad.ajustes')
  @Post('ingresos-diferidos')
  @Cuerpo(IngresoDiferidoSchema)
  crearIngreso(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ajustes.crearIngreso(s, IngresoDiferidoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('ingresos-diferidos/:id/anular')
  anularIngreso(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ajustes.anularIngreso(s, parsearId(id));
  }
}
