import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import {
  ActualizarCajaSchema,
  ActualizarSucursalSchema,
  CajaSchema,
  SucursalesService,
  SucursalSchema,
} from './sucursales.service';

@ApiTags('Sucursales y cajas')
@Controller()
export class SucursalesController {
  constructor(private readonly sucursales: SucursalesService) {}

  /** Cualquier persona de la empresa necesita ver sucursales y cajas (por ejemplo, el cajero al abrir su turno). */
  @SoloSesion()
  @Get('sucursales')
  listar(@SesionActual() s: Sesion) {
    return this.sucursales.listar(s);
  }

  @Requiere('configuracion.editar')
  @Post('sucursales')
  @Cuerpo(SucursalSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.sucursales.crear(s, SucursalSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Patch('sucursales/:id')
  @Cuerpo(ActualizarSucursalSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.sucursales.actualizar(s, parsearId(id), ActualizarSucursalSchema.parse(cuerpo), version);
  }

  @Requiere('configuracion.editar')
  @Post('sucursales/:id/cajas')
  @Cuerpo(CajaSchema)
  crearCaja(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.sucursales.crearCaja(s, parsearId(id), CajaSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Patch('cajas/:id')
  @Cuerpo(ActualizarCajaSchema)
  actualizarCaja(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.sucursales.actualizarCaja(s, parsearId(id), ActualizarCajaSchema.parse(cuerpo));
  }
}
