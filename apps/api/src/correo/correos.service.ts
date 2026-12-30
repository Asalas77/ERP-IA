import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { enHorarioDeAviso, proximoEnvio, revisarAviso } from '../cobranza/avisos';
import { horarioDe } from '../cobranza/avisos.service';
import { RangoSchema, resolverRango } from '../cobranza/estado-cuenta';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { FacturacionService } from '../facturacion/facturacion.service';
import { tienePermiso } from '../permisos/catalogo';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { encolarCorreo, encolarEnvio, exigirCupo, TRABAJO_ENVIAR } from './cola';
import { type Adjunto, type CorreoEmpresa, CorreoService, direccionRemitente, ENVIO_DUDOSO, ErrorEntrega } from './correo.service';
import { datosTributario, nombreEmpresa } from './documentos';
import { DocumentosPdfService } from './documentos-pdf.service';
import { aCorreo, CORREO_SQL } from './formas';
import { paginaHtml, textoAHtml } from './html';
import { contactoDe, marcaDe } from './marca';
import { generarHoja } from './pdf/hoja';
import { enUnaLinea, errorPlantilla, PERMISO_CORREO, PLANTILLAS, TIPOS_CORREO, TIPOS_DOCUMENTO, type TipoCorreo, TIPOS_PLANTILLA, type TipoPlantilla } from './plantillas';
import { textoDe } from './textos';

const MAX_DESTINATARIOS = 10;
const MAX_INTENTOS = 5;
/** Segundos de espera antes de cada reintento: 1 min, 5 min, 15 min y 1 hora. Muchos servidores piden volver después de unos minutos. */
const ESPERAS = [60, 300, 900, 3600];
/** Pasado esto, un envío que se anotó y no terminó se da por cortado. Es más que todos los plazos de SMTP juntos. */
const MINUTOS_ENTREGA = 10;

const Direccion = z.string().trim().email('Escribe un correo válido').max(200);
const RANGO_SOLO_EN = 'El período («desde» y «hasta») solo se indica en un estado de cuenta';
const TipoDocumentoSchema = z.enum(TIPOS_DOCUMENTO, 'Ese tipo de correo no se envía desde aquí');
export const BorradorSchema = z
  .object({ tipo: TipoDocumentoSchema, id: z.string().uuid(), ...RangoSchema.shape })
  .refine((d) => d.tipo === 'estado_cuenta' || (!d.desde && !d.hasta), { path: ['desde'], message: RANGO_SOLO_EN });
export const NuevoCorreoSchema = z
  .object({
    /** Lo genera la pantalla: si el envío se repite, no sale dos veces. */
    id: z.string().uuid(),
    tipo: TipoDocumentoSchema,
    /** El documento; en un estado de cuenta, el cliente. */
    documentoId: z.string().uuid(),
    para: z.array(Direccion).min(1, 'Escribe al menos un correo').max(MAX_DESTINATARIOS),
    cc: z.array(Direccion).max(MAX_DESTINATARIOS).default([]),
    asunto: z.string().transform(enUnaLinea).pipe(z.string().min(1, 'Escribe el asunto').max(200)),
    mensaje: z.string().trim().min(1, 'Escribe el mensaje').max(5000),
    /** Período de un estado de cuenta; sin él, los últimos 90 días. */
    ...RangoSchema.shape,
  })
  .refine((d) => d.para.length + d.cc.length <= MAX_DESTINATARIOS, { path: ['para'], message: `Pueden ser hasta ${MAX_DESTINATARIOS} destinatarios, contando las copias` })
  .refine((d) => d.tipo === 'estado_cuenta' || (!d.desde && !d.hasta), { path: ['desde'], message: RANGO_SOLO_EN });
export const ListarCorreosSchema = z.object({
  tipo: z.enum(TIPOS_CORREO).optional(),
  documentoId: z.string().uuid().optional(),
  clienteId: z.string().uuid().optional(),
  estado: z.enum(['pendiente', 'enviado', 'fallido']).optional(),
  limite: z.coerce.number().int().min(1).max(100).default(20),
  desde: z.coerce.number().int().min(0).default(0),
});
export const ConfiguracionCorreosSchema = z.object({
  /** Cada factura sale al cliente apenas se emite. */
  facturasAutomaticas: z.boolean().optional(),
  plantillas: z
    .array(
      z.union([
        z.object({ tipo: z.enum(TIPOS_PLANTILLA), restaurar: z.literal(true) }).strict(),
        z.object({ tipo: z.enum(TIPOS_PLANTILLA), asunto: z.string().transform(enUnaLinea).pipe(z.string().min(1).max(200)), mensaje: z.string().trim().min(1).max(5000) }),
      ]),
    )
    .max(TIPOS_PLANTILLA.length)
    .optional(),
});

