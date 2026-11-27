import { Body, Controller, Get, HttpCode, Ip, Post } from '@nestjs/common';
import { Publico, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { CambiarEmpresaSchema, LoginSchema, RefrescarSchema, RegistroSchema } from './auth.esquemas';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Publico()
  @Post('registro')
  registrar(@Body() cuerpo: unknown, @Ip() ip: string) {
    return this.auth.registrar(RegistroSchema.parse(cuerpo), ip);
  }

  @Publico()
  @HttpCode(200)
  @Post('login')
  login(@Body() cuerpo: unknown, @Ip() ip: string) {
    return this.auth.login(LoginSchema.parse(cuerpo), ip);
  }

  @Publico()
  @HttpCode(200)
  @Post('refrescar')
  refrescar(@Body() cuerpo: unknown) {
    return this.auth.refrescar(RefrescarSchema.parse(cuerpo).refreshToken);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('cambiar-empresa')
  cambiarEmpresa(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.auth.cambiarEmpresa(s, CambiarEmpresaSchema.parse(cuerpo).tenantId);
  }

  @SoloSesion()
  @HttpCode(204)
  @Post('cerrar-sesiones')
  async cerrarSesiones(@SesionActual() s: Sesion) {
    await this.auth.cerrarSesiones(s);
  }

  @SoloSesion()
  @Get('yo')
  yo(@SesionActual() s: Sesion) {
    return this.auth.yo(s);
  }
}
