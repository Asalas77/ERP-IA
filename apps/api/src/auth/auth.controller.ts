import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Ip, Post, UnauthorizedException } from '@nestjs/common';
import { Publico, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { CambiarEmpresaSchema, LoginSchema, RefrescarSchema, RegistroSchema } from './auth.esquemas';
import { AuthService } from './auth.service';
import { LimitesAuth } from './limites-auth';

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly limites: LimitesAuth,
  ) {}

  @Publico()
  @Post('registro')
  @Cuerpo(RegistroSchema)
  registrar(@Body() cuerpo: unknown, @Ip() ip: string) {
    const datos = RegistroSchema.parse(cuerpo);
    this.limites.antesDeRegistro(ip);
    return this.auth.registrar(datos, ip);
  }

  @Publico()
  @HttpCode(200)
  @Post('login')
  @Cuerpo(LoginSchema)
  async login(@Body() cuerpo: unknown, @Ip() ip: string) {
    const datos = LoginSchema.parse(cuerpo);
    this.limites.antesDeLogin(ip, datos.email);
    try {
      const tokens = await this.auth.login(datos, ip);
      this.limites.loginCorrecto(datos.email);
      return tokens;
    } catch (e) {
      if (e instanceof UnauthorizedException) this.limites.loginFallido(datos.email);
      throw e;
    }
  }

  @Publico()
  @HttpCode(200)
  @Post('refrescar')
  @Cuerpo(RefrescarSchema)
  refrescar(@Body() cuerpo: unknown, @Ip() ip: string) {
    const { refreshToken } = RefrescarSchema.parse(cuerpo);
    this.limites.antesDeRefrescar(ip);
    return this.auth.refrescar(refreshToken, ip);
  }

  /** Cierra la sesión de este dispositivo (revoca su token de refresco). Responde 204 aunque el token no exista. */
  @Publico()
  @HttpCode(204)
  @Post('cerrar-sesion')
  @Cuerpo(RefrescarSchema)
  async cerrarSesion(@Body() cuerpo: unknown, @Ip() ip: string) {
    const { refreshToken } = RefrescarSchema.parse(cuerpo);
    this.limites.antesDeRefrescar(ip);
    await this.auth.cerrarSesion(refreshToken);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('cambiar-empresa')
  @Cuerpo(CambiarEmpresaSchema)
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
