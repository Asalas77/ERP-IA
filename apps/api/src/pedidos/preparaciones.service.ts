import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { lotesEnStock } from '../stock/lotes';
import { redondear3 } from '../stock/movimientos';
import { SeriesSchema } from '../stock/series';
import { filasUbicadas, ordenDeSalida } from '../stock/ubicaciones';
import { Motivo } from './comun';
import { DespachoSchema, DespachosService, Preparado } from './despachos.service';
import { cerrarSiNoQueda } from './preparacion-ajuste';
import { DestinoSchema, TransporteSchema } from './transporte';

const Cantidad = z.number().min(0).max(1_000_000).transform(redondear3);
const Version = z.string().max(20);

export const PreparacionSchema = z.object({
  /** Lo pone la pantalla: si se reenvía, no se duplica. */
  id: z.string().uuid(),
  sucursalId: z.string().uuid(),
  pedidoIds: z.array(z.string().uuid()).min(1, 'Elige al menos un pedido').max(30, 'Hasta 30 pedidos por preparación').refine((x) => new Set(x).size === x.length, 'Hay un pedido repetido'),
  responsableId: z.string().uuid().optional(),
});
export const PrepararLineaSchema = z.object({
  preparado: Cantidad,
  faltante: z.object({ motivo: z.string().trim().min(2, 'Indica el motivo').max(200) }).nullish(),
  bulto: z.number().int().min(1).max(999).nullish(),
  lotes: z.array(z.object({ numero: z.string().trim().toUpperCase().min(1).max(40), cantidad: z.number().min(0.001).max(1e9) })).max(50).default([]),
  series: SeriesSchema.default([]),
  version: Version,
});
export const BultoSchema = z.object({ peso: z.number().min(0).max(1e6).nullable(), version: Version });
export const DespacharPreparacionSchema = z.object({
  transporte: TransporteSchema.optional(),
  /** Por id de pedido. Sin indicarlo, la dirección de entrega del pedido o la del cliente. */
  destinos: z.record(z.string().uuid(), DestinoSchema).optional(),
});
export const AnularPreparacionSchema = z.object({ motivo: Motivo });
export const ListarPreparacionesSchema = z.object({
  estado: z.enum(['por_preparar', 'en_curso', 'lista', 'despachada', 'anulada']).optional(),
  sucursalId: z.string().uuid().optional(),
  responsableId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const PorPrepararSchema = z.object({ sucursalId: z.string().uuid() });

interface Toma {
  ubicacionId: string | null;
  ubicacion: string | null;
  lote: string | null;
  cantidad: number;
}

const ABIERTAS = ['por_preparar', 'en_curso', 'lista'];

@Injectable()
export class PreparacionesService {
  private readonly log = new Logger(PreparacionesService.name);

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly despachos: DespachosService,
  ) {}

  porPreparar(s: Sesion, sucursalId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<Record<string, any>>(
        `SELECT p.id, p.numero, p.fecha_entrega::text AS entrega, c.razon_social AS cliente, l.linea, l.producto_id, l.descripcion, l.cantidad - l.despachada AS falta,
                pr.tipo, COALESCE(pr.pack_de, pr.id) AS base_id, COALESCE(pr.pack_cantidad, 1) AS por_pack,
                COALESCE((SELECT cantidad FROM stock st WHERE st.producto_id = COALESCE(pr.pack_de, pr.id) AND st.sucursal_id = p.sucursal_id), 0) AS stock
           FROM pedidos p JOIN clientes c ON c.id = p.cliente_id JOIN pedido_lineas l ON l.pedido_id = p.id JOIN productos pr ON pr.id = l.producto_id
          WHERE p.sucursal_id = $1 AND p.estado = 'confirmado' AND l.cantidad > l.despachada
            AND NOT EXISTS (SELECT 1 FROM preparacion_pedidos x WHERE x.pedido_id = p.id AND x.activa)
          ORDER BY p.fecha_entrega NULLS LAST, p.numero, l.linea`,
        [sucursalId],
      );
      const pedidos = new Map<string, Record<string, any>>();
      for (const f of filas) {
        const p = pedidos.get(f.id) ?? { id: f.id as string, numero: Number(f.numero), cliente: f.cliente as string, entrega: f.entrega as string | null, alcanza: true, lineas: [] as unknown[] };
        pedidos.set(f.id, p);
        const alcanza = f.tipo === 'servicio' || Number(f.stock) >= redondear3(Number(f.falta) * Number(f.por_pack));
        p.alcanza &&= alcanza;
        p.lineas.push({ linea: Number(f.linea), productoId: f.producto_id, descripcion: f.descripcion, cantidad: Number(f.falta), alcanza });
      }
      return { datos: [...pedidos.values()] };
    });
  }

  crear(s: Sesion, d: z.infer<typeof PreparacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      // En orden de id: dos personas que juntan los mismos pedidos se esperan en vez de trabarse.
      const pedidos = await q<{ id: string; numero: string; estado: string; sucursal_id: string }>(
        `SELECT id, numero, estado, sucursal_id FROM pedidos WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [d.pedidoIds],
      );
      const [previa] = await q<{ sucursal_id: string }>(`SELECT sucursal_id FROM preparaciones WHERE id = $1`, [d.id]);
      if (previa) {
        if (previa.sucursal_id !== d.sucursalId) throw new ConflictException('Ese identificador ya es de otra preparación');
        return this.obtenerEn(q, s, d.id);
      }
      if (pedidos.length !== d.pedidoIds.length) throw new NotFoundException('Hay un pedido que no existe');
      for (const p of pedidos) {
        if (p.sucursal_id !== d.sucursalId) throw new BadRequestException(`El pedido N° ${p.numero} es de otra sucursal`);
        if (p.estado !== 'confirmado') throw new ConflictException(`El pedido N° ${p.numero} no está confirmado`);
      }
      const [ocupado] = await q<{ pedido: string; numero: string }>(
        `SELECT pe.numero AS pedido, p.numero FROM preparacion_pedidos x JOIN preparaciones p ON p.id = x.preparacion_id JOIN pedidos pe ON pe.id = x.pedido_id
          WHERE x.activa AND x.pedido_id = ANY($1::uuid[]) LIMIT 1`,
        [d.pedidoIds],
      );
      if (ocupado) throw new ConflictException(`El pedido N° ${ocupado.pedido} ya está en la preparación N° ${ocupado.numero}`);
      if (d.responsableId) {
        const [m] = await q(`SELECT 1 FROM membresias WHERE usuario_id = $1 AND tenant_id = $2 AND activa`, [d.responsableId, s.tenantId]);
        if (!m) throw new BadRequestException('Esa persona no está activa en la empresa');
      }
      const lineas = await q<{ pedido_id: string; linea: number; producto_id: string; falta: string }>(
        `SELECT l.pedido_id, l.linea, l.producto_id, l.cantidad - l.despachada AS falta FROM pedido_lineas l
          WHERE l.pedido_id = ANY($1::uuid[]) AND l.cantidad > l.despachada ORDER BY array_position($1::uuid[], l.pedido_id), l.linea`,
        [d.pedidoIds],
      );
      const sinNada = pedidos.find((p) => !lineas.some((l) => l.pedido_id === p.id));
      if (sinNada) throw new ConflictException(`Del pedido N° ${sinNada.numero} no queda nada por entregar`);
      const numero = await siguiente(q, s.tenantId, 'preparacion');
      await q(`INSERT INTO preparaciones (id, tenant_id, numero, sucursal_id, responsable_id, creada_por) VALUES ($1,$2,$3,$4,$5,$6)`, [
        d.id, s.tenantId, numero, d.sucursalId, d.responsableId ?? null, s.usuarioId,
      ]);
      await q(`INSERT INTO preparacion_pedidos (tenant_id, preparacion_id, pedido_id) SELECT $1, $2, x FROM unnest($3::uuid[]) AS x`, [s.tenantId, d.id, d.pedidoIds]);
      await q(
        `INSERT INTO preparacion_lineas (tenant_id, preparacion_id, linea, pedido_id, pedido_linea, producto_id, pedido)
         SELECT $1, $2, x.n, x.pedido_id, x.linea, x.producto_id, x.falta FROM jsonb_to_recordset($3::jsonb) AS x(n int, pedido_id uuid, linea int, producto_id uuid, falta numeric)`,
        [s.tenantId, d.id, JSON.stringify(lineas.map((l, i) => ({ ...l, n: i + 1 })))],
      );
      await this.auditar(q, s, d.id, 'crear', { numero, pedidos: d.pedidoIds.length });
      return this.obtenerEn(q, s, d.id);
    });
  }

  listar(s: Sesion, f: z.infer<typeof ListarPreparacionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const desde = `FROM preparaciones WHERE ($1::text IS NULL OR estado = $1) AND ($2::uuid IS NULL OR sucursal_id = $2) AND ($3::uuid IS NULL OR responsable_id = $3)`;
      const params = [f.estado ?? null, f.sucursalId ?? null, f.responsableId ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${desde}`, params);
      const filas = await q<{ id: string }>(`SELECT id ${desde} ORDER BY numero DESC LIMIT $4 OFFSET $5`, [...params, f.limite, f.desde]);
      const datos = [];
      for (const x of filas) datos.push(await this.obtenerEn(q, s, x.id));
      return { datos, total };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, s, id));
  }

  tomar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id, ['por_preparar', 'en_curso']);
      await q(`UPDATE preparaciones SET estado = 'en_curso', responsable_id = $2, version = version + 1 WHERE id = $1`, [id, s.usuarioId]);
      await this.auditar(q, s, id, 'tomar', { numero: Number(p.numero) });
      return this.obtenerEn(q, s, id);
    });
  }

  /** Lo que se juntó de una línea. No mueve stock. */
  linea(s: Sesion, id: string, linea: number, d: z.infer<typeof PrepararLineaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id, ABIERTAS, d.version);
      const [l] = await q<Record<string, any>>(
        `SELECT x.*, pr.nombre, pr.unidad, pr.ubicacion AS ficha, COALESCE(pr.pack_de, pr.id) AS base_id, COALESCE(pr.pack_cantidad, 1) AS por_pack,
                b.control_lotes, b.control_series
           FROM preparacion_lineas x JOIN productos pr ON pr.id = x.producto_id JOIN productos b ON b.id = COALESCE(pr.pack_de, pr.id)
          WHERE x.preparacion_id = $1 AND x.linea = $2`,
        [id, linea],
      );
      if (!l) throw new NotFoundException('La preparación no tiene esa línea');
      const pedido = Number(l.pedido);
      if (d.preparado > pedido) throw new BadRequestException(`De ${l.nombre} faltan ${pedido}: no puedes preparar más`);
      if (!unidadAdmiteDecimales(l.unidad) && !Number.isInteger(d.preparado)) throw new BadRequestException(`${l.nombre} se entrega por unidades: la cantidad debe ser entera`);
      if (d.preparado < pedido && !d.faltante) throw new BadRequestException('Indica por qué falta');
      if (d.lotes.length && !l.control_lotes) throw new BadRequestException(`${l.nombre} no lleva lotes`);
      const base = redondear3(d.preparado * Number(l.por_pack));
      if (d.lotes.reduce((t, x) => redondear3(t + x.cantidad), 0) > base) throw new BadRequestException(`Los lotes de ${l.nombre} suman más de lo preparado`);
      if (d.series.length && (!l.control_series || d.series.length > base)) throw new BadRequestException(`Revisa los números de serie de ${l.nombre}`);

      const otras = await q<{ tomar: Toma[] }>(
        `SELECT x.tomar FROM preparacion_lineas x JOIN productos pr ON pr.id = x.producto_id
          WHERE x.preparacion_id = $1 AND x.linea <> $2 AND COALESCE(pr.pack_de, pr.id) = $3`,
        [id, linea, l.base_id],
      );
      const tomar = await this.sugerir(q, s, p.sucursal_id, { baseId: l.base_id, ficha: l.ficha, controlLotes: l.control_lotes }, base, d.lotes, otras.flatMap((x) => x.tomar));
      await q(
        `UPDATE preparacion_lineas SET preparado = $3, faltante = $4, bulto = $5, lotes = $6, series = $7, tomar = $8 WHERE preparacion_id = $1 AND linea = $2`,
        [id, linea, d.preparado, d.preparado < pedido ? d.faltante!.motivo : null, d.bulto ?? null, JSON.stringify(d.lotes), d.series, JSON.stringify(tomar)],
      );
      if (d.bulto) await q(`INSERT INTO preparacion_bultos (tenant_id, preparacion_id, numero) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.tenantId, id, d.bulto]);
      await q(`UPDATE preparaciones SET estado = 'en_curso', responsable_id = COALESCE(responsable_id, $2), version = version + 1 WHERE id = $1`, [id, s.usuarioId]);
      await this.auditar(q, s, id, 'preparar', { linea, preparado: d.preparado, faltante: d.faltante?.motivo ?? null });
      return this.obtenerEn(q, s, id);
    });
  }

  bulto(s: Sesion, id: string, numero: number, d: z.infer<typeof BultoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.bloquear(q, id, ABIERTAS, d.version);
      await q(
        `INSERT INTO preparacion_bultos (tenant_id, preparacion_id, numero, peso) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, preparacion_id, numero) DO UPDATE SET peso = EXCLUDED.peso`,
        [s.tenantId, id, numero, d.peso],
      );
      await q(`UPDATE preparaciones SET version = version + 1 WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'bulto', { numero, peso: d.peso });
      return this.obtenerEn(q, s, id);
    });
  }

  lista(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id, ['por_preparar', 'en_curso']);
      const [r] = await q<{ sin: number; con: number }>(
        `SELECT count(*) FILTER (WHERE x.preparado IS NULL AND x.pedido > 0)::int AS sin, count(*) FILTER (WHERE x.preparado > 0)::int AS con
           FROM preparacion_lineas x WHERE x.preparacion_id = $1`,
        [id],
      );
      if (r.sin) throw new ConflictException(`Quedan ${r.sin} líneas por preparar`);
      if (!r.con) throw new ConflictException('No hay nada preparado: anula la preparación');
      await q(`UPDATE preparaciones SET estado = 'lista', version = version + 1 WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'lista', { numero: Number(p.numero) });
      return this.obtenerEn(q, s, id);
    });
  }

  anular(s: Sesion, id: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.bloquear(q, id, ABIERTAS);
      await q(`UPDATE preparaciones SET estado = 'anulada', motivo_anulacion = $2, version = version + 1 WHERE id = $1`, [id, motivo]);
      await q(`UPDATE preparacion_pedidos SET activa = false WHERE preparacion_id = $1`, [id]);
      await this.auditar(q, s, id, 'anular', { numero: Number(p.numero), motivo });
      return this.obtenerEn(q, s, id);
    });
  }

  /**
   * Una guía por pedido, con lo preparado, cada una en su propia transacción: si una falla, las demás quedan hechas. El id de
   * cada guía se fijó al crear la preparación, así que repetir o hacerlo dos veces a la vez no duplica nada.
   */
  async despachar(s: Sesion, id: string, d: z.infer<typeof DespacharPreparacionSchema>) {
    const pendientes = await this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ estado: string }>(`SELECT estado FROM preparaciones WHERE id = $1`, [id]);
      if (!p) throw new NotFoundException('La preparación no existe');
      if (p.estado === 'despachada') return [];
      if (p.estado !== 'lista') throw new ConflictException('Primero marca la preparación como lista');
      const pedidos = await q<Record<string, any>>(
        `SELECT x.pedido_id, x.despacho_solicitado, pe.entrega_direccion, pe.entrega_comuna, pe.entrega_ciudad, c.direccion, c.comuna, c.ciudad
           FROM preparacion_pedidos x JOIN pedidos pe ON pe.id = x.pedido_id JOIN clientes c ON c.id = pe.cliente_id
          WHERE x.preparacion_id = $1 AND x.activa ORDER BY pe.numero`,
        [id],
      );
      const lineas = await q<Record<string, any>>(
        `SELECT x.*, b.control_lotes FROM preparacion_lineas x JOIN productos pr ON pr.id = x.producto_id JOIN productos b ON b.id = COALESCE(pr.pack_de, pr.id)
          WHERE x.preparacion_id = $1 AND x.preparado > 0 ORDER BY x.linea`,
        [id],
      );
      return pedidos.map((p) => ({ pedido: p, lineas: lineas.filter((l) => l.pedido_id === p.pedido_id) })).filter((x) => x.lineas.length);
    });

    for (const { pedido, lineas } of pendientes) {
      try {
        const bultos = new Set(lineas.flatMap((l) => (l.bulto ? [l.bulto] : []))).size;
        const propio = pedido.entrega_direccion && pedido.entrega_comuna;
        const destino = d.destinos?.[pedido.pedido_id] ?? {
          direccion: String((propio ? pedido.entrega_direccion : pedido.direccion) ?? '').slice(0, 70),
          comuna: String((propio ? pedido.entrega_comuna : pedido.comuna) ?? '').slice(0, 20),
          ciudad: (propio ? pedido.entrega_ciudad : pedido.ciudad) ?? null,
        };
        if (!destino.direccion || !destino.comuna) throw new BadRequestException('Falta la dirección y comuna de entrega');
        const preparado: Preparado = {
          preparacionId: id,
          lineas: new Map(lineas.map((l) => [Number(l.pedido_linea), {
            ubicaciones: [...new Set((l.tomar as Toma[]).flatMap((t) => (t.ubicacionId ? [t.ubicacionId] : [])))],
            lotes: l.control_lotes ? (l.lotes as { numero: string; cantidad: number }[]).map((x) => ({ codigo: x.numero, cantidad: x.cantidad })) : [],
          }])),
        };
        await this.despachos.despachar(
          s, pedido.pedido_id,
          DespachoSchema.parse({
            id: pedido.despacho_solicitado, destino, transporte: d.transporte, nota: bultos ? `Bultos: ${bultos}` : null,
            lineas: lineas.map((l) => ({ linea: Number(l.pedido_linea), cantidad: Number(l.preparado), series: l.series })),
          }),
          preparado,
        );
      } catch (e) {
        const conocido = e instanceof HttpException || e instanceof z.ZodError;
        const error = e instanceof z.ZodError ? e.issues[0].message : conocido ? (e as HttpException).message : 'No se pudo emitir la guía';
        if (!conocido) this.log.error(`Guía de la preparación ${id}: ${e instanceof Error ? e.stack : String(e)}`);
        await this.db.tx(s.tenantId, async (q) => {
          // Si otra petición ya la emitió, no hay error que guardar.
          await q(`UPDATE preparacion_pedidos SET error = left($3, 300) WHERE preparacion_id = $1 AND pedido_id = $2 AND despacho_id IS NULL AND activa`, [id, pedido.pedido_id, error]);
        });
      }
    }

    return this.db.tx(s.tenantId, async (q) => {
      await q(`SELECT 1 FROM preparaciones WHERE id = $1 FOR NO KEY UPDATE`, [id]);
      // Los pedidos sin nada preparado quedan libres.
      await q(
        `UPDATE preparacion_pedidos x SET activa = false WHERE preparacion_id = $1 AND activa
            AND NOT EXISTS (SELECT 1 FROM preparacion_lineas l WHERE l.preparacion_id = x.preparacion_id AND l.pedido_id = x.pedido_id AND l.preparado > 0)`,
        [id],
      );
      await cerrarSiNoQueda(q, id);
      await this.auditar(q, s, id, 'despachar', { pedidos: pendientes.length });
      return this.obtenerEn(q, s, id);
    });
  }

  /* ------------------------------------------------------------------------------------------------ interno */

  private async bloquear(q: Q, id: string, estados: string[], version?: string) {
    const [p] = await q<Record<string, any>>(`SELECT * FROM preparaciones WHERE id = $1 FOR NO KEY UPDATE`, [id]);
    if (!p) throw new NotFoundException('La preparación no existe');
    if (!estados.includes(p.estado)) throw new ConflictException(`La preparación N° ${p.numero} está ${String(p.estado).replace('_', ' ')}`);
    if (version !== undefined && version !== String(p.version)) {
      throw new ConflictException({ message: 'Otra persona cambió la preparación: revísala de nuevo', codigo: 'editado_por_otro' });
    }
    return p;
  }

  /** De dónde tomar una cantidad (en la unidad del stock): por el recorrido de las ubicaciones; lo que no está en ellas, según la ficha. */
  private async sugerir(
    q: Q, s: Sesion, sucursalId: string, p: { baseId: string; ficha: string | null; controlLotes: boolean }, cantidad: number,
    lotesPedidos: { numero: string; cantidad: number }[], usado: Toma[],
  ): Promise<Toma[]> {
    const lugar = { tenantId: s.tenantId, productoId: p.baseId, sucursalId };
    const filas = (await filasUbicadas(q, lugar)).filter((f) => f.tipo !== 'danado').sort(ordenDeSalida());
    const lotes = p.controlLotes ? await lotesEnStock(q, lugar) : [];
    const codigo = new Map(lotes.map((l) => [l.id, l.codigo]));
    const gastado = (ubicacionId: string | null, lote: string | null) =>
      usado.filter((u) => u.ubicacionId === ubicacionId && u.lote === lote).reduce((t, u) => redondear3(t + u.cantidad), 0);
    const tomas: Toma[] = [];
    let resto = cantidad;
    const sacar = (lote: string | null | undefined, maximo: number) => {
      let falta = Math.min(maximo, resto);
      for (const f of filas) {
        const c = f.loteId ? (codigo.get(f.loteId) ?? null) : null;
        if (falta <= 0 || (lote !== undefined && c !== lote)) continue;
        const n = Math.min(falta, redondear3(f.cantidad - gastado(f.ubicacionId, c)));
        if (n <= 0) continue;
        f.cantidad = redondear3(f.cantidad - n);
        falta = redondear3(falta - n);
        resto = redondear3(resto - n);
        tomas.push({ ubicacionId: f.ubicacionId, ubicacion: f.codigo, lote: c, cantidad: n });
      }
      return falta;
    };
    for (const l of lotesPedidos) {
      const falta = sacar(l.numero, l.cantidad);
      if (falta > 0) {
        tomas.push({ ubicacionId: null, ubicacion: p.ficha, lote: l.numero, cantidad: falta });
        resto = redondear3(resto - falta);
      }
    }
    sacar(undefined, resto);
    for (const l of lotes) {
      const n = Math.min(resto, redondear3(l.cantidad - gastado(null, l.codigo)));
      if (n <= 0) continue;
      resto = redondear3(resto - n);
      tomas.push({ ubicacionId: null, ubicacion: p.ficha, lote: l.codigo, cantidad: n });
    }
    if (resto > 0) tomas.push({ ubicacionId: null, ubicacion: p.ficha, lote: null, cantidad: resto });
    return tomas;
  }

  async obtenerEn(q: Q, s: Sesion, id: string) {
    const [p] = await q<Record<string, any>>(
      `SELECT p.*, su.nombre AS sucursal, u.nombre AS responsable FROM preparaciones p JOIN sucursales su ON su.id = p.sucursal_id
         LEFT JOIN usuarios u ON u.id = p.responsable_id WHERE p.id = $1`,
      [id],
    );
    if (!p) throw new NotFoundException('La preparación no existe');
    const pedidos = await q<Record<string, any>>(
      `SELECT x.pedido_id, x.despacho_id, x.error, pe.numero, pe.fecha_entrega::text AS entrega, c.razon_social AS cliente
         FROM preparacion_pedidos x JOIN pedidos pe ON pe.id = x.pedido_id JOIN clientes c ON c.id = pe.cliente_id WHERE x.preparacion_id = $1 ORDER BY pe.numero`,
      [id],
    );
    const filas = await q<Record<string, any>>(
      `SELECT x.*, pr.sku, pr.nombre, pr.unidad, pr.ubicacion AS ficha, COALESCE(pr.pack_de, pr.id) AS base_id, COALESCE(pr.pack_cantidad, 1) AS por_pack,
              b.control_lotes, b.control_series, pe.numero AS pedido_numero,
              ARRAY(SELECT cb.codigo FROM codigos_barra cb WHERE cb.producto_id = pr.id ORDER BY cb.codigo) AS codigos,
              (SELECT f.id FROM producto_fotos f WHERE f.producto_id = pr.id LIMIT 1) AS foto
         FROM preparacion_lineas x JOIN productos pr ON pr.id = x.producto_id JOIN productos b ON b.id = COALESCE(pr.pack_de, pr.id) JOIN pedidos pe ON pe.id = x.pedido_id
        WHERE x.preparacion_id = $1 ORDER BY x.linea`,
      [id],
    );
    const abierta = ABIERTAS.includes(p.estado);
    const usado = new Map<string, Toma[]>();
    for (const f of filas) if (f.preparado !== null) usado.set(f.base_id, [...(usado.get(f.base_id) ?? []), ...(f.tomar as Toma[])]);
    const orden = new Map((await q<{ id: string; orden: number }>(`SELECT id, orden FROM ubicaciones WHERE sucursal_id = $1`, [p.sucursal_id])).map((u) => [u.id, Number(u.orden)]));
    const lineas = [];
    for (const f of filas) {
      let tomar = f.tomar as Toma[];
      if (abierta && f.preparado === null) {
        const antes = usado.get(f.base_id) ?? [];
        tomar = await this.sugerir(q, s, p.sucursal_id, { baseId: f.base_id, ficha: f.ficha, controlLotes: f.control_lotes }, redondear3(Number(f.pedido) * Number(f.por_pack)), [], antes);
        usado.set(f.base_id, [...antes, ...tomar]);
      }
      const primera = tomar.find((t) => t.ubicacionId);
      lineas.push({
        recorrido: [primera ? 0 : 1, primera ? orden.get(primera.ubicacionId!) ?? 0 : 0, primera?.ubicacion ?? f.ficha ?? '\uffff', f.nombre] as const,
        linea: Number(f.linea), pedidoId: f.pedido_id as string, pedidoNumero: Number(f.pedido_numero),
        producto: {
          id: f.producto_id as string, sku: f.sku as string, nombre: f.nombre as string, unidad: f.unidad as string, codigos: f.codigos as string[],
          foto: f.foto as string | null, controlLotes: f.control_lotes as boolean, controlSeries: f.control_series as boolean,
        },
        pedido: Number(f.pedido), preparado: f.preparado === null ? null : Number(f.preparado), faltante: f.faltante as string | null, bulto: f.bulto as number | null,
        tomar: tomar.map((t) => ({ ubicacion: t.ubicacion, lote: t.lote, cantidad: t.cantidad })),
        lotes: f.lotes as { numero: string; cantidad: number }[], series: f.series as string[],
      });
    }
    lineas.sort((a, b) => a.recorrido[0] - b.recorrido[0] || a.recorrido[1] - b.recorrido[1] || a.recorrido[2].localeCompare(b.recorrido[2]) || a.recorrido[3].localeCompare(b.recorrido[3]));
    const bultos = await q<{ numero: number; peso: string | null }>(`SELECT numero, peso FROM preparacion_bultos WHERE preparacion_id = $1 ORDER BY numero`, [id]);
    const porPreparar = lineas.filter((l) => l.pedido > 0);
    return {
      id: p.id as string, numero: Number(p.numero), estado: p.estado as string, sucursal: { id: p.sucursal_id as string, nombre: p.sucursal as string },
      responsable: p.responsable_id ? { id: p.responsable_id as string, nombre: p.responsable as string } : null,
      creadaEn: new Date(p.creada_en).toISOString(),
      avance: porPreparar.length ? Math.round((100 * porPreparar.filter((l) => l.preparado !== null).length) / porPreparar.length) : 100,
      aviso: p.aviso as string | null, version: String(p.version),
      pedidos: pedidos.map((x) => ({ id: x.pedido_id as string, numero: Number(x.numero), cliente: x.cliente as string, entrega: x.entrega as string | null, despachoId: x.despacho_id as string | null, error: x.error as string | null })),
      lineas: lineas.map(({ recorrido: _r, ...l }) => l),
      bultos: bultos.map((b) => ({ numero: Number(b.numero), peso: b.peso === null ? null : Number(b.peso) })),
    };
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'preparacion', entidadId: id, accion, cambios, ip: s.ip });
  }
}
