import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { fechaRecurrente, FRECUENCIAS, type Frecuencia, indiceDesde, type Recurrencia } from '@erpia/dominio';
import { z, ZodError } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { OrdenesService } from '../compras/ordenes.service';
import { DbService, esReintentable, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile, sumarDias } from '../comun/fechas';
import { cargarSesion } from '../comun/sesion';
import { exigirVersion, resumenDe } from '../comun/version';
import { FacturacionService } from '../facturacion/facturacion.service';
import { marcarPendientes } from '../integracion/anotar';
import { parametros } from '../parametros/parametros';
import { Cantidad, Fecha, textoOpcional } from '../pedidos/comun';
import { FacturarPedidoSchema, FacturarService } from '../pedidos/facturar.service';
import { PedidoSchema, PedidosService } from '../pedidos/pedidos.service';
import { type Permiso, tienePermiso } from '../permisos/catalogo';
import { notificar } from '../reportes-medida/notificaciones.service';
import { LineasServicioSchema, OrdenServicioSchema, ServicioTecnicoService } from '../servicio/ordenes.service';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { costosDeCompra } from './costos';
import { fechasPendientes } from './estimadas';

export const TRABAJO_RECURRENTES = 'recurrentes.generar';
const GENERA = ['pedido', 'factura', 'orden_compra', 'orden_servicio'] as const;
type Genera = (typeof GENERA)[number];

const Datos = z.object({
  nombre: z.string().trim().min(2, 'Ponle un nombre').max(100),
  genera: z.enum(GENERA),
  modo: z.enum(['borrador', 'automatico']).default('borrador'),
  clienteId: z.string().uuid().nullish(),
  proveedorId: z.string().uuid().nullish(),
  sucursalId: z.string().uuid(),
  condicion: z.enum(['contado', 'credito']).default('credito'),
  nota: textoOpcional(500),
  /** Solo en órdenes de servicio. */
  equipo: textoOpcional(200),
  problema: textoOpcional(1000),
  frecuencia: z.enum(FRECUENCIAS),
  cada: z.number().int().min(1).max(24).default(1),
  /** Semanal: 1 (lunes) a 7 (domingo). Las demás: día del mes; en meses cortos, el último. */
  dia: z.number().int().min(1).max(31),
  desde: Fecha,
  hasta: Fecha.nullish(),
  veces: z.number().int().min(1).max(1000).nullish(),
  lineas: z
    .array(z.object({ productoId: z.string().uuid(), cantidad: Cantidad, precio: z.number().min(0).max(999_999_999).nullish() }))
    .max(100)
    .default([]),
});
export const RecurrenteSchema = Datos.superRefine((d, ctx) => {
  const error = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (d.genera === 'orden_compra' ? !d.proveedorId || d.clienteId : !d.clienteId || d.proveedorId) {
    error(d.genera === 'orden_compra' ? 'proveedorId' : 'clienteId', d.genera === 'orden_compra' ? 'Elige el proveedor' : 'Elige el cliente');
  }
  if (d.genera !== 'orden_servicio' && !d.lineas.length) error('lineas', 'Agrega al menos un producto');
  if (d.genera === 'orden_servicio' && (!d.equipo || d.equipo.length < 2)) error('equipo', 'Indica qué equipo es');
  if (d.genera === 'orden_servicio' && (!d.problema || d.problema.length < 3)) error('problema', 'Describe el trabajo');
  if (d.frecuencia === 'semanal' && d.dia > 7) error('dia', 'El día de la semana va de 1 (lunes) a 7 (domingo)');
  if (d.hasta && d.hasta < d.desde) error('hasta', 'No puede ser anterior al inicio');
  if (d.genera !== 'orden_compra' && d.lineas.some((l) => l.precio !== null && l.precio !== undefined && !Number.isInteger(l.precio))) error('lineas', 'El precio de venta va en pesos, sin decimales');
});
export const ListarRecurrentesSchema = z.object({
  estado: z.enum(['activa', 'pausada', 'terminada']).optional(),
  genera: z.enum(GENERA).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});
