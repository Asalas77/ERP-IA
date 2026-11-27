import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DbService } from '../comun/db.service';
import { PayloadToken } from '../comun/sesion.guard';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const DURACION_ACCESO = '15m';
const DURACION_REFRESCO = '7d';

/**
 * Tokens de sesión: acceso (15 minutos) y refresco (7 días), firmados con secretos distintos. Llevan la versión de
 * token del usuario: al subirla ("cerrar sesión en todos los dispositivos") todos los tokens anteriores dejan de servir.
 */
@Injectable()
export class TokensService {
  constructor(
    private readonly jwt: JwtService,
    private readonly db: DbService,
  ) {}

  async emitir(usuarioId: string, tenantId: string, versionToken: number): Promise<Tokens> {
    const payload: PayloadToken = { sub: usuarioId, tid: tenantId, tv: versionToken };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(payload, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: DURACION_ACCESO }),
      this.jwt.signAsync(payload, { secret: process.env.JWT_REFRESH_SECRET, expiresIn: DURACION_REFRESCO }),
    ]);
    return { accessToken, refreshToken };
  }

  async emitirParaUsuario(usuarioId: string, tenantId: string): Promise<Tokens> {
    const [u] = await this.db.query<{ version_token: number }>(`SELECT version_token FROM usuarios WHERE id = $1 AND activo`, [usuarioId]);
    if (!u) throw new UnauthorizedException('La sesión ya no es válida');
    return this.emitir(usuarioId, tenantId, u.version_token);
  }

  async verificarRefresco(token: string): Promise<PayloadToken> {
    try {
      return await this.jwt.verifyAsync<PayloadToken>(token, { secret: process.env.JWT_REFRESH_SECRET });
    } catch {
      throw new UnauthorizedException('La sesión expiró: vuelve a iniciar sesión');
    }
  }
}
