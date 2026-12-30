import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { CATALOGO_PERMISOS } from '../permisos/catalogo';
import { ActualizarRolSchema, RolesService, RolSchema } from './roles.service';

@ApiTags('Roles y permisos')
@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  /** Catálogo de permisos, para armar la pantalla de roles. */
  @SoloSesion()
  @Get('permisos')
  catalogo() {
    return CATALOGO_PERMISOS;
  }

  @Requiere('usuarios.gestionar')
  @Get('roles')
  listar(@SesionActual() s: Sesion) {
    return this.roles.listar(s);
  }

  @Requiere('usuarios.gestionar')
  @Post('roles')
  @Cuerpo(RolSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.roles.crear(s, RolSchema.parse(cuerpo));
  }

  @Requiere('usuarios.gestionar')
  @Patch('roles/:id')
  @Cuerpo(ActualizarRolSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.roles.actualizar(s, parsearId(id), ActualizarRolSchema.parse(cuerpo), version);
  }

  @Requiere('usuarios.gestionar')
  @HttpCode(204)
  @Delete('roles/:id')
  async eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.roles.eliminar(s, parsearId(id));
  }
}
