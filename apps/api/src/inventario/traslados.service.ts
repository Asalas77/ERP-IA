import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { veCostos } from '../catalogo/productos.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { contabilizar } from '../contabilidad/automaticos';
import { comprometidoDe } from '../pedidos/comprometido';
import { cifra, Lote, ParteLote } from '../stock/lotes';
import { bloquearProductos, LoteMovimiento, redondear3, registrarMovimiento } from '../stock/movimientos';
import { anotarHistoria, exigirSeries, NumeroSerieSchema, productosConSeries, seriesQueSalen, SeriesPorIndicar, SeriesSchema } from '../stock/series';
import { ExistenciaSucursal, sugerirTraslado } from './calculo';
import { EN_TRANSITO } from './en-transito';
import { salidasRecientes } from './vencimientos';
import { parcial } from '../comun/parcial';
import { parametros } from '../parametros/parametros';

const LineasSchema = z
  .array(z.object({ productoId: z.string().uuid(), cantidad: z.number().min(0.001, 'Debe ser mayor que cero').max(1e9).transform(redondear3) }))
  .min(1, 'Agrega al menos un producto')
  .max(300)
  .refine((ls) => new Set(ls.map((l) => l.productoId)).size === ls.length, 'Hay un producto repetido: junta sus cantidades en una sola línea');

const BorradorSchema = z.object({ origenId: z.string().uuid(), destinoId: z.string().uuid(), nota: z.string().trim().max(300).nullish(), lineas: LineasSchema });

/** Enviar aunque el stock del origen no alcance: queda negativo, como en cualquier venta. */
const permitirNegativo = z.boolean().default(false);
/** Los números de serie que viajan, de los productos que los llevan. Si faltan, el envío responde `faltan_series` con lo que hay que indicar. */
const seriesEnviadas = z.array(z.object({ productoId: z.string().uuid(), numeros: SeriesSchema })).max(300).default([]);

