import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { exigirVersion, resumenDe } from '../comun/version';
import { rutCliente } from '../clientes/clientes';
import { anotarEvento } from '../integracion/anotar';
import { tienePermiso } from '../permisos/catalogo';
import { Fecha, textoOpcional } from '../pedidos/comun';
import { lineasVigentes } from './vigentes';

const Linea = z.object({
  productoId: z.string().uuid(),
  /** Nulo: sin tope. */
  cantidad: z.number().min(0.001).max(1e9).nullable().default(null),
  /** Con IVA en venta (sin decimales); neto en compra. */
  precio: z.number().min(0).max(999_999_999),
});

export const ContratoSchema = z
  .object({
    tipo: z.enum(['venta', 'compra']),
    clienteId: z.string().uuid().nullish(),
    proveedorId: z.string().uuid().nullish(),
    nombre: z.string().trim().min(1, 'Ponle un nombre').max(80),
    desde: Fecha,
    hasta: Fecha,
    /** Vacío: todas. */
    sucursalIds: z.array(z.string().uuid()).max(200).default([]).transform((x) => [...new Set(x)].sort()),
    alAgotar: z.enum(['precio_normal', 'bloquear']).default('precio_normal'),
    condiciones: textoOpcional(2000),
    lineas: z.array(Linea).min(1, 'Agrega al menos un producto').max(300),
  })
  .refine((d) => d.desde <= d.hasta, { path: ['hasta'], message: 'La fecha de término no puede ser anterior al inicio' })
  .refine((d) => (d.tipo === 'venta' ? Boolean(d.clienteId) && !d.proveedorId : Boolean(d.proveedorId) && !d.clienteId), { path: ['tipo'], message: 'Un contrato de venta es con un cliente y uno de compra con un proveedor' })
  .refine((d) => new Set(d.lineas.map((l) => l.productoId)).size === d.lineas.length, { path: ['lineas'], message: 'Hay un producto repetido' })
  .refine((d) => d.tipo === 'compra' || d.lineas.every((l) => Number.isInteger(l.precio)), { path: ['lineas'], message: 'El precio de venta va en pesos, sin decimales' });

export const CierreContratoSchema = z.object({ motivo: textoOpcional(300) });

