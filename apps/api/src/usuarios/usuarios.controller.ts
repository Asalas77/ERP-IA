import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ActualizarMiembroSchema, InvitarSchema, UsuariosService } from './usuarios.service';

@ApiTags('Usuarios')
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuarios: UsuariosService) {}

  @Requiere('usuarios.gestionar')
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.usuarios.listar(s);
  }

  @Requiere('usuarios.gestionar')
  @Post()
  @Cuerpo(InvitarSchema)
  invitar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.usuarios.invitar(s, InvitarSchema.parse(cuerpo));
  }

  @Requiere('usuarios.gestionar')
  @Get('invitaciones')
  listarInvitaciones(@SesionActual() s: Sesion) {
    return this.usuarios.listarInvitaciones(s);
  }

  @Requiere('usuarios.gestionar')
  @Delete('invitaciones/:id')
  cancelarInvitacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.usuarios.cancelarInvitacion(s, parsearId(id));
  }

  /** Genera una contraseña temporal (se muestra una sola vez) y cierra las sesiones de la persona. */
  @Requiere('usuarios.gestionar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Post(':id/restablecer-clave')
  restablecerClave(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.usuarios.restablecerClave(s, parsearId(id));
  }

  /** Para quien perdió el celular y sus códigos. Cierra sus sesiones y le avisa por correo. */
  @Requiere('usuarios.gestionar')
  @HttpCode(200)
  @Post(':id/quitar-segundo-factor')
  quitarSegundoFactor(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.usuarios.quitarSegundoFactor(s, parsearId(id));
  }

  @Requiere('usuarios.gestionar')
  @Patch(':id')
  @Cuerpo(ActualizarMiembroSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.usuarios.actualizar(s, parsearId(id), ActualizarMiembroSchema.parse(cuerpo));
  }
}