export const TrasladoSchema = BorradorSchema.extend({
  /** Lo elige el cliente para que repetir la petición no cree otro traslado. */
  id: z.string().uuid().optional(),
  /** Despachar de inmediato, sin dejarlo en borrador. */
  enviar: z.boolean().default(false),
  permitirNegativo,
  series: seriesEnviadas,
});
export const EditarTrasladoSchema = parcial(BorradorSchema);
export const EnviarTrasladoSchema = z.object({ permitirNegativo, series: seriesEnviadas });
export const RecibirTrasladoSchema = z.object({
  lineas: z
    .array(
      z.object({
        linea: z.number().int().positive(), recibida: z.number().min(0).max(1e9).transform(redondear3),
        /** Qué pasó con lo que falta. Obligatorio si llegó menos de lo enviado. */
        motivoDiferencia: z.string().trim().max(200).nullish(),
        /** Qué números de serie no llegaron, si faltó algo de un producto que los lleva: quedan de baja. */
        seriesFaltantes: z.array(NumeroSerieSchema).max(1000).default([]),
        /** Dónde queda lo que llegó, si la sucursal usa ubicaciones. */
        ubicacionId: z.string().uuid().optional(),
      }),
    )
    .min(1)
    .max(300),
});
export const AnularTrasladoSchema = z.object({ motivo: z.string().trim().max(300).optional() });
export const ListarTrasladosSchema = z.object({
  estado: z.enum(['borrador', 'en_transito', 'recibido', 'anulado']).optional(),
  /** Los que salen de esta sucursal o llegan a ella. */
  sucursalId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const SugerenciasSchema = z.object({ destinoId: z.string().uuid(), dias: z.coerce.number().int().min(1).max(120).optional() });

type Borrador = z.infer<typeof BorradorSchema>;

interface FilaTraslado {
  id: string;
  numero: string;
  estado: 'borrador' | 'en_transito' | 'recibido' | 'anulado';
  origen_id: string;
  destino_id: string;
  origen: string;
  destino: string;
}

const ESTADO = { borrador: 'en borrador', en_transito: 'en camino', recibido: 'recibido', anulado: 'anulado' };
const iso = (f: Date | string | null) => (f ? new Date(f).toISOString() : null);

/**
 * Traslados entre sucursales (hito M2). Al enviar, la mercadería sale del origen y queda en camino (ver en-transito.ts); al
 * recibir entra al destino todo lo enviado y lo que faltó sale enseguida como merma, con su motivo. Se bloquea primero el
 * traslado y después sus productos.
 */
@Injectable()
export class TrasladosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarTrasladosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const condiciones = `($1::text IS NULL OR t.estado = $1) AND ($2::uuid IS NULL OR $2 IN (t.origen_id, t.destino_id))`;
      const params = [f.estado ?? null, f.sucursalId ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM traslados t WHERE ${condiciones}`, params);
      const filas = await q<Record<string, any>>(
        `SELECT t.*, o.nombre AS origen, d.nombre AS destino, l.productos, l.con_diferencia
           FROM traslados t JOIN sucursales o ON o.id = t.origen_id JOIN sucursales d ON d.id = t.destino_id
           CROSS JOIN LATERAL (SELECT count(*)::int AS productos, COALESCE(bool_or(x.recibida < x.cantidad), false) AS con_diferencia
                                 FROM traslado_lineas x WHERE x.traslado_id = t.id) l
          WHERE ${condiciones} ORDER BY t.numero DESC LIMIT $3 OFFSET $4`,
        [...params, f.limite, f.desde],
      );
      return {
        total,
        datos: filas.map((t) => ({
          id: t.id as string, numero: Number(t.numero), estado: t.estado as FilaTraslado['estado'],
          origen: { id: t.origen_id as string, nombre: t.origen as string }, destino: { id: t.destino_id as string, nombre: t.destino as string },
          productos: t.productos as number, conDiferencia: t.con_diferencia as boolean, nota: t.nota as string | null,
          creadoEn: iso(t.creado_en), enviadoEn: iso(t.enviado_en), recibidoEn: iso(t.recibido_en), anuladoEn: iso(t.anulado_en),
        })),
      };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, s, id));
  }

  crear(s: Sesion, d: z.infer<typeof TrasladoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const id = d.id ?? randomUUID();
      const [repetido] = await q(`SELECT 1 FROM traslados WHERE id = $1`, [id]);
      if (repetido) return this.detalle(q, s, id);
      await this.validar(q, d);
      const numero = await siguiente(q, s.tenantId, 'traslado');
      await q(`INSERT INTO traslados (id, tenant_id, numero, origen_id, destino_id, nota, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
        id, s.tenantId, numero, d.origenId, d.destinoId, d.nota || null, s.usuarioId,
      ]);
      await this.guardarLineas(q, s, id, d.lineas);
      await this.auditar(q, s, id, 'crear', { numero, origenId: d.origenId, destinoId: d.destinoId, productos: d.lineas.length });
      if (d.enviar) await this.despachar(q, s, id, d);
      return this.detalle(q, s, id);
    });
  }

  editar(s: Sesion, id: string, d: z.infer<typeof EditarTrasladoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const t = await this.bloquear(q, id, 'editar', ['borrador']);
      const nuevo = { origenId: d.origenId ?? t.origen_id, destinoId: d.destinoId ?? t.destino_id, lineas: d.lineas ?? (await this.lineas(q, id)) };
      await this.validar(q, nuevo);
      await q(`UPDATE traslados SET origen_id = $2, destino_id = $3, nota = CASE WHEN $4 THEN $5 ELSE nota END WHERE id = $1`, [
        id, nuevo.origenId, nuevo.destinoId, d.nota !== undefined, d.nota || null,
      ]);
      if (d.lineas) {
        await q(`DELETE FROM traslado_lineas WHERE traslado_id = $1`, [id]);
        await this.guardarLineas(q, s, id, d.lineas);
      }
      await this.auditar(q, s, id, 'editar', { numero: Number(t.numero), origenId: nuevo.origenId, destinoId: nuevo.destinoId, productos: nuevo.lineas.length });
      return this.detalle(q, s, id);
    });
  }

  enviar(s: Sesion, id: string, d: z.infer<typeof EnviarTrasladoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.despachar(q, s, id, d);
      return this.detalle(q, s, id);
    });
  }

  /** Entra al destino todo lo enviado, al costo y con los lotes con que salió, y lo que faltó sale como merma del destino. */
  recibir(s: Sesion, id: string, d: z.infer<typeof RecibirTrasladoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const t = await this.bloquear(q, id, 'recibir', ['en_transito']);
      const lineas = await this.lineas(q, id);
      const llego = new Map(d.lineas.map((l) => [l.linea, l]));
      if (llego.size !== d.lineas.length || llego.size !== lineas.length || !lineas.every((l) => llego.has(l.linea))) {
        throw new BadRequestException('Indica cuánto llegó de cada producto del traslado');
      }
      const recepcion = lineas.map((l) => {
        const { recibida, motivoDiferencia, seriesFaltantes, ubicacionId } = llego.get(l.linea)!;
        exigirEntero(l.nombre, l.unidad, recibida);
        const falta = redondear3(l.cantidad - recibida);
        if (falta < 0) throw new BadRequestException(`De ${l.nombre} se enviaron ${cifra(l.cantidad)}: no se pueden recibir ${cifra(recibida)}. Lo que llegó de más ingrésalo como un ajuste`);
        if (falta > 0 && !motivoDiferencia) throw new BadRequestException(`Faltan ${cifra(falta)} de ${l.nombre}: indica qué pasó`);
        return { ...l, recibida, falta, seriesFaltantes, motivo: falta > 0 ? motivoDiferencia! : null, ubicaciones: ubicacionId ? [ubicacionId] : undefined };
      });
      await bloquearProductos(q, lineas.map((l) => l.productoId));
      await this.recibirSeries(q, s, t, recepcion);
      const lotes = await this.lotesEnviados(q, id);
      const origen = { tipo: 'traslado', id };
      for (const l of recepcion) {
        const entrada = await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: t.destino_id, tipo: 'traslado_entrada', cantidad: l.cantidad, costoUnitario: l.costoUnitario,
          motivo: `Traslado N° ${t.numero} desde ${t.origen}`, usuarioId: s.usuarioId, origen, lotes: paraMover(lotes.get(l.productoId)), fraccionable: true, ubicaciones: l.ubicaciones,
        });
        if (l.falta === 0) continue;
        // Sin `origen`: es una merma como las que se registran a mano, con su propio asiento.
        const merma = await registrarMovimiento(q, {
          tenantId: s.tenantId, productoId: l.productoId, sucursalId: t.destino_id, tipo: 'merma', cantidad: -l.falta, motivo: `Traslado N° ${t.numero}: ${l.motivo}`,
          usuarioId: s.usuarioId, lotes: lotesQueFaltan(entrada, l.falta), fraccionable: true, ubicaciones: l.ubicaciones,
        });
        await contabilizar(q, s.tenantId, { tipo: 'movimiento_stock', id: merma.id }, s.usuarioId);
      }
      await q(
        `UPDATE traslado_lineas l SET recibida = x.recibida, motivo_diferencia = x.motivo
           FROM jsonb_to_recordset($2::jsonb) AS x(linea int, recibida numeric, motivo text) WHERE l.traslado_id = $1 AND l.linea = x.linea`,
        [id, JSON.stringify(recepcion)],
      );
      await q(`UPDATE traslados SET estado = 'recibido', recibido_por = $2, recibido_en = now() WHERE id = $1`, [id, s.usuarioId]);
      await contabilizar(q, s.tenantId, { tipo: 'traslado', id }, s.usuarioId);
      const diferencias = recepcion.filter((l) => l.falta > 0).map((l) => ({ productoId: l.productoId, enviada: l.cantidad, recibida: l.recibida, motivo: l.motivo }));
      await this.auditar(q, s, id, 'recibir', { numero: Number(t.numero), ...(diferencias.length ? { diferencias } : {}) });
      return this.detalle(q, s, id);
    });
  }

  /** Un borrador se anula sin más; uno en camino devuelve la mercadería al origen, con sus lotes y al costo con que salió. */
  anular(s: Sesion, id: string, d: z.infer<typeof AnularTrasladoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const t = await this.bloquear(q, id, 'anular', ['borrador', 'en_transito']);
      if (t.estado === 'en_transito') {
        if (!d.motivo) throw new BadRequestException('Indica por qué se anula el traslado');
        const [guia] = await q<{ id: string }>(`SELECT id FROM despachos WHERE traslado_id = $1 AND estado <> 'anulado'`, [id]);
        if (guia) {
          throw new ConflictException({ message: `El traslado N° ${t.numero} tiene una guía de despacho vigente: anula primero la guía`, codigo: 'con_guia', despachoId: guia.id });
        }
        const lineas = await this.lineas(q, id);
        await bloquearProductos(q, lineas.map((l) => l.productoId));
        const lotes = await this.lotesEnviados(q, id);
        for (const l of lineas) {
          await registrarMovimiento(q, {
            tenantId: s.tenantId, productoId: l.productoId, sucursalId: t.origen_id, tipo: 'traslado_entrada', cantidad: l.cantidad, costoUnitario: l.costoUnitario,
            motivo: `Anulación del traslado N° ${t.numero}`, usuarioId: s.usuarioId, origen: { tipo: 'traslado', id }, lotes: paraMover(lotes.get(l.productoId)),
            fraccionable: true,
          });
        }
        const viajan = [...(await this.seriesEnviadas(q, id)).values()].flat().map((x) => x.id);
        await this.dejarSeries(q, s, viajan, { estado: 'disponible', tipo: 'traslado', sucursalId: t.origen_id, motivo: `Anulación del traslado N° ${t.numero}` });
      }
      await q(`UPDATE traslados SET estado = 'anulado', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, d.motivo || null]);
      await this.auditar(q, s, id, 'anular', { numero: Number(t.numero), estadoAnterior: t.estado, motivo: d.motivo || null });
      return this.detalle(q, s, id);
    });
  }

  /** Qué conviene traer a una sucursal desde las demás, según lo que sale en cada una, sin dejar corta a ninguna. */
  sugerir(s: Sesion, f: z.infer<typeof SugerenciasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const sucursales = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM sucursales WHERE activa ORDER BY creado_en`);
      const destino = sucursales.find((x) => x.id === f.destinoId);
      if (!destino) throw new NotFoundException('La sucursal no existe o está inactiva');
      const salidas = await salidasRecientes(q);
      const dias = f.dias ?? (await parametros(q)).coberturaDias;
      const comprometido = await comprometidoDe(q);
      // Solo lo que se vende o está pedido en el destino: lo que ahí no se mueve no hace falta traerlo.
      const pedidos = new Set([
        ...salidas.filas.filter((x) => x.sucursal_id === destino.id).map((x) => x.producto_id), ...comprometido.filter((c) => c.sucursalId === destino.id).map((c) => c.productoId),
      ]);
      const productos = await q<{ id: string; sku: string; nombre: string; unidad: string; stock: { sucursalId: string; cantidad: number }[] | null; en_camino: string }>(
        `SELECT p.id, p.sku, p.nombre, p.unidad, COALESCE(t.cantidad, 0) AS en_camino,
                (SELECT jsonb_agg(jsonb_build_object('sucursalId', st.sucursal_id, 'cantidad', st.cantidad)) FROM stock st WHERE st.producto_id = p.id) AS stock
           FROM productos p LEFT JOIN ${EN_TRANSITO} t ON t.producto_id = p.id AND t.destino_id = $2
          WHERE p.id = ANY($1::uuid[]) AND p.activo AND p.tipo IN ('simple', 'pesable')
            AND NOT EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente AND r.modo = 'venta')
          ORDER BY p.nombre, p.sku`,
        [[...pedidos], destino.id],
      );
      const lineas = productos.flatMap((p) => {
        const existencias = new Map<string, ExistenciaSucursal>(
          sucursales.map(({ id }) => [id, {
            sucursalId: id, stock: p.stock?.find((x) => x.sucursalId === id)?.cantidad ?? 0, enCamino: id === destino.id ? Number(p.en_camino) : 0,
            comprometido: comprometido.find((c) => c.productoId === p.id && c.sucursalId === id)?.cantidad ?? 0, salidas: salidas.de(p.id, id),
          }]),
        );
        const aqui = existencias.get(destino.id)!;
        existencias.delete(destino.id);
        return sugerirTraslado(p.unidad, aqui, [...existencias.values()], dias, salidas.historico).map(({ sucursalId, cantidad }) => {
          const alla = existencias.get(sucursalId)!;
          return {
            origenId: sucursalId, producto: { id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad }, cantidad,
            stockDestino: aqui.stock, enCamino: aqui.enCamino, comprometido: aqui.comprometido, salidaDiaria: redondear3(aqui.salidas / salidas.historico),
            stockOrigen: alla.stock, salidaDiariaOrigen: redondear3(alla.salidas / salidas.historico),
          };
        });
      });
      return {
        destino, dias, historico: salidas.historico,
        grupos: sucursales.map((origen) => ({ origen, lineas: lineas.filter((l) => l.origenId === origen.id).map(({ origenId: _, ...l }) => l) })).filter((g) => g.lineas.length),
      };
    });
  }

  /* ---------------------------------------------------------------- piezas */

  private async bloquear(q: Q, id: string, accion: string, desde: FilaTraslado['estado'][]): Promise<FilaTraslado> {
    const [t] = await q<FilaTraslado>(
      `SELECT t.id, t.numero, t.estado, t.origen_id, t.destino_id, o.nombre AS origen, d.nombre AS destino
         FROM traslados t JOIN sucursales o ON o.id = t.origen_id JOIN sucursales d ON d.id = t.destino_id WHERE t.id = $1 FOR UPDATE OF t`,
      [id],
    );
    if (!t) throw new NotFoundException('El traslado no existe');
    if (!desde.includes(t.estado)) throw new ConflictException(`El traslado N° ${t.numero} está ${ESTADO[t.estado]}: no se puede ${accion}`);
    return t;
  }

  private async lineas(q: Q, id: string) {
    const filas = await q<{ linea: number; producto_id: string; nombre: string; unidad: string; cantidad: string; costo_unitario: string }>(
      `SELECT l.linea, l.producto_id, p.nombre, p.unidad, l.cantidad, l.costo_unitario
         FROM traslado_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.traslado_id = $1 ORDER BY l.linea`,
      [id],
    );
    return filas.map((l) => ({ linea: Number(l.linea), productoId: l.producto_id, nombre: l.nombre, unidad: l.unidad, cantidad: Number(l.cantidad), costoUnitario: Number(l.costo_unitario) }));
  }

  private async guardarLineas(q: Q, s: Sesion, id: string, lineas: Borrador['lineas']) {
    await q(
      `INSERT INTO traslado_lineas (tenant_id, traslado_id, linea, producto_id, cantidad)
       SELECT $1, $2, x.linea, x.producto_id, x.cantidad FROM jsonb_to_recordset($3::jsonb) AS x(linea int, producto_id uuid, cantidad numeric)`,
      [s.tenantId, id, JSON.stringify(lineas.map((l, i) => ({ linea: i + 1, producto_id: l.productoId, cantidad: l.cantidad })))],
    );
  }

  private async validar(q: Q, d: Pick<Borrador, 'origenId' | 'destinoId' | 'lineas'>) {
    if (d.origenId === d.destinoId) throw new BadRequestException('Elige dos sucursales distintas');
    const activas = await q(`SELECT 1 FROM sucursales WHERE activa AND id = ANY($1::uuid[])`, [[d.origenId, d.destinoId]]);
    if (activas.length < 2) throw new BadRequestException('La sucursal de origen o la de destino no existe o está inactiva');
    const productos = await q<{ id: string; nombre: string; tipo: string; unidad: string; base: string | null; es_plato: boolean }>(
      `SELECT p.id, p.nombre, p.tipo, p.unidad, b.nombre AS base,
              EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente AND r.modo = 'venta') AS es_plato
         FROM productos p LEFT JOIN productos b ON b.id = p.pack_de WHERE p.id = ANY($1::uuid[])`,
      [d.lineas.map((l) => l.productoId)],
    );
    for (const l of d.lineas) {
      const p = productos.find((x) => x.id === l.productoId);
      if (!p) throw new BadRequestException('Uno de los productos no existe');
      if (p.tipo === 'pack') throw new BadRequestException(`${p.nombre} es un pack y no lleva stock propio: traslada ${p.base}`);
      if (p.tipo === 'servicio' || p.es_plato) throw new BadRequestException(`${p.nombre} no lleva stock propio: no se traslada`);
      exigirEntero(p.nombre, p.unidad, l.cantidad);
    }
  }

  /** Saca la mercadería del origen y deja el traslado en camino, con el costo promedio de este momento en cada línea. */
  private async despachar(q: Q, s: Sesion, id: string, { permitirNegativo, series }: z.infer<typeof EnviarTrasladoSchema>) {
    const t = await this.bloquear(q, id, 'enviar', ['borrador']);
    const lineas = await this.lineas(q, id);
    // Entre que se armó y ahora pudo cambiar una sucursal o un producto.
    await this.validar(q, { origenId: t.origen_id, destinoId: t.destino_id, lineas });
    await bloquearProductos(q, lineas.map((l) => l.productoId));
    if (!permitirNegativo) {
      const stock = await q<{ producto_id: string; cantidad: string }>(`SELECT producto_id, cantidad FROM stock WHERE sucursal_id = $1 AND producto_id = ANY($2::uuid[])`, [
        t.origen_id, lineas.map((l) => l.productoId),
      ]);
      const faltantes = lineas
        .map((l) => ({ productoId: l.productoId, nombre: l.nombre, pedida: l.cantidad, stock: Number(stock.find((x) => x.producto_id === l.productoId)?.cantidad ?? 0) }))
        .filter((l) => l.stock < l.pedida);
      if (faltantes.length) {
        const [f] = faltantes;
        throw new ConflictException({
          message: faltantes.length === 1 ? `En ${t.origen} hay ${cifra(f.stock)} de ${f.nombre} y el traslado lleva ${cifra(f.pedida)}` : `En ${t.origen} no alcanza el stock de ${faltantes.length} productos`,
          codigo: 'sin_stock', faltantes,
        });
      }
    }
    await this.enviarSeries(q, s, t, lineas, series);
    const costos = [];
    for (const l of lineas) {
      const m = await registrarMovimiento(q, {
        tenantId: s.tenantId, productoId: l.productoId, sucursalId: t.origen_id, tipo: 'traslado_salida', cantidad: -l.cantidad,
        motivo: `Traslado N° ${t.numero} a ${t.destino}`, usuarioId: s.usuarioId, origen: { tipo: 'traslado', id },
      });
      costos.push({ linea: l.linea, costo: m.costoUnitario });
    }
    await q(
      `UPDATE traslado_lineas l SET costo_unitario = x.costo FROM jsonb_to_recordset($2::jsonb) AS x(linea int, costo numeric) WHERE l.traslado_id = $1 AND l.linea = x.linea`,
      [id, JSON.stringify(costos)],
    );
    await q(`UPDATE traslados SET estado = 'en_transito', enviado_por = $2, enviado_en = now() WHERE id = $1`, [id, s.usuarioId]);
    await this.auditar(q, s, id, 'enviar', { numero: Number(t.numero), productos: lineas.length, ...(permitirNegativo ? { permitirNegativo } : {}) });
  }

  /** Pone en camino los números que viajan. Va antes de descontar el stock: con él se sabe cuántas unidades no tienen número. */
  private async enviarSeries(q: Q, s: Sesion, t: FilaTraslado, lineas: { productoId: string; nombre: string; cantidad: number }[], series: z.infer<typeof seriesEnviadas>) {
    const conSeries = await productosConSeries(q, lineas.map((l) => l.productoId));
    const ajena = series.find((x) => x.numeros.length && !conSeries.has(x.productoId));
    if (ajena) throw new BadRequestException('Hay números de serie de un producto que no los lleva o que no va en el traslado');
    const faltan: SeriesPorIndicar[] = [];
    const viajan: string[] = [];
    // En el mismo orden en que una venta bloquea los números, para no trabarse con ella.
    for (const l of lineas.filter((x) => conSeries.has(x.productoId)).sort((a, b) => a.productoId.localeCompare(b.productoId))) {
      const { ids, falta } = await seriesQueSalen(q, {
        productoId: l.productoId, nombre: l.nombre, sucursalId: t.origen_id, cantidad: l.cantidad, numeros: series.filter((x) => x.productoId === l.productoId).flatMap((x) => x.numeros),
      });
      viajan.push(...ids);
      if (falta) faltan.push(falta);
    }
    exigirSeries(faltan);
    if (!viajan.length) return;
    await q(`INSERT INTO traslado_series (tenant_id, traslado_id, serie_id) SELECT $1, $2, x FROM unnest($3::uuid[]) AS x`, [s.tenantId, t.id, viajan]);
    await this.dejarSeries(q, s, viajan, { estado: 'en_camino', tipo: 'traslado', sucursalId: t.origen_id, motivo: `Sale en el traslado N° ${t.numero} a ${t.destino}` });
  }

  /** Los números que llegaron quedan en el destino; los que no, de baja. Si no todo iba con número, puede que lo que falta tampoco lo tuviera. */
  private async recibirSeries(q: Q, s: Sesion, t: FilaTraslado, lineas: { productoId: string; nombre: string; cantidad: number; falta: number; motivo: string | null; seriesFaltantes: string[] }[]) {
    const enviadas = await this.seriesEnviadas(q, t.id);
    for (const l of lineas) {
      const suyas = enviadas.get(l.productoId) ?? [];
      const perdidas = new Set(l.seriesFaltantes);
      const ajena = l.seriesFaltantes.find((n) => !suyas.some((x) => x.numero === n));
      if (ajena) throw new BadRequestException(`La serie ${ajena} de ${l.nombre} no viene en este traslado`);
      if (!suyas.length) continue;
      const minimo = Math.max(0, l.falta - (l.cantidad - suyas.length));
      if (perdidas.size < minimo) throw new BadRequestException(`Indica ${minimo === 1 ? 'qué número de serie no llegó' : `qué ${minimo} números de serie no llegaron`} de ${l.nombre}`);
      if (perdidas.size > l.falta) throw new BadRequestException(`De ${l.nombre} faltan ${cifra(l.falta)} y se indicaron ${perdidas.size} números`);
      const [llegaron, faltaron] = [suyas.filter((x) => !perdidas.has(x.numero)), suyas.filter((x) => perdidas.has(x.numero))].map((xs) => xs.map((x) => x.id));
      await this.dejarSeries(q, s, llegaron, { estado: 'disponible', tipo: 'traslado', sucursalId: t.destino_id, motivo: `Llega en el traslado N° ${t.numero} desde ${t.origen}` });
      await this.dejarSeries(q, s, faltaron, { estado: 'baja', tipo: 'baja', sucursalId: t.destino_id, motivo: `No llegó en el traslado N° ${t.numero}: ${l.motivo}`.slice(0, 200) });
      await q(`UPDATE traslado_series SET llego = NOT serie_id = ANY($2::uuid[]) WHERE traslado_id = $1 AND serie_id = ANY($3::uuid[])`, [t.id, faltaron, suyas.map((x) => x.id)]);
    }
  }

  private async dejarSeries(q: Q, s: Sesion, ids: string[], d: { estado: 'disponible' | 'baja' | 'en_camino'; tipo: 'traslado' | 'baja'; sucursalId: string; motivo: string }) {
    if (!ids.length) return;
    await q(`UPDATE series SET estado = $2, sucursal_id = $3 WHERE id = ANY($1::uuid[])`, [ids, d.estado, d.sucursalId]);
    await anotarHistoria(q, s.tenantId, ids, { tipo: d.tipo, sucursalId: d.sucursalId, usuarioId: s.usuarioId, motivo: d.motivo });
  }

  /** Los números que viajaron, por producto. */
  private async seriesEnviadas(q: Q, id: string) {
    const filas = await q<{ id: string; producto_id: string; numero: string; llego: boolean | null }>(
      `SELECT s.id, s.producto_id, s.numero, ts.llego FROM traslado_series ts JOIN series s ON s.id = ts.serie_id WHERE ts.traslado_id = $1 ORDER BY s.producto_id, s.numero`, [id],
    );
    const mapa = new Map<string, { id: string; numero: string; llego: boolean | null }[]>();
    for (const { producto_id, ...x } of filas) mapa.set(producto_id, [...(mapa.get(producto_id) ?? []), x]);
    return mapa;
  }

  /** Con qué lotes salió cada producto, del que vence antes al que vence después. */
  private async lotesEnviados(q: Q, id: string): Promise<Map<string, Lote[]>> {
    const filas = await q<{ producto_id: string; id: string; codigo: string; vencimiento: string | null; cantidad: string }>(
      `SELECT m.producto_id, l.id, l.codigo, l.vencimiento::text AS vencimiento, -ml.cantidad AS cantidad
         FROM movimientos_stock m JOIN movimientos_lote ml ON ml.tenant_id = m.tenant_id AND ml.movimiento_id = m.id JOIN lotes l ON l.id = ml.lote_id
        WHERE m.origen_tipo = 'traslado' AND m.origen_id = $1 AND m.tipo = 'traslado_salida' ORDER BY l.vencimiento NULLS LAST, l.creado_en, l.id`,
      [id],
    );
    const lotes = new Map<string, Lote[]>();
    for (const { producto_id, cantidad, ...l } of filas) lotes.set(producto_id, [...(lotes.get(producto_id) ?? []), { ...l, cantidad: Number(cantidad) }]);
    return lotes;
  }

  private async detalle(q: Q, s: Sesion, id: string) {
    const [t] = await q<Record<string, any>>(
      `SELECT t.*, o.nombre AS origen, o.direccion AS origen_direccion, o.comuna AS origen_comuna, d.nombre AS destino, d.direccion AS destino_direccion,
              d.comuna AS destino_comuna, uc.nombre AS creado_por_nombre, ue.nombre AS enviado_por_nombre, ur.nombre AS recibido_por_nombre, ua.nombre AS anulado_por_nombre
         FROM traslados t JOIN sucursales o ON o.id = t.origen_id JOIN sucursales d ON d.id = t.destino_id JOIN usuarios uc ON uc.id = t.creado_por
              LEFT JOIN usuarios ue ON ue.id = t.enviado_por LEFT JOIN usuarios ur ON ur.id = t.recibido_por LEFT JOIN usuarios ua ON ua.id = t.anulado_por
        WHERE t.id = $1`,
      [id],
    );
    if (!t) throw new NotFoundException('El traslado no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, p.sku, p.nombre, p.unidad, st.cantidad AS stock_origen FROM traslado_lineas l JOIN productos p ON p.id = l.producto_id
         LEFT JOIN stock st ON st.producto_id = l.producto_id AND st.sucursal_id = $2 WHERE l.traslado_id = $1 ORDER BY l.linea`,
      [id, t.origen_id],
    );
    const lotes = await this.lotesEnviados(q, id);
    const series = await this.seriesEnviadas(q, id);
    const enviado = t.enviado_en !== null;
    const costos = veCostos(s) && enviado;
    return {
      id: t.id as string, numero: Number(t.numero), estado: t.estado as FilaTraslado['estado'], nota: t.nota as string | null,
      origen: { id: t.origen_id as string, nombre: t.origen as string, direccion: t.origen_direccion as string | null, comuna: t.origen_comuna as string | null },
      destino: { id: t.destino_id as string, nombre: t.destino as string, direccion: t.destino_direccion as string | null, comuna: t.destino_comuna as string | null },
      creadoEn: iso(t.creado_en), creadoPor: t.creado_por_nombre as string,
      enviadoEn: iso(t.enviado_en), enviadoPor: t.enviado_por_nombre as string | null,
      recibidoEn: iso(t.recibido_en), recibidoPor: t.recibido_por_nombre as string | null,
      anuladoEn: iso(t.anulado_en), anuladoPor: t.anulado_por_nombre as string | null, motivoAnulacion: t.motivo_anulacion as string | null,
      /** Valor de lo enviado, al costo con que salió. */
      valor: costos ? Math.round(lineas.reduce((n, l) => n + Number(l.cantidad) * Number(l.costo_unitario), 0)) : null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), producto: { id: l.producto_id as string, sku: l.sku as string, nombre: l.nombre as string, unidad: l.unidad as string },
        cantidad: Number(l.cantidad), recibida: l.recibida === null ? null : Number(l.recibida), motivoDiferencia: l.motivo_diferencia as string | null,
        costoUnitario: costos ? Number(l.costo_unitario) : null, stockOrigen: Number(l.stock_origen ?? 0), lotes: lotes.get(l.producto_id) ?? [],
        series: (series.get(l.producto_id) ?? []).map(({ numero, llego }) => ({ numero, llego })),
      })),
    };
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'traslado', entidadId: id, accion, cambios, ip: s.ip });
  }
}

const exigirEntero = (nombre: string, unidad: string, cantidad: number) => {
  if (!unidadAdmiteDecimales(unidad) && !Number.isInteger(cantidad)) throw new BadRequestException(`${nombre} se cuenta por unidades: la cantidad debe ser un número entero`);
};

const paraMover = (lotes: Lote[] = []): LoteMovimiento[] => lotes.map((l) => ({ loteId: l.id, cantidad: l.cantidad }));

/** De qué lotes de los que llegaron es lo que falta: primero lo que venía sin lote y después el que vence antes. */
function lotesQueFaltan(entrada: { cantidad: number; lotes: ParteLote[] }, falta: number): LoteMovimiento[] {
  const sinLote = entrada.cantidad - entrada.lotes.reduce((n, l) => n + l.cantidad, 0);
  let resto = Math.max(redondear3(falta - sinLote), 0);
  return entrada.lotes.flatMap(({ loteId, cantidad }) => {
    const sale = Math.min(resto, cantidad);
    resto = redondear3(resto - sale);
    return sale > 0 ? [{ loteId, cantidad: sale }] : [];
  });
}