export const ListarContratosSchema = z.object({
  tipo: z.enum(['venta', 'compra']).optional(),
  estado: z.enum(['borrador', 'vigente', 'terminado', 'anulado']).optional(),
  clienteId: z.string().uuid().optional(),
  proveedorId: z.string().uuid().optional(),
  buscar: z.string().trim().max(80).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

export const VigentesContratoSchema = z
  .object({ tipo: z.enum(['venta', 'compra']), sucursalId: z.string().uuid(), clienteId: z.string().uuid().optional(), proveedorId: z.string().uuid().optional() })
  .refine((d) => (d.tipo === 'venta' ? d.clienteId : d.proveedorId), { message: 'Indica el cliente o el proveedor' });

type Datos = z.infer<typeof ContratoSchema>;
const verDe = (tipo: 'venta' | 'compra') => (tipo === 'venta' ? 'pedidos.ver' : 'compras.ver');

const SELECT = `SELECT c.*, c.desde::text AS desde_texto, c.hasta::text AS hasta_texto,
    cl.rut AS cl_rut, cl.dv AS cl_dv, cl.razon_social AS cl_nombre, pr.rut AS pr_rut, pr.dv AS pr_dv, pr.razon_social AS pr_nombre,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'nombre', s.nombre) ORDER BY s.nombre) FROM sucursales s WHERE s.id = ANY(c.sucursal_ids)), '[]') AS sucursales
  FROM contratos c LEFT JOIN clientes cl ON cl.id = c.cliente_id LEFT JOIN proveedores pr ON pr.id = c.proveedor_id`;

@Injectable()
export class ContratosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private exigirVer(s: Sesion, tipo: 'venta' | 'compra') {
    if (!tienePermiso(s, verDe(tipo)) && !tienePermiso(s, 'contratos.gestionar')) throw new ForbiddenException(`No tienes permiso para esto (${verDe(tipo)})`);
  }

  listar(s: Sesion, f: z.infer<typeof ListarContratosSchema>) {
    if (f.tipo) this.exigirVer(s, f.tipo);
    const tipos = (['venta', 'compra'] as const).filter((t) => tienePermiso(s, verDe(t)) || tienePermiso(s, 'contratos.gestionar'));
    if (!tipos.length) throw new ForbiddenException('No tienes permiso para ver contratos');
    return this.db.tx(s.tenantId, async (q) => {
      const donde = `WHERE c.tipo = ANY($1::text[]) AND ($2::text IS NULL OR c.estado = $2) AND ($3::uuid IS NULL OR c.cliente_id = $3) AND ($4::uuid IS NULL OR c.proveedor_id = $4)
        AND ($5::text IS NULL OR c.numero::text = $5 OR c.nombre ILIKE '%' || $5 || '%' OR cl.razon_social ILIKE '%' || $5 || '%' OR pr.razon_social ILIKE '%' || $5 || '%')`;
      const params = [f.tipo ? [f.tipo] : tipos, f.estado ?? null, f.clienteId ?? null, f.proveedorId ?? null, f.buscar || null];
      const [{ total }] = await q<{ total: number }>(
        `SELECT count(*)::int AS total FROM contratos c LEFT JOIN clientes cl ON cl.id = c.cliente_id LEFT JOIN proveedores pr ON pr.id = c.proveedor_id ${donde}`, params,
      );
      const filas = await q<Record<string, any>>(`${SELECT} ${donde} ORDER BY c.numero DESC LIMIT $6 OFFSET $7`, [...params, f.limite, f.desde]);
      const lineas = await this.lineas(q, filas.map((c) => c.id));
      return { datos: filas.map((c) => this.armar(c, lineas.filter((l) => l.contratoId === c.id))), total };
    });
  }

  /** Los precios que rigen para un cliente o un proveedor, para mostrarlos mientras se arma un documento. */
  vigentes(s: Sesion, d: z.infer<typeof VigentesContratoSchema>) {
    this.exigirVer(s, d.tipo);
    return this.db.tx(s.tenantId, (q) =>
      lineasVigentes(q, { tipo: d.tipo, parteId: (d.clienteId ?? d.proveedorId)!, sucursalId: d.sucursalId, fecha: hoyEnChile() }),
    );
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.obtenerEn(q, id);
      this.exigirVer(s, c.tipo);
      return c;
    });
  }

  private async obtenerEn(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(`${SELECT} WHERE c.id = $1`, [id]);
    if (!c) throw new NotFoundException('El contrato no existe');
    const lineas = await this.lineas(q, [id]);
    // Cada documento con lo que hoy tiene tomado; los de otras sucursales no se ven.
    const documentos = await q<Record<string, any>>(
      `WITH u AS (SELECT u.documento_tipo AS tipo, u.documento_id AS id, l.producto_id, sum(u.reservado + u.consumido) AS cantidad
                    FROM contrato_usos u JOIN contrato_lineas l ON l.id = u.contrato_linea_id WHERE l.contrato_id = $1
                   GROUP BY 1, 2, 3 HAVING sum(u.reservado + u.consumido) <> 0)
       SELECT u.tipo, u.id, u.producto_id, u.cantidad, d.numero, d.fecha::text AS fecha FROM u JOIN (
          SELECT 'pedido' AS tipo, id, numero, (creado_en AT TIME ZONE 'America/Santiago')::date AS fecha FROM pedidos
          UNION ALL SELECT 'venta', id, numero, (creada_en AT TIME ZONE 'America/Santiago')::date FROM ventas
          UNION ALL SELECT 'orden_compra', id, numero, (creada_en AT TIME ZONE 'America/Santiago')::date FROM ordenes_compra
          UNION ALL SELECT 'recepcion', id, numero, (recibida_en AT TIME ZONE 'America/Santiago')::date FROM recepciones
          UNION ALL SELECT 'compra', id, folio, fecha_emision FROM compras
        ) d ON d.tipo = u.tipo AND d.id = u.id ORDER BY d.fecha, d.numero`,
      [id],
    );
    return {
      ...this.armar(c, lineas),
      documentos: documentos.map((d) => ({ tipo: d.tipo as string, id: d.id as string, numero: Number(d.numero ?? 0), fecha: d.fecha as string, cantidad: Number(d.cantidad), productoId: d.producto_id as string })),
    };
  }

  private async lineas(q: Q, ids: string[]) {
    const filas = await q<Record<string, any>>(
      `SELECT l.*, p.sku, p.nombre, p.unidad FROM contrato_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.contrato_id = ANY($1::uuid[]) ORDER BY l.linea`,
      [ids],
    );
    return filas.map((l) => {
      const cantidad = l.cantidad === null ? null : Number(l.cantidad);
      return {
        contratoId: l.contrato_id as string, id: l.id as string, producto: { id: l.producto_id as string, sku: l.sku as string, nombre: l.nombre as string, unidad: l.unidad as string },
        cantidad, precio: Number(l.precio), reservado: Number(l.reservado), consumido: Number(l.consumido),
        disponible: cantidad === null ? null : Math.max(0, Math.round((cantidad - Number(l.reservado) - Number(l.consumido)) * 1000) / 1000),
      };
    });
  }

  private armar(c: Record<string, any>, lineas: Awaited<ReturnType<ContratosService['lineas']>>) {
    const persona = (id: string | null, p: 'cl' | 'pr') => (id ? { id, rut: rutCliente(c[`${p}_rut`], c[`${p}_dv`]), razonSocial: c[`${p}_nombre`] as string } : null);
    return {
      id: c.id as string, numero: Number(c.numero), tipo: c.tipo as 'venta' | 'compra', nombre: c.nombre as string, estado: c.estado as string,
      desde: fechaIso(c.desde_texto)!, hasta: fechaIso(c.hasta_texto)!,
      cliente: persona(c.cliente_id, 'cl'), proveedor: persona(c.proveedor_id, 'pr'),
      sucursales: c.sucursales as { id: string; nombre: string }[],
      alAgotar: c.al_agotar as 'precio_normal' | 'bloquear', condiciones: c.condiciones as string | null,
      version: resumenDe([c.estado, c.nombre, c.desde_texto, c.hasta_texto, c.sucursal_ids, c.al_agotar, c.condiciones, c.cliente_id, c.proveedor_id, lineas.map((l) => [l.producto.id, l.cantidad, l.precio])]),
      lineas: lineas.map(({ contratoId: _c, ...l }) => l),
    };
  }

  crear(s: Sesion, d: Datos) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.validar(q, s, d);
      const numero = await siguiente(q, s.tenantId, 'contrato');
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO contratos (tenant_id, numero, tipo, cliente_id, proveedor_id, nombre, desde, hasta, sucursal_ids, al_agotar, condiciones, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [s.tenantId, numero, d.tipo, d.clienteId ?? null, d.proveedorId ?? null, d.nombre, d.desde, d.hasta, d.sucursalIds, d.alAgotar, d.condiciones, s.usuarioId],
      );
      await this.guardarLineas(q, s.tenantId, id, d.lineas);
      await this.anotar(q, s, id, d.tipo, 'crear', { numero, tipo: d.tipo, nombre: d.nombre });
      return this.obtenerEn(q, id);
    });
  }

  /** Un borrador se reemplaza completo. Uno vigente solo aumenta cantidades, extiende la fecha o agrega productos. */
  actualizar(s: Sesion, id: string, d: Datos, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.serializar(q, s);
      const c = await this.bloquear(q, s, id);
      await exigirVersion(q, { leida: version, entidad: 'contrato', id, actual: () => this.obtenerEn(q, id) });
      if (c.estado !== 'borrador' && c.estado !== 'vigente') throw new ConflictException(`El contrato N° ${c.numero} está ${c.estado}: no se puede cambiar`);
      await this.validar(q, s, d);
      if (c.estado === 'borrador') {
        await q(
          `UPDATE contratos SET tipo = $2, cliente_id = $3, proveedor_id = $4, nombre = $5, desde = $6, hasta = $7, sucursal_ids = $8, al_agotar = $9, condiciones = $10, actualizado_en = now() WHERE id = $1`,
          [id, d.tipo, d.clienteId ?? null, d.proveedorId ?? null, d.nombre, d.desde, d.hasta, d.sucursalIds, d.alAgotar, d.condiciones],
        );
        await q(`DELETE FROM contrato_lineas WHERE contrato_id = $1`, [id]);
        await this.guardarLineas(q, s.tenantId, id, d.lineas);
      } else {
        await this.ampliar(q, s, c, d);
        await this.exigirSinCruce(q, id);
      }
      await this.anotar(q, s, id, d.tipo, 'editar', { numero: Number(c.numero), hasta: d.hasta, productos: d.lineas.length });
      return this.obtenerEn(q, id);
    });
  }

  private async ampliar(q: Q, s: Sesion, c: Record<string, any>, d: Datos) {
    const fijo = d.tipo === c.tipo && (d.clienteId ?? null) === c.cliente_id && (d.proveedorId ?? null) === c.proveedor_id && d.desde === c.desde_texto
      && d.alAgotar === c.al_agotar && d.sucursalIds.join() === [...(c.sucursal_ids as string[])].sort().join();
    if (!fijo) throw new ConflictException('De un contrato vigente no se cambia con quién es, el inicio, las sucursales ni qué pasa al agotarse');
    if (d.hasta < c.hasta_texto) throw new ConflictException('La fecha de término de un contrato vigente solo se puede extender');
    await q(`SELECT id FROM contrato_lineas WHERE contrato_id = $1 ORDER BY id FOR UPDATE`, [c.id]);
    const actuales = await q<{ id: string; producto_id: string; cantidad: string | null; precio: string; linea: number }>(
      `SELECT id, producto_id, cantidad, precio, linea FROM contrato_lineas WHERE contrato_id = $1`, [c.id],
    );
    const nuevas = new Map(d.lineas.map((l) => [l.productoId, l]));
    for (const a of actuales) {
      const n = nuevas.get(a.producto_id);
      if (!n) throw new ConflictException('De un contrato vigente no se quitan productos');
      if (n.precio !== Number(a.precio)) throw new ConflictException('El precio de un contrato vigente no se cambia: termínalo y crea uno nuevo');
      const antes = a.cantidad === null ? null : Number(a.cantidad);
      // Sin tope (null) es lo máximo: de ahí no se baja.
      if (antes === null ? n.cantidad !== null : n.cantidad !== null && n.cantidad < antes) throw new ConflictException('Las cantidades de un contrato vigente solo se pueden aumentar');
      await q(`UPDATE contrato_lineas SET cantidad = $2 WHERE id = $1`, [a.id, n.cantidad]);
      nuevas.delete(a.producto_id);
    }
    await this.guardarLineas(q, s.tenantId, c.id, [...nuevas.values()], Math.max(0, ...actuales.map((a) => Number(a.linea))));
    await q(`UPDATE contratos SET nombre = $2, hasta = $3, condiciones = $4, actualizado_en = now() WHERE id = $1`, [c.id, d.nombre, d.hasta, d.condiciones]);
  }

  activar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.serializar(q, s);
      const c = await this.bloquear(q, s, id);
      if (c.estado !== 'borrador') throw new ConflictException(`El contrato N° ${c.numero} no está en borrador`);
      if (c.hasta_texto < hoyEnChile()) throw new ConflictException('El contrato ya venció: cambia su fecha de término');
      await this.exigirSinCruce(q, id);
      await q(`UPDATE contratos SET estado = 'vigente', actualizado_en = now() WHERE id = $1`, [id]);
      await this.anotar(q, s, id, c.tipo, 'activar', { numero: Number(c.numero) });
      return this.obtenerEn(q, id);
    });
  }

  /** Deja de regir. Lo que ya estaba reservado se puede seguir facturando o recibiendo. */
  terminar(s: Sesion, id: string, motivo: string | null) {
    return this.cambiarEstado(s, id, 'terminar', 'terminado', ['vigente'], motivo);
  }

  anular(s: Sesion, id: string, motivo: string | null) {
    return this.cambiarEstado(s, id, 'anular', 'anulado', ['borrador', 'vigente'], motivo);
  }

  private cambiarEstado(s: Sesion, id: string, accion: string, estado: string, desde: string[], motivo: string | null) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, s, id);
      if (!desde.includes(c.estado)) throw new ConflictException(`No se puede ${accion} un contrato ${c.estado}`);
      // Los mismos bloqueos que toma quien reserva o consume: no se anula mientras alguien lo está usando.
      await q(`SELECT id FROM contrato_lineas WHERE contrato_id = $1 ORDER BY id FOR UPDATE`, [id]);
      if (estado === 'anulado') {
        const [usado] = await q(`SELECT 1 FROM contrato_lineas WHERE contrato_id = $1 AND (reservado > 0 OR consumido > 0) LIMIT 1`, [id]);
        if (usado) throw new ConflictException('El contrato ya tiene cantidades reservadas o consumidas: termínalo en vez de anularlo');
      }
      await q(`UPDATE contratos SET estado = $2, actualizado_en = now() WHERE id = $1`, [id, estado]);
      await this.anotar(q, s, id, c.tipo, accion, { numero: Number(c.numero), ...(motivo ? { motivo } : {}) });
      return this.obtenerEn(q, id);
    });
  }

  /** Activaciones y cambios de vigentes van de a uno por empresa: así dos que se cruzan no entran a la vez. */
  private async serializar(q: Q, s: Sesion) {
    await q(`SELECT pg_advisory_xact_lock(hashtext('contratos:' || $1::text))`, [s.tenantId]);
  }

  private async bloquear(q: Q, s: Sesion, id: string): Promise<Record<string, any>> {
    await q(`SELECT id FROM contratos WHERE id = $1 FOR UPDATE`, [id]);
    const [c] = await q<Record<string, any>>(`SELECT *, desde::text AS desde_texto, hasta::text AS hasta_texto FROM contratos WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('El contrato no existe');
    this.exigirSucursales(s, c.sucursal_ids);
    return c;
  }

  /** Quien está limitado a algunas sucursales solo cambia contratos que sean enteros de las suyas. */
  private exigirSucursales(s: Sesion, ids: string[]) {
    if (s.sucursales && (!ids.length || ids.some((x) => !s.sucursales!.includes(x)))) {
      throw new ForbiddenException('El contrato vale en sucursales que no son tuyas: solo puedes cambiar los de las tuyas');
    }
  }

  private async exigirSinCruce(q: Q, id: string) {
    const [otro] = await q<{ numero: string; producto: string }>(
      `SELECT o.numero, p.nombre AS producto
         FROM contratos c JOIN contratos o ON o.id <> c.id AND o.estado = 'vigente' AND o.tipo = c.tipo
              AND COALESCE(o.cliente_id, o.proveedor_id) = COALESCE(c.cliente_id, c.proveedor_id) AND o.desde <= c.hasta AND o.hasta >= c.desde
              AND (cardinality(c.sucursal_ids) = 0 OR cardinality(o.sucursal_ids) = 0 OR c.sucursal_ids && o.sucursal_ids)
         JOIN contrato_lineas lc ON lc.contrato_id = c.id JOIN contrato_lineas lo ON lo.contrato_id = o.id AND lo.producto_id = lc.producto_id
         JOIN productos p ON p.id = lc.producto_id
        WHERE c.id = $1 ORDER BY o.numero LIMIT 1`,
      [id],
    );
    if (otro) throw new ConflictException(`${otro.producto} ya está en el contrato N° ${otro.numero}, que se cruza en fechas y sucursales`);
  }

  private async validar(q: Q, s: Sesion, d: Datos) {
    this.exigirSucursales(s, d.sucursalIds);
    const [parte] = await q(d.tipo === 'venta' ? `SELECT 1 FROM clientes WHERE id = $1` : `SELECT 1 FROM proveedores WHERE id = $1`, [d.clienteId ?? d.proveedorId]);
    if (!parte) throw new BadRequestException(d.tipo === 'venta' ? 'El cliente no existe' : 'El proveedor no existe');
    if (d.sucursalIds.length) {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM sucursales WHERE id = ANY($1::uuid[])`, [d.sucursalIds]);
      if (n !== d.sucursalIds.length) throw new BadRequestException('Una de las sucursales no existe');
    }
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM productos WHERE id = ANY($1::uuid[])`, [d.lineas.map((l) => l.productoId)]);
    if (n !== d.lineas.length) throw new BadRequestException('Uno de los productos no existe');
  }

  private async guardarLineas(q: Q, tenantId: string, contratoId: string, lineas: Datos['lineas'], desde = 0) {
    if (!lineas.length) return;
    await q(
      `INSERT INTO contrato_lineas (tenant_id, contrato_id, linea, producto_id, cantidad, precio)
       SELECT $1, $2, x.linea, x.producto_id, x.cantidad, x.precio FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, cantidad numeric, precio numeric)`,
      [tenantId, contratoId, JSON.stringify(lineas.map((l, i) => ({ linea: desde + i + 1, producto_id: l.productoId, cantidad: l.cantidad, precio: l.precio })))],
    );
  }

  private async anotar(q: Q, s: Sesion, id: string, tipo: string, accion: string, cambios: Record<string, unknown>) {
    // Los de compra no se avisan: llevan costos.
    if (tipo === 'venta') anotarEvento(q, 'contrato.guardado', id);
    await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'contrato', entidadId: id, accion, cambios, ip: s.ip });
  }
}