export const ProximasSchema = z.object({ dias: z.coerce.number().int().min(1).max(365).default(30) });

type DatosRecurrente = z.infer<typeof RecurrenteSchema>;

/** Lo que debe poder hacer quien queda a cargo, para generar (y, para activar, quien lo pide). */
function permisosDe(genera: Genera, modo: string): Permiso[] {
  if (genera === 'orden_compra') return ['compras.editar'];
  if (genera === 'orden_servicio') return ['servicio.gestionar'];
  return genera === 'factura' && modo === 'automatico' ? ['pedidos.crear', 'pedidos.facturar'] : ['pedidos.crear'];
}

const regla = (r: Record<string, any>): Recurrencia => ({ frecuencia: r.frecuencia as Frecuencia, cada: Number(r.cada), dia: Number(r.dia), desde: fechaIso(r.desde)! });

/** La fecha que le toca en el lugar `indice`, o null si la serie ya terminó. */
function fechaEn(r: Record<string, any>, indice: number, generadas: number): string | null {
  if (r.veces !== null && generadas >= Number(r.veces)) return null;
  const fecha = fechaRecurrente(regla(r), indice);
  return r.hasta && fecha > fechaIso(r.hasta)! ? null : fecha;
}

interface Generado {
  documento: { tipo: string; id: string } | null;
  motivo: string | null;
  /** Documento tributario por emitir después de confirmar. */
  porEmitir: string | null;
}

/**
 * Ventas y compras recurrentes. Cada fecha se anota en `recurrente_generaciones` (única por recurrencia) y su documento se crea
 * en la misma transacción: repetir el trabajo o «generar ahora» a la vez no duplica nada.
 */
