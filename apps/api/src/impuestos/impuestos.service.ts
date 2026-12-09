import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile, instanteEnChile } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { ApiSiiCliente, ErrorApiSii } from '../facturacion/api-sii.cliente';
import { FacturacionService } from '../facturacion/facturacion.service';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { comprasDelPeriodo, comprasF29, PERIODO, ventasDelPeriodo, ventasF29 } from './datos';
import { calcularF29, EntradaF29, LineaF29, montoDe, periodoAnterior } from './f29';
import { Libro, libroCompras, libroCsv, libroVentas, TipoLibro } from './libros';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
export const Periodo = z.string().regex(PERIODO, 'Usa el formato AAAA-MM');
export const TipoLibroSchema = z.enum(['compras', 'ventas']);

export const LibroConsultaSchema = z.object({ periodo: Periodo, formato: z.enum(['json', 'csv']).default('json') });
export const GenerarLibroSchema = z.object({ periodo: Periodo, enviar: z.boolean().default(false) });
export const PresentarSchema = z.object({
  // La pantalla manda el folio como texto de dígitos.
  folio: z.union([z.number().int(), z.string().trim().regex(/^\d{1,15}$/, 'El folio son solo dígitos').transform(Number)]).pipe(z.number().int().positive().max(1e15)),
  fecha: Fecha,
});
export const PagarSchema = z.object({ fecha: Fecha, monto: z.number().int().min(0).max(1e13), cuentaTesoreriaId: z.string().uuid() });
export const RemanenteSchema = z.object({ monto: z.number().int().min(0).max(1e13).nullable() });
export const ConfiguracionSchema = z.object({
  regimenTributario: z.enum(['pro_pyme_general', 'pro_pyme_transparente', 'semi_integrado']),
  tasaPpm: z.number().min(0).max(100).refine((n) => Math.round(n * 1000) === n * 1000, 'La tasa admite hasta 3 decimales'),
});
export const UtmSchema = z.object({ periodo: Periodo, valor: z.number().int().positive().max(1e9) });

/** Documentos de cada línea que se guardan en la declaración; el detalle completo se pide aparte. */
const DOCUMENTOS_GUARDADOS = 50;
/** Hora de Chile a la que corre la propuesta del día 1. */
const HORA_F29 = 6;

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;
const periodoActual = () => hoyEnChile().slice(0, 7);

/** Próximo día 1 a las 06:00 de Chile. */
export function proximoDia1(desde: Date = new Date()): Date {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(desde);
  const esteMes = instanteEnChile(`${hoy.slice(0, 7)}-01`, HORA_F29);
  if (esteMes.getTime() > desde.getTime()) return esteMes;
  const anio = Number(hoy.slice(0, 4));
  const mes = Number(hoy.slice(5, 7));
  const siguiente = mes === 12 ? `${anio + 1}-01-01` : `${anio}-${String(mes + 1).padStart(2, '0')}-01`;
  return instanteEnChile(siguiente, HORA_F29);
}
const segundosHasta = (d: Date) => Math.max(60, Math.round((d.getTime() - Date.now()) / 1000));

interface FilaDeclaracion {
  id: string;
  periodo: string;
  estado: string;
  lineas: LineaF29[];
  advertencias: string[];
  calculada_en: Date;
  folio: string | null;
  presentada_en: string | null;
  presentada_por: string | null;
  pagada_en: string | null;
  monto_pagado: string | null;
  cuenta_tesoreria_id: string | null;
  asiento_id: string | null;
  rectifica_id: string | null;
}

const COLUMNAS = `d.id, d.periodo, d.estado, d.lineas, d.advertencias, d.calculada_en, d.folio, d.presentada_en::text AS presentada_en,
  u.nombre AS presentada_por, d.pagada_en::text AS pagada_en, d.monto_pagado, d.cuenta_tesoreria_id, d.asiento_id, d.rectifica_id`;

