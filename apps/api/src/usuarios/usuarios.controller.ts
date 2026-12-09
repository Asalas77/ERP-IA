import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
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
  @Patch(':id')
  @Cuerpo(ActualizarMiembroSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.usuarios.actualizar(s, parsearId(id), ActualizarMiembroSchema.parse(cuerpo));
  }
}