@Injectable()
export class RecurrentesService implements OnModuleInit {
  private readonly log = new Logger('Recurrentes');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    private readonly worker: TrabajosWorker,
    private readonly pedidos: PedidosService,
    private readonly facturar: FacturarService,
    private readonly facturacion: FacturacionService,
    private readonly ordenes: OrdenesService,
    private readonly servicio: ServicioTecnicoService,
  ) {}

  onModuleInit() {
    this.worker.registrarExterno(TRABAJO_RECURRENTES, ({ tenantId }) => this.procesar(tenantId));
  }

  /* ------------------------------------------------------------------ mantención */

  listar(s: Sesion, f: z.infer<typeof ListarRecurrentesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const condicion = `($1::text IS NULL OR r.estado = $1) AND ($2::text IS NULL OR r.genera = $2)`;
      const params = [f.estado ?? null, f.genera ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM recurrentes r WHERE ${condicion}`, params);
      const filas = await q<Record<string, any>>(`${CABECERA} WHERE ${condicion} ORDER BY r.estado, r.proxima NULLS LAST, r.numero LIMIT $3 OFFSET $4`, [...params, f.limite, f.desde]);
      return { datos: filas.map(aResumen), total };
    });
  }

  proximas(s: Sesion, dias: number) {
    return this.db.tx(s.tenantId, async (q) => {
      const fin = sumarDias(hoyEnChile(), dias);
      const filas = await q<Record<string, any>>(`${CABECERA} WHERE r.estado = 'activa' AND r.proxima <= $1`, [fin]);
      return filas
        .flatMap((r) => fechasPendientes(r, fin).map(({ fecha }) => ({ fecha, recurrente: aResumen(r) })))
        .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.recurrente.numero - b.recurrente.numero));
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.leer(q, id));
  }

  private async leer(q: Q, id: string) {
    const [r] = await q<Record<string, any>>(`${CABECERA} WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('La recurrencia no existe');
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, p.sku, p.nombre, p.unidad FROM recurrente_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.recurrente_id = $1 ORDER BY l.linea`,
      [id],
    );
    const historial = await q<Record<string, any>>(
      `SELECT g.fecha::text AS fecha, g.documento_tipo, g.documento_id, g.motivo, g.creado_en,
              COALESCE(p.numero, o.numero, os.numero) AS numero
         FROM recurrente_generaciones g
         LEFT JOIN pedidos p ON g.documento_tipo = 'pedido' AND p.id = g.documento_id
         LEFT JOIN ordenes_compra o ON g.documento_tipo = 'orden_compra' AND o.id = g.documento_id
         LEFT JOIN ordenes_servicio os ON g.documento_tipo = 'orden_servicio' AND os.id = g.documento_id
        WHERE g.recurrente_id = $1 ORDER BY g.fecha DESC LIMIT 100`,
      [id],
    );
    const ficha = {
      ...aResumen(r),
      condicion: r.condicion as string, nota: r.nota as string | null, equipo: r.equipo as string | null, problema: r.problema as string | null,
      lineas: lineas.map((l) => ({
        linea: Number(l.linea), producto: { id: l.producto_id as string, sku: l.sku as string, nombre: l.nombre as string, unidad: l.unidad as string },
        cantidad: Number(l.cantidad), precio: l.precio === null ? null : Number(l.precio),
      })),
      historial: historial.map((g) => ({
        fecha: g.fecha as string, motivo: g.motivo as string | null, creadoEn: new Date(g.creado_en).toISOString(),
        documento: g.documento_id ? { tipo: g.documento_tipo as string, id: g.documento_id as string, numero: g.numero === null ? null : Number(g.numero) } : null,
      })),
    };
    // Lo que se edita: generar, pausar o el historial no la cambian.
    const { nombre, genera, modo, cliente, proveedor, sucursal, condicion, nota, equipo, problema, frecuencia, cada, dia, desde, hasta, veces } = ficha;
    const version = resumenDe({
      nombre, genera, modo, clienteId: cliente?.id, proveedorId: proveedor?.id, sucursalId: sucursal.id, condicion, nota, equipo, problema, frecuencia, cada, dia, desde, hasta, veces,
      lineas: ficha.lineas.map((l) => [l.producto.id, l.cantidad, l.precio]),
    });
    return { ...ficha, version };
  }

  private exigirPermisos(s: Sesion, genera: Genera, modo: string) {
    const falta = permisosDe(genera, modo).find((p) => !tienePermiso(s, p));
    if (falta) throw new ForbiddenException(`No tienes permiso para activar esta recurrencia (${falta})`);
  }

  crear(s: Sesion, d: DatosRecurrente) {
    this.exigirPermisos(s, d.genera, d.modo);
    return this.db.tx(s.tenantId, async (q) => {
      await this.validar(q, d);
      const numero = await siguiente(q, s.tenantId, 'recurrente');
      const id = randomUUID();
      const r = { ...d, veces: d.veces ?? null, hasta: d.hasta ?? null };
      const desde = d.desde > hoyEnChile() ? d.desde : hoyEnChile();
      const indice = indiceDesde(d, desde);
      const proxima = fechaEn(r, indice, 0);
      await q(
        `INSERT INTO recurrentes (id, tenant_id, numero, nombre, genera, modo, cliente_id, proveedor_id, sucursal_id, condicion, nota, equipo, problema, frecuencia, cada, dia, desde,
                                  hasta, veces, indice, proxima, estado, responsable_id, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23)`,
        [id, s.tenantId, numero, ...columnas(d), indice, proxima, proxima ? 'activa' : 'terminada', s.usuarioId],
      );
      await this.insertarLineas(q, s.tenantId, id, d);
      await this.auditar(q, s, id, 'crear', { numero, nombre: d.nombre, genera: d.genera, modo: d.modo });
      await this.despertar(q, s.tenantId);
      return this.leer(q, id);
    });
  }

  /** Quien la cambia queda a cargo: lo que se genere sale a su nombre, con sus permisos. */
  actualizar(s: Sesion, id: string, d: DatosRecurrente, version?: string) {
    this.exigirPermisos(s, d.genera, d.modo);
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.bloquear(q, id);
      await exigirVersion(q, { leida: version, entidad: 'recurrente', id, actual: () => this.leer(q, id), acciones: ['editar'] });
      if (antes.estado === 'terminada') throw new ConflictException('La recurrencia ya terminó');
      await this.validar(q, d);
      const generadas = Number(antes.generadas);
      const desde = d.desde > hoyEnChile() ? d.desde : hoyEnChile();
      let indice = indiceDesde(d, desde);
      // No se vuelve sobre una fecha ya generada.
      const hechas = new Set((await q<{ fecha: string }>(`SELECT fecha::text AS fecha FROM recurrente_generaciones WHERE recurrente_id = $1`, [id])).map((g) => g.fecha));
      while (hechas.has(fechaRecurrente(d, indice))) indice++;
      const proxima = fechaEn({ ...d, veces: d.veces ?? null, hasta: d.hasta ?? null }, indice, generadas);
      await q(
        `UPDATE recurrentes SET nombre = $2, genera = $3, modo = $4, cliente_id = $5, proveedor_id = $6, sucursal_id = $7, condicion = $8, nota = $9, equipo = $10, problema = $11,
                frecuencia = $12, cada = $13, dia = $14, desde = $15, hasta = $16, veces = $17, indice = $18, proxima = $19,
                estado = CASE WHEN $19::date IS NULL THEN 'terminada' ELSE estado END, responsable_id = $20 WHERE id = $1`,
        [id, ...columnas(d), indice, proxima, s.usuarioId],
      );
      await q(`DELETE FROM recurrente_lineas WHERE recurrente_id = $1`, [id]);
      await this.insertarLineas(q, s.tenantId, id, d);
      await this.auditar(q, s, id, 'editar', { nombre: d.nombre, modo: d.modo });
      await this.despertar(q, s.tenantId);
      return this.leer(q, id);
    });
  }

  pausar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.bloquear(q, id);
      if (r.estado !== 'activa') throw new ConflictException('Solo se pausa una recurrencia activa');
      await q(`UPDATE recurrentes SET estado = 'pausada' WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'pausar', {});
      return this.leer(q, id);
    });
  }

  /** Las fechas que pasaron mientras estaba pausada no se generan. */
  reanudar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.bloquear(q, id);
      if (r.estado !== 'pausada') throw new ConflictException('La recurrencia no está pausada');
      this.exigirPermisos(s, r.genera, r.modo);
      const hoy = hoyEnChile();
      let indice = Number(r.indice);
      while (fechaRecurrente(regla(r), indice) < hoy) indice++;
      const proxima = fechaEn(r, indice, Number(r.generadas));
      await q(`UPDATE recurrentes SET estado = $2, indice = $3, proxima = $4, responsable_id = $5 WHERE id = $1`, [id, proxima ? 'activa' : 'terminada', indice, proxima, s.usuarioId]);
      await this.auditar(q, s, id, 'reanudar', {});
      await this.despertar(q, s.tenantId);
      return this.leer(q, id);
    });
  }

  terminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.bloquear(q, id);
      if (r.estado === 'terminada') throw new ConflictException('La recurrencia ya terminó');
      await q(`UPDATE recurrentes SET estado = 'terminada', proxima = NULL WHERE id = $1`, [id]);
      await this.auditar(q, s, id, 'terminar', {});
      return this.leer(q, id);
    });
  }

  private async validar(q: Q, d: DatosRecurrente) {
    const [su] = await q<{ activa: boolean }>(`SELECT activa FROM sucursales WHERE id = $1`, [d.sucursalId]);
    if (!su?.activa) throw new BadRequestException('La sucursal no existe o está inactiva');
    if (d.clienteId && !(await q(`SELECT 1 FROM clientes WHERE id = $1`, [d.clienteId]))[0]) throw new BadRequestException('El cliente no existe');
    if (d.proveedorId && !(await q(`SELECT 1 FROM proveedores WHERE id = $1`, [d.proveedorId]))[0]) throw new BadRequestException('El proveedor no existe');
    const ids = [...new Set(d.lineas.map((l) => l.productoId))];
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM productos WHERE id = ANY($1::uuid[])`, [ids]);
    if (n !== ids.length) throw new BadRequestException('Uno de los productos no existe');
  }

  private async insertarLineas(q: Q, tenantId: string, id: string, d: DatosRecurrente) {
    for (const [i, l] of d.lineas.entries()) {
      await q(`INSERT INTO recurrente_lineas (tenant_id, recurrente_id, linea, producto_id, cantidad, precio) VALUES ($1,$2,$3,$4,$5,$6)`, [
        tenantId, id, i + 1, l.productoId, l.cantidad, l.precio ?? null,
      ]);
    }
  }

  private async bloquear(q: Q, id: string): Promise<Record<string, any>> {
    const [r] = await q<Record<string, any>>(`SELECT * FROM recurrentes WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('La recurrencia no existe');
    return r;
  }

  private auditar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'recurrente', entidadId: id, accion, cambios, ip: s.ip });
  }

  private despertar(q: Q, tenantId: string) {
    return this.trabajos.encolar(q, tenantId, { tipo: TRABAJO_RECURRENTES, claveUnica: 'recurrentes', despertar: true });
  }

  /* ------------------------------------------------------------------ generación */

  /** Lo que hace el trabajo de cada hora: genera lo que ya tocó. Se detiene cuando no queda ninguna activa. */
  async procesar(tenantId: string): Promise<void | { repetirEnSegundos: number }> {
    const { pendientes, activas } = await this.db.tx(tenantId, async (q) => ({
      pendientes: await q<{ id: string }>(`SELECT id FROM recurrentes WHERE estado = 'activa' AND proxima <= $1 ORDER BY proxima, numero`, [hoyEnChile()]),
      activas: (await q(`SELECT 1 FROM recurrentes WHERE estado <> 'terminada' LIMIT 1`)).length > 0,
    }));
    for (const { id } of pendientes) {
      // Una que falla no detiene a las demás: se reintenta en la próxima vuelta.
      try {
        await this.generar(tenantId, id);
      } catch (e) {
        this.log.error(`La recurrencia ${id} no se pudo generar: ${e instanceof Error ? e.stack : String(e)}`);
      }
    }
    return activas ? { repetirEnSegundos: 3600 } : undefined;
  }

  async generarAhora(s: Sesion, id: string) {
    await this.generar(s.tenantId, id, s);
    return this.obtener(s, id);
  }

  /** Sin `pedidoPor`, lo que ya tocó; con él, además la próxima fecha aunque sea futura. */
  private async generar(tenantId: string, id: string, pedidoPor?: Sesion): Promise<void> {
    const porEmitir = await this.db.txUnida(tenantId, async (q) => {
      const r = await this.bloquear(q, id);
      if (r.estado !== 'activa') {
        if (pedidoPor) throw new ConflictException(r.estado === 'pausada' ? 'Está pausada: reanúdala para generar' : 'La recurrencia ya terminó');
        return [];
      }
      const hoy = hoyEnChile();
      let proxima = fechaIso(r.proxima);
      if (pedidoPor && proxima && proxima > hoy) {
        const [reciente] = await q<{ fecha: string }>(
          `SELECT fecha::text AS fecha FROM recurrente_generaciones WHERE recurrente_id = $1 AND (creado_en AT TIME ZONE 'America/Santiago')::date = $2::date LIMIT 1`,
          [id, hoy],
        );
        if (reciente) throw new ConflictException('Ya se generó hoy');
      }
      const fechas: { fecha: string; indice: number }[] = [];
      let indice = Number(r.indice);
      let generadas = Number(r.generadas);
      while (proxima && (proxima <= hoy || (pedidoPor && !fechas.length))) {
        fechas.push({ fecha: proxima, indice });
        indice++;
        generadas++;
        proxima = fechaEn(r, indice, generadas);
      }
      if (!fechas.length) return [];
      const { recurrentesAtrasadas: tope } = await parametros(q);
      const atrasadas = fechas.filter((f) => f.fecha < hoy).length;
      const emitir: string[] = [];
      const avisos: string[] = [];
      let omitidas = 0;
      const quien = await this.quienGenera(q, r);
      for (const [i, { fecha }] of fechas.entries()) {
        const [anotada] = await q<{ id: string }>(
          `INSERT INTO recurrente_generaciones (tenant_id, recurrente_id, fecha) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, recurrente_id, fecha) DO NOTHING RETURNING id`,
          [tenantId, id, fecha],
        );
        if (!anotada) continue;
        let g: Generado;
        if (i < atrasadas && i >= tope) {
          omitidas++;
          g = { documento: null, motivo: `Atrasada: solo se generan ${tope} fechas atrasadas`, porEmitir: null };
        } else g = await this.crearDocumento(q, r, quien);
        await q(`UPDATE recurrente_generaciones SET documento_tipo = $2, documento_id = $3, motivo = left($4, 500) WHERE id = $1`, [
          anotada.id, g.documento?.tipo ?? null, g.documento?.id ?? null, g.motivo,
        ]);
        if (g.porEmitir) emitir.push(g.porEmitir);
        if (g.motivo && !(i < atrasadas && i >= tope)) avisos.push(`${fecha.split('-').reverse().join('-')}: ${g.motivo}`);
      }
      if (omitidas) avisos.push(`Quedaron ${omitidas} fechas atrasadas sin generar: revísalas y créalas a mano si corresponde`);
      await q(`UPDATE recurrentes SET indice = $2, proxima = $3, generadas = $4, estado = CASE WHEN $3::date IS NULL THEN 'terminada' ELSE estado END WHERE id = $1`, [id, indice, proxima, generadas]);
      await this.auditoria.registrar(q, {
        tenantId, actorId: (pedidoPor ?? quien.sesion).usuarioId, entidad: 'recurrente', entidadId: id, accion: 'generar', cambios: { fechas: fechas.map((f) => f.fecha) }, ip: pedidoPor?.ip,
      });
      if (avisos.length) {
        await notificar(q, tenantId, [r.responsable_id], {
          titulo: `Recurrente «${r.nombre}»`, cuerpo: avisos.join('. '), enlace: `/recurrentes/${id}`, origen: { tipo: 'recurrente', id },
        });
      }
      return emitir;
    });
    // Ante el SII, siempre después de confirmar, igual que al facturar un pedido.
    for (const documentoId of porEmitir) await this.facturacion.emitirSiSePuede(tenantId, documentoId);
  }

  /**
   * La sesión a cuyo nombre se genera, con sus permisos y sucursales de ahora. Si ya no puede, el dueño deja un borrador para
   * que alguien lo revise.
   */
  private async quienGenera(q: Q, r: Record<string, any>): Promise<{ sesion: Sesion; impedimento: string | null }> {
    const vigente = await cargarSesion(this.db, r.responsable_id, r.tenant_id);
    const puede =
      vigente && permisosDe(r.genera, r.modo).every((p) => tienePermiso(vigente, p)) && (!vigente.sucursales || vigente.sucursales.includes(r.sucursal_id));
    if (puede) return { sesion: aSesion(vigente), impedimento: null };
    const [dueno] = await q<{ usuario_id: string }>(
      `SELECT m.usuario_id FROM membresias m JOIN roles x ON x.id = m.rol_id JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.tenant_id = $1 AND x.es_dueno AND m.activa AND u.activo ORDER BY m.usuario_id LIMIT 1`,
      [r.tenant_id],
    );
    const suplente = dueno ? await cargarSesion(this.db, dueno.usuario_id, r.tenant_id) : null;
    if (!suplente) throw new ConflictException('No hay quien genere el documento');
    return { sesion: aSesion(suplente), impedimento: 'Quien la activó ya no tiene el permiso o el acceso a la sucursal: quedó en borrador para revisar' };
  }

  /** Corre `fn` y, si no se puede, deshace solo eso y devuelve por qué. */
  private async intentar<T>(q: Q, fn: () => Promise<T>): Promise<{ ok: T; motivo?: undefined } | { motivo: string }> {
    const restaurar = marcarPendientes(q);
    await q('SAVEPOINT recurrente');
    try {
      const ok = await fn();
      await q('RELEASE SAVEPOINT recurrente');
      return { ok };
    } catch (e) {
      if (esReintentable(e)) throw e;
      await q('ROLLBACK TO SAVEPOINT recurrente');
      await q('RELEASE SAVEPOINT recurrente');
      restaurar();
      if (!(e instanceof HttpException || e instanceof ZodError)) this.log.error(e instanceof Error ? e.stack : String(e));
      return { motivo: e instanceof ZodError ? e.issues[0].message : e instanceof HttpException ? e.message : 'Ocurrió un error inesperado' };
    }
  }

  private async crearDocumento(q: Q, r: Record<string, any>, quien: { sesion: Sesion; impedimento: string | null }): Promise<Generado> {
    const s = quien.sesion;
    const automatico = r.modo === 'automatico' && !quien.impedimento;
    const lineas = await q<Record<string, any>>(`SELECT * FROM recurrente_lineas WHERE recurrente_id = $1 ORDER BY linea`, [r.id]);
    const sin = (motivo: string): Generado => ({ documento: null, motivo: [quien.impedimento, motivo].filter(Boolean).join('. '), porEmitir: null });

    if (r.genera === 'orden_compra') {
      const x = await this.intentar(q, async () => {
        const costos = await costosDeCompra(q, r.proveedor_id, lineas.map((l) => l.producto_id), r.sucursal_id);
        return this.ordenes.crearEn(
          q, s,
          {
            proveedorId: r.proveedor_id, sucursalId: r.sucursal_id, nota: r.nota ?? undefined,
            lineas: lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad), costoUnitario: l.precio === null ? (costos.get(l.producto_id) ?? 0) : Number(l.precio) })),
          },
          { porAprobar: !automatico },
        );
      });
      if (x.motivo !== undefined) return sin(x.motivo);
      const motivo = automatico && x.ok.estado !== 'aprobada' ? 'La orden quedó por aprobar' : null;
      return { documento: { tipo: 'orden_compra', id: x.ok.id }, motivo: quien.impedimento ?? motivo, porEmitir: null };
    }

    if (r.genera === 'orden_servicio') {
      const x = await this.intentar(q, async () => {
        const [c] = await q<{ razon_social: string }>(`SELECT razon_social FROM clientes WHERE id = $1`, [r.cliente_id]);
        const orden = await this.servicio.crear(
          s, OrdenServicioSchema.parse({ sucursalId: r.sucursal_id, clienteId: r.cliente_id, contacto: c.razon_social.slice(0, 120), equipo: r.equipo, problema: r.problema }),
        );
        if (lineas.length) {
          await this.servicio.guardarLineas(s, orden.id, LineasServicioSchema.parse({
            lineas: lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad), ...(l.precio === null ? {} : { precio: Number(l.precio) }) })),
          }));
        }
        return orden;
      });
      if (x.motivo !== undefined) return sin(x.motivo);
      return { documento: { tipo: 'orden_servicio', id: x.ok.id }, motivo: quien.impedimento, porEmitir: null };
    }

    const pedidoId = randomUUID();
    const creado = await this.intentar(q, () => {
      const d = PedidoSchema.parse({
        id: pedidoId, sucursalId: r.sucursal_id, clienteId: r.cliente_id, condicion: r.condicion, ordenCliente: null, nota: r.nota,
        entrega: { direccion: null, comuna: null, ciudad: null },
        lineas: lineas.map((l) => ({ productoId: l.producto_id, cantidad: Number(l.cantidad) })),
      });
      return this.pedidos.crear(s, { ...d, lineas: d.lineas.map((l, i) => (lineas[i].precio === null ? l : { ...l, precioAcordado: Number(lineas[i].precio) })) });
    });
    if (creado.motivo !== undefined) return sin(creado.motivo);
    const documento = { tipo: 'pedido', id: pedidoId };
    if (!automatico) return { documento, motivo: quien.impedimento, porEmitir: null };

    const confirmado = await this.intentar(q, async () => {
      const p = await this.pedidos.confirmar(s, pedidoId, { autorizarSobreLimite: false });
      // Con una regla de aprobación, queda en borrador esperando: la solicitud se conserva.
      if (p.estado !== 'confirmado') return { porEmitir: null, motivo: 'El pedido espera su aprobación' };
      if (r.genera !== 'factura') return { porEmitir: null, motivo: null };
      const lineasPedido = await q<{ linea: number; cantidad: string }>(`SELECT linea, cantidad FROM pedido_lineas WHERE pedido_id = $1 ORDER BY linea`, [pedidoId]);
      const factura = FacturarPedidoSchema.parse({ id: randomUUID(), lineas: lineasPedido.map((l) => ({ linea: Number(l.linea), cantidad: Number(l.cantidad) })) });
      return { porEmitir: await this.facturar.pedidoEn(q, s, pedidoId, factura), motivo: null };
    });
    if (confirmado.motivo !== undefined) return { documento, motivo: `Quedó en borrador. ${confirmado.motivo}`, porEmitir: null };
    return { documento, motivo: confirmado.ok.motivo, porEmitir: confirmado.ok.porEmitir };
  }
}

