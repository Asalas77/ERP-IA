import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor, NotFoundException, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import type { DbService, Q } from '../comun/db.service';

/**
 * Acceso por sucursal. Las lecturas de una persona limitada fijan app.sucursales en su transacción y la RLS oculta lo de las
 * demás (067). Las escrituras corren sin ese límite, porque el costo, la deuda o los correlativos miran toda la empresa: por eso se
 * revisa antes de atenderlas que nada de lo que nombran sea de otra sucursal (`revisarSucursales`).
 */
export interface Limite {
  tenantId: string;
  sucursales: readonly string[];
}

const almacen = new AsyncLocalStorage<Limite | null>();

/** El límite de lectura vigente para una transacción de esa empresa, listo para set_config; null si no hay. */
export function limiteDe(tenantId: string): string | null {
  const l = almacen.getStore();
  // Otra empresa (la bandeja del contador, la consolidación) tiene sus propias sucursales: allí deciden los permisos.
  return l && l.tenantId === tenantId ? `{${l.sucursales.join(',')}}` : null;
}

/** Para lo que corre a nombre de alguien fuera de una petición de lectura: alertas propias y trabajos. */
export function conLimite<T>(tenantId: string, sucursales: readonly string[] | null | undefined, fn: () => Promise<T>): Promise<T> {
  return sucursales ? almacen.run({ tenantId, sucursales }, fn) : fn();
}

/**
 * Escape explícito: datos de toda la empresa que una persona limitada sí debe ver completos (la deuda y el crédito de un cliente,
 * las series al buscar una garantía). Dentro de una transacción abierta levanta el límite y después lo repone.
 */
export async function verTodo<T>(q: Q, fn: () => Promise<T>): Promise<T> {
  if (!almacen.getStore()) return fn();
  const [{ antes }] = await q<{ antes: string | null }>(`SELECT current_setting('app.sucursales', true) AS antes`);
  if (!antes) return fn();
  await q(`SELECT set_config('app.sucursales', '', true)`);
  const r = await fn();
  // Si fn falla, la transacción se revierte entera: no hay nada que reponer.
  await q(`SELECT set_config('app.sucursales', $1, true)`, [antes]);
  return r;
}

/* ------------------------------------------------------------------------------------------------------- decoradores */

export const META_DE_SUCURSAL = 'erpia:de-sucursal';
export const META_SOLO_LEE = 'erpia:solo-lee';
export const META_DESTINO_LIBRE = 'erpia:destino-libre';

export interface DeSucursalMeta {
  tabla: string;
  param: string;
  /** La columna que debe ser de sus sucursales, cuando no basta con ver el registro (el origen o el destino de un traslado). */
  columna?: 'origen_id' | 'destino_id';
}

/** La ruta recibe en `:param` (por defecto `:id`) un registro de esa tabla: si no es de sus sucursales, 404. */
export const DeSucursal = (tabla: string, o: { param?: string; columna?: DeSucursalMeta['columna'] } = {}) =>
  SetMetadata(META_DE_SUCURSAL, { tabla, param: o.param ?? 'id', columna: o.columna } satisfies DeSucursalMeta);

/** Un POST que solo lee: corre con el límite de lectura, como un GET. */
export const SoloLee = () => SetMetadata(META_SOLO_LEE, true);

/** El destino puede ser cualquier sucursal: para enviar basta que el origen sea de las suyas. */
export const DestinoLibre = () => SetMetadata(META_DESTINO_LIBRE, true);

/* ---------------------------------------------------------------------------------------------------------- revisión */

