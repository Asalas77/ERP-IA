import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { OrdenesService } from '../compras/ordenes.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { resumenDe, exigirVersion } from '../comun/version';
import { encolarCorreo, exigirCupo } from '../correo/cola';
import { CorreoService } from '../correo/correo.service';
import { nombreEmpresa } from '../correo/documentos';
import { fechaCorta } from '../correo/pdf/documentos';
import { textoDe } from '../correo/textos';
import { Cantidad, Fecha, textoOpcional } from '../pedidos/comun';
import { costosDeCompra } from '../recurrentes/costos';
import { TrabajosService } from '../trabajos/trabajos.service';
import { datosParaProveedor, productoDe, UNIDAD_LINEA } from './comun';
import { avisarSolicitantes, exigirAtendible } from './solicitudes.service';

const LineaCotizada = z
  .object({ productoId: z.string().uuid().nullish(), descripcion: z.string().trim().max(200).nullish(), cantidad: Cantidad, solicitudId: z.string().uuid().nullish() })
  .refine((l) => l.productoId || l.descripcion, { path: ['descripcion'], message: 'Elige un producto o descríbelo' });
export const CotizacionCompraSchema = z.object({
  sucursalId: z.string().uuid(),
  limite: Fecha.nullish(),
  nota: textoOpcional(500),
  proveedorIds: z.array(z.string().uuid()).min(1, 'Invita al menos a un proveedor').max(10, 'Hasta 10 proveedores').transform((x) => [...new Set(x)]),
  lineas: z.array(LineaCotizada).min(1, 'Agrega al menos un producto').max(100),
});
export const RespuestaSchema = z.object({
  validez: Fecha.nullish(),
  nota: textoOpcional(500),
  /** Las líneas que el proveedor no ofrece se omiten. */
  lineas: z
    .array(z.object({ linea: z.number().int().positive(), precio: z.number().min(0).max(1e10), cantidad: Cantidad, plazoDias: z.number().int().min(0).max(3650).nullish() }))
    .max(100),
});
export const AdjudicarSchema = z.object({
  adjudicaciones: z.array(z.object({ linea: z.number().int().positive(), proveedorId: z.string().uuid(), cantidad: Cantidad })).min(1, 'Elige al menos una línea').max(1000),
  /** El producto de las líneas escritas a mano. */
  productos: z.array(z.object({ linea: z.number().int().positive(), productoId: z.string().uuid() })).max(100).default([]),
  fechaEntrega: Fecha.nullish(),
});
export const ListarCotizacionesCompraSchema = z.object({
  estado: z.enum(['borrador', 'enviada', 'adjudicada', 'anulada']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

type Datos = z.infer<typeof CotizacionCompraSchema>;

@Injectable()
export class CotizacionesCompraService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly ordenes: OrdenesService,
    private readonly trabajos: TrabajosService,
    private readonly correo: CorreoService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarCotizacionesCompraSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM cotizaciones_compra WHERE ($1::text IS NULL OR estado = $1)`, [f.estado ?? null]);
      const filas = await q<{ id: string }>(`SELECT id FROM cotizaciones_compra WHERE ($1::text IS NULL OR estado = $1) ORDER BY numero DESC LIMIT $2 OFFSET $3`, [f.estado ?? null, f.limite, f.desde]);
      const datos = [];
      for (const x of filas) datos.push(await this.leer(q, x.id));
      return { datos, total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.leer(q, id));
  }

  private async leer(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(
      `SELECT c.*, c.limite::text AS limite_texto, su.nombre AS sucursal FROM cotizaciones_compra c JOIN sucursales su ON su.id = c.sucursal_id WHERE c.id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('La cotización no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT ${UNIDAD_LINEA} FROM cotizacion_compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id WHERE l.cotizacion_id = $1 ORDER BY l.linea`,
      [id],
    );
    const costos = await costosDeCompra(q, null, lineas.flatMap((l) => l.producto_id ?? []));
    // El último pagado, a quien sea.
    const ultimos = new Map(
      (await q<{ producto_id: string; costo: string }>(
        `SELECT DISTINCT ON (l.producto_id) l.producto_id, l.costo_unitario AS costo FROM orden_compra_lineas l JOIN ordenes_compra o ON o.id = l.orden_compra_id
          WHERE o.estado <> 'anulada' AND l.producto_id = ANY($1::uuid[]) ORDER BY l.producto_id, o.creada_en DESC`,
        [lineas.flatMap((l) => l.producto_id ?? [])],
      )).map((x) => [x.producto_id, Number(x.costo)]),
    );
    const invitados = await q<Record<string, any>>(
      `SELECT i.*, i.validez::text AS validez_texto, p.razon_social, p.email FROM cotizacion_compra_proveedores i JOIN proveedores p ON p.id = i.proveedor_id
        WHERE i.cotizacion_id = $1 ORDER BY p.razon_social, i.proveedor_id`,
      [id],
    );
    const ofertas = await q<Record<string, any>>(`SELECT * FROM cotizacion_compra_ofertas WHERE cotizacion_id = $1 ORDER BY linea`, [id]);
    const solicitudes = await q<{ id: string; numero: string }>(
      `SELECT DISTINCT x.id, x.numero FROM cotizacion_compra_lineas l JOIN solicitudes_compra x ON x.id = l.solicitud_id WHERE l.cotizacion_id = $1 ORDER BY x.numero`,
      [id],
    );
    const ordenes = await q<{ id: string; numero: string; proveedor_id: string }>(
      `SELECT o.id, o.numero, x.proveedor_id FROM cotizacion_compra_ordenes x JOIN ordenes_compra o ON o.id = x.orden_compra_id WHERE x.cotizacion_id = $1 ORDER BY o.numero`,
      [id],
    );
    const datos = {
      id: c.id as string, numero: Number(c.numero), estado: c.estado as string, sucursal: { id: c.sucursal_id as string, nombre: c.sucursal as string },
      limite: c.limite_texto as string | null, nota: c.nota as string | null, creadaEn: new Date(c.creada_en).toISOString(),
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), producto: productoDe(l), descripcion: l.descripcion as string, cantidad: Number(l.cantidad),
        ultimoCosto: l.producto_id ? (ultimos.get(l.producto_id) ?? costos.get(l.producto_id) ?? null) : null,
        solicitudId: l.solicitud_id as string | null,
      })),
      proveedores: invitados.map((i) => {
        const propias = ofertas.filter((o) => o.proveedor_id === i.proveedor_id);
        return {
          id: i.proveedor_id as string, razonSocial: i.razon_social as string, email: i.email as string | null,
          enviadaEn: i.enviada_en ? new Date(i.enviada_en).toISOString() : null, respondida: i.respondida_en !== null, validez: i.validez_texto as string | null, nota: i.nota as string | null,
          total: propias.length ? Math.round(propias.reduce((t, o) => t + Number(o.precio) * Number(o.cantidad), 0)) : null,
          ofertas: propias.map((o) => ({ linea: Number(o.linea), precio: Number(o.precio), cantidad: Number(o.cantidad), plazoDias: o.plazo_dias === null ? null : Number(o.plazo_dias) })),
        };
      }),
      solicitudes: solicitudes.map((x) => ({ id: x.id, numero: Number(x.numero) })),
      ordenes: ordenes.map((o) => ({ id: o.id, numero: Number(o.numero), proveedorId: o.proveedor_id })),
    };
    // La versión es la de lo que se edita en el borrador.
    const version = resumenDe({ limite: datos.limite, nota: datos.nota, estado: datos.estado, lineas: datos.lineas.map((l) => [l.producto?.id, l.descripcion, l.cantidad]), proveedores: datos.proveedores.map((p) => p.id) });
    return { ...datos, version };
  }

  crear(s: Sesion, d: Datos) {
    return this.db.tx(s.tenantId, async (q) => {
      const numero = await siguiente(q, s.tenantId, 'cotizacion_compra');
      const [c] = await q<{ id: string }>(
        `INSERT INTO cotizaciones_compra (tenant_id, numero, sucursal_id, limite, nota, creada_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [s.tenantId, numero, d.sucursalId, d.limite ?? null, d.nota, s.usuarioId],
      );
      await this.guardar(q, s, c.id, d);
      await this.auditar(q, s, c.id, 'crear', { numero });
      return this.leer(q, c.id);
    });
  }

  actualizar(s: Sesion, id: string, d: Datos, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      await exigirVersion(q, { leida: version, entidad: 'cotizacion_compra', id, actual: () => this.leer(q, id) });
      if (c.estado !== 'borrador') throw new ConflictException('Solo se edita un borrador');
      await q(`UPDATE cotizaciones_compra SET sucursal_id = $2, limite = $3, nota = $4 WHERE id = $1`, [id, d.sucursalId, d.limite ?? null, d.nota]);
      await this.soltarSolicitudes(q, id);
      await q(`DELETE FROM cotizacion_compra_proveedores WHERE cotizacion_id = $1`, [id]);
      await q(`DELETE FROM cotizacion_compra_lineas WHERE cotizacion_id = $1`, [id]);
      await this.guardar(q, s, id, d);
      await this.auditar(q, s, id, 'editar', {});
      return this.leer(q, id);
    });
  }

  private async guardar(q: Q, s: Sesion, id: string, d: Datos) {
    const [su] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [d.sucursalId]);
    if (!su?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
    const proveedores = await q<{ activo: boolean }>(`SELECT activo FROM proveedores WHERE id = ANY($1::uuid[])`, [d.proveedorIds]);
    if (proveedores.length !== d.proveedorIds.length || proveedores.some((p) => !p.activo)) throw new BadRequestException('Uno de los proveedores no existe o está inactivo');
    const ids = d.lineas.flatMap((l) => l.productoId ?? []);
    const productos = new Map((await q<{ id: string; nombre: string; tipo: string }>(`SELECT id, nombre, tipo FROM productos WHERE id = ANY($1::uuid[])`, [ids])).map((p) => [p.id, p]));
    for (const l of d.lineas) {
      if (!l.productoId) continue;
      const p = productos.get(l.productoId);
      if (!p) throw new BadRequestException('Uno de los productos no existe');
      if (p.tipo === 'servicio') throw new BadRequestException(`${p.nombre} es un servicio: no se pide en una orden de compra`);
    }
    // Las solicitudes, en orden de id para que dos a la vez no se traben.
    const solicitudes = [...new Set(d.lineas.flatMap((l) => l.solicitudId ?? []))].sort();
    for (const sid of solicitudes) {
      const [x] = await q<{ numero: string; estado: string; sucursal_id: string }>(`SELECT numero, estado, sucursal_id FROM solicitudes_compra WHERE id = $1 FOR UPDATE`, [sid]);
      if (!x) throw new BadRequestException('Una de las solicitudes no existe');
      if (x.sucursal_id !== d.sucursalId) throw new BadRequestException(`La solicitud N° ${x.numero} es de otra sucursal`);
      if (x.estado !== 'enviada') throw new ConflictException(`La solicitud N° ${x.numero} ya se está atendiendo o se cerró`);
      await exigirAtendible(q, sid, x.numero);
      await q(`UPDATE solicitudes_compra SET estado = 'en_cotizacion' WHERE id = $1`, [sid]);
    }
    for (const [i, l] of d.lineas.entries()) {
      await q(`INSERT INTO cotizacion_compra_lineas (tenant_id, cotizacion_id, linea, producto_id, descripcion, cantidad, solicitud_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
        s.tenantId, id, i + 1, l.productoId ?? null, (l.productoId ? productos.get(l.productoId)!.nombre : l.descripcion!).slice(0, 200), l.cantidad, l.solicitudId ?? null,
      ]);
    }
    for (const proveedorId of d.proveedorIds) {
      await q(`INSERT INTO cotizacion_compra_proveedores (tenant_id, cotizacion_id, proveedor_id) VALUES ($1,$2,$3)`, [s.tenantId, id, proveedorId]);
    }
    if (solicitudes.length) await avisarSolicitantes(q, s, solicitudes, 'se está cotizando');
  }

  private async soltarSolicitudes(q: Q, id: string) {
    await q(`UPDATE solicitudes_compra SET estado = 'enviada' WHERE estado = 'en_cotizacion' AND id IN (SELECT solicitud_id FROM cotizacion_compra_lineas WHERE cotizacion_id = $1)`, [id]);
  }

  private async bloquear(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(`SELECT * FROM cotizaciones_compra WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('La cotización no existe');
    return c;
  }

  /**
   * La pasa a enviada y deja un correo por proveedor con correo, cada uno con su propio PDF. A los que no tienen (o si la
   * instalación no envía correos) se les imprime. Se puede repetir para reenviar.
   */
  enviar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      if (c.estado !== 'borrador' && c.estado !== 'enviada') throw new ConflictException('La cotización ya se cerró');
      const invitados = await q<{ proveedor_id: string; email: string | null }>(
        `SELECT i.proveedor_id, p.email FROM cotizacion_compra_proveedores i JOIN proveedores p ON p.id = i.proveedor_id WHERE i.cotizacion_id = $1 ORDER BY i.proveedor_id`,
        [id],
      );
      const empresa = await nombreEmpresa(q, s.tenantId);
      for (const i of this.correo.disponible ? invitados.filter((x) => x.email) : []) {
        const d = (await datosParaProveedor(q, id, i.proveedor_id))!;
        await exigirCupo(q, s.tenantId);
        await encolarCorreo(q, this.trabajos, s.tenantId, {
          tipo: 'solicitud_cotizacion', documentoId: id, proveedorId: i.proveedor_id, para: [i.email!],
          ...(await textoDe(q, 'solicitud_cotizacion', { cliente: d.razon_social, empresa, numero: String(d.numero), vence: d.limite ? fechaCorta(d.limite) : 'lo antes posible' })),
          adjuntos: [`Solicitud-de-cotizacion-${d.numero}.pdf`], automatico: false, creadoPor: s.usuarioId,
        });
        await q(`UPDATE cotizacion_compra_proveedores SET enviada_en = now() WHERE cotizacion_id = $1 AND proveedor_id = $2`, [id, i.proveedor_id]);
      }
      await q(`UPDATE cotizaciones_compra SET estado = 'enviada' WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'enviar', {});
      return this.leer(q, id);
    });
  }

  responder(s: Sesion, id: string, proveedorId: string, d: z.infer<typeof RespuestaSchema>) {
    if (new Set(d.lineas.map((l) => l.linea)).size !== d.lineas.length) throw new BadRequestException('Hay una línea repetida');
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      if (c.estado !== 'enviada') throw new ConflictException(c.estado === 'borrador' ? 'Envíala o márcala como enviada antes de anotar respuestas' : 'La cotización ya se cerró');
      if (!(await q(`SELECT 1 FROM cotizacion_compra_proveedores WHERE cotizacion_id = $1 AND proveedor_id = $2`, [id, proveedorId]))[0]) {
        throw new NotFoundException('Ese proveedor no está invitado');
      }
      const lineas = new Set((await q<{ linea: number }>(`SELECT linea FROM cotizacion_compra_lineas WHERE cotizacion_id = $1`, [id])).map((l) => Number(l.linea)));
      if (d.lineas.some((l) => !lineas.has(l.linea))) throw new BadRequestException('Una de las líneas no existe');
      await q(`DELETE FROM cotizacion_compra_ofertas WHERE cotizacion_id = $1 AND proveedor_id = $2`, [id, proveedorId]);
      for (const l of d.lineas) {
        await q(`INSERT INTO cotizacion_compra_ofertas (tenant_id, cotizacion_id, proveedor_id, linea, precio, cantidad, plazo_dias) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          s.tenantId, id, proveedorId, l.linea, l.precio, l.cantidad, l.plazoDias ?? null,
        ]);
      }
      await q(`UPDATE cotizacion_compra_proveedores SET respondida_en = now(), validez = $3, nota = $4 WHERE cotizacion_id = $1 AND proveedor_id = $2`, [id, proveedorId, d.validez ?? null, d.nota]);
      await this.auditar(q, s, id, 'anotar_respuesta', { proveedorId, lineas: d.lineas.length });
      return this.leer(q, id);
    });
  }

  /** Una orden por proveedor, todas o ninguna, con las reglas normales de aprobación. */
  adjudicar(s: Sesion, id: string, d: z.infer<typeof AdjudicarSchema>) {
    if (new Set(d.adjudicaciones.map((a) => `${a.linea} ${a.proveedorId}`)).size !== d.adjudicaciones.length) {
      throw new BadRequestException('Hay una línea repetida para el mismo proveedor: súmala en una');
    }
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      if (c.estado !== 'enviada') throw new ConflictException(c.estado === 'adjudicada' ? 'La cotización ya se adjudicó' : 'Solo se adjudica una cotización enviada');
      const lineas = await q<Record<string, any>>(`SELECT * FROM cotizacion_compra_lineas WHERE cotizacion_id = $1 ORDER BY linea`, [id]);
      const ofertas = new Map(
        (await q<Record<string, any>>(`SELECT * FROM cotizacion_compra_ofertas WHERE cotizacion_id = $1`, [id])).map((o) => [`${o.linea} ${o.proveedor_id}`, o]),
      );
      const elegidos = new Map(d.productos.map((p) => [p.linea, p.productoId]));
      const porProveedor = new Map<string, Map<string, { cantidad: number; total: number }>>();
      const repartido = new Map<number, number>();
      for (const a of d.adjudicaciones) {
        const linea = lineas.find((l) => Number(l.linea) === a.linea);
        if (!linea) throw new BadRequestException('Una de las líneas no existe');
        const oferta = ofertas.get(`${a.linea} ${a.proveedorId}`);
        if (!oferta) throw new BadRequestException(`«${linea.descripcion}»: ese proveedor no la ofreció`);
        if (a.cantidad > Number(oferta.cantidad)) throw new BadRequestException(`«${linea.descripcion}»: el proveedor ofrece ${Number(oferta.cantidad)}`);
        const suma = Math.round(((repartido.get(a.linea) ?? 0) + a.cantidad) * 1000) / 1000;
        if (suma > Number(linea.cantidad)) throw new BadRequestException(`«${linea.descripcion}»: se piden ${Number(linea.cantidad)} y estás repartiendo ${suma}`);
        repartido.set(a.linea, suma);
        const productoId = linea.producto_id ?? elegidos.get(a.linea);
        if (!productoId) throw new BadRequestException(`«${linea.descripcion}» no está en el catálogo: elige o crea el producto antes de adjudicar`);
        const orden = porProveedor.get(a.proveedorId) ?? new Map();
        const previo = orden.get(productoId) ?? { cantidad: 0, total: 0 };
        // Una orden no repite productos: dos líneas del mismo van juntas, al precio promedio.
        orden.set(productoId, { cantidad: previo.cantidad + a.cantidad, total: previo.total + a.cantidad * Number(oferta.precio) });
        porProveedor.set(a.proveedorId, orden);
      }
      const creadas: { numero: number }[] = [];
      for (const [proveedorId, productos] of [...porProveedor].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const orden = await this.ordenes.crearEn(q, s, {
          proveedorId, sucursalId: c.sucursal_id, ...(d.fechaEntrega ? { fechaEntrega: d.fechaEntrega } : {}), nota: `Cotización a proveedores N° ${c.numero}`,
          lineas: [...productos].map(([productoId, x]) => ({ productoId, cantidad: Math.round(x.cantidad * 1000) / 1000, costoUnitario: Math.round((x.total / x.cantidad) * 10_000) / 10_000 })),
        });
        creadas.push(orden);
        await q(`INSERT INTO cotizacion_compra_ordenes (tenant_id, cotizacion_id, orden_compra_id, proveedor_id) VALUES ($1,$2,$3,$4)`, [s.tenantId, id, orden.id, proveedorId]);
        const solicitudes = [...new Set(d.adjudicaciones.filter((a) => a.proveedorId === proveedorId).flatMap((a) => lineas.find((l) => Number(l.linea) === a.linea)!.solicitud_id ?? []))];
        for (const sid of solicitudes) {
          await q(`INSERT INTO solicitud_compra_ordenes (tenant_id, solicitud_id, orden_compra_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.tenantId, sid, orden.id]);
        }
      }
      const atendidas = [...new Set(d.adjudicaciones.flatMap((a) => lineas.find((l) => Number(l.linea) === a.linea)!.solicitud_id ?? []))];
      await q(`UPDATE solicitudes_compra SET estado = 'atendida' WHERE id = ANY($1::uuid[])`, [atendidas]);
      // La que no recibió nada vuelve a la bandeja.
      await this.soltarSolicitudes(q, id);
      await q(`UPDATE cotizaciones_compra SET estado = 'adjudicada' WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'adjudicar', { ordenes: creadas.map((o) => o.numero) });
      if (atendidas.length) await avisarSolicitantes(q, s, atendidas, 'ya tiene orden de compra');
      return this.leer(q, id);
    });
  }

  anular(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      if (c.estado !== 'borrador' && c.estado !== 'enviada') throw new ConflictException('La cotización ya se cerró');
      await this.soltarSolicitudes(q, id);
      await q(`UPDATE cotizaciones_compra SET estado = 'anulada' WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'anular', {});
      return this.leer(q, id);
    });
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cotizacion_compra', entidadId: id, accion, cambios, ip: s.ip });
  }
}