const aSesion = (v: NonNullable<Awaited<ReturnType<typeof cargarSesion>>>): Sesion => {
  const { versionToken: _v, debeCambiarClave: _c, segundoFactorPendiente: _f, ...datos } = v;
  return datos;
};

const columnas = (d: DatosRecurrente) => [
  d.nombre, d.genera, d.modo, d.clienteId ?? null, d.proveedorId ?? null, d.sucursalId, d.condicion, d.nota, d.equipo, d.problema, d.frecuencia, d.cada, d.dia, d.desde,
  d.hasta ?? null, d.veces ?? null,
];

const CABECERA = `
  SELECT r.*, r.desde::text AS desde, r.hasta::text AS hasta, r.proxima::text AS proxima, su.nombre AS sucursal, c.razon_social AS cliente, p.razon_social AS proveedor, u.nombre AS responsable
    FROM recurrentes r JOIN sucursales su ON su.id = r.sucursal_id LEFT JOIN clientes c ON c.id = r.cliente_id LEFT JOIN proveedores p ON p.id = r.proveedor_id
    JOIN usuarios u ON u.id = r.responsable_id`;

const aResumen = (r: Record<string, any>) => ({
  id: r.id as string, numero: Number(r.numero), nombre: r.nombre as string, genera: r.genera as Genera, modo: r.modo as 'borrador' | 'automatico',
  cliente: r.cliente_id ? { id: r.cliente_id as string, razonSocial: r.cliente as string } : null,
  proveedor: r.proveedor_id ? { id: r.proveedor_id as string, razonSocial: r.proveedor as string } : null,
  sucursal: { id: r.sucursal_id as string, nombre: r.sucursal as string },
  frecuencia: r.frecuencia as Frecuencia, cada: Number(r.cada), dia: Number(r.dia), desde: r.desde as string, hasta: r.hasta as string | null,
  veces: r.veces === null ? null : Number(r.veces), generadas: Number(r.generadas), estado: r.estado as string, proxima: r.proxima as string | null,
  responsable: r.responsable as string,
});