function aDeclaracion(d: FilaDeclaracion) {
  return {
    id: d.id,
    periodo: d.periodo,
    estado: d.estado as 'borrador' | 'presentada' | 'pagada' | 'rectificada',
    lineas: d.lineas,
    advertencias: d.advertencias,
    calculadaEn: d.calculada_en,
    folio: d.folio === null ? null : Number(d.folio),
    presentadaEn: d.presentada_en,
    presentadaPor: d.presentada_por,
    pagadaEn: d.pagada_en,
    montoPagado: d.monto_pagado === null ? null : Number(d.monto_pagado),
    cuentaTesoreriaId: d.cuenta_tesoreria_id,
    asientoId: d.asiento_id,
    rectificaId: d.rectifica_id,
  };
}

/** Líneas para guardar: el detalle de documentos se recorta (el completo se pide por línea). */
const paraGuardar = (lineas: LineaF29[]) => lineas.map((l) => (l.documentos ? { ...l, documentos: l.documentos.slice(0, DOCUMENTOS_GUARDADOS) } : l));

/**
 * Impuestos mensuales: libros de compras y ventas, libro electrónico vía API_SII, propuesta de F29 con su
 * presentación (que hace el usuario en sii.cl) y su pago, y la configuración tributaria (régimen, PPM y UTM).
 * La cuadratura del RCV y los honorarios recibidos están en rcv.service.ts.
 */
