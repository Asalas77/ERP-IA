import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  ActivoSchema, ActivosService, ActualizarActivoSchema, ActualizarClaseSchema, BajaSchema, ClaseSchema, DepreciarSchema, ListarActivosSchema,
} from './activos.service';

@ApiTags('Activo fijo')
@Controller('activos')
export class ActivosController {
  constructor(private readonly activos: ActivosService) {}

  /* ------------------------------------------------------------ clases */

  @Requiere('contabilidad.ver')
  @Get('clases')
  clases(@SesionActual() s: Sesion) {
    return this.activos.listarClases(s);
  }

  @Requiere('activos.gestionar')
  @Post('clases')
  @Cuerpo(ClaseSchema)
  crearClase(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.activos.crearClase(s, ClaseSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @Patch('clases/:id')
  @Cuerpo(ActualizarClaseSchema)
  actualizarClase(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.activos.actualizarClase(s, parsearId(id), ActualizarClaseSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ depreciación */

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post('depreciar')
  @Cuerpo(DepreciarSchema)
  depreciar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.activos.depreciar(s, DepreciarSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ activos */

  @Requiere('contabilidad.ver')
  @Get()
  @Consulta(ListarActivosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.activos.listar(s, ListarActivosSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.activos.obtener(s, parsearId(id));
  }

  @Requiere('activos.gestionar')
  @Post()
  @Cuerpo(ActivoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.activos.crear(s, ActivoSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @Patch(':id')
  @Cuerpo(ActualizarActivoSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.activos.actualizar(s, parsearId(id), ActualizarActivoSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post(':id/baja')
  @Cuerpo(BajaSchema)
  baja(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.activos.baja(s, parsearId(id), BajaSchema.parse(cuerpo));
  }
}
