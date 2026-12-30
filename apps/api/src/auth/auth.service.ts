import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import * as bcrypt from 'bcryptjs';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { costoBcrypt } from '../comun/entorno';
import { cargarSesion } from '../comun/sesion';
import { correoDisponible } from '../correo/correo.service';
import { EmpresasService } from '../empresas/empresas.service';
import { permisosDeSucursal, permisosEfectivos } from '../permisos/catalogo';
import { IngresoConCodigo } from './segundo-factor.esquemas';
import { diasDeConfianza, olvidarEquipos, SegundoFactorService } from './segundo-factor.service';
import { NuevaEmpresa } from '../empresas/empresas.esquemas';
import { Login, Registro } from './auth.esquemas';
import { CuentaService, validarClaveNueva } from './cuenta.service';
import { TokensService } from './tokens.service';
import { parametrosTributarios } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';

@Injectable()
export class AuthService {
  private hashFalso?: Promise<string>;

  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly empresas: EmpresasService,
    private readonly auditoria: AuditoriaService,
    private readonly cuenta: CuentaService,
    private readonly segundo: SegundoFactorService,
  ) {}

  /**
   * Alta de cuenta y empresa en una sola transacción.
   *
   * Enumeración aceptada: "Ese correo ya tiene una cuenta" revela que el correo existe, pero sin ese aviso la persona
   * no sabría por qué no puede registrarse. Queda acotada por el límite de registros por IP (LimitesAuth.antesDeRegistro,
   * que el controlador aplica antes de llegar aquí).
   */
  async registrar(datos: Registro, ip?: string) {
    validarClaveNueva(datos.usuario.password, { email: datos.usuario.email, campo: 'usuario.password' });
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
    return { ...(await this.tokens.emitir(usuarioId, tenantId, 0)), debeCambiarClave: false };
  }

  async login(datos: Login, ip?: string) {
    const [u] = await this.db.query<{ id: string; password_hash: string; version_token: number; debe_cambiar_clave: boolean }>(
      `SELECT id, password_hash, version_token, debe_cambiar_clave FROM usuarios WHERE email = $1 AND activo`,
      [datos.email],
    );
    // Se compara aunque el usuario no exista, para que la respuesta tarde lo mismo y no revele qué correos existen.
    const ok = await bcrypt.compare(datos.password, u?.password_hash ?? (await this.obtenerHashFalso()));
    if (!u || !ok) throw new UnauthorizedException('Correo o contraseña incorrectos');

    // Antes que cualquier otra cosa: ni las invitaciones ni el pase de quien no tiene empresa saltan el segundo factor.
    if ((await this.segundo.activo(u.id)) && !(await this.segundo.equipoDeConfianza(u.id, datos.equipo))) {
      return {
        requiereSegundoFactor: true as const,
        pase: await this.segundo.emitirPase(u.id, u.version_token),
        diasConfianza: diasDeConfianza(),
      };
    }
    return this.entrar(u, datos.tenantId, ip);
  }

  /** El código (o uno de respaldo) del segundo paso del ingreso. */
  async conSegundoFactor(datos: IngresoConCodigo, pase: { usuarioId: string; versionToken: number; id: string }, ip?: string) {
    const r = await this.segundo.canjear(pase, datos);
    const respuesta = await this.entrar(
      { id: pase.usuarioId, version_token: pase.versionToken, debe_cambiar_clave: r.debeCambiarClave },
      datos.tenantId,
      ip,
    );
    return { ...respuesta, ...(r.equipo ? { equipo: r.equipo } : {}) };
  }

  private async entrar(u: { id: string; version_token: number; debe_cambiar_clave: boolean }, pedido: string | undefined, ip?: string) {
    // Primer ingreso de una cuenta creada por una invitación: la invitación se acepta al entrar con la clave temporal.
    if (u.debe_cambiar_clave) await this.cuenta.aceptarInvitacionesDeCuentaNueva(u.id, ip);
    const empresas = await this.empresasActivas(u.id);
    if (!empresas.length) {
      // Se identificó bien, pero no hay dónde abrir la sesión: puede aceptar una invitación o crear su empresa.
      return { sinEmpresa: true as const, pase: await this.tokens.emitirPase(u.id, u.version_token), invitaciones: await this.cuenta.misInvitaciones(u.id) };
    }
    const tenantId = pedido && empresas.includes(pedido) ? pedido : empresas[0];

    await this.db.tx(tenantId, (q) =>
      this.auditoria.registrar(q, { tenantId, actorId: u.id, entidad: 'usuario', entidadId: u.id, accion: 'iniciar_sesion', ip }),
    );
    // debeCambiarClave: la web lleva a la pantalla de cambio; la API rechaza el resto hasta que se cambie.
    return { ...(await this.tokens.emitir(u.id, tenantId, u.version_token)), debeCambiarClave: u.debe_cambiar_clave };
  }

  /** Acepta (y entra a la empresa) o rechaza una invitación con el pase del login. */
  async responderConPase(pase: string, invitacionId: string, aceptar: boolean, ip?: string) {
    const u = await this.tokens.leerPase(pase);
    const { tenantId } = await this.cuenta.responder(u.usuarioId, invitacionId, aceptar, ip);
    if (!aceptar) return { invitaciones: await this.cuenta.misInvitaciones(u.usuarioId) };
    // Ya era parte de la empresa, con el acceso desactivado: aceptar no lo devuelve.
    if (!(await cargarSesion(this.db, u.usuarioId, tenantId))) {
      throw new ForbiddenException('Tu acceso a esa empresa está desactivado: pide a un administrador que lo active');
    }
    return { ...(await this.tokens.emitirParaUsuario(u.usuarioId, tenantId)), debeCambiarClave: u.debeCambiarClave };
  }

  /** Crea una empresa propia con el pase del login y entra a ella. */
  async crearEmpresaConPase(pase: string, empresa: NuevaEmpresa, ip?: string) {
    const u = await this.tokens.leerPase(pase);
    const tenantId = await this.empresas.crearAdicional({ usuarioId: u.usuarioId, ip }, empresa);
    return { ...(await this.tokens.emitirParaUsuario(u.usuarioId, tenantId)), debeCambiarClave: u.debeCambiarClave };
  }

  /** Rota el token de refresco: el recibido queda usado y se emite uno nuevo de la misma familia. */
  async refrescar(refreshToken: string, ip?: string) {
    const canje = await this.tokens.canjear(refreshToken);
    if (!canje.ok) {
      if (canje.reutilizado) {
        // Un token ya usado volvió a llegar: lo tiene alguien más. Su familia ya quedó revocada; se deja registro.
        const r = canje.reutilizado;
        await this.db.tx(r.tenantId, (q) =>
          this.auditoria.registrar(q, {
            tenantId: r.tenantId, actorId: r.usuarioId, entidad: 'usuario', entidadId: r.usuarioId, accion: 'reutilizacion_token_refresco', ip,
          }),
        ).catch(() => undefined);
      }
      throw new UnauthorizedException('La sesión expiró: vuelve a iniciar sesión');
    }
    const r = canje.refresco;
    const sesion = await cargarSesion(this.db, r.usuarioId, r.tenantId);
    if (!sesion || sesion.versionToken !== r.versionToken) {
      await this.tokens.revocarFamilia(r.familia);
      throw new UnauthorizedException('La sesión ya no es válida: vuelve a iniciar sesión');
    }
    return this.tokens.emitir(r.usuarioId, r.tenantId, sesion.versionToken, r.familia);
  }

  /** Cierra la sesión de este dispositivo: revoca la familia del token de refresco. Idempotente. */
  async cerrarSesion(refreshToken: string) {
    await this.tokens.revocar(refreshToken);
  }

  async cambiarEmpresa(s: Sesion, tenantId: string) {
    const sesion = await cargarSesion(this.db, s.usuarioId, tenantId);
    if (!sesion) throw new ForbiddenException('No tienes acceso a esa empresa');
    return this.tokens.emitir(s.usuarioId, tenantId, sesion.versionToken);
  }

  /** Invalida todos los tokens del usuario, en todos los dispositivos y empresas. */
  async cerrarSesiones(s: Sesion) {
    await this.tokens.revocarTodos(s.usuarioId);
    await this.db.tx(s.tenantId, async (q) => {
      await q(`UPDATE usuarios SET version_token = version_token + 1 WHERE id = $1`, [s.usuarioId]);
      await olvidarEquipos(q, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'usuario', entidadId: s.usuarioId, accion: 'cerrar_sesiones', ip: s.ip,
      });
    });
  }

  async yo(s: Sesion) {
    const [u] = await this.db.query<{ id: string; nombre: string; email: string; debe_cambiar_clave: boolean }>(
      `SELECT id, nombre, email, debe_cambiar_clave FROM usuarios WHERE id = $1`,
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
      usuario: { id: u.id, nombre: u.nombre, email: u.email, debeCambiarClave: u.debe_cambiar_clave },
      invitacionesPendientes: await this.cuenta.contarInvitaciones(s.usuarioId),
      empresa: await this.empresas.obtener(s.tenantId),
      empresas: empresas.map((e) => ({
        id: e.id,
        rut: normalizarRut({ cuerpo: e.rut, dv: e.dv }),
        razonSocial: e.razon_social,
        nombreFantasia: e.nombre_fantasia,
      })),
      rol: { id: s.rolId, nombre: s.rolNombre, esDueno: s.esDueno, permisos: s.sucursales ? permisosDeSucursal(permisosEfectivos(s)) : permisosEfectivos(s) },
      sucursales: s.sucursales ?? null,
      /** La instalación puede enviar correos. Si no, la web no ofrece nada que dependa de ellos. */
      correoDisponible: correoDisponible(),
      // Con la sesión: la caja los necesita al instante, también sin conexión.
      ...(await this.db.tx(s.tenantId, async (q) => ({ impuestos: await parametrosTributarios(q), parametros: await parametros(q) }))),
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
