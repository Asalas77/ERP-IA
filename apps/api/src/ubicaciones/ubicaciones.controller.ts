import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { DeSucursal } from '../permisos/sucursales';
import { ContarSchema } from './conteo';
import {
  ActualizarUbicacionSchema, DesdeTextosSchema, EtiquetasSchema, HabitualSchema, ListarUbicacionesSchema, MoverSchema, RangoSchema, SucursalConsultaSchema, UbicacionesService, UbicacionSchema,
} from './ubicaciones.service';

/** Las lecturas piden stock.ajustar, stock.trasladar o ventas.crear: lo revisa el servicio. */
@ApiTags('Ubicaciones')
@Controller()
export class UbicacionesController {
  constructor(private readonly ubicaciones: UbicacionesService) {}

  @SoloSesion()
  @Get('ubicaciones')
  @Consulta(ListarUbicacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.ubicaciones.listar(s, ListarUbicacionesSchema.parse(consulta));
  }

  @SoloSesion()
  @Get('ubicaciones/reponer')
  @Consulta(SucursalConsultaSchema)
  reponer(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.ubicaciones.reponer(s, SucursalConsultaSchema.parse(consulta).sucursalId);
  }

  @SoloSesion()
  @Get('ubicaciones/etiquetas')
  @Consulta(EtiquetasSchema)
  etiquetas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.ubicaciones.etiquetas(s, EtiquetasSchema.parse(consulta).ids);
  }

  @Requiere('configuracion.editar')
  @Post('ubicaciones')
  @Cuerpo(UbicacionSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ubicaciones.crear(s, UbicacionSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @HttpCode(200)
  @Post('ubicaciones/rango')
  @Cuerpo(RangoSchema)
  rango(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ubicaciones.rango(s, RangoSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @HttpCode(200)
  @Post('ubicaciones/desde-textos')
  @Cuerpo(DesdeTextosSchema)
  desdeTextos(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ubicaciones.desdeTextos(s, DesdeTextosSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @HttpCode(200)
  @Post('ubicaciones/mover')
  @Cuerpo(MoverSchema)
  mover(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ubicaciones.mover(s, MoverSchema.parse(cuerpo));
  }

  @SoloSesion()
  @DeSucursal('ubicaciones')
  @Get('ubicaciones/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ubicaciones.obtener(s, parsearId(id));
  }

  @Requiere('configuracion.editar')
  @DeSucursal('ubicaciones')
  @Patch('ubicaciones/:id')
  @Cuerpo(ActualizarUbicacionSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.ubicaciones.actualizar(s, parsearId(id), ActualizarUbicacionSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @HttpCode(200)
  @DeSucursal('ubicaciones')
  @Post('ubicaciones/:id/contar')
  @Cuerpo(ContarSchema)
  async contar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown, @Res({ passthrough: true }) res: Response) {
    const r = await this.ubicaciones.contar(s, parsearId(id), ContarSchema.parse(cuerpo));
    if ('porAprobar' in r) res.status(202);
    return r;
  }

  @SoloSesion()
  @Get('productos/:id/ubicaciones')
  @Consulta(SucursalConsultaSchema)
  deProducto(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.ubicaciones.deProducto(s, parsearId(id), SucursalConsultaSchema.parse(consulta).sucursalId);
  }

  @Requiere('configuracion.editar')
  @Put('productos/:id/ubicaciones/:sucursalId/habitual')
  @Cuerpo(HabitualSchema)
  habitual(@SesionActual() s: Sesion, @Param('id') id: string, @Param('sucursalId') sucursalId: string, @Body() cuerpo: unknown) {
    return this.ubicaciones.habitual(s, parsearId(id), parsearId(sucursalId), HabitualSchema.parse(cuerpo));
  }
}
