import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Ip, Param, Post, UnauthorizedException } from '@nestjs/common';
import { PermiteClavePendiente, Publico, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { CambiarClaveSchema, CambiarEmpresaSchema, LoginSchema, RefrescarSchema, RegistroSchema } from './auth.esquemas';
import { AuthService } from './auth.service';
import { ClaveActualIncorrecta, CuentaService } from './cuenta.service';
import { LimitesAuth } from './limites-auth';

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly limites: LimitesAuth,
    private readonly cuenta: CuentaService,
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

  /**
   * Cambia la contraseña con la actual. Cierra la sesión en los demás dispositivos y devuelve tokens nuevos para este.
   * Es también la salida del cambio obligatorio de una contraseña temporal.
   */
  @SoloSesion()
  @PermiteClavePendiente()
  @HttpCode(200)
  @Post('cambiar-clave')
  @Cuerpo(CambiarClaveSchema)
  async cambiarClave(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const datos = CambiarClaveSchema.parse(cuerpo);
    this.limites.antesDeCambiarClave(s.usuarioId);
    try {
      return await this.cuenta.cambiarClave(s, datos);
    } catch (e) {
      if (e instanceof ClaveActualIncorrecta) this.limites.cambioClaveFallido(s.usuarioId);
      throw e;
    }
  }

  /** Invitaciones a otras empresas que la persona aún no acepta ni rechaza. */
  @SoloSesion()
  @Get('invitaciones')
  misInvitaciones(@SesionActual() s: Sesion) {
    return this.cuenta.misInvitaciones(s.usuarioId);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('invitaciones/:id/aceptar')
  aceptarInvitacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cuenta.responder(s.usuarioId, parsearId(id), true, s.ip);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('invitaciones/:id/rechazar')
  rechazarInvitacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cuenta.responder(s.usuarioId, parsearId(id), false, s.ip);
  }

  @SoloSesion()
  @PermiteClavePendiente()
  @HttpCode(204)
  @Post('cerrar-sesiones')
  async cerrarSesiones(@SesionActual() s: Sesion) {
    await this.auth.cerrarSesiones(s);
  }

  @SoloSesion()
  @PermiteClavePendiente()
  @Get('yo')
  yo(@SesionActual() s: Sesion) {
    return this.auth.yo(s);
  }
}
