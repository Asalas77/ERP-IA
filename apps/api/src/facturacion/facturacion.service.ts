import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AdicionalVenta, normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { ApiSiiCliente, DocumentoApiSii, ErrorApiSii, ItemEstadoApiSii } from './api-sii.cliente';
import {
  AduanaVenta, cuerpoExportacion, cuerpoGuia, cuerpoNotaCredito, cuerpoNotaDebito, cuerpoVenta, LineaDocumento, Receptor, ReferenciaDocumento, Transporte,
} from './mapeo';
import { MONEDAS_EXPORTACION } from '../exportacion/tablas-aduana';
import { cifrar, descifrar } from './secretos';
import { tasaIva } from '../impuestos/parametros';
import { encolarFacturaEmitida } from '../correo/automatico';
import { anotarEvento } from '../integracion/anotar';

export const DatosTributariosSchema = z.object({
  direccion: z.string().trim().min(3).max(70),
  comuna: z.string().trim().min(2).max(20),
  ciudad: z.string().trim().min(2).max(20),
  actecos: z.array(z.number().int().min(1).max(999999)).min(1).max(6),
  correoIntercambio: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  resolucionNumero: z.number().int().min(0).nullish().transform((v) => v ?? null),
  resolucionFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').nullish().transform((v) => v || null),
});
export const CertificadoSchema = z.object({
  archivoBase64: z.string().min(10).max(200_000),
  password: z.string().min(1).max(200),
});
/** El CAF viaja como archivo (sus bytes exactos): es un XML firmado por el SII y no debe recodificarse. */
export const CafSchema = z.object({ archivoBase64: z.string().min(50).max(200_000) });

/** Permisos de la key de cada empresa en API_SII: lo justo para operar, sin administrar otras empresas. */
const PERMISOS_KEY_EMPRESA = [
  'empresas.leer', 'empresas.editar', 'certificados.gestionar', 'cafs.gestionar', 'folios.leer',
  'documentos.emitir', 'documentos.leer', 'envios.crear', 'envios.leer',
  // Documentos de proveedores (hito C1): leerlos, aceptarlos o reclamarlos y dar el acuse de recibo.
  'recepcion.leer', 'recepcion.responder',
  // Libros electrónicos de compras y ventas (hito C4).
  'libros.generar', 'libros.leer',
];
const ESTADOS_EN_CURSO = ['emitido', 'encolado', 'enviado'];
const ESTADOS_ACEPTADOS = ['aceptado', 'aceptado_con_reparos'];
/** Documentos por consulta de estados a API_SII. */
const CONSULTA_ESTADOS_LOTE = 200;
/** Documentos por emitir que el seguimiento vuelve a encolar en cada vuelta. */
const REENCOLAR_LOTE = 20;
/** Desde este intento fallido el seguimiento deja de contar y se repite cada hora. */
const INTENTOS_SEGUIMIENTO = 10;

interface FilaTenant {
  id: string;
  rut: number;
  dv: string;
  razon_social: string;
  giro: string | null;
  direccion: string | null;
  comuna: string | null;
  ciudad: string | null;
  actecos: number[];
  correo_intercambio: string | null;
  resolucion_numero: number | null;
  resolucion_fecha: Date | string | null;
  ambiente_sii: string;
  api_sii_key_cifrada: string | null;
  facturacion_activa: boolean;
  rut_verificado_en: Date | null;
  api_sii_creada: boolean;
}

const fechaIso = (f: Date | string | null) => (f === null ? null : f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));

const RUT_DE_OTRA = 'El RUT de tu empresa está verificado para otra cuenta. Si es un error, pide a quien administra ERP-IA que lo revise';

@Injectable()
export class FacturacionService {
  private readonly log = new Logger('Facturacion');

  constructor(
    private readonly db: DbService,
    private readonly apiSii: ApiSiiCliente,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno('dte.emitir', async ({ tenantId, payload }) => {
      await this.emitir(tenantId, payload.documentoId);
    });
    worker.registrarExterno('dte.seguimiento', async ({ tenantId, intento }) => {
      try {
        return await this.seguimiento(tenantId);
      } catch (e) {
        // Se vigila mientras la empresa facture: si se agotaran los intentos, sus documentos quedarían sin estado hasta la próxima venta.
        if (intento < INTENTOS_SEGUIMIENTO || !(await this.db.tx(tenantId, (q) => this.activa(q, tenantId)))) throw e;
        this.log.warn(`El seguimiento de documentos sigue fallando: ${e instanceof Error ? e.message : String(e)}. Se intentará cada hora`);
        return { repetirEnSegundos: 3600 };
      }
    });
  }

  // ---------- Configuración de la empresa ----------

