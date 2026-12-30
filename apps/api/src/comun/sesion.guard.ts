import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Permiso, tienePermiso } from '../permisos/catalogo';
import { DbService } from './db.service';
import { META_CLAVE_PENDIENTE, META_INTEGRACION, META_PERMISOS, META_PUBLICO, META_SEGUNDO_FACTOR_PENDIENTE, META_SOLO_SESION, Sesion } from './decoradores';
import { cargarSesion } from './sesion';
import { revisarSucursales } from '../permisos/sucursales';

export interface PayloadToken {
  sub: string;
  tid: string;
  tv: number;
  /** La familia del token de refresco: identifica este equipo. */
  fam?: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const leerAutorizaciones = (v: unknown) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter((x) => UUID.test(x)).slice(0, 5) : []);

/**
 * Guard global. Cerrado por defecto: toda ruta debe declarar @Publico, @SoloSesion o @Requiere(...); si no declara
 * nada, se rechaza siempre. La membresía y el rol se leen en cada petición, así un cambio de permisos aplica de inmediato.
 */
@Injectable()
export class SesionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const destinos = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(META_PUBLICO, destinos)) return true;
    // Las rutas de integración las autentica LlaveGuard (con llave, no con sesión), que corre después de este guard.
    if (this.reflector.getAllAndOverride<string | undefined>(META_INTEGRACION, destinos) !== undefined) return true;
    const requeridos = this.reflector.getAllAndOverride<Permiso[] | undefined>(META_PERMISOS, destinos);
    const soloSesion = this.reflector.getAllAndOverride<boolean | undefined>(META_SOLO_SESION, destinos);
    if (!requeridos && !soloSesion) throw new ForbiddenException('Esta ruta no declara sus permisos');

    const req = ctx.switchToHttp().getRequest();
    const encabezado: string = req.headers.authorization ?? '';
    const token = encabezado.startsWith('Bearer ') ? encabezado.slice(7) : '';
    if (!token) throw new UnauthorizedException('Falta el token de sesión');

    let payload: PayloadToken;
    try {
      payload = await this.jwt.verifyAsync<PayloadToken>(token, { secret: process.env.JWT_ACCESS_SECRET });
    } catch {
      throw new UnauthorizedException('La sesión expiró o no es válida');
    }

    // Un pase (login sin empresa activa) lleva la misma firma, pero no es una sesión.
    if (!payload.tid) throw new UnauthorizedException('La sesión expiró o no es válida');
    const sesion = await cargarSesion(this.db, payload.sub, payload.tid);
    if (!sesion || sesion.versionToken !== payload.tv) throw new UnauthorizedException('La sesión ya no es válida');
    const { versionToken: _version, debeCambiarClave, segundoFactorPendiente, ...datos } = sesion;
    const actual: Sesion = { ...datos, familia: payload.fam, ip: req.ip, autorizaciones: leerAutorizaciones(req.headers['x-autorizacion']) };
    req.sesion = actual;

    // Con una contraseña temporal pendiente de cambio solo se atienden las rutas que lo permiten (yo, cambiar-clave y
    // cerrar sesión). El código le sirve a la web para llevar a la pantalla de cambio.
    if (debeCambiarClave && !this.reflector.getAllAndOverride<boolean>(META_CLAVE_PENDIENTE, destinos)) {
      throw new ForbiddenException({ message: 'Antes de seguir debes cambiar tu contraseña temporal', codigo: 'cambio_clave_pendiente' });
    }

    if (segundoFactorPendiente && !this.reflector.getAllAndOverride<boolean>(META_SEGUNDO_FACTOR_PENDIENTE, destinos)) {
      throw new ForbiddenException({ message: 'Antes de seguir debes activar el segundo factor', codigo: 'segundo_factor_pendiente' });
    }

    const faltan = (requeridos ?? []).filter((p) => !tienePermiso(actual, p));
    if (faltan.length) throw new ForbiddenException(`No tienes permiso para esto (${faltan.join(', ')})`);
    if (actual.sucursales) await revisarSucursales(this.db, this.reflector, ctx, { tenantId: actual.tenantId, sucursales: actual.sucursales });
    return true;
  }
}