@Injectable()
export class ImpuestosService implements OnApplicationBootstrap {
  private readonly log = new Logger('Impuestos');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly facturacion: FacturacionService,
    private readonly apiSii: ApiSiiCliente,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    // El día 1 de cada mes a las 06:00 de Chile: borrador del F29 del mes anterior.
    worker.registrarExterno('impuestos.f29', async ({ tenantId }) => {
      await this.trabajoF29(tenantId);
      return { repetirEnSegundos: segundosHasta(proximoDia1()) };
    });
  }

  /** Deja programado el trabajo del día 1 en cada empresa que aún no lo tiene. */
  async onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    try {
      const empresas = await this.db.query<{ id: string }>(`SELECT id FROM tenants`);
      for (const e of empresas) await this.db.tx(e.id, (q) => this.programar(q, e.id));
    } catch (e) {
      this.log.warn(`No se pudo programar la propuesta de F29: ${(e as Error).message}`);
    }
  }

  programar(q: Q, tenantId: string) {
    return this.trabajos.encolar(q, tenantId, { tipo: 'impuestos.f29', claveUnica: 'impuestos-f29', ejecutarEn: proximoDia1(), maxIntentos: 20 });
  }

  /**
   * Calcula el borrador del F29 del mes anterior si la empresa tiene facturación activa o compras. Si ya está
   * presentado no hace nada.
   */
  async trabajoF29(tenantId: string, periodo = periodoAnterior(periodoActual())) {
    return this.db.tx(tenantId, async (q) => {
      const [t] = await q<{ activa: boolean; compras: boolean }>(
        `SELECT facturacion_activa AS activa, EXISTS (SELECT 1 FROM compras) AS compras FROM tenants WHERE id = $1`,
        [tenantId],
      );
      if (!t?.activa && !t?.compras) return null;
      if (await this.vigenteEn(q, periodo)) return null;
      return this.calcularEn(q, tenantId, periodo, null, {});
    });
  }

  /* ------------------------------------------------------------------ libros */

  async libro(s: Sesion, tipo: TipoLibro, periodo: string): Promise<Libro> {
    return this.db.tx(s.tenantId, async (q) =>
      tipo === 'ventas' ? libroVentas(periodo, await ventasDelPeriodo(q, periodo)) : libroCompras(periodo, await comprasDelPeriodo(q, periodo, ['aceptada'])),
    );
  }

  async libroCsv(s: Sesion, tipo: TipoLibro, periodo: string) {
    const libro = await this.libro(s, tipo, periodo);
    return { contenido: libroCsv(libro), nombre: `libro-${tipo}-${periodo}.csv` };
  }

  /**
   * Libro electrónico vía API_SII. Ventas: API_SII lo arma desde los documentos que emitió. Compras: se envía el
   * JSON de las compras aceptadas del período con documento tributario.
   */
  async generarLibro(s: Sesion, tipo: TipoLibro, d: z.infer<typeof GenerarLibroSchema>) {
    const preparado = await this.db.tx(s.tenantId, async (q) => {
      const [t] = await q<{ activa: boolean }>(`SELECT facturacion_activa AS activa FROM tenants WHERE id = $1`, [s.tenantId]);
      if (!t?.activa) throw new ConflictException('La facturación electrónica no está activa: conéctala en Configuración para generar el libro electrónico');
      if (tipo === 'ventas') return { periodo: d.periodo, enviar: d.enviar };
      const compras = (await comprasDelPeriodo(q, d.periodo, ['aceptada'])).filter((c) => c.tipoDte !== null && c.folio !== null);
      return {
        periodo: d.periodo,
        enviar: d.enviar,
        documentos: compras.map((c) => {
          const noRecuperable = c.ivaNoRecuperable;
          return {
            tipoDoc: c.tipoDte!, folio: c.folio!, fechaDoc: c.fecha, rutProveedor: c.rut, razonSocial: c.razonSocial.slice(0, 100), montoExento: c.exento,
            montoNeto: c.neto, montoIva: c.iva - noRecuperable,
            // Código 9 (otros) del IVA no recuperable: debe validarlo un contador según el motivo de cada compra.
            ...(noRecuperable > 0 ? { ivaNoRecuperable: [{ codigo: 9 as const, monto: noRecuperable }] } : {}),
            ...(c.tipo === 'factura_compra' && c.retencion > 0 ? { ivaRetenidoTotal: c.retencion } : {}),
          };
        }),
      };
    });
    const { key, rut } = await this.facturacion.credencial(s.tenantId);
    const r = await this.apiSii.pedir<{ id: string; estado: string | null }>('POST', `/empresas/${rut}/libros/${tipo}`, { key, cuerpo: preparado }).catch((e) => {
      if (e instanceof ErrorApiSii && e.estado === 403) {
        throw new ConflictException('La conexión con API_SII no tiene permiso para generar libros: vuelve a conectar la facturación electrónica');
      }
      throw this.facturacion.traducir(e);
    });
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'libro_electronico', entidadId: null, accion: 'generar',
        cambios: { tipo, periodo: d.periodo, enviar: d.enviar, libroId: r.id }, ip: s.ip,
      }),
    );
    return { libroId: r.id, estado: r.estado ?? (d.enviar ? 'enviado' : 'generado') };
  }

  /* ------------------------------------------------------------------ F29: consultas */

  /** Últimos 24 meses (hasta el actual), con o sin declaración. */
  async listarF29(s: Sesion) {
    const actual = periodoActual();
    const periodos: string[] = [actual];
    while (periodos.length < 24) periodos.push(periodoAnterior(periodos[periodos.length - 1]));
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<FilaDeclaracion>(
        `SELECT ${COLUMNAS} FROM declaraciones d LEFT JOIN usuarios u ON u.id = d.presentada_por
          WHERE d.formulario = 'F29' AND d.periodo = ANY($1::text[]) AND d.estado <> 'rectificada'
          ORDER BY d.periodo, CASE d.estado WHEN 'borrador' THEN 0 ELSE 1 END`,
        [periodos],
      ),
    );
    const porPeriodo = new Map<string, FilaDeclaracion>();
    for (const f of filas) if (!porPeriodo.has(f.periodo)) porPeriodo.set(f.periodo, f);
    return {
      datos: periodos.map((periodo) => {
        const d = porPeriodo.get(periodo);
        if (!d) return { periodo, estado: null, ivaDeterminado: null, remanente: null, totalAPagar: null, folio: null, presentadaEn: null, pagadaEn: null };
        return {
          periodo, estado: d.estado, ivaDeterminado: montoDe(d.lineas, 89), remanente: montoDe(d.lineas, 77), totalAPagar: montoDe(d.lineas, 91),
          folio: d.folio === null ? null : Number(d.folio), presentadaEn: d.presentada_en, pagadaEn: d.pagada_en,
        };
      }),
    };
  }

  async obtenerF29(s: Sesion, periodo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const d = await this.actualEn(q, periodo);
      if (!d) throw new NotFoundException(`No hay F29 de ${mesTexto(periodo)}: calcúlalo primero`);
      return aDeclaracion(d);
    });
  }

  /** Todos los documentos de una línea, calculados con los datos de hoy. */
  async documentosLinea(s: Sesion, periodo: string, codigo: number) {
    return this.db.tx(s.tenantId, async (q) => {
      const d = await this.actualEn(q, periodo);
      if (!d) throw new NotFoundException(`No hay F29 de ${mesTexto(periodo)}: calcúlalo primero`);
      const guardada = d.lineas.find((l) => l.codigo === codigo);
      if (!guardada) throw new NotFoundException(`El F29 no tiene la línea ${codigo}`);
      if (!guardada.documentos) return { documentos: [] };
      // Una declaración presentada tiene sus líneas congeladas: si su detalle cabía entero, es ese.
      if (d.estado !== 'borrador' && (guardada.cantidad ?? 0) <= guardada.documentos.length) return { documentos: guardada.documentos };
      const r = calcularF29(await this.entrada(q, s.tenantId, periodo, null));
      return { documentos: r.lineas.find((l) => l.codigo === codigo)?.documentos ?? [] };
    });
  }

  /* ------------------------------------------------------------------ F29: cálculo y estados */

  calcularF29(s: Sesion, periodo: string) {
    this.validarPeriodo(periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, {});
      await this.programar(q, s.tenantId);
      return r;
    });
  }

  remanente(s: Sesion, periodo: string, d: z.infer<typeof RemanenteSchema>) {
    this.validarPeriodo(periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: d.monto });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'remanente_manual', cambios: { periodo, monto: d.monto }, ip: s.ip });
      return r;
    });
  }

  presentar(s: Sesion, periodo: string, d: z.infer<typeof PresentarSchema>) {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de presentación no puede ser futura');
    return this.db.tx(s.tenantId, async (q) => {
      const [b] = await q<{ id: string; rectifica_id: string | null }>(
        `SELECT id, rectifica_id FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`,
        [periodo],
      );
      if (!b) {
        if (await this.vigenteEn(q, periodo)) throw new ConflictException(`El F29 de ${mesTexto(periodo)} ya está presentado`);
        throw new NotFoundException(`No hay F29 de ${mesTexto(periodo)}: calcúlalo primero`);
      }
      // La declaración rectificada deja de ser la vigente cuando se presenta la nueva.
      if (b.rectifica_id) await q(`UPDATE declaraciones SET estado = 'rectificada' WHERE id = $1`, [b.rectifica_id]);
      await q(`UPDATE declaraciones SET estado = 'presentada', folio = $2, presentada_en = $3, presentada_por = $4 WHERE id = $1`, [b.id, d.folio, d.fecha, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: b.id, accion: 'presentar',
        cambios: { formulario: 'F29', periodo, folio: d.folio, fecha: d.fecha, rectifica: b.rectifica_id }, ip: s.ip,
      });
      return aDeclaracion((await this.actualEn(q, periodo))!);
    });
  }

  pagar(s: Sesion, periodo: string, d: z.infer<typeof PagarSchema>) {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de pago no puede ser futura');
    return this.db.tx(s.tenantId, async (q) => {
      const [p] = await q<{ id: string; estado: string; presentada_en: string }>(
        `SELECT id, estado, presentada_en::text AS presentada_en FROM declaraciones
          WHERE formulario = 'F29' AND periodo = $1 AND estado IN ('presentada', 'pagada') FOR UPDATE`,
        [periodo],
      );
      if (!p) throw new ConflictException(`Marca el F29 de ${mesTexto(periodo)} como presentado antes de registrar su pago`);
      if (p.estado === 'pagada') throw new ConflictException(`El pago del F29 de ${mesTexto(periodo)} ya está registrado`);
      const [cuenta] = await q<{ activa: boolean }>(`SELECT activa FROM cuentas_tesoreria WHERE id = $1`, [d.cuentaTesoreriaId]);
      if (!cuenta) throw new BadRequestException('La cuenta de tesorería no existe');
      if (!cuenta.activa) throw new BadRequestException('La cuenta de tesorería está inactiva');
      await q(`UPDATE declaraciones SET estado = 'pagada', pagada_en = $2, monto_pagado = $3, cuenta_tesoreria_id = $4 WHERE id = $1`, [p.id, d.fecha, d.monto, d.cuentaTesoreriaId]);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'pago_f29', id: p.id }, s.usuarioId);
      if (asientoId) await q(`UPDATE declaraciones SET asiento_id = $2 WHERE id = $1`, [p.id, asientoId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: p.id, accion: 'pagar',
        cambios: { formulario: 'F29', periodo, fecha: d.fecha, monto: d.monto, cuentaTesoreriaId: d.cuentaTesoreriaId, asientoId }, ip: s.ip,
      });
      return aDeclaracion((await this.actualEn(q, periodo))!);
    });
  }

  /** Crea un borrador nuevo que rectifica la declaración presentada; esta queda rectificada al presentar la nueva. */
  rectificar(s: Sesion, periodo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [borrador] = await q(`SELECT id FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador'`, [periodo]);
      if (borrador) throw new ConflictException(`Ya hay un borrador del F29 de ${mesTexto(periodo)}: corrígelo y preséntalo`);
      const vigente = await this.vigenteEn(q, periodo);
      if (!vigente) throw new ConflictException(`Solo se rectifica un F29 presentado, y el de ${mesTexto(periodo)} no lo está`);
      const manual = vigente.lineas.find((l) => l.codigo === 504 && l.origen.tipo === 'manual');
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: manual ? manual.monto : undefined, rectificaId: vigente.id });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'rectificar', cambios: { periodo, rectifica: vigente.id }, ip: s.ip });
      return r;
    });
  }

  /* ------------------------------------------------------------------ configuración */

  async configuracion(s: Sesion) {
    const [t] = await this.db.tx(s.tenantId, (q) => q<{ regimen_tributario: string; tasa_ppm: string }>(`SELECT regimen_tributario, tasa_ppm FROM tenants WHERE id = $1`, [s.tenantId]));
    return { regimenTributario: t.regimen_tributario, tasaPpm: Number(t.tasa_ppm) };
  }

  guardarConfiguracion(s: Sesion, d: z.infer<typeof ConfiguracionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(`UPDATE tenants SET regimen_tributario = $2, tasa_ppm = $3 WHERE id = $1`, [s.tenantId, d.regimenTributario, d.tasaPpm]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'editar_configuracion_tributaria', cambios: d, ip: s.ip });
      await this.programar(q, s.tenantId);
      return { regimenTributario: d.regimenTributario, tasaPpm: d.tasaPpm };
    });
  }

  async utm(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q<{ periodo: string; valor: string }>(`SELECT periodo, valor FROM utm_empresa ORDER BY periodo DESC`));
    return { datos: filas.map((f) => ({ periodo: f.periodo, valor: Number(f.valor) })) };
  }

  guardarUtm(s: Sesion, d: z.infer<typeof UtmSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO utm_empresa (tenant_id, periodo, valor, actualizado_por) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, periodo) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [s.tenantId, d.periodo, d.valor, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'utm', entidadId: null, accion: 'guardar', cambios: d, ip: s.ip });
      return { periodo: d.periodo, valor: d.valor };
    });
  }

  /* ------------------------------------------------------------------ internos */

  private validarPeriodo(periodo: string) {
    if (!PERIODO.test(periodo)) throw new BadRequestException('El período debe tener el formato AAAA-MM');
    if (periodo > periodoActual()) throw new BadRequestException('No se calcula el F29 de un mes que todavía no empieza');
  }

  /** La declaración con que se trabaja: el borrador si hay uno, o la presentada o pagada. */
  private async actualEn(q: Q, periodo: string): Promise<FilaDeclaracion | undefined> {
    const [d] = await q<FilaDeclaracion>(
      `SELECT ${COLUMNAS} FROM declaraciones d LEFT JOIN usuarios u ON u.id = d.presentada_por
        WHERE d.formulario = 'F29' AND d.periodo = $1 AND d.estado <> 'rectificada'
        ORDER BY CASE d.estado WHEN 'borrador' THEN 0 ELSE 1 END LIMIT 1`,
      [periodo],
    );
    return d;
  }

  /** La presentada o pagada del período, si existe. */
  private async vigenteEn(q: Q, periodo: string): Promise<FilaDeclaracion | undefined> {
    const [d] = await q<FilaDeclaracion>(
      `SELECT ${COLUMNAS} FROM declaraciones d LEFT JOIN usuarios u ON u.id = d.presentada_por
        WHERE d.formulario = 'F29' AND d.periodo = $1 AND d.estado IN ('presentada', 'pagada')`,
      [periodo],
    );
    return d;
  }

  /** Datos del período para el cálculo. `manual`: remanente ingresado a mano (null si no hay). */
  private async entrada(q: Q, tenantId: string, periodo: string, manual: number | null): Promise<EntradaF29> {
    const [t] = await q<{ tasa_ppm: string; rubro: string }>(`SELECT tasa_ppm, rubro FROM tenants WHERE id = $1`, [tenantId]);
    const anterior = periodoAnterior(periodo);
    const [decAnterior] = await q<{ lineas: LineaF29[] }>(
      `SELECT lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado <> 'rectificada'
        ORDER BY CASE estado WHEN 'borrador' THEN 1 ELSE 0 END LIMIT 1`,
      [anterior],
    );
    const utm = new Map(
      (await q<{ periodo: string; valor: string }>(`SELECT periodo, valor FROM utm_empresa WHERE periodo = ANY($1::text[])`, [[periodo, anterior]])).map((u) => [u.periodo, Number(u.valor)]),
    );
    return {
      periodo,
      tasaPpm: Number(t.tasa_ppm),
      rubro: t.rubro,
      ventas: ventasF29(await ventasDelPeriodo(q, periodo)),
      compras: comprasF29(await comprasDelPeriodo(q, periodo, ['aceptada'])),
      remanente: {
        anterior: decAnterior ? { periodo: anterior, monto77: montoDe(decAnterior.lineas, 77) } : null,
        utmActual: utm.get(periodo) ?? null,
        utmAnterior: utm.get(anterior) ?? null,
        manual,
      },
    };
  }

  /**
   * Crea o recalcula el borrador del período. Un F29 presentado no se recalcula (409): se rectifica. El remanente
   * ingresado a mano se mantiene al recalcular, salvo que `manual` lo cambie (null lo quita).
   */
  private async calcularEn(q: Q, tenantId: string, periodo: string, usuarioId: string | null, o: { manual?: number | null; rectificaId?: string }) {
    const [borrador] = await q<{ id: string; lineas: LineaF29[] }>(
      `SELECT id, lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`,
      [periodo],
    );
    if (!borrador && !o.rectificaId && (await this.vigenteEn(q, periodo))) {
      throw new ConflictException(`El F29 de ${mesTexto(periodo)} ya está presentado: para corregirlo, rectifícalo`);
    }
    const previa = borrador?.lineas.find((l) => l.codigo === 504 && l.origen.tipo === 'manual');
    const manual = o.manual !== undefined ? o.manual : previa ? previa.monto : null;
    const r = calcularF29(await this.entrada(q, tenantId, periodo, manual));
    const lineas = JSON.stringify(paraGuardar(r.lineas));
    const advertencias = JSON.stringify(r.advertencias);
    let id: string;
    if (borrador) {
      await q(`UPDATE declaraciones SET lineas = $2, advertencias = $3, calculada_en = now() WHERE id = $1`, [borrador.id, lineas, advertencias]);
      id = borrador.id;
    } else {
      const [d] = await q<{ id: string }>(
        `INSERT INTO declaraciones (tenant_id, formulario, periodo, lineas, advertencias, rectifica_id, creada_por) VALUES ($1,'F29',$2,$3,$4,$5,$6) RETURNING id`,
        [tenantId, periodo, lineas, advertencias, o.rectificaId ?? null, usuarioId],
      );
      id = d.id;
    }
    await this.auditoria.registrar(q, {
      tenantId, actorId: usuarioId, entidad: 'declaracion', entidadId: id, accion: borrador ? 'recalcular' : 'calcular',
      cambios: { formulario: 'F29', periodo, ivaDeterminado: montoDe(r.lineas, 89), totalAPagar: montoDe(r.lineas, 91) },
    });
    return aDeclaracion((await this.actualEn(q, periodo))!);
  }
}
