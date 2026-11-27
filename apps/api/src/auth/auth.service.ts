import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import * as bcrypt from 'bcryptjs';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { cargarSesion } from '../comun/sesion';
import { EmpresasService } from '../empresas/empresas.service';
import { permisosEfectivos } from '../permisos/catalogo';
import { Login, Registro } from './auth.esquemas';
import { TokensService } from './tokens.service';

@Injectable()
export class AuthService {
  private hashFalso?: Promise<string>;

  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly empresas: EmpresasService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Alta de cuenta y empresa en una sola transacción. */
  async registrar(datos: Registro, ip?: string) {
    const hash = await bcrypt.hash(datos.usuario.password, costoBcrypt());
    const { usuarioId, tenantId } = await this.db.transaccion(async (t) => {
      const [existe] = await t.q(`SELECT 1 FROM usuarios WHERE email = $1`, [datos.usuario.email]);
      if (existe) throw new ConflictException('Ese correo ya tiene una cuenta: inicia sesión y crea la empresa desde ahí');
      const [u] = await t.q<{ id: string }>(
        `INSERT INTO usuarios (email, password_hash, nombre) VALUES ($1,$2,$3) RETURNING id`,
        [datos.usuario.email, hash, datos.usuario.nombre],
      );
      return { usuarioId: u.id, tenantId: await this.empresas.crearEnTransaccion(t, datos.empresa, u.id, ip) };
    });
    return this.tokens.emitir(usuarioId, tenantId, 0);
  }

  async login(datos: Login, ip?: string) {
    const [u] = await this.db.query<{ id: string; password_hash: string; version_token: number }>(
      `SELECT id, password_hash, version_token FROM usuarios WHERE email = $1 AND activo`,
      [datos.email],
    );
    // Se compara aunque el usuario no exista, para que la respuesta tarde lo mismo y no revele qué correos existen.
    const ok = await bcrypt.compare(datos.password, u?.password_hash ?? (await this.obtenerHashFalso()));
    if (!u || !ok) throw new UnauthorizedException('Correo o contraseña incorrectos');

    const empresas = await this.empresasActivas(u.id);
    if (!empresas.length) throw new UnauthorizedException('Tu usuario no tiene acceso a ninguna empresa activa');
    const tenantId = datos.tenantId && empresas.includes(datos.tenantId) ? datos.tenantId : empresas[0];

    await this.db.tx(tenantId, (q) =>
      this.auditoria.registrar(q, { tenantId, actorId: u.id, entidad: 'usuario', entidadId: u.id, accion: 'iniciar_sesion', ip }),
    );
    return this.tokens.emitir(u.id, tenantId, u.version_token);
  }

  async refrescar(refreshToken: string) {
    const p = await this.tokens.verificarRefresco(refreshToken);
    const sesion = await cargarSesion(this.db, p.sub, p.tid);
    if (!sesion || sesion.versionToken !== p.tv) {
      throw new UnauthorizedException('La sesión ya no es válida: vuelve a iniciar sesión');
    }
    return this.tokens.emitir(p.sub, p.tid, sesion.versionToken);
  }

  async cambiarEmpresa(s: Sesion, tenantId: string) {
    const sesion = await cargarSesion(this.db, s.usuarioId, tenantId);
    if (!sesion) throw new ForbiddenException('No tienes acceso a esa empresa');
    return this.tokens.emitir(s.usuarioId, tenantId, sesion.versionToken);
  }

  /** Invalida todos los tokens del usuario, en todos los dispositivos y empresas. */
  async cerrarSesiones(s: Sesion) {
    await this.db.tx(s.tenantId, async (q) => {
      await q(`UPDATE usuarios SET version_token = version_token + 1 WHERE id = $1`, [s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion: 'cerrar_sesiones', ip: s.ip,
      });
    });
  }

  async yo(s: Sesion) {
    const [u] = await this.db.query<{ id: string; nombre: string; email: string }>(
      `SELECT id, nombre, email FROM usuarios WHERE id = $1`,
      [s.usuarioId],
    );
    const empresas = await this.db.query<{ id: string; rut: number; dv: string; razon_social: string; nombre_fantasia: string | null }>(
      `SELECT t.id, t.rut, t.dv, t.razon_social, t.nombre_fantasia
         FROM membresias m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.usuario_id = $1 AND m.activa AND t.estado <> 'suspendida'
        ORDER BY t.razon_social`,
      [s.usuarioId],
    );
    return {
      usuario: u,
      empresa: await this.empresas.obtener(s.tenantId),
      empresas: empresas.map((e) => ({
        id: e.id,
        rut: normalizarRut({ cuerpo: e.rut, dv: e.dv }),
        razonSocial: e.razon_social,
        nombreFantasia: e.nombre_fantasia,
      })),
      rol: { id: s.rolId, nombre: s.rolNombre, esDueno: s.esDueno, permisos: permisosEfectivos(s) },
    };
  }

  private async empresasActivas(usuarioId: string): Promise<string[]> {
    const filas = await this.db.query<{ tenant_id: string }>(
      `SELECT m.tenant_id FROM membresias m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.usuario_id = $1 AND m.activa AND t.estado <> 'suspendida'
        ORDER BY m.creado_en`,
      [usuarioId],
    );
    return filas.map((f) => f.tenant_id);
  }

  private obtenerHashFalso(): Promise<string> {
    return (this.hashFalso ??= bcrypt.hash('usuario-que-no-existe', costoBcrypt()));
  }
}