/** Documentos por correo: el borrador, el envío por la cola, su historial y los textos de la empresa. */
@Injectable()
export class CorreosService {
  private readonly log = new Logger('Correos');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    private readonly correo: CorreoService,
    private readonly facturacion: FacturacionService,
    private readonly pdf: DocumentosPdfService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno(TRABAJO_ENVIAR, ({ tenantId, payload }) => this.procesar(tenantId, payload.correoId));
  }

  /* ------------------------------------------------------------------ borrador, envío e historial */

  private exigirPermiso(s: Sesion, tipo: TipoCorreo) {
    if (!tienePermiso(s, PERMISO_CORREO[tipo])) throw new ForbiddenException(`No tienes permiso para esto (${PERMISO_CORREO[tipo]})`);
  }

  private exigirCorreo() {
    if (!this.correo.disponible) throw new ConflictException({ message: 'Esta instalación no envía correos', codigo: 'correo_no_disponible' });
  }

  borrador(s: Sesion, d: z.infer<typeof BorradorSchema>) {
    this.exigirPermiso(s, d.tipo);
    return this.db.tx(s.tenantId, async (q) => {
      const datos = await this.pdf.datos(q, s.tenantId, d.tipo, d.id, d);
      if (datos.impedimento) throw new ConflictException(datos.impedimento);
      return { disponible: this.correo.disponible, para: datos.para, ...(await textoDe(q, d.tipo, datos.variables)), adjuntos: [datos.adjunto] };
    });
  }

  /** Lo deja en la cola. Con un id ya usado devuelve ese correo, sin enviarlo otra vez. */
  crear(s: Sesion, d: z.infer<typeof NuevoCorreoSchema>) {
    this.exigirPermiso(s, d.tipo);
    this.exigirCorreo();
    return this.db.tx(s.tenantId, async (q) => {
      const repetido = await this.repetido(q, d);
      if (repetido) return repetido;
      const rango = d.tipo === 'estado_cuenta' ? resolverRango(d) : undefined;
      const datos = await this.pdf.datos(q, s.tenantId, d.tipo, d.documentoId, rango);
      if (datos.impedimento) throw new ConflictException(datos.impedimento);
      await exigirCupo(q, s.tenantId);
      const id = await encolarCorreo(q, this.trabajos, s.tenantId, {
        id: d.id, tipo: d.tipo, documentoId: d.documentoId, clienteId: datos.clienteId, proveedorId: datos.proveedorId, rango, para: sinRepetir(d.para), cc: sinRepetir(d.cc, d.para),
        asunto: d.asunto, mensaje: d.mensaje, adjuntos: [datos.adjunto], automatico: false, creadoPor: s.usuarioId,
      });
      // Otra petición con el mismo id ganó mientras esta esperaba el cupo.
      if (!id) return (await this.repetido(q, d))!;
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'correo', entidadId: id, accion: 'enviar', cambios: { tipo: d.tipo, documentoId: d.documentoId, para: d.para, cc: d.cc, asunto: d.asunto }, ip: s.ip,
      });
      return this.obtener(q, id);
    });
  }

  private async repetido(q: Q, d: { id: string; tipo: string; documentoId: string }) {
    const [c] = await q<Record<string, any>>(`${CORREO_SQL} WHERE co.id = $1`, [d.id]);
    if (!c) return null;
    if (c.tipo !== d.tipo || c.documento_id !== d.documentoId) throw new ConflictException('Ese correo ya se usó para otro documento');
    return aCorreo(c);
  }

  private async obtener(q: Q, id: string) {
    const [c] = await q<Record<string, any>>(`${CORREO_SQL} WHERE co.id = $1`, [id]);
    if (!c) throw new NotFoundException('El correo no existe');
    return aCorreo(c);
  }

  /** De un tipo, con el permiso de su documento. De un documento o un cliente, los que esa persona puede ver. Todos, solo con auditoria.ver. */
  listar(s: Sesion, f: z.infer<typeof ListarCorreosSchema>) {
    const todos = tienePermiso(s, 'auditoria.ver');
    const visibles = TIPOS_CORREO.filter((t) => todos || tienePermiso(s, PERMISO_CORREO[t]));
    if (f.tipo && !visibles.includes(f.tipo)) this.exigirPermiso(s, f.tipo);
    if (!todos && !f.tipo && (!visibles.length || (!f.documentoId && !f.clienteId))) throw new ForbiddenException('No tienes permiso para ver todos los correos (auditoria.ver)');
    const tipos = f.tipo ? [f.tipo] : visibles;
    return this.db.tx(s.tenantId, async (q) => {
      const condicion = `co.tipo = ANY($1::text[]) AND ($2::uuid IS NULL OR co.documento_id = $2) AND ($3::uuid IS NULL OR co.cliente_id = $3) AND ($4::text IS NULL OR co.estado = $4)`;
      const params = [tipos, f.documentoId ?? null, f.clienteId ?? null, f.estado ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM correos_enviados co WHERE ${condicion}`, params);
      const filas = await q<Record<string, any>>(`${CORREO_SQL} WHERE ${condicion} ORDER BY co.creado_en DESC, co.id LIMIT $5 OFFSET $6`, [...params, f.limite, f.desde]);
      return { datos: filas.map(aCorreo), total };
    });
  }

  /** Vuelve a poner en la cola uno que no salió. */
  reintentar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ tipo: TipoCorreo; estado: string }>(`SELECT tipo, estado FROM correos_enviados WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('El correo no existe');
      this.exigirPermiso(s, c.tipo);
      if (c.estado !== 'fallido') throw new ConflictException(c.estado === 'enviado' ? 'Ese correo ya se envió' : 'Ese correo ya está en camino');
      this.exigirCorreo();
      await exigirCupo(q, s.tenantId);
      await q(`UPDATE correos_enviados SET estado = 'pendiente', intentos = 0, error = NULL, entregando_en = NULL, encolado_en = now() WHERE id = $1`, [id]);
      await encolarEnvio(q, this.trabajos, s.tenantId, id);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'correo', entidadId: id, accion: 'reintentar', cambios: { tipo: c.tipo }, ip: s.ip });
      return this.obtener(q, id);
    });
  }

  /* ------------------------------------------------------------------ configuración */

  configuracion(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.configuracionEn(q, s.tenantId));
  }

  private async configuracionEn(q: Q, tenantId: string) {
    const [c] = await q<{ facturas_automaticas: boolean }>(`SELECT facturas_automaticas FROM correos_configuracion`);
    const propias = new Map((await q<{ tipo: TipoPlantilla; asunto: string; mensaje: string }>(`SELECT tipo, asunto, mensaje FROM plantillas_correo`)).map((p) => [p.tipo, p]));
    return {
      disponible: this.correo.disponible,
      remitente: this.correo.disponible ? `${await nombreEmpresa(q, tenantId)} <${direccionRemitente()}>` : null,
      facturasAutomaticas: c?.facturas_automaticas ?? false,
      plantillas: TIPOS_PLANTILLA.map((tipo) => {
        const { nombre, variables, asunto, mensaje } = PLANTILLAS[tipo];
        const propia = propias.get(tipo);
        return { tipo, nombre, asunto: propia?.asunto ?? asunto, mensaje: propia?.mensaje ?? mensaje, variables, esInicial: !propia };
      }),
    };
  }

  configurar(s: Sesion, d: z.infer<typeof ConfiguracionCorreosSchema>) {
    const plantillas = d.plantillas ?? [];
    if (new Set(plantillas.map((p) => p.tipo)).size !== plantillas.length) throw new BadRequestException('Hay un texto repetido');
    for (const p of plantillas) {
      const error = 'restaurar' in p ? null : errorPlantilla(p, PLANTILLAS[p.tipo].variables);
      if (error) throw new BadRequestException(`«${PLANTILLAS[p.tipo].nombre}»: ${error}`);
    }
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await this.configuracionEn(q, s.tenantId);
      if (d.facturasAutomaticas !== undefined) {
        if (d.facturasAutomaticas && !antes.facturasAutomaticas) this.exigirCorreo();
        await q(`INSERT INTO correos_configuracion (tenant_id, facturas_automaticas) VALUES ($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET facturas_automaticas = EXCLUDED.facturas_automaticas`, [s.tenantId, d.facturasAutomaticas]);
      }
      for (const p of plantillas) {
        // Guardar el mismo texto inicial no lo vuelve propio: la empresa sigue recibiendo sus mejoras.
        if ('restaurar' in p || (p.asunto === PLANTILLAS[p.tipo].asunto && p.mensaje === PLANTILLAS[p.tipo].mensaje)) await q(`DELETE FROM plantillas_correo WHERE tipo = $1`, [p.tipo]);
        else await q(`INSERT INTO plantillas_correo (tenant_id, tipo, asunto, mensaje) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, tipo) DO UPDATE SET asunto = EXCLUDED.asunto, mensaje = EXCLUDED.mensaje`, [s.tenantId, p.tipo, p.asunto, p.mensaje]);
      }
      const despues = await this.configuracionEn(q, s.tenantId);
      const cambios = this.auditoria.diferencias({ ...antes }, { facturasAutomaticas: despues.facturasAutomaticas, plantillas: despues.plantillas });
      if (Object.keys(cambios).length) await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'correos', accion: 'configurar', cambios, ip: s.ip });
      return despues;
    });
  }

  /* ------------------------------------------------------------------ envío en segundo plano */

  /**
   * Un intento de envío. El correo se anota como «entregándose» antes de pasarlo al servidor: si este trabajo se corta y se
   * repite, encuentra la marca y no lo envía otra vez. Los reintentos los cuenta el correo.
   */
  async procesar(tenantId: string, id: string): Promise<void | { repetirEnSegundos: number }> {
    const toma = await this.db.tx(tenantId, (q) => this.tomar(q, id));
    if (!toma) return;
    if ('repetirEnSegundos' in toma) return toma;
    let mensaje: CorreoEmpresa | null;
    try {
      if (!this.correo.disponible) throw new ErrorEntrega('Esta instalación ya no envía correos: avísale a quien administra ERP-IA', 'temporal', 'sin configurar');
      // API_SII responde por la red: su PDF se pide fuera de la transacción.
      const delSii = toma.tipo === 'documento' ? await this.pdfTributario(tenantId, toma.documento_id, toma.adjuntos[0]) : [];
      mensaje = await this.preparar(tenantId, id, delSii);
    } catch (e) {
      return this.fallo(tenantId, id, toma.intentos, enTerminos(e));
    }
    if (!mensaje) return;
    let rechazados: string[];
    try {
      ({ rechazados } = await this.correo.entregar(mensaje));
    } catch (e) {
      return this.fallo(tenantId, id, toma.intentos, e instanceof ErrorEntrega ? e : new ErrorEntrega(ENVIO_DUDOSO, 'dudoso', 'error'));
    }
    const nota = rechazados.length ? `No llegó a ${rechazados.join(', ')}: su servidor rechazó la dirección`.slice(0, 500) : null;
    await this.db.tx(tenantId, (q) => q(`UPDATE correos_enviados SET estado = 'enviado', enviado_en = now(), error = $2 WHERE id = $1 AND estado <> 'enviado'`, [id, nota]));
  }

  /** Cuenta el intento, si de verdad corresponde enviarlo ahora. */
  private async tomar(q: Q, id: string): Promise<null | { repetirEnSegundos: number } | { tipo: TipoCorreo; documento_id: string; adjuntos: string[]; intentos: number }> {
    const [c] = await q<Record<string, any>>(`SELECT *, entregando_en < now() - make_interval(mins => $2) AS cortado FROM correos_enviados WHERE id = $1 FOR UPDATE`, [id, MINUTOS_ENTREGA]);
    if (!c || c.estado !== 'pendiente') return null;
    if (c.entregando_en) {
      // Puede que otra instancia lo esté entregando en este momento.
      if (!c.cortado) return { repetirEnSegundos: MINUTOS_ENTREGA * 60 };
      await q(`UPDATE correos_enviados SET estado = 'fallido', error = $2 WHERE id = $1`, [id, ENVIO_DUDOSO]);
      return null;
    }
    if (c.tipo === 'aviso_cobranza' && c.automatico && !enHorarioDeAviso(new Date())) {
      const { hora } = await horarioDe(q);
      return { repetirEnSegundos: Math.max(60, Math.ceil((proximoEnvio(hora).getTime() - Date.now()) / 1000)) };
    }
    const [t] = await q<{ intentos: number }>(`UPDATE correos_enviados SET intentos = intentos + 1 WHERE id = $1 RETURNING intentos`, [id]);
    return { tipo: c.tipo, documento_id: c.documento_id, adjuntos: c.adjuntos, intentos: Number(t.intentos) };
  }

  private async pdfTributario(tenantId: string, documentoId: string, nombre: string): Promise<Adjunto[]> {
    const { impedimento } = await this.db.tx(tenantId, (q) => datosTributario(q, tenantId, documentoId));
    if (impedimento) throw new ErrorEntrega(impedimento, 'definitivo', 'impedido');
    const { pdf } = await this.facturacion.pdfDe(tenantId, documentoId, 'carta');
    return [{ nombre, tipo: 'application/pdf', contenido: Buffer.from(pdf) }];
  }

  /** Arma el correo con los datos de este momento y lo marca como «entregándose», todo junto. Null si ya no corresponde enviarlo. */
  private preparar(tenantId: string, id: string, delSii: Adjunto[]): Promise<CorreoEmpresa | null> {
    return this.db.tx(tenantId, async (q) => {
      const [c] = await q<Record<string, any>>(`SELECT *, desde::text AS desde_texto, hasta::text AS hasta_texto FROM correos_enviados WHERE id = $1 FOR UPDATE`, [id]);
      if (!c || c.estado !== 'pendiente' || c.entregando_en) return null;
      let { asunto, mensaje } = c as { asunto: string; mensaje: string };
      let html = textoAHtml(mensaje);
      const adjuntos = [...delSii];
      const adjuntar = async (tipo: Exclude<TipoPlantilla, 'documento'>, documentoId: string, rango?: { desde: string; hasta: string }, proveedorId?: string) => {
        const { hoja, nombre } = await this.pdf.hoja(q, tenantId, tipo, documentoId, rango, proveedorId);
        adjuntos.push({ nombre, tipo: 'application/pdf', contenido: await generarHoja(hoja) });
      };
      if (c.tipo === 'aviso_cobranza') {
        const r = await revisarAviso(q, tenantId, id);
        if ('motivo' in r) {
          // Con los intentos en cero: no falló, ya no correspondía.
          await q(`UPDATE correos_enviados SET estado = 'fallido', intentos = 0, error = $2 WHERE id = $1`, [id, r.motivo]);
          return null;
        }
        ({ asunto, mensaje, html } = r);
        await adjuntar('estado_cuenta', c.cliente_id);
      } else if (c.tipo === 'estado_cuenta') await adjuntar('estado_cuenta', c.documento_id, { desde: c.desde_texto, hasta: c.hasta_texto });
      else if (c.tipo === 'cotizacion' || c.tipo === 'orden_compra') await adjuntar(c.tipo, c.documento_id);
      else if (c.tipo === 'solicitud_cotizacion') await adjuntar(c.tipo, c.documento_id, undefined, c.proveedor_id);
      const marca = await marcaDe(q);
      const empresa = await nombreEmpresa(q, tenantId);
      await q(`UPDATE correos_enviados SET entregando_en = now(), asunto = $2, mensaje = $3, adjuntos = $4 WHERE id = $1`, [id, asunto, mensaje, adjuntos.map((a) => a.nombre)]);
      return {
        id, empresa: enUnaLinea(empresa), responderA: marca.correoRespuesta, para: c.para, cc: c.cc, asunto, texto: mensaje, html: paginaHtml(html, empresa, contactoDe(marca)), adjuntos, automatico: c.automatico,
      };
    });
  }

  /** Anota por qué no salió. Lo temporal se intenta otra vez, cada vez más tarde; lo demás queda fallido. */
  private async fallo(tenantId: string, id: string, intentos: number, e: ErrorEntrega): Promise<void | { repetirEnSegundos: number }> {
    const sigue = e.tipo === 'temporal' && intentos < MAX_INTENTOS;
    await this.db.tx(tenantId, (q) =>
      q(`UPDATE correos_enviados SET estado = CASE WHEN $3 THEN 'pendiente' ELSE 'fallido' END, error = $2, entregando_en = NULL WHERE id = $1 AND estado = 'pendiente'`, [id, e.message.slice(0, 500), sigue]),
    );
    this.log.warn(`El correo ${id} no salió en el intento ${intentos} (${e.codigo})`);
    return sigue ? { repetirEnSegundos: ESPERAS[Math.min(intentos, ESPERAS.length) - 1] } : undefined;
  }
}

const sinRepetir = (direcciones: string[], excluir: string[] = []) => {
  const vistas = new Set(excluir.map((d) => d.toLowerCase()));
  return direcciones.filter((d) => !vistas.has(d.toLowerCase()) && vistas.add(d.toLowerCase()));
};

/** Un problema al armar el correo, antes de entregarlo. Que el documento no exista no se arregla con esperar. */
function enTerminos(e: unknown): ErrorEntrega {
  if (e instanceof ErrorEntrega) return e;
  if (e instanceof HttpException) return new ErrorEntrega(e.message, e.getStatus() === 404 ? 'definitivo' : 'temporal', `http ${e.getStatus()}`);
  return new ErrorEntrega('No se pudo preparar el correo por un error interno', 'temporal', e instanceof Error ? e.message.slice(0, 200) : 'error');
}
