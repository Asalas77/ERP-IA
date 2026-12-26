import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile, instanteEnChile } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { CON_IVA, type TipoCompra } from '../compras/compras.service';
import { ApiSiiCliente, ErrorApiSii } from '../facturacion/api-sii.cliente';
import { FacturacionService } from '../facturacion/facturacion.service';
import { cuentaTesoreria, descartarPropuestas } from '../tesoreria/cuentas';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { comprasDelPeriodo, entradaF29, manualDe, ManualF29, PERIODO, ventasDelPeriodo } from './datos';
import { calcularF29, EntradaF29, LineaF29, montoDe, periodoAnterior, porcentajeUsoComun } from './f29';
import { Libro, libroCompras, libroCsv, libroVentas, TipoLibro } from './libros';
import { pesos } from '../comun/pesos';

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
const Monto = z.number().int().min(0).max(1e13).nullable();
/** IVA anticipado que no sale de los documentos: el remanente que se traía y la devolución que se pidió al SII. */
export const AnticipoF29Schema = z.object({ remanente: Monto, devolucion: Monto });
export const ReembolsoAnticipoSchema = z.object({
  /** Lo genera quien llama: el mismo id reenviado no registra otro reembolso. */
  id: z.string().uuid(),
  fecha: Fecha,
  /** Lo que entró al banco. */
  monto: z.number().int().positive().max(1e13),
  /** Parte que es reajuste; por defecto, lo que pase de lo que faltaba por recibir. */
  reajuste: z.number().int().min(0).max(1e13).optional(),
  cuentaTesoreriaId: z.string().uuid(),
});
export const AnularReembolsoSchema = z.object({ motivo: z.string().trim().min(3).max(300) });
/** Porcentaje de crédito del IVA de uso común ingresado a mano; null vuelve al calculado. */
export const ProporcionSchema = z.object({ porcentaje: z.number().min(0).max(100).multipleOf(0.1).nullable() });
/** ILA ingresado a mano: porcentaje de crédito de las compras y remanente del mes anterior; null vuelve al calculado. */
export const IlaF29Schema = z.object({ proporcion: z.number().min(0).max(100).multipleOf(0.1).nullable(), remanente: Monto });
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
      // El factor es el mismo del F29 del período, incluido el ingresado a mano.
      const entrada = await this.entrada(q, s.tenantId, d.periodo, manualDe((await this.actualEn(q, d.periodo))?.lineas));
      const factor = entrada.proporcion ? Math.round(porcentajeUsoComun(entrada.proporcion) * 10) / 1000 : 0;
      return {
        ...(factor > 0 && compras.some((c) => c.usoIva === 'comun') ? { factorProporcionalidad: factor } : {}),
        periodo: d.periodo,
        enviar: d.enviar,
        documentos: compras.map((c) => {
          const noRecuperable = c.ivaNoRecuperable;
          const recuperable = c.iva - noRecuperable;
          return {
            tipoDoc: c.tipoDte!, folio: c.folio!, fechaDoc: c.fecha, rutProveedor: c.rut, razonSocial: c.razonSocial.slice(0, 100), montoExento: c.exento,
            montoNeto: c.neto, montoIva: c.usoIva === 'comun' ? 0 : recuperable, ...(c.usoIva === 'comun' && recuperable > 0 ? { ivaUsoComun: recuperable } : {}),
            // Código 1: compras para operaciones exentas; 9: otros. Debe validarlo un contador según el motivo de cada compra.
            ...(noRecuperable > 0 ? { ivaNoRecuperable: [{ codigo: c.usoIva === 'exento' ? (1 as const) : (9 as const), monto: noRecuperable }] } : {}),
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
      return { ...aDeclaracion(d), devolucionAnticipo: await this.devolucionEn(q, periodo) };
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
      const r = calcularF29(await this.entrada(q, s.tenantId, periodo, manualDe(undefined)));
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
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: { remanente: d.monto } });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'remanente_manual', cambios: { periodo, monto: d.monto }, ip: s.ip });
      return r;
    });
  }

  anticipo(s: Sesion, periodo: string, d: z.infer<typeof AnticipoF29Schema>) {
    this.validarPeriodo(periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: { anticipoRemanente: d.remanente, anticipoDevolucion: d.devolucion || null } });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'anticipo_manual', cambios: { periodo, ...d }, ip: s.ip });
      return r;
    });
  }

  proporcion(s: Sesion, periodo: string, d: z.infer<typeof ProporcionSchema>) {
    this.validarPeriodo(periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: { proporcion: d.porcentaje } });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'proporcion_manual', cambios: { periodo, porcentaje: d.porcentaje }, ip: s.ip });
      return r;
    });
  }

  ila(s: Sesion, periodo: string, d: z.infer<typeof IlaF29Schema>) {
    this.validarPeriodo(periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: { ilaProporcion: d.proporcion, ilaRemanente: d.remanente } });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: r.id, accion: 'ila_manual', cambios: { periodo, ...d }, ip: s.ip });
      return r;
    });
  }

  /** Documentos de proveedores con IVA del período y para qué se usan. */
  usoIva(s: Sesion, periodo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const compras = await comprasDelPeriodo(q, periodo, ['aceptada', 'por_revisar']);
      return {
        datos: compras.filter((c) => CON_IVA.includes(c.tipo as TipoCompra) && c.iva > 0).map((c) => ({
          id: c.id, tipo: c.tipo, folio: c.folio, fecha: c.fecha, razonSocial: c.razonSocial, iva: c.iva, usoIva: c.usoIva, estado: c.estado,
        })),
      };
    });
  }

  presentar(s: Sesion, periodo: string, d: z.infer<typeof PresentarSchema>) {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de presentación no puede ser futura');
    return this.db.tx(s.tenantId, async (q) => {
      const [b] = await q<{ id: string; rectifica_id: string | null; lineas: LineaF29[] }>(
        `SELECT id, rectifica_id, lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`,
        [periodo],
      );
      if (!b) {
        if (await this.vigenteEn(q, periodo)) throw new ConflictException(`El F29 de ${mesTexto(periodo)} ya está presentado`);
        throw new NotFoundException(`No hay F29 de ${mesTexto(periodo)}: calcúlalo primero`);
      }
      const reembolsado = (await this.devolucionEn(q, periodo))?.recibida ?? 0;
      if (reembolsado > montoDe(b.lineas, 558)) {
        throw new ConflictException(`Ya recibiste ${pesos(reembolsado)} de la devolución de IVA anticipado: el código 558 no puede ser menor. Corrígelo o anula el reembolso`);
      }
      // La declaración rectificada deja de ser la vigente cuando se presenta la nueva.
      if (b.rectifica_id) {
        await q(`UPDATE declaraciones SET estado = 'rectificada' WHERE id = $1`, [b.rectifica_id]);
        await anularContabilizacion(q, s.tenantId, { tipo: 'iva_proporcional', id: b.rectifica_id }, { glosa: `IVA de uso común del F29 de ${mesTexto(periodo)}, rectificado`, usuarioId: s.usuarioId });
        await anularContabilizacion(q, s.tenantId, { tipo: 'ila_credito', id: b.rectifica_id }, { glosa: `Crédito de ILA del F29 de ${mesTexto(periodo)}, rectificado`, usuarioId: s.usuarioId });
      }
      await q(`UPDATE declaraciones SET estado = 'presentada', folio = $2, presentada_en = $3, presentada_por = $4 WHERE id = $1`, [b.id, d.folio, d.fecha, s.usuarioId]);
      await contabilizar(q, s.tenantId, { tipo: 'iva_proporcional', id: b.id }, s.usuarioId);
      await contabilizar(q, s.tenantId, { tipo: 'ila_credito', id: b.id }, s.usuarioId);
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

  /** El SII depositó la devolución de IVA anticipado pedida en un F29 (código 558), toda o una parte. */
  reembolso(s: Sesion, periodo: string, d: z.infer<typeof ReembolsoAnticipoSchema>) {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha del reembolso no puede ser futura');
    return this.db.tx(s.tenantId, async (q) => {
      // Bloquea la declaración: dos reembolsos simultáneos no pasan juntos de lo pedido.
      const [v] = await q<{ presentada_en: string }>(
        `SELECT (SELECT min(presentada_en) FROM declaraciones WHERE formulario = 'F29' AND periodo = $1)::text AS presentada_en FROM declaraciones
          WHERE formulario = 'F29' AND periodo = $1 AND estado IN ('presentada', 'pagada') FOR UPDATE`,
        [periodo],
      );
      const dev = v && (await this.devolucionEn(q, periodo));
      const [previo] = await q<{ periodo: string }>(`SELECT periodo FROM reembolsos_anticipo WHERE id = $1`, [d.id]);
      if (previo && previo.periodo !== periodo) throw new ConflictException('Ese identificador ya es de otro reembolso');
      if (previo) return dev!;
      if (!dev || !dev.solicitada) throw new ConflictException(`El F29 presentado de ${mesTexto(periodo)} no pide devolución de IVA anticipado (código 558)`);
      if (d.fecha < v.presentada_en) throw new BadRequestException('El reembolso no puede ser anterior a la presentación del F29');
      if (!dev.pendiente) throw new ConflictException(`La devolución del F29 de ${mesTexto(periodo)} ya se recibió completa`);
      const reajuste = d.reajuste ?? Math.max(0, d.monto - dev.pendiente);
      if (reajuste >= d.monto) throw new BadRequestException('El reajuste debe ser menor que lo recibido');
      if (d.monto - reajuste > dev.pendiente) throw new BadRequestException(`De la devolución faltan ${pesos(dev.pendiente)}: lo que pase de eso es reajuste`);
      const cuenta = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco']);
      if (cuenta.moneda !== 'CLP') throw new BadRequestException(`La cuenta ${cuenta.nombre} no es en pesos: el SII reembolsa en pesos`);
      await q(
        `INSERT INTO reembolsos_anticipo (id, tenant_id, periodo, fecha, monto, reajuste, cuenta_tesoreria_id, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [d.id, s.tenantId, periodo, d.fecha, d.monto, reajuste, d.cuentaTesoreriaId, s.usuarioId],
      );
      await contabilizar(q, s.tenantId, { tipo: 'reembolso_anticipo', id: d.id }, s.usuarioId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'reembolso_anticipo', entidadId: d.id, accion: 'crear',
        cambios: { periodo, fecha: d.fecha, monto: d.monto, reajuste, cuentaTesoreriaId: d.cuentaTesoreriaId }, ip: s.ip,
      });
      return (await this.devolucionEn(q, periodo))!;
    });
  }

  anularReembolso(s: Sesion, id: string, d: z.infer<typeof AnularReembolsoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [r] = await q<{ periodo: string; estado: string }>(`SELECT periodo, estado FROM reembolsos_anticipo WHERE id = $1 FOR UPDATE`, [id]);
      if (!r) throw new NotFoundException('El reembolso no existe');
      if (r.estado === 'anulado') throw new ConflictException('El reembolso ya está anulado');
      const [conciliado] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'reembolso_anticipo' AND referencia_id = $1 AND estado = 'confirmada'`, [id]);
      if (conciliado) throw new ConflictException('El reembolso está conciliado con el banco: deshaz primero esa conciliación');
      await descartarPropuestas(q, 'reembolso_anticipo', id);
      await q(`UPDATE reembolsos_anticipo SET estado = 'anulado', motivo_anulacion = $2 WHERE id = $1`, [id, d.motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'reembolso_anticipo', id }, { glosa: `Anulación del reembolso de IVA anticipado de ${mesTexto(r.periodo)}: ${d.motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'reembolso_anticipo', entidadId: id, accion: 'anular', cambios: { motivo: d.motivo }, ip: s.ip });
      return this.devolucionEn(q, r.periodo);
    });
  }

  /** La devolución de IVA anticipado pedida en el F29 presentado del período y lo que ya se recibió; null si no hay ninguna de las dos. */
  private async devolucionEn(q: Q, periodo: string) {
    const vigente = await this.vigenteEn(q, periodo);
    const solicitada = vigente ? montoDe(vigente.lineas, 558) : 0;
    const filas = await q<{ id: string; fecha: string; monto: string; reajuste: string; cuenta: string; asiento_id: string | null }>(
      `SELECT r.id, r.fecha::text AS fecha, r.monto, r.reajuste, ct.nombre AS cuenta,
              (SELECT a.id FROM asientos a WHERE a.origen = 'reembolso_anticipo' AND a.origen_id = r.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
         FROM reembolsos_anticipo r JOIN cuentas_tesoreria ct ON ct.id = r.cuenta_tesoreria_id
        WHERE r.periodo = $1 AND r.estado = 'vigente' ORDER BY r.fecha, r.creado_en`,
      [periodo],
    );
    if (!solicitada && !filas.length) return null;
    const reembolsos = filas.map((r) => ({ id: r.id, fecha: r.fecha, monto: Number(r.monto), reajuste: Number(r.reajuste), cuenta: r.cuenta, asientoId: r.asiento_id }));
    const recibida = reembolsos.reduce((t, r) => t + r.monto - r.reajuste, 0);
    return { solicitada, recibida, pendiente: Math.max(0, solicitada - recibida), reembolsos };
  }

  /** Crea un borrador nuevo que rectifica la declaración presentada; esta queda rectificada al presentar la nueva. */
  rectificar(s: Sesion, periodo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [borrador] = await q(`SELECT id FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador'`, [periodo]);
      if (borrador) throw new ConflictException(`Ya hay un borrador del F29 de ${mesTexto(periodo)}: corrígelo y preséntalo`);
      const vigente = await this.vigenteEn(q, periodo);
      if (!vigente) throw new ConflictException(`Solo se rectifica un F29 presentado, y el de ${mesTexto(periodo)} no lo está`);
      const r = await this.calcularEn(q, s.tenantId, periodo, s.usuarioId, { manual: manualDe(vigente.lineas), rectificaId: vigente.id });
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
    const filas = await this.db.tx(s.tenantId, (q) => q<{ periodo: string; valor: string; fuente: 'manual' | 'mindicador' }>(`SELECT periodo, valor, fuente FROM utm_empresa ORDER BY periodo DESC`));
    return { datos: filas.map((f) => ({ periodo: f.periodo, valor: Number(f.valor), fuente: f.fuente })) };
  }

  guardarUtm(s: Sesion, d: z.infer<typeof UtmSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO utm_empresa (tenant_id, periodo, valor, actualizado_por) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, periodo) DO UPDATE SET valor = EXCLUDED.valor, fuente = 'manual', actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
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

  /** Datos del período para el cálculo. */
  private entrada(q: Q, tenantId: string, periodo: string, manual: ManualF29): Promise<EntradaF29> {
    return entradaF29(q, tenantId, periodo, manual);
  }

  /**
   * Crea o recalcula el borrador del período. Un F29 presentado no se recalcula (409): se rectifica. Lo ingresado a
   * mano se mantiene al recalcular, salvo que `manual` lo cambie (null lo quita).
   */
  private async calcularEn(q: Q, tenantId: string, periodo: string, usuarioId: string | null, o: { manual?: Partial<ManualF29>; rectificaId?: string }) {
    const [borrador] = await q<{ id: string; lineas: LineaF29[] }>(
      `SELECT id, lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`,
      [periodo],
    );
    if (!borrador && !o.rectificaId && (await this.vigenteEn(q, periodo))) {
      throw new ConflictException(`El F29 de ${mesTexto(periodo)} ya está presentado: para corregirlo, rectifícalo`);
    }
    const manual = { ...manualDe(borrador?.lineas), ...o.manual };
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
