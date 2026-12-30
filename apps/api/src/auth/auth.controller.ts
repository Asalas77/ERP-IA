import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, ForbiddenException, Get, Header, HttpCode, Ip, Param, Post, UnauthorizedException } from '@nestjs/common';
import { PermiteClavePendiente, PermiteSegundoFactorPendiente, Publico, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { registroAbierto } from '../comun/entorno';
import { parsearId } from '../comun/id';
import {
  CambiarClaveSchema, CambiarEmpresaSchema, EmpresaConPaseSchema, LoginSchema, PaseSchema, RecuperarSchema, RefrescarSchema, RegistroSchema, RestablecerSchema,
} from './auth.esquemas';
import { RecuperacionService } from './recuperacion.service';
import { AuthService } from './auth.service';
import { ClaveActualIncorrecta, CuentaService } from './cuenta.service';
import { LimitesAuth } from './limites-auth';
import { ActivarSchema, ConClaveYCodigoSchema, IngresoConCodigoSchema, PrepararSchema } from './segundo-factor.esquemas';
import { CodigoIncorrecto, SegundoFactorService } from './segundo-factor.service';

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly limites: LimitesAuth,
    private readonly cuenta: CuentaService,
    private readonly recuperacion: RecuperacionService,
    private readonly segundo: SegundoFactorService,
  ) {}

  /** Lo que ofrece la pantalla de ingreso: si cualquiera puede crear su empresa. */
  @Publico()
  @Get('opciones')
  opciones() {
    return { registro: registroAbierto() };
  }

  @Publico()
  @Post('registro')
  @Cuerpo(RegistroSchema)
  registrar(@Body() cuerpo: unknown, @Ip() ip: string) {
    if (!registroAbierto()) throw new ForbiddenException('Esta instalación no recibe empresas nuevas');
    const datos = RegistroSchema.parse(cuerpo);
    this.limites.antesDeRegistro(ip);
    return this.auth.registrar(datos, ip);
  }

  /**
   * Entrega los tokens de la sesión. Si la persona no tiene ninguna empresa activa responde `sinEmpresa: true`, sus
   * invitaciones y un `pase` de 15 minutos para las rutas /auth/sin-empresa.
   */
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

  /**
   * Segundo paso del ingreso: el pase del login más el código de la app o uno de respaldo. Devuelve lo mismo que el login, y
   * `equipo` si se pidió confiar en este.
   */
  @Publico()
  @HttpCode(200)
  @Post('segundo-factor')
  @Cuerpo(IngresoConCodigoSchema)
  async ingresarConCodigo(@Body() cuerpo: unknown, @Ip() ip: string) {
    const datos = IngresoConCodigoSchema.parse(cuerpo);
    this.limites.antesDeRefrescar(ip);
    const pase = await this.segundo.leerPase(datos.pase);
    return this.limites.conLimiteDeCodigo(pase.usuarioId, ip, () => this.auth.conSegundoFactor(datos, pase, ip), (e) => e instanceof CodigoIncorrecto);
  }

  @SoloSesion()
  @PermiteSegundoFactorPendiente()
  @Get('segundo-factor')
  estadoSegundoFactor(@SesionActual() s: Sesion) {
    return this.segundo.estado(s);
  }

  /** Pide la contraseña y devuelve el secreto para la app de códigos. Hasta activarlo con un código no cuenta. */
  @SoloSesion()
  @PermiteSegundoFactorPendiente()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Post('segundo-factor/preparar')
  @Cuerpo(PrepararSchema)
  prepararSegundoFactor(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const { password } = PrepararSchema.parse(cuerpo);
    return this.conClave(s, () => this.segundo.preparar(s, password));
  }

  /** Activa el segundo factor y entrega los códigos de respaldo, que se muestran solo esta vez. */
  @SoloSesion()
  @PermiteSegundoFactorPendiente()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Post('segundo-factor/activar')
  @Cuerpo(ActivarSchema)
  activarSegundoFactor(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const { codigo } = ActivarSchema.parse(cuerpo);
    return this.conCodigo(s, () => this.segundo.activar(s, codigo));
  }

  @SoloSesion()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Post('segundo-factor/respaldos')
  @Cuerpo(ConClaveYCodigoSchema)
  respaldosSegundoFactor(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const datos = ConClaveYCodigoSchema.parse(cuerpo);
    return this.conClave(s, () => this.conCodigo(s, () => this.segundo.respaldos(s, datos)));
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('segundo-factor/desactivar')
  @Cuerpo(ConClaveYCodigoSchema)
  desactivarSegundoFactor(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const datos = ConClaveYCodigoSchema.parse(cuerpo);
    return this.conClave(s, () => this.conCodigo(s, () => this.segundo.desactivar(s, datos)));
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('segundo-factor/olvidar-equipos')
  olvidarEquipos(@SesionActual() s: Sesion) {
    return this.segundo.olvidarMisEquipos(s);
  }

  private conCodigo<T>(s: Sesion, revisar: () => Promise<T>) {
    return this.limites.conLimiteDeCodigo(s.usuarioId, s.ip ?? '', revisar, (e) => e instanceof CodigoIncorrecto);
  }

  /** La contraseña actual cuenta en el mismo límite que al cambiarla. */
  private async conClave<T>(s: Sesion, fn: () => Promise<T>): Promise<T> {
    this.limites.antesDeCambiarClave(s.usuarioId);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ClaveActualIncorrecta) this.limites.cambioClaveFallido(s.usuarioId);
      throw e;
    }
  }

  /** Acepta una invitación con el pase del login y devuelve los tokens de la sesión en esa empresa. */
  @Publico()
  @HttpCode(200)
  @Post('sin-empresa/invitaciones/:id/aceptar')
  @Cuerpo(PaseSchema)
  aceptarConPase(@Param('id') id: string, @Body() cuerpo: unknown, @Ip() ip: string) {
    this.limites.antesDeRefrescar(ip);
    return this.auth.responderConPase(PaseSchema.parse(cuerpo).pase, parsearId(id), true, ip);
  }

  /** Rechaza una invitación con el pase del login y devuelve las que quedan. */
  @Publico()
  @HttpCode(200)
  @Post('sin-empresa/invitaciones/:id/rechazar')
  @Cuerpo(PaseSchema)
  rechazarConPase(@Param('id') id: string, @Body() cuerpo: unknown, @Ip() ip: string) {
    this.limites.antesDeRefrescar(ip);
    return this.auth.responderConPase(PaseSchema.parse(cuerpo).pase, parsearId(id), false, ip);
  }

  /** Crea una empresa propia con el pase del login y devuelve los tokens de la sesión en ella. */
  @Publico()
  @Post('sin-empresa/empresa')
  @Cuerpo(EmpresaConPaseSchema)
  crearEmpresaConPase(@Body() cuerpo: unknown, @Ip() ip: string) {
    const datos = EmpresaConPaseSchema.parse(cuerpo);
    this.limites.antesDeRefrescar(ip);
    return this.auth.crearEmpresaConPase(datos.pase, datos.empresa, ip);
  }

  /** Si esta instalación puede enviar el correo para recuperar la contraseña, y cuántos minutos sirve el enlace. */
  @Publico()
  @Get('recuperacion')
  estadoRecuperacion() {
    return this.recuperacion.estado();
  }

  /** Envía un enlace para elegir otra contraseña. Responde lo mismo exista o no una cuenta con ese correo. */
  @Publico()
  @HttpCode(202)
  @Post('recuperar')
  @Cuerpo(RecuperarSchema)
  recuperar(@Body() cuerpo: unknown, @Ip() ip: string) {
    const { email } = RecuperarSchema.parse(cuerpo);
    this.limites.antesDeRecuperar(ip);
    if (this.limites.puedeEnviarRecuperacion(email)) this.recuperacion.solicitar(email);
    return { mensaje: 'Si ese correo tiene una cuenta, te enviamos un enlace para elegir otra contraseña' };
  }

  /** Cambia la contraseña con el valor que trae el enlace del correo. Cierra todas las sesiones de la persona. */
  @Publico()
  @HttpCode(200)
  @Post('restablecer')
  @Cuerpo(RestablecerSchema)
  async restablecer(@Body() cuerpo: unknown, @Ip() ip: string) {
    const datos = RestablecerSchema.parse(cuerpo);
    this.limites.antesDeRecuperar(ip);
    const { email } = await this.recuperacion.restablecer(datos, ip);
    // Demostró que la cuenta es suya: los intentos fallidos con la contraseña olvidada ya no cuentan.
    this.limites.loginCorrecto(email);
    return { email };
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
  @PermiteSegundoFactorPendiente()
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
  @PermiteSegundoFactorPendiente()
  @HttpCode(204)
  @Post('cerrar-sesiones')
  async cerrarSesiones(@SesionActual() s: Sesion) {
    await this.auth.cerrarSesiones(s);
  }

  @SoloSesion()
  @PermiteClavePendiente()
  @PermiteSegundoFactorPendiente()
  @Get('yo')
  yo(@SesionActual() s: Sesion) {
    return this.auth.yo(s);
  }
}