/** Claves del cuerpo o de la consulta que nombran un registro con sucursal. */
const CLAVES: Record<string, string> = {
  cajaId: 'cajas', turnoId: 'turnos_caja', ventaId: 'ventas', ventaIds: 'ventas', pedidoId: 'pedidos', despachoId: 'despachos',
  despachoIds: 'despachos', cotizacionId: 'cotizaciones', compraId: 'compras', compraIds: 'compras', ordenCompraId: 'ordenes_compra',
  devolucionId: 'devoluciones', devolucionProveedorId: 'devoluciones_proveedor', importacionId: 'importaciones', trasladoId: 'traslados',
  serieId: 'series', solicitudId: 'solicitudes_compra', cobroId: 'cobros', mesaId: 'mesas', documentoId: 'documentos',
};
const DE_SUCURSAL = ['sucursalId', 'sucursalIds', 'origenId', 'destinoId'];
/** Adjuntos y campos propios nombran el registro con `entidad` + `entidadId`. */
const ENTIDADES: Record<string, string> = {
  compra: 'compras', orden_compra: 'ordenes_compra', pedido: 'pedidos', orden_servicio: 'ordenes_servicio', activo: 'activos', venta: 'ventas',
  cotizacion: 'cotizaciones', contrato: 'contratos',
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const esId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

interface Referencia {
  clave: string;
  id: string;
}

function referencias(valor: unknown, salida: Referencia[], entidades: [string, string][], nivel = 0): void {
  if (nivel > 6 || !valor || typeof valor !== 'object') return;
  if (Array.isArray(valor)) {
    for (const x of valor) referencias(x, salida, entidades, nivel + 1);
    return;
  }
  const o = valor as Record<string, unknown>;
  const entidad = typeof o.entidad === 'string' ? o.entidad : typeof o.tipo === 'string' ? o.tipo : '';
  const nombrado = o.entidadId ?? o.documentoId;
  if (Object.hasOwn(ENTIDADES, entidad) && esId(nombrado)) entidades.push([ENTIDADES[entidad], nombrado]);
  for (const [clave, v] of Object.entries(o)) {
    if (DE_SUCURSAL.includes(clave) || Object.hasOwn(CLAVES, clave)) {
      for (const id of Array.isArray(v) ? v : [v]) if (esId(id)) salida.push({ clave, id });
    }
    if (v && typeof v === 'object') referencias(v, salida, entidades, nivel + 1);
  }
}

const NO_ESTA = 'No encontramos ese registro';

/** La consulta que dice si la persona ve el registro. `escribe`: para cambiar un cobro hay que ver todo lo que paga. */
function consultaDe(tabla: string, escribe: boolean): string {
  if (tabla === 'cobros' && escribe) {
    return `SELECT 1 FROM cobros c WHERE c.id = $1 AND NOT EXISTS (
              SELECT 1 FROM cobro_aplicaciones a WHERE a.cobro_id = c.id AND a.venta_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM ventas v WHERE v.id = a.venta_id))`;
  }
  if (tabla === 'usos_anticipo_cliente') {
    return `SELECT 1 FROM usos_anticipo_cliente u WHERE u.id = $1 AND NOT EXISTS (
              SELECT 1 FROM usos_anticipo_cliente_lineas l WHERE l.uso_id = u.id AND l.venta_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM ventas v WHERE v.id = l.venta_id))`;
  }
  return `SELECT 1 FROM ${tabla} WHERE id = $1`;
}

/** Existe pero no es de sus sucursales. Lo que no existe lo responde el servicio. */
async function ajeno(q: Q, limite: string, tabla: string, id: string, escribe: boolean): Promise<boolean> {
  const [existe] = await q(`SELECT 1 FROM ${tabla} WHERE id = $1`, [id]);
  if (!existe) return false;
  await q(`SELECT set_config('app.sucursales', $1, true)`, [limite]);
  const [visible] = await q(consultaDe(tabla, escribe), [id]);
  await q(`SELECT set_config('app.sucursales', '', true)`);
  return !visible;
}

interface Peticion {
  method: string;
  params?: Record<string, string>;
  body?: unknown;
  query?: unknown;
}

export const esLectura = (metodo: string, soloLee: boolean | undefined) => metodo === 'GET' || metodo === 'HEAD' || Boolean(soloLee);

/** Para una persona (o llave) limitada: 404 si la petición nombra algo de otra sucursal. La llaman los guards. */
export async function revisarSucursales(
  db: DbService,
  reflector: Reflector,
  ctx: ExecutionContext,
  quien: { tenantId: string; sucursales: readonly string[] },
): Promise<void> {
  const destinos = [ctx.getHandler(), ctx.getClass()];
  const req = ctx.switchToHttp().getRequest<Peticion>();
  const escribe = !esLectura(req.method, reflector.getAllAndOverride<boolean>(META_SOLO_LEE, destinos));
  const destinoLibre = reflector.getAllAndOverride<boolean>(META_DESTINO_LIBRE, destinos);
  const meta = reflector.getAllAndOverride<DeSucursalMeta | undefined>(META_DE_SUCURSAL, destinos);
  const refs: Referencia[] = [];
  const entidades: [string, string][] = [];
  referencias(req.body, refs, entidades);
  referencias(req.query, refs, entidades);
  const permitidas = new Set(quien.sucursales.map((s) => s.toLowerCase()));
  const limite = `{${quien.sucursales.join(',')}}`;

  await db.tx(quien.tenantId, async (q) => {
    for (const { clave, id } of refs) {
      if (DE_SUCURSAL.includes(clave)) {
        if ((destinoLibre && clave === 'destinoId') || permitidas.has(id.toLowerCase())) continue;
        // origenId y destinoId también nombran otras cosas (cuentas de tesorería): solo importa si es una sucursal.
        const [sucursal] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [id]);
        if (sucursal || clave === 'sucursalId' || clave === 'sucursalIds') throw new NotFoundException(NO_ESTA);
      } else if (await ajeno(q, limite, CLAVES[clave], id, escribe)) throw new NotFoundException(NO_ESTA);
    }
    for (const [tabla, id] of entidades) if (await ajeno(q, limite, tabla, id, escribe)) throw new NotFoundException(NO_ESTA);

    const id = meta && req.params?.[meta.param];
    // Un id mal escrito lo rechaza la ruta.
    if (!meta || !esId(id)) return;
    if (meta.tabla === 'adjuntos') {
      const [a] = await q<{ entidad: string; entidad_id: string }>(`SELECT entidad, entidad_id FROM adjuntos WHERE id = $1`, [id]);
      if (a && Object.hasOwn(ENTIDADES, a.entidad) && (await ajeno(q, limite, ENTIDADES[a.entidad], a.entidad_id, escribe))) throw new NotFoundException(NO_ESTA);
    } else if (meta.columna) {
      const [fila] = await q<{ sucursal: string }>(`SELECT ${meta.columna} AS sucursal FROM ${meta.tabla} WHERE id = $1`, [id]);
      if (fila && !permitidas.has(fila.sucursal.toLowerCase())) throw new NotFoundException(NO_ESTA);
    } else if (await ajeno(q, limite, meta.tabla, id, escribe)) throw new NotFoundException(NO_ESTA);
  });
}

/** Deja fijo el límite de lectura mientras se atiende una petición de lectura de una persona o llave limitada. */
@Injectable()
export class LimiteSucursalesInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(ctx: ExecutionContext, siguiente: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    const quien: { tenantId: string; sucursales?: readonly string[] | null } | undefined = req.sesion ?? req.integracion;
    const soloLee = this.reflector.getAllAndOverride<boolean>(META_SOLO_LEE, [ctx.getHandler(), ctx.getClass()]);
    if (!quien?.sucursales || !esLectura(req.method, soloLee)) return siguiente.handle();
    const limite = { tenantId: quien.tenantId, sucursales: quien.sucursales };
    return new Observable((s) => almacen.run(limite, () => siguiente.handle().subscribe(s)));
  }
}
