import { Acceso } from '../comun/documentacion';
import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DbService } from '../comun/db.service';
import { revisarSucursales } from '../permisos/sucursales';
import { META_INTEGRACION } from '../comun/decoradores';
import { formatoLlaveValido, hashLlave, ipPermitida, LimitadorPorMinuto, normalizarIp } from './llaves';
import { permisoIntegracion, type PermisoIntegracion, type SistemaLlave } from './permisos';
import { exigirResponsable, responsableDe } from './responsable';

/** Quién llama con una llave de integración y en qué empresa. */
export interface LlaveIntegracion {
  tenantId: string;
  llaveId: string;
  sistema: SistemaLlave;
  nombre: string;
  permisos: PermisoIntegracion[];
  /** A nombre de quién escribe. */
  responsableId: string | null;
  /** Las de su responsable; null: todas. */
  sucursales?: string[] | null;
  ip: string;
}

interface FilaLlave {
  id: string;
  tenant_id: string;
  nombre: string;
  sistema: SistemaLlave;
  permisos: PermisoIntegracion[];
  ips_permitidas: string[];
  limite_por_minuto: number;
  revocada_en: Date | null;
  responsable_id: string | null;
  estado_empresa: string;
}

/** Una por proceso: el límite por minuto se cuenta en memoria (ver LimitadorPorMinuto). */
const limitador = new LimitadorPorMinuto();
/** Última vez que se anotó el uso de cada llave, para escribir usada_en como mucho una vez por minuto. */
const usoAnotado = new Map<string, number>();

/**
 * Autentica las rutas /api/integracion/v1 con `Authorization: Bearer erpia_live_…`. No acepta sesiones de usuario.
 * Revisa, en este orden: llave existente y vigente (401), IP permitida (403), límite por minuto (429 con Retry-After)
 * y permiso (403), que además debe tener en la app la persona responsable de la llave. Después, todas las consultas de la
 * petición corren con db.tx(tenantId), bajo la misma RLS.
 */
@Injectable()
export class LlaveGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const permiso = this.reflector.getAllAndOverride<string | undefined>(META_INTEGRACION, [ctx.getHandler(), ctx.getClass()]);
    if (permiso === undefined) throw new ForbiddenException('Esta ruta no declara sus permisos');
    const req = ctx.switchToHttp().getRequest();
    const encabezado: string = req.headers.authorization ?? '';
    const llave = encabezado.startsWith('Bearer ') ? encabezado.slice(7).trim() : '';
    if (!formatoLlaveValido(llave)) throw new UnauthorizedException('Falta una llave de integración válida');

    const hash = hashLlave(llave);
    // La política buscar_por_hash deja leer solo la fila con ese hash, antes de saber de qué empresa es.
    const [fila] = await this.db.transaccion(async (t) => {
      await t.q(`SELECT set_config('app.llave_hash', $1, true)`, [hash]);
      return t.q<FilaLlave>(
        `SELECT l.id, l.tenant_id, l.nombre, l.sistema, l.permisos, l.ips_permitidas, l.limite_por_minuto, l.revocada_en, l.responsable_id,
                e.estado AS estado_empresa
           FROM llaves_integracion l JOIN tenants e ON e.id = l.tenant_id
          WHERE l.hash = $1`,
        [hash],
      );
    });
    if (!fila || fila.revocada_en || fila.estado_empresa === 'suspendida') {
      throw new UnauthorizedException('La llave no es válida o fue revocada');
    }
    const ip = normalizarIp(req.ip);
    if (!ipPermitida(ip, fila.ips_permitidas)) throw new ForbiddenException('Esta llave no se puede usar desde esta dirección IP');

    const espera = limitador.consumir(fila.id, fila.limite_por_minuto);
    if (espera) {
      ctx.switchToHttp().getResponse().setHeader('Retry-After', String(espera));
      throw new HttpException(`Superaste el límite de ${fila.limite_por_minuto} peticiones por minuto de esta llave`, 429);
    }
    if (permiso !== '*' && !fila.permisos.includes(permiso as PermisoIntegracion)) {
      throw new ForbiddenException(`La llave no tiene el permiso ${permiso}`);
    }
    const responsable = await responsableDe(this.db, fila.tenant_id, fila.responsable_id);
    if (permiso !== '*') {
      const p = permisoIntegracion(permiso as PermisoIntegracion);
      if (p.requiere.length || p.requiereAlguno?.length) exigirResponsable(responsable, p.clave);
    }
    const sucursales = responsable?.sucursales ?? null;
    if (sucursales) await revisarSucursales(this.db, this.reflector, ctx, { tenantId: fila.tenant_id, sucursales });

    const ahora = Date.now();
    if (ahora - (usoAnotado.get(fila.id) ?? 0) >= 60_000) {
      usoAnotado.set(fila.id, ahora);
      await this.db.tx(fila.tenant_id, (q) =>
        q(`UPDATE llaves_integracion SET usada_en = now() WHERE id = $1 AND (usada_en IS NULL OR usada_en < now() - interval '1 minute')`, [fila.id]),
      );
    }

    const actual: LlaveIntegracion = {
      tenantId: fila.tenant_id, llaveId: fila.id, sistema: fila.sistema, nombre: fila.nombre, permisos: fila.permisos,
      responsableId: fila.responsable_id, sucursales, ip,
    };
    req.integracion = actual;
    return true;
  }
}

/** Ruta de integración: exige una llave vigente y, si se indica, ese permiso de integración. */
export const Integracion = (permiso?: PermisoIntegracion) =>
  applyDecorators(SetMetadata(META_INTEGRACION, permiso ?? '*'), UseGuards(LlaveGuard), Acceso('integracion', permiso ? [permiso] : []));

export const LlaveActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): LlaveIntegracion => ctx.switchToHttp().getRequest().integracion,
);