  async estado(s: Sesion) {
    const t = await this.tenant(s.tenantId);
    let folios: unknown = null;
    let errorFolios: string | null = null;
    if (t.facturacion_activa) {
      try {
        folios = await this.folios(s);
      } catch (e) {
        errorFolios = (e as Error).message;
      }
    }
    return {
      activa: t.facturacion_activa,
      rutVerificacion: t.rut_verificado_en ? 'verificado' : (await this.rutDeOtra(t)) ? 'de_otra' : 'pendiente',
      ambienteSii: t.ambiente_sii,
      emisor: {
        rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), razonSocial: t.razon_social, giro: t.giro, direccion: t.direccion, comuna: t.comuna,
        ciudad: t.ciudad, actecos: t.actecos, correoIntercambio: t.correo_intercambio, resolucionNumero: t.resolucion_numero, resolucionFecha: fechaIso(t.resolucion_fecha),
      },
      folios,
      errorFolios,
    };
  }

  guardarDatos(s: Sesion, d: z.infer<typeof DatosTributariosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `UPDATE tenants SET direccion = $2, comuna = $3, ciudad = $4, actecos = $5, correo_intercambio = $6, resolucion_numero = $7, resolucion_fecha = $8 WHERE id = $1`,
        [s.tenantId, d.direccion, d.comuna, d.ciudad, d.actecos, d.correoIntercambio, d.resolucionNumero, d.resolucionFecha],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'editar_datos_tributarios', cambios: d, ip: s.ip });
      return { ok: true };
    });
  }

  /**
   * Crea (o actualiza) la empresa en API_SII con la key de plataforma y obtiene una key limitada a su RUT, que se
   * guarda cifrada. Desde aquí la empresa emite con su propia key.
   *
   * Si la empresa ya existía en API_SII y no la creó esta cuenta, puede tener el certificado y los folios de su verdadero
   * dueño: solo se entrega una key con el RUT verificado.
   */
  async conectar(s: Sesion) {
    const t = await this.tenant(s.tenantId);
    const faltan = [
      !t.giro && 'giro',
      !t.direccion && 'dirección',
      !t.comuna && 'comuna',
      !t.ciudad && 'ciudad',
      !t.actecos.length && 'actividad económica',
    ].filter(Boolean);
    if (faltan.length) throw new BadRequestException(`Completa los datos tributarios: falta ${faltan.join(', ')}`);
    const rut = normalizarRut({ cuerpo: t.rut, dv: t.dv });
    if (await this.rutDeOtra(t)) throw new ConflictException(RUT_DE_OTRA);
    const datos = {
      razonSocial: t.razon_social, giro: t.giro!.slice(0, 80), actecos: t.actecos, direccion: t.direccion!, comuna: t.comuna!, ciudad: t.ciudad!,
      ...(t.correo_intercambio ? { correoIntercambio: t.correo_intercambio } : {}),
      ...(t.resolucion_numero !== null ? { nroResolucionSii: t.resolucion_numero } : {}),
      ...(t.resolucion_fecha ? { fechaResolucionSii: fechaIso(t.resolucion_fecha) } : {}),
      ambienteSii: t.ambiente_sii,
    };
    if (!process.env.API_SII_URL || !process.env.API_SII_PLATAFORMA_KEY) {
      throw new ServiceUnavailableException('Esta instalación todavía no tiene facturación electrónica: avisa a quien la administra');
    }
    const plataforma = this.apiSii.keyPlataforma;
    try {
      await this.apiSii.pedir('POST', '/empresas', { key: plataforma, cuerpo: { rut, ...datos } });
      await this.db.tx(s.tenantId, (q) => q(`UPDATE tenants SET api_sii_creada = true WHERE id = $1`, [s.tenantId]));
    } catch (e) {
      if (!(e instanceof ErrorApiSii) || e.estado !== 409) throw this.traducir(e);
      if (!t.api_sii_creada && !t.rut_verificado_en) {
        throw new ConflictException('Esa empresa ya está en API_SII y tu RUT aún no está verificado. Pide a quien administra ERP-IA que lo verifique');
      }
      await this.apiSii.pedir('PATCH', `/empresas/${rut}`, { key: plataforma, cuerpo: datos }).catch((err) => {
        throw this.traducir(err);
      });
    }
    const { clave } = await this.apiSii
      .pedir<{ clave: string }>('POST', '/api-keys', {
        key: plataforma,
        cuerpo: { nombre: `ERP-IA ${rut}`, permisos: PERMISOS_KEY_EMPRESA, empresas: [rut] },
      })
      .catch((e) => {
        throw this.traducir(e);
      });
    await this.db.tx(s.tenantId, async (q) => {
      // Se revisa de nuevo: el RUT pudo verificarse para otra empresa mientras respondía API_SII.
      const [conectada] = await q(
        `UPDATE tenants t SET api_sii_key_cifrada = $2, facturacion_activa = true
          WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM tenants o WHERE o.rut = t.rut AND o.id <> t.id AND o.rut_verificado_en IS NOT NULL) RETURNING id`,
        [s.tenantId, cifrar(clave, s.tenantId)],
      );
      if (!conectada) throw new ConflictException(RUT_DE_OTRA);
      // Sin conexión la caja todavía no puede entregar una boleta con folio: desde ahora solo vende en línea.
      await q(`UPDATE cajas SET sin_conexion = false WHERE sin_conexion`);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'conectar_facturacion', cambios: { rut }, ip: s.ip });
    });
    return { ok: true };
  }

  async subirCertificado(s: Sesion, d: z.infer<typeof CertificadoSchema>) {
    const { key, rut } = await this.credencial(s.tenantId);
    const formulario = new FormData();
    formulario.append('archivo', new Blob([Buffer.from(d.archivoBase64, 'base64')]), 'certificado.pfx');
    formulario.append('password', d.password);
    const r = await this.apiSii.pedir<{ nombreFirmante: string; validoHasta: string }>('POST', `/empresas/${rut}/certificados`, { key, formulario }).catch((e) => {
      throw this.traducir(e);
    });
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'subir_certificado', cambios: { firmante: r.nombreFirmante, validoHasta: r.validoHasta }, ip: s.ip }),
    );
    return r;
  }

  async subirCaf(s: Sesion, d: z.infer<typeof CafSchema>) {
    const { key, rut } = await this.credencial(s.tenantId);
    const formulario = new FormData();
    formulario.append('archivo', new Blob([Buffer.from(d.archivoBase64, 'base64')], { type: 'application/xml' }), 'caf.xml');
    const r = await this.apiSii.pedir<{ tipoDte: number; folioDesde: number; folioHasta: number }>('POST', `/empresas/${rut}/cafs`, { key, formulario }).catch((e) => {
      throw this.traducir(e);
    });
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'subir_caf', cambios: r, ip: s.ip }),
    );
    return r;
  }

  async folios(s: Sesion) {
    const { key, rut } = await this.credencial(s.tenantId);
    const r = await this.apiSii.pedir<{ datos: unknown[] }>('GET', `/empresas/${rut}/folios`, { key }).catch((e) => {
      throw this.traducir(e);
    });
    return r.datos;
  }

  // ---------- Documentos ----------

  /** ¿La empresa emite documentos tributarios? Se consulta dentro de la transacción de la venta. */
  async activa(q: Q, tenantId: string): Promise<boolean> {
    const [t] = await q<{ facturacion_activa: boolean }>(`SELECT facturacion_activa FROM tenants WHERE id = $1`, [tenantId]);
    return Boolean(t?.facturacion_activa);
  }

  /**
   * Deja un documento "por emitir" dentro de la transacción de la venta, devolución o despacho, con su trabajo de respaldo
   * (patrón outbox): si la emisión inmediata falla o la API se cae, la cola lo emite después.
   */
  async prepararDocumento(q: Q, tenantId: string, d: { ventaId?: string; devolucionId?: string; despachoId?: string; tipoDte: number; total: number; referenciaId?: string }) {
    const [doc] = await q<{ id: string }>(
      `INSERT INTO documentos (tenant_id, venta_id, devolucion_id, despacho_id, tipo_dte, monto_total, documento_referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [tenantId, d.ventaId ?? null, d.devolucionId ?? null, d.despachoId ?? null, d.tipoDte, d.total, d.referenciaId ?? null],
    );
    await this.trabajos.encolar(q, tenantId, { tipo: 'dte.emitir', payload: { documentoId: doc.id }, ejecutarEn: new Date(Date.now() + 30_000), claveUnica: `emitir:${doc.id}`, maxIntentos: 10 });
    await this.trabajos.encolar(q, tenantId, { tipo: 'dte.seguimiento', ejecutarEn: new Date(Date.now() + 60_000), claveUnica: 'seguimiento', maxIntentos: 20 });
    return doc.id;
  }

  /** Emite en API_SII un documento "por emitir". Es idempotente: reintentar nunca consume otro folio. */
  async emitir(tenantId: string, documentoId: string) {
    const preparado = await this.db.tx(tenantId, async (q) => {
      const [doc] = await q<Record<string, any>>(`SELECT * FROM documentos WHERE id = $1`, [documentoId]);
      if (!doc) throw new NotFoundException('El documento no existe');
      if (doc.estado !== 'por_emitir') return null;
      // Hito C7.2: una factura de exportación anulada antes de emitirse no se emite.
      if (Number(doc.tipo_dte) === 110) {
        const [v] = await q<{ estado: string }>(`SELECT estado FROM ventas WHERE id = $1`, [doc.venta_id]);
        if (v?.estado === 'anulada') return null;
      }
      const t = await this.tenantEn(q, tenantId);
      if (!t.facturacion_activa || !t.api_sii_key_cifrada) throw new ConflictException('La facturación electrónica no está conectada');
      return { rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), key: descifrar(t.api_sii_key_cifrada, tenantId), cuerpo: await this.cuerpo(q, doc) };
    });
    if (!preparado) return this.documento(tenantId, documentoId);
    try {
      const r = await this.apiSii.pedir<DocumentoApiSii>('POST', `/empresas/${preparado.rut}/documentos`, {
        key: preparado.key,
        cuerpo: preparado.cuerpo,
        idempotencia: `erpia:${tenantId}:${documentoId}`,
      });
      // Una guía que se anuló mientras se emitía ya gastó su folio: se guarda igual, porque va en el libro de guías.
      await this.db.tx(tenantId, async (q) => {
        const [emitido] = await q(
          `UPDATE documentos SET folio = $2, api_sii_id = $3, estado = $4, fecha_emision = $5, estado_sii = $6, glosa_sii = $7,
                  intentos = intentos + 1, ultimo_error = NULL, actualizado_en = now()
            WHERE id = $1 AND (estado = 'por_emitir' OR (estado = 'anulado' AND folio IS NULL)) RETURNING id`,
          [documentoId, r.folio, r.id, r.estado, r.fechaEmision, r.estadoSii, r.glosaSii],
        );
        if (!emitido) return;
        anotarEvento(q, 'documento.emitido', documentoId);
        await encolarFacturaEmitida(q, this.trabajos, tenantId, documentoId);
      });
    } catch (e) {
      await this.db.tx(tenantId, (q) =>
        q(`UPDATE documentos SET intentos = intentos + 1, ultimo_error = $2, actualizado_en = now() WHERE id = $1`, [documentoId, (e as Error).message.slice(0, 1000)]),
      );
      throw e;
    }
    return this.documento(tenantId, documentoId);
  }

  /** Reintento manual desde la pantalla de documentos: los errores de API_SII llegan con su mensaje. */
  async reintentar(s: Sesion, documentoId: string) {
    try {
      return await this.emitir(s.tenantId, documentoId);
    } catch (e) {
      throw this.traducir(e);
    }
  }

  /** Intenta emitir de inmediato (en el cobro). Si falla, el documento queda por emitir y la cola lo reintenta. */
  async emitirSiSePuede(tenantId: string, documentoId: string) {
    try {
      return await this.emitir(tenantId, documentoId);
    } catch (e) {
      this.log.warn(`Documento ${documentoId} quedó por emitir: ${(e as Error).message}`);
      return this.documento(tenantId, documentoId);
    }
  }

  /**
   * Envía al SII lo emitido (API_SII arma sobres de 50 boletas) y actualiza los estados. Se repite cada 2 minutos
   * mientras haya documentos sin estado final. Consulta hasta 200 por vuelta, los menos recientemente consultados
   * primero, para que con más de 200 en curso todos se vayan consultando. También vuelve a encolar la emisión de los
   * documentos por emitir que se quedaron sin trabajo (agotaron sus intentos), de a pocos.
   */
  async seguimiento(tenantId: string): Promise<void | { repetirEnSegundos: number }> {
    const { key, rut } = await this.credencial(tenantId);
    await this.reencolarPorEmitir(tenantId);
    const tipos = await this.db.tx(tenantId, (q) =>
      q<{ tipo_dte: number }>(`SELECT DISTINCT tipo_dte FROM documentos WHERE estado IN ('emitido', 'encolado')`),
    );
    for (const { tipo_dte } of tipos) {
      await this.apiSii.pedir('POST', `/empresas/${rut}/envios`, { key, cuerpo: { tipo: tipo_dte, pendientes: true } }).catch((e: Error) => {
        this.log.warn(`Envío de tipo ${tipo_dte} falló: ${e.message}`);
      });
    }
    const enCurso = await this.db.tx(tenantId, (q) =>
      q<{ id: string; api_sii_id: string }>(
        `SELECT id, api_sii_id FROM documentos WHERE estado = ANY($1::text[]) AND api_sii_id IS NOT NULL
          ORDER BY consultado_en NULLS FIRST, creado_en LIMIT $2`,
        [ESTADOS_EN_CURSO, CONSULTA_ESTADOS_LOTE],
      ),
    );
    if (enCurso.length) {
      const r = await this.apiSii.pedir<{ resultados: ItemEstadoApiSii[] }>('POST', `/empresas/${rut}/documentos/consultar-estados`, {
        key,
        cuerpo: { documentoIds: enCurso.map((d) => d.api_sii_id) },
      });
      const cambios = r.resultados
        .filter((x) => x.ok && x.estado)
        .map((x) => ({ api_sii_id: x.documentoId, estado: x.estado, estado_sii: x.estadoSii ?? null, glosa_sii: x.glosaSii ?? null }));
      // Una sola sentencia: marca como consultados todos los del lote y aplica los estados que llegaron.
      await this.db.tx(tenantId, async (q) => {
        const consultados = await q<{ id: string; cambio: boolean }>(
          `UPDATE documentos d SET
              consultado_en = now(),
              estado = COALESCE(l.c_estado, d.estado),
              estado_sii = CASE WHEN l.c_id IS NULL THEN d.estado_sii ELSE l.c_estado_sii END,
              glosa_sii = CASE WHEN l.c_id IS NULL THEN d.glosa_sii ELSE l.c_glosa_sii END,
              actualizado_en = CASE
                WHEN l.c_id IS NOT NULL AND (d.estado, d.estado_sii, d.glosa_sii) IS DISTINCT FROM (l.c_estado, l.c_estado_sii, l.c_glosa_sii)
                THEN now() ELSE d.actualizado_en END
             FROM (SELECT x.id, x.estado AS a_estado, x.estado_sii AS a_estado_sii, c.api_sii_id AS c_id, c.estado AS c_estado, c.estado_sii AS c_estado_sii, c.glosa_sii AS c_glosa_sii
                     FROM documentos x
                     LEFT JOIN jsonb_to_recordset($2::jsonb) AS c(api_sii_id uuid, estado text, estado_sii text, glosa_sii text)
                       ON c.api_sii_id = x.api_sii_id
                    WHERE x.id = ANY($1::uuid[])) AS l
            WHERE d.id = l.id
            RETURNING d.id, (d.estado, d.estado_sii) IS DISTINCT FROM (l.a_estado, l.a_estado_sii) AS cambio`,
          [enCurso.map((d) => d.id), JSON.stringify(cambios)],
        );
        for (const d of consultados) if (d.cambio) anotarEvento(q, 'documento.estado', d.id);
      });
      if (cambios.some((c) => ESTADOS_ACEPTADOS.includes(c.estado!))) await this.verificarPorSii(tenantId);
    }
    const [{ pendientes }] = await this.db.tx(tenantId, (q) =>
      q<{ pendientes: number }>(`SELECT count(*)::int AS pendientes FROM documentos WHERE estado = ANY($1::text[]) OR estado = 'por_emitir'`, [ESTADOS_EN_CURSO]),
    );
    return pendientes > 0 ? { repetirEnSegundos: 120 } : undefined;
  }

  /**
   * Documentos por emitir sin un trabajo de emisión pendiente (agotaron sus intentos o se perdió el trabajo): se
   * vuelven a encolar, hasta REENCOLAR_LOTE por vuelta y solo si no se intentaron en los últimos 30 minutos, para no
   * martillar a API_SII. Devuelve cuántos encoló.
   */
  async reencolarPorEmitir(tenantId: string): Promise<number> {
    return this.db.tx(tenantId, async (q) => {
      const docs = await q<{ id: string }>(
        `SELECT d.id FROM documentos d
          WHERE d.estado = 'por_emitir' AND d.creado_en < now() - interval '10 minutes' AND d.actualizado_en < now() - interval '30 minutes'
            AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id = $1 AND j.clave_unica = 'emitir:' || d.id::text AND j.estado IN ('pendiente', 'en_curso'))
          ORDER BY d.actualizado_en LIMIT $2`,
        [tenantId, REENCOLAR_LOTE],
      );
      let n = 0;
      for (const [i, d] of docs.entries()) {
        // Escalonados cada 5 segundos.
        const id = await this.trabajos.encolar(q, tenantId, {
          tipo: 'dte.emitir', payload: { documentoId: d.id }, ejecutarEn: new Date(Date.now() + i * 5_000), claveUnica: `emitir:${d.id}`, maxIntentos: 10,
        });
        if (id) n++;
      }
      if (n) this.log.log(`Se volvió a encolar la emisión de ${n} documento(s) por emitir de la empresa ${tenantId}`);
      return n;
    });
  }

  pdf(s: Sesion, documentoId: string, formato?: 'carta' | 'termica80') {
    return this.pdfDe(s.tenantId, documentoId, formato);
  }

  /** El PDF que entrega API_SII. Lo pide también el envío por correo, que corre sin sesión. */
  async pdfDe(tenantId: string, documentoId: string, formato?: 'carta' | 'termica80') {
    const doc = await this.documento(tenantId, documentoId);
    if (!doc.apiSiiId) throw new ConflictException('El documento todavía no tiene folio');
    const { key } = await this.credencial(tenantId);
    const formatoFinal = formato ?? (doc.tipoDte === 39 || doc.tipoDte === 41 ? 'termica80' : 'carta');
    const pdf = await this.apiSii
      .pedir<Buffer>('GET', `/documentos/${doc.apiSiiId}/pdf`, { key, binario: true, consulta: { formato: formatoFinal } })
      .catch((e) => {
        throw this.traducir(e);
      });
    return { pdf, nombre: `${doc.tipoDte}-${doc.folio}.pdf` };
  }

  async documento(tenantId: string, id: string) {
    const [d] = await this.db.tx(tenantId, (q) =>
      q<Record<string, any>>(
        `SELECT d.*, v.numero AS venta_numero, de.numero AS despacho_numero, de.estado AS despacho_estado
           FROM documentos d LEFT JOIN ventas v ON v.id = d.venta_id LEFT JOIN despachos de ON de.id = d.despacho_id WHERE d.id = $1`,
        [id],
      ),
    );
    if (!d) throw new NotFoundException('El documento no existe');
    return aDocumento(d);
  }

  listar(s: Sesion, filtro: { estado?: string; tipoDte?: number; limite: number; desde: number }) {
    return this.db.tx(s.tenantId, async (q) => {
      const condicion = `($1::text IS NULL OR d.estado = $1) AND ($2::int IS NULL OR d.tipo_dte = $2)`;
      const params = [filtro.estado ?? null, filtro.tipoDte ?? null];
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM documentos d WHERE ${condicion}`, params);
      const filas = await q<Record<string, any>>(
        `SELECT d.*, v.numero AS venta_numero, de.numero AS despacho_numero, de.estado AS despacho_estado, COALESCE(c.razon_social, pv.razon_social) AS cliente
           FROM documentos d
           LEFT JOIN ventas v ON v.id = d.venta_id
           LEFT JOIN devoluciones dv ON dv.id = d.devolucion_id
           LEFT JOIN despachos de ON de.id = d.despacho_id
           LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id)
           LEFT JOIN devoluciones_proveedor dp ON dp.id = de.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
          WHERE ${condicion}
          ORDER BY d.creado_en DESC LIMIT $3 OFFSET $4`,
        [...params, filtro.limite, filtro.desde],
      );
      return { datos: filas.map((f) => ({ ...aDocumento(f), cliente: f.cliente })), total };
    });
  }

  /** Documentos que necesitan atención: sin folio hace más de 10 minutos y rechazados por el SII. */
  async alertas(s: Sesion) {
    const [r] = await this.db.tx(s.tenantId, (q) =>
      q<{ por_emitir: number; rechazados: number }>(
        `SELECT count(*) FILTER (WHERE estado = 'por_emitir' AND creado_en < now() - interval '10 minutes')::int AS por_emitir,
                count(*) FILTER (WHERE estado = 'rechazado' AND creado_en > now() - interval '30 days')::int AS rechazados
           FROM documentos`,
      ),
    );
    return { porEmitir: r.por_emitir, rechazados: r.rechazados };
  }

  // ---------- Internos ----------

  private async cuerpo(q: Q, doc: Record<string, any>) {
    if (doc.despacho_id) return this.cuerpoDespacho(q, doc);
    if (doc.venta_id && Number(doc.tipo_dte) === 56) {
      const [v] = await q<Record<string, any>>(`SELECT * FROM ventas WHERE id = $1`, [doc.venta_id]);
      const [ref] = await q<Record<string, any>>(`SELECT tipo_dte, folio, fecha_emision FROM documentos WHERE id = $1`, [doc.documento_referencia_id]);
      if (!ref?.folio) throw new ConflictException('La factura de referencia todavía no tiene folio');
      return cuerpoNotaDebito({
        ventaId: v.id, numero: Number(v.numero), neto: Number(v.neto), glosa: 'Intereses por mora', receptor: await this.receptor(q, v.cliente_id),
        referencia: { tipoDte: Number(ref.tipo_dte), folio: Number(ref.folio), fecha: fechaIso(ref.fecha_emision)! },
      });
    }
    if (doc.venta_id && Number(doc.tipo_dte) === 110) {
      // Hito C7.2: factura de exportación, en la moneda de la venta.
      const [v] = await q<Record<string, any>>(`SELECT * FROM ventas WHERE id = $1`, [doc.venta_id]);
      const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1`, [v.cliente_id]);
      const lineas = await q<Record<string, any>>(
        `SELECT l.*, p.sku, p.unidad FROM venta_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.venta_id = $1 ORDER BY l.linea`,
        [doc.venta_id],
      );
      return cuerpoExportacion({
        id: v.id, numero: Number(v.numero), glosaMoneda: MONEDAS_EXPORTACION[v.moneda as 'USD' | 'EUR'].glosa, tipoCambio: Number(v.tipo_cambio),
        lineas: lineas.map((l) => ({ descripcion: l.descripcion, sku: l.sku, unidad: l.unidad, cantidad: Number(l.cantidad), precioUnitarioOrigen: Number(l.precio_unitario_origen), series: l.series })),
        receptor: { razonSocial: c.razon_social, direccion: c.direccion, ciudad: c.ciudad, email: c.email, pais: Number(c.pais), identificadorFiscal: c.identificador_fiscal },
        aduana: v.aduana as AduanaVenta,
      });
    }
    if (doc.venta_id) {
      const [v] = await q<Record<string, any>>(`SELECT *, (creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha FROM ventas WHERE id = $1`, [doc.venta_id]);
      const lineas = await this.lineasVenta(q, doc.venta_id);
      const receptor = v.cliente_id ? await this.receptor(q, v.cliente_id) : null;
      const vencimiento = v.condicion === 'credito' ? fechaIso(v.vencimiento) : null;
      const base = { id: v.id, numero: Number(v.numero), tipo: doc.tipo_dte, lineas, receptor, fechaEmision: v.fecha as string, tasaIva: await tasaIva(q, v.fecha), adicionales: v.detalle_adicional as AdicionalVenta[] };
      if (v.canal !== 'empresa') return cuerpoVenta({ ...base, vencimiento });
      // Hito M3: si no vence más tarde que su fecha, va como contado.
      return cuerpoVenta({
        ...base, vencimiento: vencimiento && vencimiento > v.fecha ? vencimiento : null, referencias: await this.referenciasVenta(q, v.id),
      });
    }
    const [dev] = await q<Record<string, any>>(`SELECT * FROM devoluciones WHERE id = $1`, [doc.devolucion_id]);
    const [ref] = await q<Record<string, any>>(`SELECT tipo_dte, folio, fecha_emision FROM documentos WHERE id = $1`, [doc.documento_referencia_id]);
    if (!ref?.folio) throw new ConflictException('El documento original todavía no tiene folio');
    const vendidas = await this.lineasVenta(q, dev.venta_id);
    const devueltas = await q<{ linea: number; cantidad: string; descuento_promocion: string }>(
      `SELECT linea, cantidad, descuento_promocion FROM devolucion_lineas WHERE devolucion_id = $1 ORDER BY linea`,
      [dev.id],
    );
    const [{ fecha }] = await q<{ fecha: string }>(`SELECT (creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha FROM ventas WHERE id = $1`, [dev.venta_id]);
    return cuerpoNotaCredito({
      tasaIva: await tasaIva(q, fecha),
      devolucionId: dev.id,
      lineas: devueltas.map((d) => ({ ...vendidas[d.linea - 1], series: undefined, cantidad: Number(d.cantidad), descuentoMonto: Number(d.descuento_promocion) })),
      receptor: await this.receptor(q, dev.cliente_id),
      referencia: { tipoDte: ref.tipo_dte, folio: ref.folio, fecha: fechaIso(ref.fecha_emision)! },
      codigoReferencia: dev.codigo_referencia,
      motivo: dev.motivo,
      adicionales: dev.detalle_adicional,
    });
  }

  /** Guía de despacho (hito M3): de venta, con los precios del pedido; de traslado entre sucursales, a nombre de la empresa; o de devolución, a nombre del proveedor. */
  private async cuerpoDespacho(q: Q, doc: Record<string, any>) {
    const [d] = await q<Record<string, any>>(
      `SELECT d.*, d.fecha::text AS fecha, s.direccion AS origen_direccion, s.comuna AS origen_comuna
         FROM despachos d JOIN sucursales s ON s.id = d.sucursal_id WHERE d.id = $1`,
      [doc.despacho_id],
    );
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, p.sku, p.unidad FROM despacho_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.despacho_id = $1 ORDER BY l.linea`,
      [d.id],
    );
    const t = await this.tenantEn(q, doc.tenant_id);
    const [dev] = d.devolucion_proveedor_id
      ? await q<Record<string, any>>(
          `SELECT dp.motivo, p.rut, p.dv, p.razon_social, p.giro, p.direccion, p.comuna, p.email, c.tipo_dte, c.folio, c.fecha_emision::text AS fecha_compra
             FROM devoluciones_proveedor dp JOIN proveedores p ON p.id = dp.proveedor_id LEFT JOIN compras c ON c.id = dp.compra_id WHERE dp.id = $1`,
          [d.devolucion_proveedor_id],
        )
      : [];
    // La factura del proveedor de donde viene la mercadería, si es electrónica.
    const facturaProveedor: ReferenciaDocumento[] = dev?.folio && [33, 34].includes(Number(dev.tipo_dte))
      ? [{ tipo: Number(dev.tipo_dte) as 33 | 34, folio: Number(dev.folio), fecha: dev.fecha_compra, rutEmisor: normalizarRut({ cuerpo: Number(dev.rut), dv: dev.dv }) }]
      : [];
    return cuerpoGuia({
      motivoDevolucion: dev?.motivo,
      tasaIva: await tasaIva(q, d.fecha),
      id: d.id, numero: Number(d.numero), tipo: d.tipo, fecha: d.fecha, lineas: lineas.map(aLinea),
      receptor: d.cliente_id
        ? await this.receptor(q, d.cliente_id)
        : dev
        ? { rut: Number(dev.rut), dv: dev.dv, razonSocial: dev.razon_social, giro: dev.giro, direccion: dev.direccion, comuna: dev.comuna, ciudad: null, email: dev.email }
        : { rut: Number(t.rut), dv: t.dv, razonSocial: t.razon_social, giro: t.giro, direccion: t.direccion, comuna: t.comuna, ciudad: t.ciudad, email: null },
      origen: d.origen_direccion && d.origen_comuna ? { direccion: d.origen_direccion.slice(0, 70), comuna: d.origen_comuna.slice(0, 20) } : null,
      destino: { direccion: d.destino_direccion, comuna: d.destino_comuna, ciudad: d.destino_ciudad },
      transporte: d.transporte as Transporte,
      adicionales: d.detalle_adicional,
      referencias: [...facturaProveedor, ...(await this.ordenesDeCompra(q, d.pedido_id ? [d.pedido_id] : []))],
    });
  }

  /** Lo que referencia una factura a empresa: las guías que cobra y las órdenes de compra del cliente (hito M3). */
  private async referenciasVenta(q: Q, ventaId: string): Promise<ReferenciaDocumento[]> {
    const guias = await q<{ folio: string; fecha: string }>(
      `SELECT doc.folio, d.fecha::text AS fecha FROM despachos d JOIN documentos doc ON doc.despacho_id = d.id
        WHERE d.venta_id = $1 AND doc.folio IS NOT NULL ORDER BY doc.folio`,
      [ventaId],
    );
    const pedidos = await q<{ pedido_id: string }>(`SELECT DISTINCT pedido_id FROM venta_lineas WHERE venta_id = $1 AND pedido_id IS NOT NULL`, [ventaId]);
    return [...guias.map((g) => ({ tipo: 52 as const, folio: Number(g.folio), fecha: g.fecha })), ...(await this.ordenesDeCompra(q, pedidos.map((p) => p.pedido_id)))];
  }

  /** Órdenes de compra de los clientes de unos pedidos, sin repetir. Llevan la fecha del pedido: la de la orden no se pide. */
  private async ordenesDeCompra(q: Q, pedidoIds: string[]): Promise<ReferenciaDocumento[]> {
    if (!pedidoIds.length) return [];
    const filas = await q<{ orden: string; fecha: string }>(
      `SELECT orden_cliente AS orden, min((creado_en AT TIME ZONE 'America/Santiago')::date)::text AS fecha FROM pedidos
        WHERE id = ANY($1::uuid[]) AND orden_cliente IS NOT NULL GROUP BY orden_cliente ORDER BY orden_cliente`,
      [pedidoIds],
    );
    return filas.map((f) => ({ tipo: 801 as const, folio: f.orden, fecha: f.fecha }));
  }

  private async lineasVenta(q: Q, ventaId: string): Promise<LineaDocumento[]> {
    const filas = await q<Record<string, any>>(
      `SELECT l.*, p.sku, p.unidad FROM venta_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.venta_id = $1 ORDER BY l.linea`,
      [ventaId],
    );
    return filas.map(aLinea);
  }

  private async receptor(q: Q, clienteId: string): Promise<Receptor> {
    const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1`, [clienteId]);
    return { rut: c.rut, dv: c.dv, razonSocial: c.razon_social, giro: c.giro, direccion: c.direccion, comuna: c.comuna, ciudad: c.ciudad, email: c.email };
  }

  /** ¿Otra empresa ya demostró que ese RUT es suyo? */
  private async rutDeOtra(t: FilaTenant): Promise<boolean> {
    if (t.rut_verificado_en) return false;
    return (await this.db.query(`SELECT 1 FROM tenants WHERE rut = $1 AND rut_verificado_en IS NOT NULL`, [t.rut])).length > 0;
  }

  /** El SII aceptó un documento de la empresa: lo firmó alguien autorizado por ella, así que el RUT es suyo. */
  private async verificarPorSii(tenantId: string) {
    const [{ resultado }] = await this.db.tx(tenantId, (q) => q<{ resultado: string }>(`SELECT verificar_rut($1, 'sii') AS resultado`, [tenantId]));
    if (resultado === 'verificado') this.log.log(`RUT verificado por el SII: empresa ${tenantId}`);
    if (resultado === 'de_otra') this.log.warn(`El SII aceptó un documento de la empresa ${tenantId}, pero su RUT está verificado para otra`);
  }

  private async tenant(tenantId: string): Promise<FilaTenant> {
    return this.db.tx(tenantId, (q) => this.tenantEn(q, tenantId));
  }

  private async tenantEn(q: Q, tenantId: string): Promise<FilaTenant> {
    const [t] = await q<FilaTenant>(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
    if (!t) throw new NotFoundException('La empresa no existe');
    return t;
  }

  /** Key y RUT de la empresa en API_SII. Falla si la facturación no está conectada. */
  async credencial(tenantId: string) {
    const t = await this.tenant(tenantId);
    if (!t.facturacion_activa || !t.api_sii_key_cifrada) throw new ConflictException('Primero conecta la facturación electrónica');
    return { key: descifrar(t.api_sii_key_cifrada, tenantId), rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }) };
  }

  /** Los errores de API_SII llegan a la persona con su mensaje; los de red, como servicio no disponible. */
  traducir(e: unknown): Error {
    if (!(e instanceof ErrorApiSii)) return e as Error;
    if (e.estado === 0 || e.estado >= 500) return new ConflictException(`API_SII no está disponible: ${e.message}`);
    return new BadRequestException(`API_SII rechazó la operación: ${e.message}`);
  }
}

/** Fila de venta_lineas o de despacho_lineas (que no llevan descuento en pesos) con el sku y la unidad del producto. */
const aLinea = (l: Record<string, any>): LineaDocumento => ({
  descripcion: l.descripcion, sku: l.sku, unidad: l.unidad, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
  descuentoPorcentaje: Number(l.descuento_porcentaje), descuentoMonto: Number(l.descuento_promocion ?? 0), exento: l.exento, series: l.series,
});

function aDocumento(d: Record<string, any>) {
  return {
    id: d.id as string,
    tipoDte: Number(d.tipo_dte),
    folio: d.folio === null ? null : Number(d.folio),
    fechaEmision: fechaIso(d.fecha_emision),
    montoTotal: Number(d.monto_total),
    estado: d.estado as string,
    estadoSii: d.estado_sii as string | null,
    glosaSii: d.glosa_sii as string | null,
    apiSiiId: d.api_sii_id as string | null,
    ventaId: d.venta_id as string | null,
    ventaNumero: d.venta_numero === undefined || d.venta_numero === null ? null : Number(d.venta_numero),
    devolucionId: d.devolucion_id as string | null,
    /** Guía de despacho (hito M3). Una anulada conserva su folio y su estado en el SII. */
    despacho: d.despacho_id ? { id: d.despacho_id as string, numero: Number(d.despacho_numero), anulado: d.despacho_estado === 'anulado' } : null,
    intentos: Number(d.intentos),
    ultimoError: d.ultimo_error as string | null,
    creadoEn: d.creado_en,
  };
}
